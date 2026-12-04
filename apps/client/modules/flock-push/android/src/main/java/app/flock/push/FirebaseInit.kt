package app.flock.push

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import org.json.JSONObject

/** Firebase with the server's project settings ({ projectId, appId, apiKey, senderId }). */
object PushFirebase {
  fun options(json: String): FirebaseOptions? {
    val o = runCatching { JSONObject(json) }.getOrNull() ?: return null
    val appId = o.optString("appId")
    val apiKey = o.optString("apiKey")
    val projectId = o.optString("projectId")
    val senderId = o.optString("senderId")
    if (appId.isEmpty() || apiKey.isEmpty() || projectId.isEmpty() || senderId.isEmpty()) return null
    return FirebaseOptions.Builder()
      .setApplicationId(appId)
      .setApiKey(apiKey)
      .setProjectId(projectId)
      .setGcmSenderId(senderId)
      .build()
  }

  /** The default Firebase app, started from the saved settings if it isn't running yet. */
  fun ensure(context: Context): FirebaseApp? {
    FirebaseApp.getApps(context).firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }?.let { return it }
    val saved = PushPrefs.of(context).getString(PushPrefs.FIREBASE, null) ?: return null
    val options = options(saved) ?: return null
    return runCatching { FirebaseApp.initializeApp(context, options) }.getOrNull()
  }
}

/** Runs once when the process starts, before any FCM message is handled. */
class FirebaseInit : ContentProvider() {
  override fun onCreate(): Boolean {
    context?.let { runCatching { PushFirebase.ensure(it) } }
    return false
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
  override fun getType(uri: Uri): String? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
