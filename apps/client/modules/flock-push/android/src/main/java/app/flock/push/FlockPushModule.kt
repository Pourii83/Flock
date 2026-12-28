package app.flock.push

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

/**
 * Android notifications while Flock is closed, in one of two ways the user picks in Settings:
 * "fcm" (Google's push service, through the server's Firebase project) or "direct" (a background
 * connection straight to the Flock server, see DirectService). JS registers the device with the
 * server and hands the result here; the background parts read it from PushPrefs.
 */
class FlockPushModule : Module() {
  companion object {
    @Volatile private var live: FlockPushModule? = null

    /** Tells the running app (if any) that its call was declined outside of it. */
    fun callDeclined(callId: String) {
      live?.let { runCatching { it.sendEvent("onCallDeclined", mapOf("callId" to callId)) } }
    }
  }

  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "No React context" }

  private fun playServices(): Boolean =
    runCatching { GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS }.getOrDefault(false)

  private fun batteryUnrestricted(): Boolean {
    val power = context.getSystemService(PowerManager::class.java) ?: return true
    return power.isIgnoringBatteryOptimizations(context.packageName)
  }

  /** Android 14+ lets people (and the Play Store) switch off screens over the lock screen. */
  private fun fullScreenCalls(): Boolean {
    if (Build.VERSION.SDK_INT < 34) return true
    return context.getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent() ?: true
  }

  private fun open(vararg intents: Intent): Boolean =
    intents.any { runCatching { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess }

  override fun definition() = ModuleDefinition {
    Name("FlockPush")
    Events("onCallDeclined")

    OnCreate { live = this@FlockPushModule }
    OnDestroy { if (live === this@FlockPushModule) live = null }

    // Small values the JS side keeps on the device (its notification settings).
    Function("getItem") { key: String -> PushPrefs.of(context).getString("js.$key", null) }
    Function("setItem") { key: String, value: String? ->
      PushPrefs.of(context).edit().apply { if (value == null) remove("js.$key") else putString("js.$key", value) }.apply()
    }

    /** The server and this device's stream key for the direct connection, and the notification language. */
    Function("configure") { url: String, key: String?, lang: String ->
      val prefs = PushPrefs.of(context)
      val changed = prefs.getString(PushPrefs.URL, null) != url || prefs.getString(PushPrefs.KEY, null) != key
      prefs.edit().apply {
        putString(PushPrefs.URL, url)
        if (key == null) remove(PushPrefs.KEY) else putString(PushPrefs.KEY, key)
        putString(PushPrefs.LANG, if (lang == "fa") "fa" else "en")
        // Event ids belong to one server and key.
        if (changed) remove(PushPrefs.LAST_EVENT)
      }.apply()
    }

    /** "off", "fcm" or "direct": starts or stops the background connection to match. */
    Function("setMode") { mode: String ->
      val next = if (mode == "fcm" || mode == "direct") mode else "off"
      PushPrefs.of(context).edit().putString(PushPrefs.MODE, next).apply()
      if (next == "direct") DirectService.start(context) else DirectService.stop(context)
    }

    Function("getStatus") {
      val prefs = PushPrefs.of(context)
      mapOf(
        "mode" to PushPrefs.mode(context),
        "direct" to (prefs.getString(PushPrefs.STATE, "off") ?: "off"),
        "since" to prefs.getLong(PushPrefs.STATE_AT, 0L).toDouble(),
        "playServices" to playServices(),
        "batteryUnrestricted" to batteryUnrestricted(),
        "fullScreenCalls" to fullScreenCalls(),
      )
    }

    /** Starts Firebase with the server's project and returns this device's FCM token. */
    AsyncFunction("fcmToken") { optionsJson: String, promise: Promise ->
      if (!playServices()) return@AsyncFunction promise.reject("NO_PLAY_SERVICES", "Google Play services are not available on this phone", null)
      val options = PushFirebase.options(optionsJson) ?: return@AsyncFunction promise.reject("BAD_CONFIG", "The server's Firebase settings are incomplete", null)
      PushPrefs.of(context).edit().putString(PushPrefs.FIREBASE, optionsJson).apply()
      val running = FirebaseApp.getApps(context).firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }
      // Firebase can't switch projects inside a running app (this phone moved to another server).
      if (running != null && running.options.projectId != options.projectId) {
        return@AsyncFunction promise.reject("RESTART", "Close and reopen Flock to finish", null)
      }
      if (running == null && PushFirebase.ensure(context) == null) {
        return@AsyncFunction promise.reject("FIREBASE", "Firebase could not start", null)
      }
      FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
        val token = if (task.isSuccessful) task.result else null
        if (token != null) promise.resolve(token)
        else promise.reject("FCM", task.exception?.message ?: "No token from Google", task.exception)
      }
    }

    /** Asks Android to let Flock run in the background without battery limits (direct connection). */
    Function("openBatterySettings") {
      open(
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}")),
        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
      )
    }

    /** Android 14+: the switch that lets calls cover the lock screen. */
    Function("openFullScreenSettings") {
      Build.VERSION.SDK_INT >= 34 &&
        open(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}")))
    }

    /** Rings for a call the app heard of while it isn't on screen; false when notifications are off. */
    Function("ringCall") { json: String ->
      runCatching { JSONObject(json) }.getOrNull()?.let { CallRing.start(context, it) } ?: false
    }

    /** The call stopped ringing (over = true), or the app rings for it from here on. */
    Function("stopRinging") { callId: String, over: Boolean ->
      if (over) CallRing.end(context, callId) else CallRing.handOver(context, callId)
    }

    /** The call answered on the native screen just now, once. */
    Function("takeAnswer") { PushPrefs.takeAnswer(context) }
  }
}
