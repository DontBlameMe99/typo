import type { Note, Vault } from '../model/types'

const VERSION = 4

export type VaultIndex = {
  notes: Note[]
  folders: string[]
}

type IndexHeader = {
  notes: Note[]
  folders: string[]
  lengths: number[]
  offset: number
}

function readIndexHeader(text: string, vault: Vault): IndexHeader | null {
  const end = text.indexOf('\n')
  if (end < 0) return null
  try {
    const value = JSON.parse(text.slice(0, end))
    if (value.version !== VERSION || value.vault !== vault.uri) return null
    const notes: Note[] = value.notes
    const folders: string[] = value.folders
    const lengths: number[] = value.sourceLengths
    if (!Array.isArray(notes) || !Array.isArray(folders) || !Array.isArray(lengths)) return null
    if (lengths.length !== notes.length) return null
    // Folders and note paths must be exactly what a scan writes: normalized
    // relative paths, no duplicates. Anything else is a corrupt cache, and
    // rejecting it rebuilds the library by scanning instead of grouping
    // notes under phantom parents.
    const seenFolders = new Set<string>()
    for (const folder of folders) {
      if (typeof folder !== 'string' || seenFolders.has(folder)) return null
      seenFolders.add(folder)
      if (folder === '') continue
      if (badRelativePath(folder)) return null
    }
    return { notes, folders, lengths, offset: end + 1 }
  } catch {
    return null
  }
}
// True when a relative path has an empty, dot, or dot-dot segment, a
// leading or trailing slash, a backslash, or a control character.
function badRelativePath(path: string): boolean {
  return /^\/|\/$|\/\/|\\|\p{Cc}|(^|\/)\.\.?(\/|$)/u.test(path)
}

function hydrateIndexSources(header: IndexHeader, text: string, vault: Vault): VaultIndex | null {
  const prefix = `${vault.uri}/document/`
  const seenPaths = new Set<string>()
  let offset = header.offset
  try {
    for (let index = 0; index < header.notes.length; index++) {
      const note = header.notes[index]
      const length = header.lengths[index]
      if (
        !note ||
        typeof note.path !== 'string' ||
        note.path === '' ||
        badRelativePath(note.path) ||
        seenPaths.has(note.path) ||
        typeof note.uri !== 'string' ||
        !note.uri.startsWith(prefix) ||
        typeof note.source !== 'string' ||
        typeof note.title !== 'string' ||
        !(note.modifiedAt === null || Number.isSafeInteger(note.modifiedAt)) ||
        (note.modifiedAt !== null && note.modifiedAt < 0) ||
        (note.pdfUri !== undefined && typeof note.pdfUri !== 'string') ||
        (note.pdfHash !== undefined && typeof note.pdfHash !== 'string') ||
        (note.sharedHash !== undefined && typeof note.sharedHash !== 'string') ||
        !Number.isInteger(length) ||
        length < 0
      )
        return null
      seenPaths.add(note.path)
      note.source = text.slice(offset, offset + length)
      offset += length
    }
    if (offset !== text.length) return null
    return { notes: header.notes, folders: header.folders }
  } catch {
    return null
  }
}

export function parseVaultIndex(text: string, vault: Vault): VaultIndex | null {
  const header = readIndexHeader(text, vault)
  return header ? hydrateIndexSources(header, text, vault) : null
}

export function serializeVaultIndex(vault: Vault, library: VaultIndex): string {
  const lengths = new Array<number>(library.notes.length)
  let sources = ''
  for (let index = 0; index < library.notes.length; index++) {
    const source = library.notes[index].source
    lengths[index] = source.length
    sources += source
  }
  const header = JSON.stringify({
    version: VERSION,
    vault: vault.uri,
    folders: library.folders,
    notes: library.notes.map((note) => ({ ...note, source: '' })),
    sourceLengths: lengths,
  })
  return `${header}\n${sources}`
}
