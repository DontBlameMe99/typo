// What to do with a note that changed on disk since the editor opened it.
// `saved` is the text the editor last synced with disk, `local` is what the
// editor holds now, and `disk` is what a fresh read returned. Adopting when
// both sides moved would silently drop one side, so only a clean editor (or
// identical texts) may take the disk version. The save guard in vault.ts
// keeps refusing to overwrite a diverged file.
export type NoteReload = 'adopt' | 'conflict' | 'none'

export function noteReload(disk: string, saved: string, local: string): NoteReload {
  if (disk === saved) return 'none'
  if (local === saved || local === disk) return 'adopt'
  return 'conflict'
}
