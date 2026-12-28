package app.flock.push

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView

/**
 * The incoming call screen, also over a locked phone. It is native and knows only the caller's name,
 * so it is there at once and shows nothing else of Flock on a locked screen. Answering asks to unlock
 * the phone first, then opens the app, which joins the call (takeAnswer in FlockPushModule).
 */
class CallActivity : Activity() {
  companion object {
    const val SHOW = "app.flock.push.CALL_SHOW"
    const val ANSWER = "app.flock.push.CALL_ANSWER"
  }

  private val handler = Handler(Looper.getMainLooper())
  private var call: RingingCall? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    CallRing.attach(this)
    open(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    open(intent)
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    CallRing.detach(this)
    super.onDestroy()
  }

  private fun open(intent: Intent?) {
    val next = RingingCall.read(intent)
    val left = (next?.until ?: 0L) - SystemClock.elapsedRealtime()
    // Opened from a notification that outlived its call.
    if (next == null || left <= 0 || CallRing.isOver(next.callId)) return finishAndRemoveTask()
    call = next
    setContentView(layout(next))
    handler.removeCallbacksAndMessages(null)
    handler.postDelayed({ finishAndRemoveTask() }, left)
    if (intent?.action == ANSWER) answer(next)
  }

  /** Called from any thread when a call is over. */
  fun finishFor(callId: String) = runOnUiThread { if (call?.callId == callId) finishAndRemoveTask() }

  private fun answer(ringing: RingingCall) {
    CallRing.silence(this, ringing.callId)
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || keyguard == null || !keyguard.isKeyguardLocked) return openApp(ringing)
    keyguard.requestDismissKeyguard(
      this,
      object : KeyguardManager.KeyguardDismissCallback() {
        // Cancelled: this screen stays, to try again or decline while the call still rings.
        override fun onDismissSucceeded() = openApp(ringing)
      },
    )
  }

  private fun openApp(ringing: RingingCall) {
    if (CallRing.isOver(ringing.callId)) return finishAndRemoveTask()
    PushPrefs.setAnswer(this, ringing.callId)
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    CallRing.end(applicationContext, ringing.callId)
  }

  // ---------- the screen ----------

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  private fun label(value: String, size: Float, color: Int, lines: Int) =
    TextView(this).apply {
      text = value
      textSize = size
      setTextColor(color)
      gravity = Gravity.CENTER
      maxLines = lines
      ellipsize = TextUtils.TruncateAt.END
      textAlignment = View.TEXT_ALIGNMENT_CENTER
    }

  private fun circle(color: Int) =
    GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(color)
    }

  private fun action(icon: Int, title: String, color: Int, turned: Boolean, onPress: () -> Unit) =
    LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      val button =
        ImageView(this@CallActivity).apply {
          setImageResource(icon)
          if (turned) rotation = 135f
          background = RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), circle(color), null)
          setPadding(dp(22), dp(22), dp(22), dp(22))
          contentDescription = title
          isClickable = true
          isFocusable = true
          setOnClickListener { onPress() }
        }
      addView(button, LinearLayout.LayoutParams(dp(72), dp(72)))
      addView(label(title, 15f, 0xFFC3CAD9.toInt(), 1).apply { importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO; setPadding(0, dp(10), 0, 0) })
    }

  private fun layout(ringing: RingingCall): View {
    val word = { en: String, fa: String -> Notifier.word(this, en, fa) }
    val wide = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    val root =
      LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setBackgroundColor(0xFF0A0D14.toInt())
        // Decline and Accept keep their sides in Persian too, as in the phone's own call screen.
        layoutDirection = View.LAYOUT_DIRECTION_LTR
      }
    // The status and navigation bars lie over the window on new Android versions.
    root.setOnApplyWindowInsetsListener { view, insets ->
      @Suppress("DEPRECATION")
      view.setPadding(dp(24), insets.systemWindowInsetTop + dp(24), dp(24), insets.systemWindowInsetBottom + dp(32))
      insets
    }
    val stretch = { weight: Float -> root.addView(Space(this), LinearLayout.LayoutParams(1, 0, weight)) }
    stretch(1f)
    val initial = ringing.name.trim().let { if (it.isEmpty()) "F" else String(Character.toChars(it.codePointAt(0))) }
    val avatar = label(initial.uppercase(), 44f, Color.WHITE, 1).apply {
      background = circle(0xFF2F6FE4.toInt())
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    root.addView(avatar, LinearLayout.LayoutParams(dp(112), dp(112)))
    root.addView(label(ringing.name, 32f, Color.WHITE, 2).apply { setPadding(0, dp(20), 0, dp(6)) }, wide)
    root.addView(label(ringing.text, 17f, 0xFFC3CAD9.toInt(), 1), LinearLayout.LayoutParams(wide))
    stretch(2f)
    val actions =
      LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        val half = { LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f) }
        addView(
          action(R.drawable.flock_call, word("Decline", "رد تماس"), 0xFFD93A3A.toInt(), true) { CallRing.decline(applicationContext, ringing) },
          half(),
        )
        addView(
          action(if (ringing.video) R.drawable.flock_video else R.drawable.flock_call, word("Accept", "پاسخ"), 0xFF1FA463.toInt(), false) { answer(ringing) },
          half(),
        )
      }
    root.addView(actions, LinearLayout.LayoutParams(wide))
    return root
  }
}
