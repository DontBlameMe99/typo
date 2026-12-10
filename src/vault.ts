import { Directory, File } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import { appendToEnd, appendToSection } from './append'
import {
  buildNoteSource,
  DEFAULT_TEMPLATE,
  extractTitle,
  isRootTemplate,
  noteFilename,
  validateNoteTemplate,
} from './core'
import type { Note, Vault } from './types'
import {
  boundedMap,
  checkCreated,
  createVaultFile,
  discard,
  documentName,
  entriesNamed,
  entryInfo,
  IO_CONCURRENCY,
  type ListedEntry,
  listedEntries,
  message,
  modifiedAt,
  noteDirectorySegments,
  noteExcludedDirectories,
  notePathSegments,
  relativeSegments,
  resolveNoteDirectory,
  retryOnce,
  SAF,
  withNoteWrite,
  writeSource,
  writeVerifiedFile,
} from './vault-io'
import { listVaultEntries, readVaultText } from './vault-native'

export type NoteFolder = {
  path: string
  name: string
}

const SOURCE_CACHE_MAX_AGE = 86_400_000
const SOURCE_CACHE_SESSIONS = 24
const MAX_FILENAME_BYTES = 120
const MAX_SHARED_TYP_BYTES = 5 * 1024 * 1024
let sourceSequence = 0

function selectionPath(): string {
  if (!FileSystem.documentDirectory) throw new Error('Private document storage is unavailable.')
  // The quick note tile reads this file to enable or disable itself.
  return `${FileSystem.documentDirectory}typo-vault.json`
}

function validateVault(value: unknown): Vault {
  if (
    !value ||
    typeof value !== 'object' ||
    !('uri' in value) ||
    typeof value.uri !== 'string' ||
    !value.uri.startsWith('content://') ||
    !value.uri.includes('/tree/') ||
    !('name' in value) ||
    typeof value.name !== 'string' ||
    !value.name.trim()
  ) {
    throw new Error('The saved vault selection is invalid. Forget it and choose the folder again.')
  }
  if (!value.uri.startsWith('content://com.android.externalstorage.documents/tree/')) {
    throw new Error(
      'Choose a local folder under Internal storage or your SD card. This build does not support cloud or other document providers.'
    )
  }
  return { uri: value.uri, name: value.name }
}

export async function listNoteDirectories(vault: Vault): Promise<string[]> {
  const directories = ['']
  const pending = [{ uri: vault.uri, path: '' }]
  const seen = new Set<string>()
  for (let index = 0; index < pending.length; index++) {
    const directory = pending[index]
    if (seen.has(directory.uri)) {
      throw new Error(`Cannot list note folders: repeated directory at "${directory.path}".`)
    }
    seen.add(directory.uri)
    const entries = await listedEntries(
      directory.uri,
      directory.path || vault.name,
      true,
      'directories'
    )
    for (const entry of entries) {
      if (!entry.info.isDirectory || entry.name.startsWith('.')) continue
      if (noteExcludedDirectories.has(entry.name.toLowerCase())) continue
      const path = directory.path ? `${directory.path}/${entry.name}` : entry.name
      directories.push(path)
      pending.push({ uri: entry.uri, path })
    }
  }
  return directories.sort((a, b) => a.localeCompare(b))
}

export async function pickVault(): Promise<Vault | null> {
  // Expo takes persistable URI permissions before resolving a granted selection.
  const permission = await SAF.requestDirectoryPermissionsAsync()
  if (!permission.granted) return null
  const vault = validateVault({
    uri: permission.directoryUri,
    name: documentName(permission.directoryUri),
  })
  await FileSystem.writeAsStringAsync(selectionPath(), JSON.stringify(vault))
  return vault
}

// Reading the selection is cheap and local. Checking that the provider still
// grants access costs a round trip, so launch reads first and lets the index
// scan surface an access error instead of blocking the first frame on it.
export function readSavedVaultSync(): Vault | null {
  const path = selectionPath()
  try {
    const selection = new File(path)
    if (!selection.exists) return null
    return validateVault(JSON.parse(selection.textSync()))
  } catch (error) {
    throw new Error(`Cannot load the saved vault: ${message(error)}`)
  }
}

// A reinstall drops the grant that made a saved tree URI usable and a deleted
// folder leaves it dangling. Both make listing the folder fail.
export async function vaultReachable(vault: Vault): Promise<boolean> {
  try {
    const entries = await listVaultEntries(vault.uri)
    if (entries) return true
    await SAF.readDirectoryAsync(vault.uri)
    return true
  } catch {
    return false
  }
}

export async function forgetVaultSelection(): Promise<void> {
  await FileSystem.deleteAsync(selectionPath(), { idempotent: true })
}

type VaultLibrary = {
  notes: Note[]
  folders: string[]
  skipped: string[]
}

async function readNoteSource(uri: string, cancelled: () => boolean): Promise<string> {
  const read = async () => (await readVaultText(uri)) ?? new File(uri).text()
  return retryOnce(read, (error) => {
    if (cancelled()) throw error
    return true
  })
}

export type VaultScanProgress = {
  stage: 'folders' | 'notes'
  folders: number
  notes: number
  done: number
  path: string
}

export async function scanVault(
  vault: Vault,
  onProgress?: (progress: VaultScanProgress) => void,
  cancelled: () => boolean = () => false,
  onBatch?: (notes: Note[], folders: string[]) => void
): Promise<Note[]> {
  return (await scanVaultLibrary(vault, onProgress, cancelled, onBatch)).notes
}

// A scan stamp remembers what one read returned for a file whose listing
// size and modification time are known. A later scan with the same stamp
// reuses the remembered text instead of opening the file again. The 60
// second bound matches the compiler file cache: a provider can rewrite a
// file without changing size or modification time, so a stamp is trusted
// only briefly, and never without both values.
export type ScanStamp = {
  size: number
  modifiedAt: number
  readAt: number
  source: string
  title: string
}
export type ScanStamps = Map<string, ScanStamp>
const SCAN_STAMP_MAX_AGE = 60_000

function stampSize(entry: { size?: number } | undefined): number | null {
  return typeof entry?.size === 'number' && Number.isFinite(entry.size) ? entry.size : null
}

function freshStamp(
  stamps: ScanStamps | undefined,
  uri: string,
  size: number | null,
  modified: number | null
): ScanStamp | undefined {
  if (!stamps || size === null || modified === null) return undefined
  const stamp = stamps.get(uri)
  if (!stamp || stamp.size !== size || stamp.modifiedAt !== modified) return undefined
  const age = Date.now() - stamp.readAt
  return age >= 0 && age < SCAN_STAMP_MAX_AGE ? stamp : undefined
}
type NoteEntry = { uri: string; path: string; modifiedAt: number | null; size: number | null }

export async function scanVaultLibrary(
  vault: Vault,
  onProgress?: (progress: VaultScanProgress) => void,
  cancelled: () => boolean = () => false,
  onBatch?: (notes: Note[], folders: string[]) => void,
  stamps?: ScanStamps
): Promise<VaultLibrary> {
  const folders = new Set<string>([''])
  const skipped: string[] = []
  const found: NoteEntry[] = []
  const pdfs = new Map<string, string>()
  const hashUris: {
    uri: string
    stem: string
    modifiedAt: number | null
    size: number | null
  }[] = []
  const seen = new Set<string>()
  const notes: Note[] = []
  const hashes = new Map<string, string>()
  const sharedHashes = new Map<string, string>()
  const late: Pending[] = []
  const deferred: Pending[] = []
  let fallback = false
  let publishedNotes = 0
  let publishedFolders = 0
  let sortedNotes: Note[] = []
  let lastBatch = 0
  const report = (stage: VaultScanProgress['stage'], done: number, path: string) => {
    onProgress?.({ stage, folders: folders.size, notes: found.length, done, path })
  }
  const publish = () => {
    if (!onBatch) return
    if (publishedNotes === notes.length && publishedFolders === folders.size) return
    if (publishedNotes !== notes.length) {
      // The app re-sorts partial notes for display, so a fresh array is enough.
      sortedNotes = [...notes]
      publishedNotes = notes.length
    }
    onBatch(
      sortedNotes,
      [...folders].sort((a, b) => a.localeCompare(b))
    )
    publishedFolders = folders.size
    lastBatch = performance.now()
  }
  type Pending = { uri: string; path: string; output: boolean }
  const walk = async (roots: Pending[], deferOutputs: boolean) => {
    const pending = [...roots]
    const outputs: Pending[] = []
    for (let index = 0; index < pending.length || outputs.length; index++) {
      if (cancelled()) throw new Error('Indexing cancelled.')
      if (index === pending.length) pending.push(...outputs.splice(0))
      const directory = pending[index]
      if (seen.has(directory.uri)) {
        throw new Error(`Cannot index the vault: repeated directory at "${directory.path}".`)
      }
      seen.add(directory.uri)
      if (!directory.output) {
        const before = folders.size
        folders.add(directory.path)
        // An empty folder is still a folder: show it while the scan runs instead
        // of waiting for a note that may never come. Coalesce the batches so a
        // folder-heavy vault does not copy and sort the list for every folder.
        if (folders.size !== before && performance.now() - lastBatch >= 50) publish()
      }
      try {
        const entries = await listVaultEntries(directory.uri)
        if (!entries) fallback = true
        const uris = entries
          ? entries.map((entry) => entry.uri)
          : await SAF.readDirectoryAsync(directory.uri)
        const metadata = new Map(entries?.map((entry) => [entry.uri, entry]))
        // The filesystem fallback crosses the React Native bridge for every read, so a
        // smaller batch keeps the JS thread responsive on large vaults.
        await boundedMap(
          uris,
          async (uri) => {
            if (cancelled()) throw new Error('Indexing cancelled.')
            const name = documentName(uri)
            if (name.startsWith('.')) return
            const lower = name.toLowerCase()
            if (!directory.output && lower !== 'out' && noteExcludedDirectories.has(lower)) return
            const path = directory.path ? `${directory.path}/${name}` : name
            const known = metadata.get(uri)?.isDirectory
            if (!directory.output && /\.typ$/iu.test(name) && known !== true) {
              // Without provider metadata a note and a folder can share the
              // extension. Reading tells them apart; statting every note first
              // would block the JS thread for a long time on the fallback.
              found.push({
                uri,
                path,
                modifiedAt: modifiedAt(metadata.get(uri) ?? {}),
                size: stampSize(metadata.get(uri)),
              })
              return
            }
            // Output files have known extensions and are never directories.
            const outputFile = directory.output && /\.(pdf|sha256)$/iu.test(name)
            const isDirectory = known ?? (!outputFile && new Directory(uri).exists)
            if (isDirectory) {
              if (directory.output) pending.push({ uri, path, output: true })
              else if (directory.path === '' && lower === 'out') {
                if (deferOutputs) deferred.push({ uri, path: '', output: true })
                else outputs.push({ uri, path: '', output: true })
              } else if (!noteExcludedDirectories.has(lower))
                pending.push({ uri, path, output: false })
            } else if (directory.output && /\.pdf$/iu.test(name)) {
              pdfs.set(path.replace(/\.pdf$/iu, '.pdf'), uri)
            } else if (directory.output && /\.sha256$/iu.test(name) && path.startsWith('hashes/')) {
              hashUris.push({
                uri,
                stem: path.slice('hashes/'.length, -'.sha256'.length),
                modifiedAt: modifiedAt(metadata.get(uri) ?? {}),
                size: stampSize(metadata.get(uri)),
              })
            }
          },
          entries ? IO_CONCURRENCY : 8
        )
      } catch (error) {
        throw new Error(
          `Cannot index "${directory.path || (directory.output ? 'out' : vault.name)}": ${message(error)}`
        )
      }
      if (notes.length === 0) report('folders', 0, directory.path)
    }
  }

  // Listing comes first so the index screen can count the vault before reading it.
  await walk([{ uri: vault.uri, path: '', output: false }], true)

  const read = async (entries: NoteEntry[]) => {
    await boundedMap(
      entries,
      async ({ uri, path, modifiedAt: modified, size }) => {
        if (cancelled()) throw new Error('Indexing cancelled.')
        try {
          const stamp = freshStamp(stamps, uri, size, modified)
          let source: string
          let title: string
          if (stamp) {
            source = stamp.source
            title = stamp.title
          } else {
            source = await readNoteSource(uri, cancelled)
            if (cancelled()) throw new Error('Indexing cancelled.')
            title = extractTitle(source, documentName(uri))
            if (stamps && size !== null && modified !== null)
              stamps.set(uri, { size, modifiedAt: modified, readAt: Date.now(), source, title })
          }
          notes.push({
            uri,
            path,
            source,
            title,
            modifiedAt: modified,
          })
          report('notes', notes.length, path)
          if (notes.length === 1 || performance.now() - lastBatch >= 50) publish()
        } catch (error) {
          if (cancelled()) throw error
          // A folder named like a note is only detectable by trying to read it.
          if (new Directory(uri).exists) {
            late.push({ uri, path, output: false })
            report('notes', notes.length, path)
            return
          }
          // One unreadable note must not hide the rest of the vault.
          skipped.push(path)
          report('notes', notes.length, path)
        }
      },
      fallback ? 8 : IO_CONCURRENCY
    )
  }

  report('notes', 0, '')
  await read(found)
  let readThrough = found.length
  while (late.length > 0) {
    await walk(late.splice(0), true)
    await read(found.slice(readThrough))
    readThrough = found.length
  }
  // Output folders are only read after every source is published.
  publish()
  await walk(deferred.splice(0), false)
  // A coalesced folder batch can be the last thing the scan does.
  publish()
  await boundedMap(
    hashUris,
    async ({ uri, stem, modifiedAt: modified, size }) => {
      if (cancelled()) throw new Error('Indexing cancelled.')
      try {
        const stamp = freshStamp(stamps, uri, size, modified)
        let text: string
        if (stamp) {
          text = stamp.source
        } else {
          text = await readNoteSource(uri, cancelled)
          if (stamps && size !== null && modified !== null)
            stamps.set(uri, {
              size,
              modifiedAt: modified,
              readAt: Date.now(),
              source: text,
              title: '',
            })
        }
        const lines = text.trim().toLowerCase().split(/\s+/u)
        if (!/^[0-9a-f]{64}$/u.test(lines[0] ?? '')) return
        hashes.set(stem, lines[0])
        if (/^[0-9a-f]{64}$/u.test(lines[1] ?? '')) sharedHashes.set(stem, lines[1])
      } catch (error) {
        if (cancelled()) throw error
        // A missing or unreadable hash leaves the PDF stale.
      }
    },
    fallback ? 8 : IO_CONCURRENCY
  )
  if (stamps) {
    // Deleted notes leave their sources behind in the stamp map otherwise.
    const live = new Set<string>()
    for (const entry of found) live.add(entry.uri)
    for (const entry of hashUris) live.add(entry.uri)
    for (const uri of stamps.keys()) if (!live.has(uri)) stamps.delete(uri)
  }
  return {
    notes: notes
      .map((note) => {
        const stem = note.path.replace(/\.typ$/iu, '')
        const pdf = pdfs.get(`${stem}.pdf`)
        return pdf
          ? { ...note, pdfUri: pdf, pdfHash: hashes.get(stem), sharedHash: sharedHashes.get(stem) }
          : note
      })
      .sort((a, b) => a.path.localeCompare(b.path)),
    folders: [...folders].sort((a, b) => a.localeCompare(b)),
    skipped: skipped.sort((a, b) => a.localeCompare(b)),
  }
}

export function newFolderName(value: string): string {
  const name = value.normalize('NFC').trim()
  if (!name) throw new Error('Give the folder a name.')
  if (
    name.startsWith('.') ||
    /[/\\:*?"<>|\p{Cc}]/u.test(name) ||
    name.endsWith('.') ||
    encodeURIComponent(name).replace(/%[A-F\d]{2}/gu, '_').length > MAX_FILENAME_BYTES
  ) {
    throw new Error('Use a folder name without slashes, hidden names, or filename punctuation.')
  }
  if (noteExcludedDirectories.has(name.toLowerCase())) {
    throw new Error(`The folder name "${name}" is reserved. Choose another name.`)
  }
  return name
}

export async function createFolder(
  vault: Vault,
  value: string,
  directory = ''
): Promise<NoteFolder> {
  const name = newFolderName(value)
  const segments = noteDirectorySegments(directory)
  const parent = await resolveNoteDirectory(vault, segments)
  const existing = await entriesNamed(parent.uri, parent.label, name)
  const match = existing[0]
  if (match) {
    throw new Error(
      match.info.isDirectory
        ? `A folder named "${match.name}" already exists here.`
        : `A file named "${match.name}" already exists here.`
    )
  }
  const uri = await SAF.makeDirectoryAsync(parent.uri, name)
  const { ok, actual } = checkCreated(parent.uri, uri, name, [])
  if (!ok) {
    throw new Error(
      `The document provider created "${actual}" instead of "${name}". Choose a different name.`
    )
  }
  return { path: parent.path ? `${parent.path}/${name}` : name, name }
}

function movableNoteName(path: string): string {
  const segments = relativeSegments(path, 'Cannot move this note: the note path is not safe.')
  const name = segments.at(-1) ?? ''
  if (name.startsWith('.') || !/\.typ$/iu.test(name)) {
    throw new Error('Cannot move this note: only visible Typst notes can be moved.')
  }
  return name
}

export async function moveNoteToFolder(vault: Vault, note: Note, directory: string): Promise<Note> {
  const filename = movableNoteName(note.path)
  const segments = noteDirectorySegments(directory)
  const parent = await resolveNoteDirectory(vault, segments)
  const currentParent = note.path.includes('/')
    ? note.path.slice(0, note.path.lastIndexOf('/'))
    : ''
  if (parent.path === currentParent) {
    throw new Error(`This note is already in "${parent.label}".`)
  }
  const existing = await entriesNamed(parent.uri, parent.label, filename)
  if (existing.length) {
    throw new Error(`A file named "${existing[0].name}" already exists in "${parent.label}".`)
  }
  const source = await FileSystem.readAsStringAsync(note.uri)
  const uri = await createVaultFile(
    parent.uri,
    filename,
    existing,
    'The document provider did not create the requested moved filename.'
  )
  let removing = false
  try {
    await writeVerifiedFile(uri, source, 'The moved copy could not be verified.')
    removing = true
    try {
      await FileSystem.deleteAsync(note.uri, { idempotent: false })
    } catch (cause) {
      // A provider can report a delete failure after removing the document, so
      // only drop the moved copy when the source is confirmed present. An
      // unknown answer keeps the copy instead of risking the note.
      const exists = await FileSystem.getInfoAsync(note.uri)
        .then((info) => info.exists)
        .catch(() => undefined)
      if (exists !== false) {
        if (exists) removing = false
        throw cause
      }
    }
  } catch (cause) {
    if (!removing) await discard(uri)
    throw new Error(`Cannot move "${note.path}": ${message(cause)}`)
  }
  return {
    ...note,
    uri,
    path: parent.path ? `${parent.path}/${filename}` : filename,
    title: extractTitle(source, filename),
    source,
    modifiedAt: null,
    pdfUri: undefined,
    pdfHash: undefined,
  }
}

export async function createNote(
  vault: Vault,
  title: string,
  body: string,
  directory = '',
  template?: string
): Promise<Note> {
  const segments = noteDirectorySegments(directory)
  const filename = noteFilename(title)
  if (!segments.length && isRootTemplate(filename)) {
    throw new Error(
      'The name "template.typ" is reserved for the vault template. Choose another title.'
    )
  }
  const source = buildNoteSource(title, body, template)
  const parent = await resolveNoteDirectory(vault, segments)
  const existing = await entriesNamed(parent.uri, parent.label, filename)
  if (existing.length) {
    throw new Error(`A file named "${filename}" already exists. Choose a different title.`)
  }
  // A text/plain MIME type can cause Android providers to append an unwanted .txt extension.
  const uri = await createVaultFile(
    parent.uri,
    filename,
    existing,
    'The document provider did not create the requested new filename. Nothing was written.'
  )
  try {
    await writeSource(uri, source)
  } catch (cause) {
    await discard(uri)
    throw cause
  }
  return {
    uri,
    path: parent.path ? `${parent.path}/${filename}` : filename,
    title: extractTitle(source, filename),
    source,
    modifiedAt: modifiedAt(await entryInfo(uri)),
  }
}

export function sharedTypName(value: string): string {
  const name = value.normalize('NFC')
  if (
    !name ||
    name !== name.trim() ||
    name.startsWith('.') ||
    /[/\\:*?"<>|\p{Cc}]/u.test(name) ||
    !/\.typ$/iu.test(name) ||
    encodeURIComponent(name).replace(/%[A-F\d]{2}/gu, '_').length > MAX_FILENAME_BYTES
  ) {
    throw new Error('Only a visible .typ file with a safe name can be imported.')
  }
  return name
}

export function sharedTypSource(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) throw new Error('The shared file could not be read.')
  if (!bytes.byteLength) throw new Error('The shared file is empty.')
  if (bytes.byteLength > MAX_SHARED_TYP_BYTES) {
    throw new Error(`The shared file is over ${MAX_SHARED_TYP_BYTES / (1024 * 1024)} MiB.`)
  }
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('The shared file is not valid UTF-8 text.')
  }
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index)
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) {
      throw new Error('The shared file is not a plain text Typst document.')
    }
  }
  return source
}

export async function importTypDocument(
  vault: Vault,
  directory: string,
  filename: string,
  bytes: Uint8Array
): Promise<Note> {
  const name = sharedTypName(filename)
  const source = sharedTypSource(bytes)
  const segments = noteDirectorySegments(directory)
  if (!segments.length && isRootTemplate(name)) {
    throw new Error(
      'The name "template.typ" is reserved for the vault template. Choose another name.'
    )
  }
  const parent = await resolveNoteDirectory(vault, segments, 'import into')
  const existing = await entriesNamed(parent.uri, parent.label, name)
  if (existing.length) {
    throw new Error(
      `A file named "${existing[0].name}" already exists in "${parent.label}". Choose another name.`
    )
  }
  // A text/plain MIME type can cause Android providers to append an unwanted .txt extension.
  const uri = await SAF.createFileAsync(parent.uri, name, 'application/octet-stream')
  try {
    if (!checkCreated(parent.uri, uri, name, existing).ok) {
      throw new Error('The document provider did not create the requested new filename.')
    }
    await writeVerifiedFile(uri, source, 'The imported copy could not be verified.')
    return {
      uri,
      path: parent.path ? `${parent.path}/${name}` : name,
      title: extractTitle(source, name),
      source,
      modifiedAt: modifiedAt(await entryInfo(uri)),
    }
  } catch (cause) {
    await discard(uri)
    throw new Error(`Cannot import "${name}": ${message(cause)}`)
  }
}

async function noteFileAtPath(
  vault: Vault,
  path: string
): Promise<{ uri: string; path: string; name: string }> {
  const segments = notePathSegments(path)
  const parent = await resolveNoteDirectory(vault, segments.slice(0, -1), 'append to')
  const filename = segments.at(-1) ?? ''
  const entries = await entriesNamed(parent.uri, parent.label, filename)
  const matches = entries.filter((entry) => !entry.info.isDirectory)
  if (matches.length > 1) {
    throw new Error(`Cannot append to "${path}": more than one note has that name.`)
  }
  const match = matches[0]
  if (!match) throw new Error(`Cannot append to "${path}": the note does not exist.`)
  return {
    uri: match.uri,
    path: parent.path ? `${parent.path}/${match.name}` : match.name,
    name: match.name,
  }
}

function noteFromSource(uri: string, path: string, name: string, source: string): Note {
  return {
    uri,
    path,
    title: extractTitle(source, name),
    source,
    modifiedAt: null,
  }
}

export async function readNoteAtPath(vault: Vault, path: string): Promise<Note> {
  try {
    const file = await noteFileAtPath(vault, path)
    const source = await readNoteSource(file.uri, () => false)
    return noteFromSource(file.uri, file.path, file.name, source)
  } catch (cause) {
    throw new Error(`Cannot read "${path}": ${message(cause)}`)
  }
}

async function writeNoteAtPath(
  vault: Vault,
  path: string,
  transform: (source: string) => string
): Promise<Note> {
  try {
    const file = await noteFileAtPath(vault, path)
    return await withNoteWrite(file.uri, async () => {
      const source = await readNoteSource(file.uri, () => false)
      const next = transform(source)
      await writeSource(file.uri, next)
      const stamp = await entryInfo(file.uri)
        .then(modifiedAt)
        .catch(() => null)
      return { ...noteFromSource(file.uri, file.path, file.name, next), modifiedAt: stamp }
    })
  } catch (cause) {
    throw new Error(`Cannot append to "${path}": ${message(cause)}`)
  }
}

export async function appendToNoteAtPath(
  vault: Vault,
  path: string,
  section: string,
  text: string
): Promise<Note> {
  return writeNoteAtPath(vault, path, (source) => appendToSection(source, section, text))
}

export async function appendTextToNoteAtPath(
  vault: Vault,
  path: string,
  text: string
): Promise<Note> {
  return writeNoteAtPath(vault, path, (source) => appendToEnd(source, text))
}

export async function readNote(note: Note): Promise<Note> {
  const source = await FileSystem.readAsStringAsync(note.uri)
  if (source === note.source) return note
  return {
    ...note,
    source,
    title: extractTitle(source, note.path.slice(note.path.lastIndexOf('/') + 1)),
    modifiedAt: null,
    pdfHash: undefined,
  }
}

export async function saveNote(note: Note, source: string): Promise<Note> {
  if (isRootTemplate(note.path)) validateNoteTemplate(source)
  return withNoteWrite(note.uri, async () => {
    const current = await FileSystem.readAsStringAsync(note.uri)
    if (current !== note.source) {
      throw new Error(
        `Cannot save "${note.path}": the file changed outside this editor, possibly through Syncthing. Return to the notes list and reopen it before saving to avoid overwriting those changes.`
      )
    }
    await writeSource(note.uri, source)
    return {
      uri: note.uri,
      path: note.path,
      title: extractTitle(source, note.path.slice(note.path.lastIndexOf('/') + 1)),
      source,
      modifiedAt: modifiedAt(await entryInfo(note.uri)),
    }
  })
}

function sourceFilename(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    /[/\\\p{Cc}]/u.test(name) ||
    !/\.typ$/iu.test(name)
  ) {
    throw new Error(
      'Cannot prepare this source file. The note filename is unsafe or is not a .typ file.'
    )
  }
  return name
}

async function pruneSourceCache(directory: string): Promise<void> {
  const names = await FileSystem.readDirectoryAsync(directory)
  const sessions = names.flatMap((raw) => {
    const name = raw.replace(/\/$/u, '')
    const match = /^src-([a-z0-9]+)-([a-z0-9]+)$/u.exec(name)
    if (!match) return []
    return [{ name, time: Number.parseInt(match[1], 36), sequence: Number.parseInt(match[2], 36) }]
  })
  sessions.sort((a, b) => b.time - a.time || b.sequence - a.sequence)
  const now = Date.now()
  await Promise.all(
    sessions
      .filter(
        (session, index) =>
          index >= SOURCE_CACHE_SESSIONS - 1 || now - session.time > SOURCE_CACHE_MAX_AGE
      )
      .map((session) => discard(`${directory}${session.name}`))
  )
}

export async function prepareSource(note: Note, source: string): Promise<string> {
  const basename = sourceFilename(note.path)
  if (!FileSystem.cacheDirectory) throw new Error('Private cache storage is unavailable.')
  const directory = `${FileSystem.cacheDirectory}typo-sources/`
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true })
  await pruneSourceCache(directory)
  let session: string
  do {
    session = `${directory}src-${Date.now().toString(36)}-${(++sourceSequence).toString(36)}`
  } while ((await FileSystem.getInfoAsync(session)).exists)
  const destination = `${session}/${encodeURIComponent(basename)}`
  try {
    await FileSystem.makeDirectoryAsync(session)
    await FileSystem.writeAsStringAsync(destination, source)
  } catch (error) {
    await discard(session)
    throw new Error(`Cannot prepare "${basename}" for sharing: ${message(error)}`)
  }
  return destination
}

async function rootTemplate(vault: Vault): Promise<ListedEntry | undefined> {
  let entries: ListedEntry[]
  try {
    entries = await listedEntries(vault.uri, vault.name, true, 'full', isRootTemplate)
  } catch (error) {
    throw new Error(`Cannot read the note template: ${message(error)}`)
  }
  if (entries.length > 1) {
    throw new Error('Cannot read the note template: more than one template.typ file exists.')
  }
  return entries[0]
}

export async function readTemplate(vault: Vault): Promise<string> {
  const entry = await rootTemplate(vault)
  if (!entry) return DEFAULT_TEMPLATE
  if (entry.info.isDirectory) {
    throw new Error('Cannot read the note template: template.typ is a folder.')
  }
  try {
    return await FileSystem.readAsStringAsync(entry.uri)
  } catch (error) {
    throw new Error(`Cannot read the note template: ${message(error)}`)
  }
}

export async function saveTemplate(vault: Vault, source: string, expected?: string): Promise<void> {
  validateNoteTemplate(source)
  const entry = await rootTemplate(vault)
  if (!entry) {
    const uri = await createVaultFile(
      vault.uri,
      'template.typ',
      [],
      'The document provider did not create template.typ. Nothing was written.'
    )
    try {
      await writeSource(uri, source)
    } catch (cause) {
      await discard(uri)
      throw new Error(`Cannot save the note template: ${message(cause)}`)
    }
    return
  }
  if (entry.info.isDirectory) {
    throw new Error('Cannot save the note template: template.typ is a folder.')
  }
  if (expected !== undefined && (await FileSystem.readAsStringAsync(entry.uri)) !== expected) {
    throw new Error('The note template changed outside this editor. Reopen it before saving.')
  }
  await writeSource(entry.uri, source)
}
