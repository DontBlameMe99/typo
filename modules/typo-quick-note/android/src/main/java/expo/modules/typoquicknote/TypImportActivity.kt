package expo.modules.typoquicknote

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import com.facebook.react.ReactActivityDelegate
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID

class TypImportActivity : QuickNoteActivity() {
  private var sharedBundle = Bundle()

  override val wakeForSheet = false

  override fun getMainComponentName(): String = "typImport"

  override fun onCreate(savedInstanceState: Bundle?) {
    // The delegate reads launch options while super starts the React root.
    sharedBundle = readSharedFile(intent)
    super.onCreate(null)
  }

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : ReactActivityDelegate(this, getMainComponentName()) {
      override fun getLaunchOptions(): Bundle = sharedBundle
    }

  private fun readSharedFile(intent: Intent): Bundle {
    val extra = intent.extras?.get(Intent.EXTRA_STREAM)
    val uri = extra as? Uri ?: (extra as? Collection<*>)?.firstOrNull() as? Uri
    if (uri == null) return error("That share does not include a file.")
    val name = displayName(uri) ?: return error("The shared file has no name.")
    if (!name.endsWith(".typ", ignoreCase = true)) {
      return error("Only .typ files can be imported.")
    }
    return try {
      Bundle().apply {
        putString("uri", stage(uri).toString())
        putString("name", name)
      }
    } catch (_: Exception) {
      error("Could not read the shared file. Try sharing it again.")
    }
  }

  private fun displayName(uri: Uri): String? {
    try {
      val cursor = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
      cursor?.use {
        if (it.moveToFirst()) {
          val index = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (index >= 0) return it.getString(index)
        }
      }
    } catch (_: Exception) {
      // A provider can deny metadata while still allowing the file to be read.
    }
    return uri.lastPathSegment?.let { Uri.decode(it).substringAfterLast('/') }
  }

  private fun stage(uri: Uri): Uri {
    val staged = File(cacheDir, "typo-import-${UUID.randomUUID()}.typ")
    try {
      val input = contentResolver.openInputStream(uri) ?: throw IOException("Cannot open share")
      input.use { source ->
        FileOutputStream(staged).use { output ->
          val buffer = ByteArray(16 * 1024)
          var total = 0L
          while (true) {
            val count = source.read(buffer)
            if (count < 0) break
            total += count
            if (total > MAX_TYP_BYTES) throw IOException("Shared file is too large")
            output.write(buffer, 0, count)
          }
        }
      }
      return Uri.fromFile(staged)
    } catch (cause: Exception) {
      staged.delete()
      throw cause
    }
  }

  private fun error(message: String): Bundle = Bundle().apply { putString("error", message) }

  private companion object {
    const val MAX_TYP_BYTES = 5L * 1024 * 1024
  }
}
