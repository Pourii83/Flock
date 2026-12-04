package app.flock.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After a restart of the phone or an app update, the direct connection comes back by itself. */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    if (PushPrefs.mode(context) == "direct") DirectService.start(context)
  }
}
