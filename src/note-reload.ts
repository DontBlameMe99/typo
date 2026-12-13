export type NoteReload = 'adopt' | 'conflict' | 'none'

export function noteReload(disk: string, saved: string, local: string): NoteReload {
  if (disk === saved) return 'none'
  if (local === saved || local === disk) return 'adopt'
  return 'conflict'
}
