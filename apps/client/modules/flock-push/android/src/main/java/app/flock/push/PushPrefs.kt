package app.flock.push

import android.content.Context
import android.content.SharedPreferences

/**
 * What the app chose, kept where the background parts can read it without JavaScript running:
 * mode ("off", "fcm" or "direct"), the server address and the direct stream key, the Firebase
 * settings, the notification language, and a few values the JS side stores here (getItem/setItem).
 */
object PushPrefs {
  private const val FILE = "flock_push"

  const val MODE = "mode"
  const val URL = "url"
  const val KEY = "key"
  const val LANG = "lang"
  const val FIREBASE = "firebase"
  const val LAST_EVENT = "last_event_id"
  const val STATE = "direct_state"
  const val STATE_AT = "direct_state_at"

  fun of(context: Context): SharedPreferences = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  fun mode(context: Context): String = of(context).getString(MODE, "off") ?: "off"

  fun persian(context: Context): Boolean = of(context).getString(LANG, "en") == "fa"

  /** The call answered on the native screen, for the app to join once it is up. */
  fun setAnswer(context: Context, callId: String) {
    of(context).edit().putString("answer", callId).putLong("answer_at", System.currentTimeMillis()).commit()
  }

  /** Reads and forgets it; an old one (the app never came up) counts for nothing. */
  fun takeAnswer(context: Context): String? {
    val prefs = of(context)
    val callId = prefs.getString("answer", null) ?: return null
    val age = System.currentTimeMillis() - prefs.getLong("answer_at", 0L)
    prefs.edit().remove("answer").remove("answer_at").apply()
    return callId.takeIf { age in 0..60_000 }
  }

  /** The direct connection's state for the settings screen: connecting, connected, offline, rejected. */
  fun setState(context: Context, state: String) {
    of(context).edit().putString(STATE, state).putLong(STATE_AT, System.currentTimeMillis()).apply()
  }
}
