package app.flock.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.os.Build
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.concurrent.TimeUnit

/** One ringing call, small enough to travel in the intents of its notification. */
class RingingCall(
  val callId: String,
  val name: String,
  val text: String,
  val video: Boolean,
  /** Lets this phone decline this one call without the app running (from the server's push). */
  val declineKey: String?,
  /** When it stops ringing by itself, on the phone's uptime clock. */
  val until: Long,
) {
  fun write(intent: Intent): Intent =
    intent.putExtra("callId", callId).putExtra("name", name).putExtra("text", text)
      .putExtra("video", video).putExtra("declineKey", declineKey).putExtra("until", until)

  companion object {
    fun read(intent: Intent?): RingingCall? {
      val callId = intent?.getStringExtra("callId") ?: return null
      return RingingCall(
        callId,
        intent.getStringExtra("name") ?: "Flock",
        intent.getStringExtra("text") ?: "",
        intent.getBooleanExtra("video", false),
        intent.getStringExtra("declineKey"),
        intent.getLongExtra("until", 0L),
      )
    }
  }
}

/**
 * An incoming call while Flock isn't on screen: it rings with the phone's own ringtone until it is
 * answered, declined or over, and covers a locked screen with CallActivity. The server's push starts
 * it (Notifier), and so does the app itself when it runs in the background (FlockPushModule).
 */
object CallRing {
  private const val CHANNEL = "flock_incoming"
  private const val DEFAULT_RING_MS = 35_000L
  private val VIBRATION = longArrayOf(0, 1000, 1000)

  private var current: RingingCall? = null
  /** Calls that are over: a push that arrives late must not ring for them. */
  private val over = LinkedHashSet<String>()
  private var screen: WeakReference<CallActivity>? = null

  private fun tag(callId: String) = "call-$callId"

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    // Before calls rang, their notifications had a channel with the short message sound.
    manager.deleteNotificationChannel("flock_calls")
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL, Notifier.word(context, "Incoming calls", "تماس‌های ورودی"), NotificationManager.IMPORTANCE_HIGH).apply {
        setSound(
          RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build(),
        )
        enableVibration(true)
        vibrationPattern = VIBRATION
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      },
    )
  }

  /** Starts ringing for { callId, title, body, video, ringMs, declineKey }; false when it can't. */
  fun start(context: Context, data: JSONObject): Boolean {
    val callId = data.optString("callId").ifEmpty { return false }
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
    val call =
      RingingCall(
        callId,
        data.optString("title").ifEmpty { "Flock" },
        data.optString("body"),
        data.optBoolean("video"),
        data.optString("declineKey").ifEmpty { null },
        SystemClock.elapsedRealtime() + data.optLong("ringMs", DEFAULT_RING_MS).coerceIn(5_000L, 60_000L),
      )
    synchronized(this) {
      if (callId in over) return true
      val ringing = current
      if (ringing != null && ringing.callId == callId && ringing.until > SystemClock.elapsedRealtime()) {
        // The push and the running app both report the call: it keeps ringing as it was. The server's
        // key may only come with the second one.
        if (ringing.declineKey == null && call.declineKey != null) current = call
        return true
      }
      current = call
    }
    ensureChannel(context)
    return runCatching { NotificationManagerCompat.from(context).notify(tag(callId), 1, notification(context, call)) }.isSuccess
  }

  private fun activityIntent(context: Context, call: RingingCall, action: String): PendingIntent {
    val intent = call.write(Intent(context, CallActivity::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    return PendingIntent.getActivity(context, call.callId.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun notification(context: Context, call: RingingCall): Notification {
    val open = activityIntent(context, call, CallActivity.SHOW)
    val decline =
      PendingIntent.getBroadcast(
        context,
        call.callId.hashCode(),
        call.write(Intent(context, CallDeclineReceiver::class.java)),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    val caller = Person.Builder().setName(call.name).setImportant(true).build()
    val built =
      NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.flock_notification)
        .setContentTitle(call.name)
        .setContentText(call.text)
        .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, activityIntent(context, call, CallActivity.ANSWER)).setIsVideo(call.video))
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setOngoing(true)
        .setContentIntent(open)
        .setFullScreenIntent(open, true)
        // Android 7 has no channels: the sound and vibration belong to the notification there.
        .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), AudioManager.STREAM_RING)
        .setVibrate(VIBRATION)
        .setTimeoutAfter((call.until - SystemClock.elapsedRealtime()).coerceAtLeast(1_000L))
        .build()
    // Repeats the ringtone and vibration until the notification goes away.
    built.flags = built.flags or Notification.FLAG_INSISTENT
    return built
  }

  /** The sound stops; the call screen stays (answering, while the phone is being unlocked). */
  fun silence(context: Context, callId: String) {
    runCatching { NotificationManagerCompat.from(context).cancel(tag(callId), 1) }
  }

  /** Answered, declined or over: nothing of the call stays on this phone's screen. */
  fun end(context: Context, callId: String) {
    val shown =
      synchronized(this) {
        over.remove(callId)
        over.add(callId)
        while (over.size > 20) over.remove(over.first())
        if (current?.callId == callId) current = null
        screen?.get()
      }
    silence(context, callId)
    shown?.finishFor(callId)
  }

  /** The app takes over (it came to the front while ringing): its own call screen rings on. */
  fun handOver(context: Context, callId: String) {
    val shown =
      synchronized(this) {
        if (current?.callId == callId) current = null
        screen?.get()
      }
    silence(context, callId)
    shown?.finishFor(callId)
  }

  @Synchronized
  fun attach(activity: CallActivity) {
    screen = WeakReference(activity)
  }

  @Synchronized
  fun detach(activity: CallActivity) {
    if (screen?.get() === activity) screen = null
  }

  @Synchronized
  fun isOver(callId: String) = callId in over

  /** Declines on the server, through the app when it runs and with the call's own key when it doesn't. */
  fun decline(context: Context, call: RingingCall, done: () -> Unit = {}) {
    val key = call.declineKey ?: synchronized(this) { current?.takeIf { it.callId == call.callId }?.declineKey }
    end(context, call.callId)
    FlockPushModule.callDeclined(call.callId)
    val base = PushPrefs.of(context).getString(PushPrefs.URL, null)?.trimEnd('/')
    if (key == null || base.isNullOrEmpty()) return done()
    Thread {
      runCatching {
        val body = JSONObject().put("callId", call.callId).put("key", key).toString().toRequestBody("application/json".toMediaType())
        OkHttpClient.Builder().callTimeout(8, TimeUnit.SECONDS).build()
          .newCall(Request.Builder().url("$base/api/push/decline").post(body).build()).execute().close()
      }
      done()
    }.start()
  }
}

/** The notification's Decline button. */
class CallDeclineReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val call = RingingCall.read(intent) ?: return
    val pending = goAsync()
    CallRing.decline(context.applicationContext, call) { pending.finish() }
  }
}
