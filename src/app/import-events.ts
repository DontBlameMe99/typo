import { DeviceEventEmitter } from 'react-native'

export const NOTE_IMPORTED = 'typo.noteImported'

export function announceNoteImported(): void {
  DeviceEventEmitter.emit(NOTE_IMPORTED)
}
