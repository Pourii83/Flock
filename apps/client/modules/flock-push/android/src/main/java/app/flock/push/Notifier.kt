package app.flock.push

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

/** Draws the notifications both ways deliver (the server writes their text, already translated). */
object Notifier {
  private const val MESSAGES = "flock_messages"
  private const val CALLS = "flock_calls"
  private const val CONNECTION = "flock_connection"
  const val SERVICE_ID = 0x0F10C

  private fun word(context: Context, en: String, fa: String) = if (PushPrefs.persian(context)) fa else en

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    manager.createNotificationChannel(
      NotificationChannel(MESSAGES, word(context, "Messages", "پیام‌ها"), NotificationManager.IMPORTANCE_HIGH),
    )
    manager.createNotificationChannel(
      NotificationChannel(CALLS, word(context, "Calls", "تماس‌ها"), NotificationManager.IMPORTANCE_HIGH),
    )
    manager.createNotificationChannel(
      NotificationChannel(CONNECTION, word(context, "Background connection", "اتصال در پس‌زمینه"), NotificationManager.IMPORTANCE_MIN).apply {
        description = word(context, "Keeps Flock connected so messages arrive", "Flock را متصل نگه می‌دارد تا پیام‌ها برسند")
        setShowBadge(false)
      },
    )
  }

  /** The app is on screen: it shows new messages itself, so nothing pops up. */
  private fun appOnScreen(): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  /** Opens the chat (flock://chat/<id>, handled by the app's router), or just the app. */
  private fun openIntent(context: Context, conversationId: String?): PendingIntent? {
    val intent =
      if (!conversationId.isNullOrEmpty()) {
        Intent(Intent.ACTION_VIEW, Uri.parse("flock://chat/$conversationId")).setPackage(context.packageName)
      } else {
        context.packageManager.getLaunchIntentForPackage(context.packageName)
      } ?: return null
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val code = (conversationId ?: "app").hashCode()
    return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** One notification from the server: { kind, title, body, conversationId, tag, callId }. */
  fun show(context: Context, json: String) {
    if (appOnScreen()) return
    val data = runCatching { JSONObject(json) }.getOrNull() ?: return
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
    ensureChannels(context)
    val call = data.optString("kind") == "call"
    val conversationId = data.optString("conversationId").ifEmpty { null }
    val title = data.optString("title").ifEmpty { context.applicationInfo.loadLabel(context.packageManager).toString() }
    val body = data.optString("body")
    val builder =
      NotificationCompat.Builder(context, if (call) CALLS else MESSAGES)
        .setSmallIcon(R.drawable.flock_notification)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setAutoCancel(true)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(if (call) NotificationCompat.CATEGORY_CALL else NotificationCompat.CATEGORY_MESSAGE)
        .setContentIntent(openIntent(context, conversationId))
    // A ringing call stops ringing on its own; its notification shouldn't stay after that.
    if (call) builder.setTimeoutAfter(60_000)
    val tag = data.optString("tag").ifEmpty { conversationId ?: "flock" }
    runCatching { NotificationManagerCompat.from(context).notify(tag, 1, builder.build()) }
  }

  /** The quiet, permanent notification Android requires while the direct connection runs. */
  fun serviceNotification(context: Context): Notification {
    ensureChannels(context)
    return NotificationCompat.Builder(context, CONNECTION)
      .setSmallIcon(R.drawable.flock_notification)
      .setContentTitle(word(context, "Connected for notifications", "متصل برای دریافت اعلان‌ها"))
      .setContentText(word(context, "Flock stays connected to your server so messages arrive.", "Flock به سرور شما وصل می‌ماند تا پیام‌ها برسند."))
      .setOngoing(true)
      .setShowWhen(false)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setContentIntent(openIntent(context, null))
      .build()
  }
}
