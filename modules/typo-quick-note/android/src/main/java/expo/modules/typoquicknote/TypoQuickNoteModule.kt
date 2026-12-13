package expo.modules.typoquicknote

import android.widget.Toast
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TypoQuickNoteModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TypoQuickNote")

    Function("finish") {
      QuickNoteActivity.finishCurrent()
    }

    Function("toast") { message: String ->
      appContext.reactContext?.applicationContext?.let {
        Toast.makeText(it, message, Toast.LENGTH_LONG).show()
      }
    }
  }
}
