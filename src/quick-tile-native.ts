import { requireOptionalNativeModule } from 'expo-modules-core'

type TypoQuickNoteModule = {
  finish(): void
}

const nativeModule = requireOptionalNativeModule<TypoQuickNoteModule>('TypoQuickNote')

export function finishQuickTile(): void {
  nativeModule?.finish()
}
