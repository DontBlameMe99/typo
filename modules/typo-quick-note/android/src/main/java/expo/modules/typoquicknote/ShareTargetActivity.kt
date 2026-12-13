package expo.modules.typoquicknote

import android.content.Intent
import android.os.Bundle
import com.facebook.react.ReactActivityDelegate

class ShareTargetActivity : QuickNoteActivity() {
  private var sharedText = ""

  override val wakeForSheet = false

  override fun getMainComponentName(): String = "shareTarget"

  override fun onCreate(savedInstanceState: Bundle?) {
    sharedText = readSharedText(intent)
    super.onCreate(null)
  }

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : ReactActivityDelegate(this, getMainComponentName()) {
      override fun getLaunchOptions(): Bundle = Bundle().apply { putString("text", sharedText) }
    }

  private fun readSharedText(intent: Intent): String {
    // URI-backed text needs I/O before the React root starts. Accept only
    // the inline text extras a snippet sender uses.
    val text =
      intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        ?: intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()
    return text?.take(MAX_SHARED_TEXT)?.trim().orEmpty()
  }

  private companion object {
    const val MAX_SHARED_TEXT = 50_000
  }
}
