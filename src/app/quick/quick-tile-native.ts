import { requireOptionalNativeModule } from 'expo-modules-core'

type TypoQuickNoteModule = {
  finish(): void
  toast(message: string): void
}

const nativeModule = requireOptionalNativeModule<TypoQuickNoteModule>('TypoQuickNote')

export function finishQuickTile(): void {
  nativeModule?.finish()
}

export function toastQuickFailure(message: string): void {
  nativeModule?.toast(message)
}
