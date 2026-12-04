package app.flock.push

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** "Google (FCM)": the server's data messages carry the notification it wrote ("flock"). */
class FcmService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    if (PushPrefs.mode(this) != "fcm") return
    val payload = message.data["flock"] ?: return
    Notifier.show(this, payload)
  }

  // The app registers its current token with the server every time it starts, so a new one is
  // picked up then; nothing to do here while it is closed.
  override fun onNewToken(token: String) {}
}
