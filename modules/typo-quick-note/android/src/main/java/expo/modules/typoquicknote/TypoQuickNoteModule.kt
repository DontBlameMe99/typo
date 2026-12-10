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

    // A sheet that already closed has no screen left to show an error on, so a
    // background save that fails reports through a toast instead.
    Function("toast") { message: String ->
      appContext.reactContext?.applicationContext?.let {
        Toast.makeText(it, message, Toast.LENGTH_LONG).show()
      }
    }
  }
}
