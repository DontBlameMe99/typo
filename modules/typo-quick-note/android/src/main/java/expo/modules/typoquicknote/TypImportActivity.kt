package expo.modules.typoquicknote

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import com.facebook.react.ReactActivityDelegate

class TypImportActivity : QuickNoteActivity() {
  private var sharedBundle = Bundle()

  override val wakeForSheet = false

  override fun getMainComponentName(): String = "typImport"

  override fun onCreate(savedInstanceState: Bundle?) {
    sharedBundle = readShare(intent)
    super.onCreate(null)
  }

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : ReactActivityDelegate(this, getMainComponentName()) {
      override fun getLaunchOptions(): Bundle = sharedBundle
    }

  private fun readShare(intent: Intent): Bundle {
    val extra = intent.extras?.get(Intent.EXTRA_STREAM)
    val uri = extra as? Uri ?: (extra as? Collection<*>)?.firstOrNull() as? Uri
    if (uri == null) return error("That share does not include a file.")
    // Keep the provider URI. The React sheet reads it asynchronously, so a slow
    // provider cannot stall this activity before its first frame.
    val title = intent.getStringExtra(Intent.EXTRA_TITLE)
    val candidates =
      listOfNotNull(
        title,
        displayName(uri),
        uri.lastPathSegment?.let(Uri::decode)?.substringAfterLast('/')
      )
    val name = candidates.firstOrNull { it.endsWith(".typ", ignoreCase = true) }.orEmpty()
    return Bundle().apply {
      putString("uri", uri.toString())
      putString("name", name)
    }
  }

  private fun displayName(uri: Uri): String? =
    try {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) {
          val index = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (index >= 0) it.getString(index) else null
        } else null
      }
    } catch (_: Exception) {
      null
    }

  private fun error(message: String): Bundle = Bundle().apply { putString("error", message) }
}
