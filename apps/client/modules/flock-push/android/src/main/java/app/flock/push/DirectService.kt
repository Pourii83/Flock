package app.flock.push

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import androidx.core.content.ContextCompat
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * "Direct connection": a foreground service that keeps one HTTP stream (Server-Sent Events) open to
 * the Flock server and shows each notification that comes down it. No Google services involved.
 * The server sends a comment every 25 s; 70 s of silence means the connection is dead, and it
 * reconnects (sooner when the network comes back), asking for what it missed (Last-Event-ID).
 */
class DirectService : Service() {
  companion object {
    fun start(context: Context) {
      runCatching { ContextCompat.startForegroundService(context, Intent(context, DirectService::class.java)) }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, DirectService::class.java))
    }
  }

  @Volatile private var running = false
  @Volatile private var call: Call? = null
  private var worker: Thread? = null
  private val lock = Object()
  private var networkCallback: ConnectivityManager.NetworkCallback? = null

  private val client by lazy {
    OkHttpClient.Builder()
      .connectTimeout(20, TimeUnit.SECONDS)
      .readTimeout(70, TimeUnit.SECONDS)
      .retryOnConnectionFailure(true)
      .build()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val prefs = PushPrefs.of(this)
    val notification = Notifier.serviceNotification(this)
    // Android requires startForeground() soon after startForegroundService(), even when stopping.
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        startForeground(Notifier.SERVICE_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
      } else {
        startForeground(Notifier.SERVICE_ID, notification)
      }
    } catch (e: Exception) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (PushPrefs.mode(this) != "direct" || prefs.getString(PushPrefs.URL, null).isNullOrEmpty() || prefs.getString(PushPrefs.KEY, null).isNullOrEmpty()) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (!running) {
      running = true
      worker = Thread(::loop, "flock-direct-push").apply {
        isDaemon = true
        start()
      }
      watchNetwork()
    } else {
      // Settings changed (another server, a new key): reconnect now.
      call?.cancel()
      wake()
    }
    return START_STICKY
  }

  override fun onDestroy() {
    running = false
    call?.cancel()
    wake()
    networkCallback?.let { cb -> runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } }
    networkCallback = null
    PushPrefs.setState(this, "off")
    super.onDestroy()
  }

  private fun wake() = synchronized(lock) { lock.notifyAll() }

  private fun pause(ms: Long) = synchronized(lock) { if (running) lock.wait(ms) }

  /** A network that comes back ends the wait before the next attempt. */
  private fun watchNetwork() {
    val manager = getSystemService(ConnectivityManager::class.java) ?: return
    val cb =
      object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = wake()
      }
    if (runCatching { manager.registerDefaultNetworkCallback(cb) }.isSuccess) networkCallback = cb
  }

  private fun loop() {
    var delay = 2_000L
    while (running) {
      PushPrefs.setState(this, "connecting")
      val result = runCatching { stream() }.getOrDefault(Result.FAILED)
      if (!running) break
      delay =
        when (result) {
          Result.STAYED -> 2_000L
          // The server no longer knows this device (signed out elsewhere, removed): try rarely; the
          // app registers again the next time it opens.
          Result.REJECTED -> 15 * 60_000L
          Result.FAILED -> (delay * 2).coerceAtMost(60_000L)
        }
      PushPrefs.setState(this, if (result == Result.REJECTED) "rejected" else "offline")
      pause(delay)
    }
  }

  private enum class Result { STAYED, FAILED, REJECTED }

  private fun stream(): Result {
    val prefs = PushPrefs.of(this)
    val base = prefs.getString(PushPrefs.URL, null)?.trimEnd('/') ?: return Result.REJECTED
    val key = prefs.getString(PushPrefs.KEY, null) ?: return Result.REJECTED
    val request =
      Request.Builder()
        .url("$base/api/push/stream")
        .header("X-Flock-Push-Key", key)
        .header("Accept", "text/event-stream")
        .apply { prefs.getString(PushPrefs.LAST_EVENT, null)?.let { header("Last-Event-ID", it) } }
        .build()
    val current = client.newCall(request)
    call = current
    current.execute().use { response ->
      if (response.code == 401 || response.code == 403) return Result.REJECTED
      if (!response.isSuccessful) return Result.FAILED
      PushPrefs.setState(this, "connected")
      val started = SystemClock.elapsedRealtime()
      val source = response.body?.source() ?: return Result.FAILED
      var id: String? = null
      val data = StringBuilder()
      while (running) {
        val line = runCatching { source.readUtf8Line() }.getOrNull() ?: break
        when {
          line.isEmpty() -> {
            if (data.isNotEmpty()) {
              Notifier.show(this, data.toString())
              id?.let { prefs.edit().putString(PushPrefs.LAST_EVENT, it).apply() }
            }
            data.setLength(0)
            id = null
          }
          line.startsWith("data:") -> {
            if (data.isNotEmpty()) data.append('\n')
            data.append(line.substring(5).trimStart())
          }
          line.startsWith("id:") -> id = line.substring(3).trim()
        }
      }
      return if (SystemClock.elapsedRealtime() - started > 30_000) Result.STAYED else Result.FAILED
    }
  }
}
