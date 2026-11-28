package expo.modules.typoquicknote

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import com.facebook.react.ReactActivityDelegate

class ShareTargetActivity : QuickNoteActivity() {
  private var sharedText = ""

  override val wakeForSheet = false

  override fun getMainComponentName(): String = "shareTarget"

  override fun onCreate(savedInstanceState: Bundle?) {
    // The delegate reads launch options while super starts the React root.
    sharedText = readSharedText(intent)
    super.onCreate(null)
  }

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : ReactActivityDelegate(this, getMainComponentName()) {
      override fun getLaunchOptions(): Bundle = Bundle().apply { putString("text", sharedText) }
    }

  private fun readSharedText(intent: Intent): String {
    val extra = intent.extras?.get(Intent.EXTRA_TEXT)
    val text =
      when (extra) {
        is Uri -> readUri(extra)
        else -> extra?.toString()
      } ?: intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()
    return text?.take(MAX_SHARED_TEXT)?.trim().orEmpty()
  }

  private fun readUri(uri: Uri): String? =
    try {
      contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { reader ->
        // A content URI can hold far more than a share snippet. Read only what
        // the sheet can show, without blocking on the rest of the stream.
        val buffer = CharArray(MAX_SHARED_TEXT)
        val read = reader.read(buffer)
        if (read < 0) "" else String(buffer, 0, read)
      }
    } catch (_: Exception) {
      null
    }
  private companion object {
    const val MAX_SHARED_TEXT = 50_000
  }
}
