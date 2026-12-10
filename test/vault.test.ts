import { beforeEach, expect, mock, setSystemTime, test } from 'bun:test'
import { DEFAULT_TEMPLATE } from '../src/core'
import { sha256 } from '../src/hash'
import type { Note } from '../src/types'
import { hasCurrentPdf } from '../src/types'
import type { VaultScanProgress } from '../src/vault'
import type { CompileFileCache } from '../src/vault-pdf'

type File = {
  source: string
  modificationTime?: number
  bytes?: Uint8Array
  encoding?: 'base64'
  size?: number
}
const root = 'content://com.android.externalstorage.documents/tree/primary%3AVault'
const vault = { uri: root, name: 'Vault' }
const files = new Map<string, File>()
const directories = new Map<string, string[]>()
const unreadable = new Set<string>()
let granted = true
let permissionError: Error | undefined
let readCount = 0
let maximumReads = 0
let detailedMetadataReads = 0
let directoryStatReads = 0
let sizeMetadataReads = 0
let bulkMetadata = false
let bulkUnknownSizes = false
let bulkMetadataError: Error | undefined
let createResult: string | undefined
let copyError: Error | undefined
let deleteError: Error | undefined
let deleteErrorFor: ((uri: string) => boolean) | undefined
let deleteAfterRemoveFor: ((uri: string) => boolean) | undefined
let infoErrorFor: ((uri: string) => boolean) | undefined
let pickerUri = root
let handlesClosed = 0
let handleWriteError: Error | undefined
let writeFailure: ((uri: string) => boolean) | undefined
let writeFailureError: Error | undefined
let downloadStatus = 200
// Paths read through the synchronous startup API, in call order.
const syncReads: string[] = []
const downloadedBytes = Bun.gzipSync('archive')

function uriFor(path: string): string {
  return `${root}/document/${encodeURIComponent(`primary:Vault/${path}`)}`
}

function childUri(parent: string, name: string): string {
  const id = decodeURIComponent(parent.slice(parent.lastIndexOf('/') + 1))
  return `${root}/document/${encodeURIComponent(`${id}/${name}`)}`
}

function addDirectory(path: string, parent = root): string {
  const uri = uriFor(path)
  directories.set(uri, [])
  directories.get(parent)?.push(uri)
  return uri
}

function addFile(path: string, source = '#title[Test]\n', parent = root): string {
  const uri = uriFor(path)
  files.set(uri, { source, modificationTime: 123 })
  directories.get(parent)?.push(uri)
  return uri
}

function fileBytes(file: File): Uint8Array {
  return file.bytes ?? new TextEncoder().encode(file.source)
}

function copiedText(path: string): string | undefined {
  const bytes = files.get(uriFor(path))?.bytes
  return bytes ? new TextDecoder().decode(bytes) : undefined
}

const getInfoAsync = mock(async (uri: string) => {
  if (infoErrorFor?.(uri)) throw new Error('Info permission denied')
  if (directories.has(uri)) {
    return { exists: true, isDirectory: true }
  }
  const file = files.get(uri)
  return file
    ? {
        exists: true,
        isDirectory: false,
        modificationTime: file.modificationTime,
        size: file.size ?? fileBytes(file).length,
      }
    : { exists: false, isDirectory: false }
})
async function readFile(uri: string, options?: { encoding?: string }): Promise<string> {
  readCount++
  maximumReads = Math.max(maximumReads, readCount)
  try {
    await new Promise((resolve) => setTimeout(resolve, 1))
    if (unreadable.has(uri)) throw new Error('Read permission denied')
    const file = files.get(uri)
    if (!file) throw new Error('No such file')
    if (options?.encoding === 'base64') {
      if (file.bytes) return Buffer.from(file.bytes).toString('base64')
      if (file.encoding === 'base64') return file.source
      return Buffer.from(file.source, 'utf8').toString('base64')
    }
    if (file.bytes) return new TextDecoder().decode(file.bytes)
    if (file.encoding === 'base64') return Buffer.from(file.source, 'base64').toString('utf8')
    return file.source
  } finally {
    readCount--
  }
}
const readAsStringAsync = mock(readFile)
const readText = mock((uri: string) => readFile(uri))
const readBase64 = mock((uri: string) => readFile(uri, { encoding: 'base64' }))
const writeAsStringAsync = mock(
  async (uri: string, source: string, options?: { encoding?: string }) => {
    if (writeFailure?.(uri)) throw writeFailureError ?? new Error('Write failed')
    if (options?.encoding === 'base64') {
      files.set(uri, {
        source,
        encoding: 'base64',
        bytes: Uint8Array.from(Buffer.from(source, 'base64')),
      })
    } else {
      files.set(uri, { source })
    }
  }
)
const removeEntry = (uri: string) => {
  files.delete(uri)
  const removeLinks = (target: string) => {
    for (const children of directories.values()) {
      const index = children.indexOf(target)
      if (index !== -1) children.splice(index, 1)
    }
  }
  if (!directories.has(uri)) {
    removeLinks(uri)
    return
  }
  // SAF encodes the whole document path in the document ID, so children are
  // nested in the decoded ID instead of the URI prefix.
  const prefix = `${uri}/`
  const id = decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1))
  const nested = (key: string) => {
    if (key.startsWith(prefix)) return true
    const childId = decodeURIComponent(key.slice(key.lastIndexOf('/') + 1))
    return childId === id || childId.startsWith(`${id}/`)
  }
  for (const key of [...directories.keys()]) {
    if (nested(key)) directories.delete(key)
  }
  for (const key of [...files.keys()]) {
    if (nested(key)) files.delete(key)
  }
  removeLinks(uri)
}
const deleteAsync = mock(async (uri: string) => {
  if (deleteError && (!deleteErrorFor || deleteErrorFor(uri))) throw deleteError
  if (deleteGateUri === uri) {
    deleteGateUri = null
    deleteGateReached = true
    await deleteGate
  }
  removeEntry(uri)
  // A provider can remove the document and still report a failure.
  if (deleteAfterRemoveFor?.(uri)) throw new Error('Provider reported a failure after removing it')
})
const readDirectoryAsync = mock(async (uri: string) => {
  if (unreadable.has(uri)) throw new Error('Directory access denied')
  const children = directories.get(uri)
  if (!children) throw new Error('No such directory')
  return [...children]
})
const readCachedDirectory = async (directory: string) => {
  const names = new Set<string>()
  for (const key of files.keys()) {
    if (!key.startsWith(directory)) continue
    const rest = key.slice(directory.length)
    if (rest && !rest.includes('/')) names.add(rest)
  }
  for (const key of directories.keys()) {
    if (key === directory || !key.startsWith(directory)) continue
    const rest = key.slice(directory.length).replace(/\/$/u, '')
    if (rest && !rest.includes('/')) names.add(rest)
  }
  return [...names]
}
const createFileAsync = mock(async (parent: string, name: string, _mime: string) => {
  if (createResult) return createResult
  if (parent === root) return addFile(name, '')
  const uri = childUri(parent, name)
  if (files.has(uri) || directories.has(uri)) throw new Error('Already exists')
  files.set(uri, { source: '' })
  directories.get(parent)?.push(uri)
  return uri
})
const copyAsync = mock(async ({ from, to }: { from: string; to: string }) => {
  if (copyError) {
    files.set(to, { source: 'partial copy' })
    throw copyError
  }
  const file = files.get(from)
  if (!file) throw new Error('PDF missing')
  files.set(to, { ...file })
})
const downloadAsync = mock(async (_url: string, uri: string) => {
  files.set(uri, { source: '', bytes: downloadedBytes })
  return { status: downloadStatus, uri }
})
const moveAsync = mock(async ({ from, to }: { from: string; to: string }) => {
  const file = files.get(from)
  if (!file || files.has(to)) throw new Error('Cannot move file')
  files.set(to, file)
  files.delete(from)
})
const makeDirectoryAsync = mock(async (uri: string) => {
  if (!directories.has(uri)) directories.set(uri, [])
})

let listingGateUri: string | null = null
let listingGateReached = false
let releaseListingGate = () => {}
const listingGate = new Promise<void>((resolve) => {
  releaseListingGate = resolve
})
let deleteGateUri: string | null = null
let deleteGateReached = false
let releaseDeleteGate = () => {}
const deleteGate = new Promise<void>((resolve) => {
  releaseDeleteGate = resolve
})
const listVaultEntries = mock(async (uri: string) => {
  if (!bulkMetadata) return null
  if (bulkMetadataError) throw bulkMetadataError
  if (unreadable.has(uri)) throw new Error('Directory access denied')
  const children = directories.get(uri)
  if (!children) throw new Error('No such directory')
  // A provider answers with the folder as it was when the read arrived, which
  // is how a listing can overlap a mutation.
  const snapshot = [...children]
  if (listingGateUri === uri) {
    listingGateUri = null
    listingGateReached = true
    await listingGate
  }
  return snapshot.map((child) => {
    const file = files.get(child)
    return {
      uri: child,
      isDirectory: directories.has(child),
      size: bulkUnknownSizes || !file ? undefined : (file.size ?? fileBytes(file).length),
      modificationTime:
        file?.modificationTime === undefined ? undefined : file.modificationTime * 1000,
    }
  })
})
const readVaultText = mock((uri: string) => (bulkMetadata ? readFile(uri) : null))
const readVaultBase64 = mock((uri: string, _maxBytes: number) =>
  bulkMetadata ? readFile(uri, { encoding: 'base64' }) : null
)
mock.module('../src/vault-native', () => ({ listVaultEntries, readVaultText, readVaultBase64 }))

mock.module('expo-file-system', () => ({
  FileMode: { Truncate: 'wt' },
  File: class {
    constructor(private uri: string) {}
    get exists() {
      return files.has(this.uri) || directories.has(this.uri)
    }
    textSync() {
      syncReads.push(this.uri)
      const file = files.get(this.uri)
      if (!file) throw new Error(`No such file: ${this.uri}`)
      return file.source
    }
    async write(source: string) {
      if (writeFailure?.(this.uri)) throw writeFailureError ?? new Error('Write failed')
      files.set(this.uri, { source })
    }
    async move(destination: { uri: string }, options?: { overwrite?: boolean }) {
      const file = files.get(this.uri)
      if (!file) throw new Error('No such file')
      if (files.has(destination.uri) && !options?.overwrite) throw new Error('Already exists')
      files.set(destination.uri, file)
      files.delete(this.uri)
    }
    text() {
      return readText(this.uri)
    }
    base64() {
      return readBase64(this.uri)
    }
    async bytes() {
      const file = files.get(this.uri)
      if (!file) throw new Error('No such file')
      return fileBytes(file)
    }
    open(mode: string) {
      expect(mode).toBe('wt')
      files.set(this.uri, { source: '' })
      return {
        writeBytes: async (bytes: Uint8Array) => {
          if (handleWriteError) throw handleWriteError
          files.set(this.uri, { source: new TextDecoder().decode(bytes), bytes })
        },
        close: () => {
          handlesClosed++
        },
      }
    }
    get modificationTime() {
      const time = files.get(this.uri)?.modificationTime
      return time === undefined ? null : time * 1000
    }
    get size() {
      sizeMetadataReads++
      const file = files.get(this.uri)
      return file ? (file.size ?? fileBytes(file).length) : null
    }
    info() {
      detailedMetadataReads++
      const file = files.get(this.uri)
      return file
        ? {
            exists: true,
            modificationTime:
              file.modificationTime === undefined ? undefined : file.modificationTime * 1000,
            size: file.size ?? fileBytes(file).length,
          }
        : { exists: false }
    }
  },
  Directory: class {
    constructor(private uri: string) {}
    get exists() {
      directoryStatReads++
      return directories.has(this.uri)
    }
  },
}))
mock.module('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///private/documents/',
  cacheDirectory: 'file:///private/cache/',
  getInfoAsync,
  readAsStringAsync,
  writeAsStringAsync,
  deleteAsync,
  copyAsync,
  downloadAsync,
  moveAsync,
  makeDirectoryAsync,
  readDirectoryAsync: readCachedDirectory,
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: async () => {
      if (permissionError) throw permissionError
      return granted ? { granted: true, directoryUri: pickerUri } : { granted: false }
    },
    readDirectoryAsync,
    createFileAsync,
    makeDirectoryAsync: async (parent: string, name: string) => {
      if (!directories.has(parent)) throw new Error('No such directory')
      const uri = childUri(parent, name)
      if (files.has(uri) || directories.has(uri)) throw new Error('Already exists')
      directories.set(uri, [])
      directories.get(parent)?.push(uri)
      return uri
    },
  },
}))

const {
  pickVault,
  forgetVaultSelection,
  readSavedVault,
  readSavedVaultSync,
  vaultReachable,
  scanVault,
  scanVaultLibrary,
  createNote,
  importTypDocument,
  sharedTypName,
  sharedTypSource,
  createFolder,
  moveNoteToFolder,
  saveNote,
  readNote,
  prepareSource,
  readTemplate,
  saveTemplate,
  listNoteDirectories,
} = await import('../src/vault')
const { preparePdf, releasePdf, loadCompileFiles, writeCompiledPdf, createPdfWriter } =
  await import('../src/vault-pdf')
const {
  trashNote,
  trashFolder,
  restoreNote,
  listTrashedItems,
  cachedTrashedItems,
  emptyTrash,
  trashedOriginalPath,
  restoreFolder,
  moveFolderToFolder,
} = await import('../src/vault-trash')
const { packageArchive } = await import('../src/compiler/packages')
const { pdfStorage } = await import('../src/compiler/pdf-storage')
const { invalidateVaultIndex, loadVaultIndex, loadVaultIndexSync, storeVaultIndex } = await import(
  '../src/library-cache'
)
const { loadStars, loadStarsSync, storeStars } = await import('../src/stars')
const { loadSortSync, storeSort } = await import('../src/sort')

beforeEach(() => {
  detailedMetadataReads = 0
  sizeMetadataReads = 0
  directoryStatReads = 0
  bulkMetadata = false
  bulkUnknownSizes = false
  bulkMetadataError = undefined
  listingGateUri = null
  listingGateReached = false
  deleteGateUri = null
  deleteGateReached = false
  files.clear()
  directories.clear()
  directories.set(root, [])
  unreadable.clear()
  granted = true
  permissionError = undefined
  readCount = 0
  maximumReads = 0
  createResult = undefined
  copyError = undefined
  deleteError = undefined
  deleteErrorFor = undefined
  deleteAfterRemoveFor = undefined
  infoErrorFor = undefined
  pickerUri = root
  handlesClosed = 0
  handleWriteError = undefined
  writeFailure = undefined
  writeFailureError = undefined
  downloadStatus = 200
  syncReads.length = 0
  for (const fn of [
    listVaultEntries,
    readVaultText,
    readVaultBase64,
    getInfoAsync,
    readAsStringAsync,
    readText,
    readBase64,
    writeAsStringAsync,
    deleteAsync,
    readDirectoryAsync,
    createFileAsync,
    copyAsync,
    downloadAsync,
    moveAsync,
    makeDirectoryAsync,
  ])
    fn.mockClear()
})

test('selection persists only URI/name in private documents', async () => {
  expect(await readSavedVault()).toBeNull()
  expect(await pickVault()).toEqual(vault)
  expect(writeAsStringAsync).toHaveBeenCalledWith(
    'file:///private/documents/typo-vault.json',
    JSON.stringify(vault)
  )
  expect(await readSavedVault()).toEqual(vault)
})

test('launch reads the selection without a provider round trip', async () => {
  await pickVault()
  readDirectoryAsync.mockClear()
  expect(await readSavedVault()).toEqual(vault)
  expect(readSavedVaultSync()).toEqual(vault)
  expect(readDirectoryAsync).not.toHaveBeenCalled()
})

test('picker cancellation preserves selection while real picker errors propagate', async () => {
  await pickVault()
  granted = false
  expect(await pickVault()).toBeNull()
  expect(await readSavedVault()).toEqual(vault)
  permissionError = new Error('Picker unavailable')
  await expect(pickVault()).rejects.toThrow('Picker unavailable')
})

test('switching folders keeps the saved selection until a new folder is granted', async () => {
  await pickVault()
  pickerUri = addDirectory('other')
  writeAsStringAsync.mockClear()
  granted = false
  expect(await pickVault()).toBeNull()
  expect(await readSavedVault()).toEqual(vault)
  expect(writeAsStringAsync).not.toHaveBeenCalled()
  expect(deleteAsync).not.toHaveBeenCalled()

  granted = true
  const next = { uri: pickerUri, name: 'other' }
  expect(await pickVault()).toEqual(next)
  expect(await readSavedVault()).toEqual(next)
})

test('corrupt selections are visible errors rather than empty vaults', async () => {
  files.set('file:///private/documents/typo-vault.json', { source: 'not JSON' })
  await expect(readSavedVault()).rejects.toThrow('Cannot load the saved vault')
  files.set('file:///private/documents/typo-vault.json', {
    source: JSON.stringify({ uri: 'file:///external/', name: 'Invalid' }),
  })
  await expect(readSavedVault()).rejects.toThrow('invalid')
})

test('a saved folder is unreachable when it cannot be listed', async () => {
  await pickVault()
  expect(await vaultReachable(vault)).toBe(true)

  bulkMetadata = true
  expect(await vaultReachable(vault)).toBe(true)
  bulkMetadataError = new Error('Permission Denial: opening provider')
  expect(await vaultReachable(vault)).toBe(false)

  bulkMetadata = false
  unreadable.add(root)
  expect(await vaultReachable(vault)).toBe(false)
})

test('forgetting the selection returns the next launch to onboarding', async () => {
  await pickVault()
  await forgetVaultSelection()
  expect(await readSavedVault()).toBeNull()
  expect(deleteAsync).toHaveBeenCalledWith('file:///private/documents/typo-vault.json', {
    idempotent: true,
  })
})

test('scan uses actual enumerated URIs, skips infrastructure, and matches nested PDFs by path', async () => {
  const main = addFile('hello_world.typ', '#title[Hello world]\nBody')
  const nested = addDirectory('nested')
  const sub = addFile('nested/deep.typ', '#title[Deep]\nBody', nested)
  const output = addDirectory('out')
  const mainPdf = addFile('out/hello_world.pdf', 'binary PDF', output)
  const outputNested = addDirectory('out/nested', output)
  const deepPdf = addFile('out/nested/deep.pdf', 'binary PDF', outputNested)
  addFile('out/not_a_note.typ', 'not a source', output)
  for (const name of ['style', 'assets', 'fonts', '.direnv', '.git', '.hidden', '.trash']) {
    const excluded = addDirectory(name)
    addFile(`${name}/ignored.typ`, '#title[Ignored]', excluded)
    unreadable.add(excluded)
  }
  addFile('readme.md', 'not a note')
  const progress: number[] = []
  const notes = await scanVault(vault, (scan) => {
    if (scan.stage === 'notes') progress.push(scan.done)
  })
  expect(
    notes.map(({ path, uri, title, pdfUri, modifiedAt }) => ({
      path,
      uri,
      title,
      pdfUri,
      modifiedAt,
    }))
  ).toEqual([
    {
      path: 'hello_world.typ',
      uri: main,
      title: 'Hello world',
      pdfUri: mainPdf,
      modifiedAt: null,
    },
    { path: 'nested/deep.typ', uri: sub, title: 'Deep', pdfUri: deepPdf, modifiedAt: null },
  ])
  expect(progress).toEqual([0, 1, 2])
  expect(readText.mock.calls.map(([uri]) => uri).sort()).toEqual([main, sub].sort())
  expect(readDirectoryAsync.mock.calls.map(([uri]) => uri)).toEqual([
    root,
    nested,
    output,
    outputNested,
  ])
})

test('scan reports the vault size before reading its notes', async () => {
  addFile('root.typ', '= Root')
  const nested = addDirectory('nested')
  addFile('nested/deep.typ', '= Deep', nested)
  const stages: VaultScanProgress[] = []
  expect(await scanVault(vault, (progress) => stages.push(progress))).toHaveLength(2)
  const firstRead = stages.find((progress) => progress.stage === 'notes')
  expect(firstRead).toEqual({ stage: 'notes', folders: 2, notes: 2, done: 0, path: '' })
  expect(stages.at(-1)).toMatchObject({ stage: 'notes', folders: 2, notes: 2, done: 2 })
  expect(stages.some((progress) => progress.stage === 'folders')).toBe(true)
})

test('scan matches out/hashes source hashes so compiled notes can skip compilation', async () => {
  bulkMetadata = true
  addFile('note.typ', '= Note')
  addFile('other.typ', '= Other')
  const nested = addDirectory('uni')
  addFile('uni/tut.typ', '= Tut', nested)
  const out = addDirectory('out')
  const notesDir = addDirectory('out/uni', out)
  const hashes = addDirectory('out/hashes', out)
  const nestedHashes = addDirectory('out/hashes/uni', hashes)
  const pdf = addFile('out/note.pdf', '%PDF-1.7', out)
  addFile('out/other.pdf', '%PDF-1.7', out)
  addFile('out/uni/tut.pdf', '%PDF-1.7', notesDir)
  addFile('out/hashes/note.sha256', `${sha256('= Note')}\n`, hashes)
  addFile('out/hashes/other.sha256', `${sha256('= Old')}\n`, hashes)
  addFile('out/hashes/uni/tut.sha256', `${sha256('= Tut')}\n`, nestedHashes)
  const notes = await scanVault(vault)
  const compiled = notes.find((note) => note.path === 'note.typ')
  expect(compiled?.pdfUri).toBe(pdf)
  expect(compiled?.pdfHash).toBe(sha256('= Note'))
  expect(compiled && hasCurrentPdf(compiled)).toBe(true)
  const stale = notes.find((note) => note.path === 'other.typ')
  expect(stale && hasCurrentPdf(stale)).toBe(false)
  const nestedNote = notes.find((note) => note.path === 'uni/tut.typ')
  expect(nestedNote && hasCurrentPdf(nestedNote)).toBe(true)
})

test('library scans expose empty and nested folders for browsing without infrastructure', async () => {
  const notes = addDirectory('notes')
  const drafts = addDirectory('notes/drafts', notes)
  addDirectory('notes/empty', notes)
  addFile('notes/drafts/idea.typ', '#title[Idea]\n', drafts)
  const projects = addDirectory('projects')
  addDirectory('projects/deep', projects)
  for (const name of ['style', 'assets', 'fonts', 'packages', 'out', '.git']) {
    addDirectory(name)
  }
  addDirectory('.hidden')
  const library = await scanVaultLibrary(vault)
  expect(library.notes.map((note) => note.path)).toEqual(['notes/drafts/idea.typ'])
  expect(library.folders).toEqual([
    '',
    'notes',
    'notes/drafts',
    'notes/empty',
    'projects',
    'projects/deep',
  ])
})

test('opening a cached note reads current source without changing its file', async () => {
  const uri = addFile('cached.typ', '#title[Current source]')
  const current = await readNote(noteFor(uri, '#title[Old source]'))
  expect(current.source).toBe('#title[Current source]')
  expect(current.title).toBe('Current source')
  expect(writeAsStringAsync).not.toHaveBeenCalled()
})

test('scan does not stat every note in the filesystem fallback', async () => {
  for (let index = 0; index < 200; index++) addFile(`note_${index}.typ`)
  expect(await scanVault(vault)).toHaveLength(200)
  expect(directoryStatReads).toBe(0)
})

test('scan still visits directories whose names end in .typ', async () => {
  const directory = addDirectory('folder.typ')
  addFile('folder.typ/note.typ', '= Nested', directory)
  expect((await scanVault(vault)).map((note) => note.path)).toEqual(['folder.typ/note.typ'])
})

test('native bulk metadata supplies modification times without extra file reads', async () => {
  bulkMetadata = true
  addFile('older.typ')
  const newer = addFile('newer.typ')
  files.set(newer, { source: '#title[Test]\n', modificationTime: 456 })
  expect((await scanVault(vault)).map(({ path, modifiedAt }) => ({ path, modifiedAt }))).toEqual([
    { path: 'newer.typ', modifiedAt: 456000 },
    { path: 'older.typ', modifiedAt: 123000 },
  ])
  expect(detailedMetadataReads).toBe(0)
})

test('scan avoids per-file metadata and legacy content streams', async () => {
  const directory = addDirectory('folder.with.dots')
  const uri = addFile('folder.with.dots/note.typ', 'Body without title', directory)
  files.set(uri, { source: 'Body without title' })
  const [note] = await scanVault(vault)
  expect(note.path).toBe('folder.with.dots/note.typ')
  expect(note.modifiedAt).toBeNull()
  expect(getInfoAsync.mock.calls.some(([uri]) => uri.startsWith('content://'))).toBe(false)
  expect(detailedMetadataReads).toBe(0)
  expect(readText).toHaveBeenCalledWith(uri)
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('scan publishes usable notes before the full vault finishes', async () => {
  for (let index = 0; index < 128; index++) addFile(`note_${index}.typ`)
  const batches: number[] = []
  const notes = await scanVault(vault, undefined, undefined, (partial) => {
    batches.push(partial.length)
    expect(partial.every((note) => note.source === '#title[Test]\n')).toBe(true)
    if (partial.length === 1) expect(readText.mock.calls.length).toBeLessThan(128)
  })
  expect(batches[0]).toBe(1)
  expect(batches.every((size, index) => index === 0 || size > batches[index - 1])).toBe(true)
  expect(notes).toHaveLength(128)
})

test('scan publishes all sources before visiting output folders', async () => {
  const output = addDirectory('out')
  addFile('out/main.pdf', 'PDF', output)
  const folder = addDirectory('notes')
  for (let index = 0; index < 20; index++) addFile(`notes/note_${index}.typ`, '= Note', folder)
  const batches: number[] = []
  const folderBatches: string[][] = []
  await scanVault(vault, undefined, undefined, (partial, folders) => {
    batches.push(partial.length)
    folderBatches.push(folders)
    expect(readDirectoryAsync.mock.calls.some(([uri]) => uri === output)).toBe(false)
  })
  // The folder is published before its first note finishes reading.
  expect(batches[0]).toBe(0)
  expect(folderBatches[0]).toEqual(['', 'notes'])
  expect(batches.at(-1)).toBe(20)
  expect(readDirectoryAsync.mock.calls.map(([uri]) => uri)).toEqual([root, folder, output])
})

test('scan publishes folders without notes while it is still running', async () => {
  addDirectory('data')
  const batches: { notes: number; folders: string[] }[] = []
  await scanVault(vault, undefined, undefined, (notes, folders) => {
    batches.push({ notes: notes.length, folders })
  })
  expect(batches[0]).toEqual({ notes: 0, folders: ['', 'data'] })
})

test('scan delivers coalesced folders when it finishes', async () => {
  const one = addDirectory('one')
  const two = addDirectory('two', one)
  addDirectory('three', two)
  const folderBatches: string[][] = []
  await scanVault(vault, undefined, undefined, (_notes, folders) => {
    folderBatches.push(folders)
  })
  expect(folderBatches.at(-1)).toEqual(['', 'one', 'one/two', 'one/two/three'])
})

test('scan cancellation during a batch drains reads without visiting more folders', async () => {
  const folder = addDirectory('nested')
  addFile('nested/later.typ', '= Later', folder)
  for (let index = 0; index < 128; index++) addFile(`note_${index}.typ`)
  let cancelled = false
  await expect(
    scanVault(
      vault,
      undefined,
      () => cancelled,
      () => {
        cancelled = true
      }
    )
  ).rejects.toThrow('cancelled')
  expect(readCount).toBe(0)
  expect(readText.mock.calls.length).toBeLessThan(128)
  // The walk finishes before reads start, so a cancel during reads visits no more folders.
  expect(readDirectoryAsync.mock.calls.map(([uri]) => uri)).toEqual([root, folder])
})

test('library snapshots reopen without reading source files and remain isolated by vault', async () => {
  const uri = addFile('note.typ')
  const note = noteFor(uri)
  await storeVaultIndex(vault, { notes: [note], folders: ['', 'data'] })
  const reads = syncReads.length
  expect(loadVaultIndexSync(vault)).toEqual({ notes: [note], folders: ['', 'data'] })
  expect(await loadVaultIndex(vault)).toEqual({ notes: [note], folders: ['', 'data'] })
  expect(syncReads.length - reads).toBe(2)
  expect(syncReads.some((path) => path === uri)).toBe(false)
  expect(await loadVaultIndex({ ...vault, uri: `${root}-other` })).toBeNull()
})
test('a share-created note invalidates the cached library', async () => {
  await storeVaultIndex(vault, { notes: [noteFor(addFile('old.typ'))], folders: [''] })
  expect(loadVaultIndexSync(vault)).not.toBeNull()
  await invalidateVaultIndex(vault)
  expect(loadVaultIndexSync(vault)).toBeNull()
})

test('an interrupted cache write keeps the previous library readable', async () => {
  const uri = addFile('note.typ')
  const note = noteFor(uri)
  await storeVaultIndex(vault, { notes: [note], folders: [''] })
  writeFailure = (path) => path.endsWith('.writing')
  writeFailureError = new Error('Disk full')
  await expect(storeVaultIndex(vault, { notes: [], folders: [''] })).rejects.toThrow('Disk full')
  expect(await loadVaultIndex(vault)).toEqual({ notes: [note], folders: [''] })
})

test('corrupt and foreign library snapshots are ignored', async () => {
  await storeVaultIndex(vault, {
    notes: [noteFor('content://another-vault/note.typ')],
    folders: [''],
  })
  expect(await loadVaultIndex(vault)).toBeNull()
  const uri = [...files.keys()].find((path) => path.includes('typo-library/')) ?? ''
  files.set(uri, { source: '{broken' })
  expect(await loadVaultIndex(vault)).toBeNull()
})

test('stars persist per vault in private documents', async () => {
  await storeStars(vault, ['notes/a.typ', 'notes'])
  expect(loadStarsSync(vault)).toEqual(['notes/a.typ', 'notes'])
  expect(await loadStars(vault)).toEqual(['notes/a.typ', 'notes'])
  expect(await loadStars({ ...vault, uri: `${root}-other` })).toEqual([])
  const uri = [...files.keys()].find((path) => path.includes('typo-stars/')) ?? ''
  expect(uri.startsWith('file:///private/documents/')).toBe(true)
  files.set(uri, { source: JSON.stringify({ version: 1, vault: root, stars: ['a.typ', 7] }) })
  expect(await loadStars(vault)).toEqual(['a.typ'])
  files.set(uri, { source: '{broken' })
  expect(await loadStars(vault)).toEqual([])
})

test('stars saved before the rename still load', async () => {
  await storeStars(vault, [])
  const uri = [...files.keys()].find((path) => path.includes('typo-stars/')) ?? ''
  files.delete(uri)
  files.set(uri.replace('typo-stars/', 'typo-favorites/'), {
    source: JSON.stringify({ version: 1, vault: root, favorites: ['notes/a.typ'] }),
  })
  expect(loadStarsSync(vault)).toEqual(['notes/a.typ'])
})

test('note sort survives a fresh library launch', async () => {
  expect(loadSortSync()).toBe('name-asc')

  await storeSort('modified-desc')

  expect(loadSortSync()).toBe('modified-desc')
  expect(writeAsStringAsync).toHaveBeenCalledWith(
    'file:///private/documents/typo-sort.json',
    JSON.stringify({ version: 1, sort: 'modified-desc' })
  )
})

test('an unreadable or unknown note sort falls back to the default', () => {
  files.set('file:///private/documents/typo-sort.json', { source: '{not json' })
  expect(loadSortSync()).toBe('name-asc')

  files.set('file:///private/documents/typo-sort.json', {
    source: JSON.stringify({ sort: 'size-desc' }),
  })
  expect(loadSortSync()).toBe('name-asc')
})

test('scan bounds source reads and reports every completed note', async () => {
  for (let index = 0; index < 40; index++) addFile(`note_${index}.typ`)
  const progress: number[] = []
  expect(
    await scanVault(vault, (scan) => {
      if (scan.stage === 'notes') progress.push(scan.done)
    })
  ).toHaveLength(40)
  expect(maximumReads).toBeGreaterThan(1)
  expect(maximumReads).toBeLessThanOrEqual(24)
  expect(progress).toEqual(Array.from({ length: 41 }, (_, index) => index))
})

test('index cancellation stops before reading a folder or a note', async () => {
  addFile('note.typ')
  await expect(scanVault(vault, undefined, () => true)).rejects.toThrow('cancelled')
  expect(readText).not.toHaveBeenCalled()
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('an unreadable source is skipped and reported without failing the index', async () => {
  for (let index = 0; index < 80; index++) addFile(`note_${index}.typ`)
  unreadable.add(uriFor('note_1.typ'))
  const library = await scanVaultLibrary(vault)
  expect(library.notes).toHaveLength(79)
  expect(library.notes.map((note) => note.path)).not.toContain('note_1.typ')
  expect(library.skipped).toEqual(['note_1.typ'])
  expect(readCount).toBe(0)
})

test('unreadable directories fail indexing visibly and disappearing notes are skipped', async () => {
  const nested = addDirectory('nested')
  unreadable.add(nested)
  await expect(scanVault(vault)).rejects.toThrow('Directory access denied')
  unreadable.clear()
  addFile('kept.typ')
  directories.get(root)?.push(uriFor('gone.typ'))
  const library = await scanVaultLibrary(vault)
  expect(library.notes.map((note) => note.path)).toEqual(['kept.typ'])
  expect(library.skipped).toEqual(['gone.typ'])
})

test('new notes use the root and return provider-created URIs without overwriting existing files', async () => {
  const note = await createNote(vault, 'My Note', 'New body')
  expect(createFileAsync).toHaveBeenCalledWith(root, 'my_note.typ', 'application/octet-stream')
  expect(note.uri).toBe(uriFor('my_note.typ'))
  expect(note.path).toBe('my_note.typ')
  expect(note.title).toBe('My Note')
  expect(note.source).toContain('#set page(margin: 2.5cm)')
  expect(note.source).not.toContain('style/lib.typ')
  expect(note.source).toContain('#title[My Note]')
  expect(note.pdfUri).toBeUndefined()
  await expect(createNote(vault, 'My Note', 'Overwrite?')).rejects.toThrow('already exists')
  expect(files.get(note.uri)?.source).toBe(note.source)
  expect(createFileAsync).toHaveBeenCalledTimes(1)
})

test('new notes from the vault template are immediately discoverable by a scan', async () => {
  addFile(
    'template.typ',
    '#import "style/lib.typ": *\n#show: template\n#title[{{title}}]\n{{body}}'
  )
  const [template] = [await readTemplate(vault)]
  const note = await createNote(vault, 'A [small] note', 'Searchable body', '', template)
  const notes = await scanVault(vault)
  expect(notes.map((item) => item.path)).toEqual(['a_[small]_note.typ', 'template.typ'])
  expect(notes.find((item) => item.path === note.path)).toEqual({ ...note, modifiedAt: null })
  expect(notes.find((item) => item.path === 'template.typ')?.title).toBe('Template')
  expect(note.title).toBe('A [small] note')
  expect(note.source).toContain('Searchable body')
})

test('the root template filename cannot become an unindexed note', async () => {
  await expect(createNote(vault, 'Template', 'Body')).rejects.toThrow('reserved')
  expect(createFileAsync).not.toHaveBeenCalled()
})

test('new notes use the chosen existing folder and return the full relative path', async () => {
  const notes = addDirectory('notes')
  const drafts = addDirectory('notes/drafts', notes)
  addFile('notes/other.typ', '#title[Other]\n', notes)
  const note = await createNote(vault, 'Nested Note', 'New body', 'notes/drafts')
  expect(createFileAsync).toHaveBeenCalledWith(
    drafts,
    'nested_note.typ',
    'application/octet-stream'
  )
  expect(note.uri).toBe(uriFor('notes/drafts/nested_note.typ'))
  expect(note.path).toBe('notes/drafts/nested_note.typ')
  expect(note.title).toBe('Nested Note')
  expect(files.get(note.uri)?.source).toBe(note.source)
  expect(files.get(uriFor('notes/other.typ'))?.source).toBe('#title[Other]\n')
})

test('new note collisions are checked in the chosen folder, not only the vault root', async () => {
  const notes = addDirectory('notes')
  const rootNote = await createNote(vault, 'Same Title', 'Root body')
  const nestedNote = await createNote(vault, 'Same Title', 'Nested body', 'notes')
  expect(rootNote.path).toBe('same_title.typ')
  expect(nestedNote.path).toBe('notes/same_title.typ')
  expect(nestedNote.uri).not.toBe(rootNote.uri)
  await expect(createNote(vault, 'Same Title', 'Duplicate', 'notes')).rejects.toThrow(
    'already exists'
  )
  expect(createFileAsync).toHaveBeenCalledTimes(2)
  expect(files.get(rootNote.uri)?.source).toBe(rootNote.source)
  expect(files.get(nestedNote.uri)?.source).toBe(nestedNote.source)
  expect(directories.get(notes)).toHaveLength(1)
})

test('shared .typ files import into the chosen folder without overwriting a note', async () => {
  const notes = addDirectory('notes')
  const bytes = new TextEncoder().encode('#title[Shared]\nImported body\n')
  const note = await importTypDocument(vault, 'notes', 'Shared.typ', bytes)
  expect(createFileAsync).toHaveBeenCalledWith(notes, 'Shared.typ', 'application/octet-stream')
  expect(note.path).toBe('notes/Shared.typ')
  expect(note.title).toBe('Shared')
  expect(note.source).toBe('#title[Shared]\nImported body\n')
  expect(files.get(note.uri)?.source).toBe(note.source)
  await expect(importTypDocument(vault, 'notes', 'shared.TYP', bytes)).rejects.toThrow(
    'already exists'
  )
  expect(createFileAsync).toHaveBeenCalledTimes(1)
})

test('shared .typ validation rejects unsafe names, binary text, and empty or oversized files', async () => {
  for (const name of [
    '',
    ' .typ',
    '.hidden.typ',
    '../escape.typ',
    'a/b.typ',
    'a\\b.typ',
    'note.txt',
    'a\u0000b.typ',
  ]) {
    expect(() => sharedTypName(name)).toThrow('safe name')
  }
  expect(sharedTypName('Über.typ')).toBe('Über.typ')
  expect(sharedTypSource(new TextEncoder().encode('= Safe\r\nText'))).toBe('= Safe\r\nText')
  expect(() => sharedTypSource(new Uint8Array())).toThrow('empty')
  expect(() => sharedTypSource(new Uint8Array([0xff, 0xfe]))).toThrow('UTF-8')
  expect(() => sharedTypSource(new TextEncoder().encode('a\u0000b'))).toThrow('plain text')
  expect(() => sharedTypSource(new Uint8Array(5 * 1024 * 1024 + 1))).toThrow('MiB')
  const bytes = new TextEncoder().encode('= Shared')
  await expect(importTypDocument(vault, '', 'template.typ', bytes)).rejects.toThrow('reserved')
  expect(createFileAsync).not.toHaveBeenCalled()
})

test('a failed shared import removes the empty note it created', async () => {
  const target = uriFor('failed.typ')
  handleWriteError = new Error('Write failed')
  await expect(
    importTypDocument(vault, '', 'failed.typ', new TextEncoder().encode('= Failed'))
  ).rejects.toThrow('Cannot import "failed.typ"')
  expect(files.has(target)).toBe(false)
})

test('creation rejects traversal, reserved, missing, and hidden folders plus unsafe names', async () => {
  const notes = addDirectory('notes')
  addDirectory('notes/drafts', notes)
  for (const directory of [
    '../outside',
    'notes/../../outside',
    '/outside',
    'notes/',
    'notes//drafts',
    'notes/./drafts',
    'notes\\drafts',
    '.hidden',
    'style',
    'assets',
    'fonts',
    'packages',
    'out',
    'missing',
    ' ',
  ]) {
    await expect(createNote(vault, 'Note', '', directory)).rejects.toThrow()
  }
  for (const title of ['../outside', '.hidden', 'a\\b', 'a/b', 'a\u0000b', 'a:b']) {
    await expect(createNote(vault, title, '')).rejects.toThrow()
  }
  expect(createFileAsync).not.toHaveBeenCalled()
  expect(writeAsStringAsync).not.toHaveBeenCalled()
})

test('folders are created inside the current folder and reject collisions or unsafe names', async () => {
  const notes = addDirectory('notes')
  const drafts = addDirectory('notes/drafts', notes)
  addFile('notes/journal.typ', '#title[Journal]\n', notes)

  const rootFolder = await createFolder(vault, 'Archive')
  expect(rootFolder).toEqual({ path: 'Archive', name: 'Archive' })
  expect(directories.has(uriFor('Archive'))).toBe(true)

  const nested = await createFolder(vault, 'Ideas', 'notes/drafts')
  expect(nested).toEqual({ path: 'notes/drafts/Ideas', name: 'Ideas' })
  expect(directories.has(uriFor('notes/drafts/Ideas'))).toBe(true)

  await expect(createFolder(vault, 'archive')).rejects.toThrow('already exists')
  await expect(createFolder(vault, 'journal.typ', 'notes')).rejects.toThrow('file named')
  for (const name of ['', '  ', '.hidden', 'a/b', 'a\\b', 'a:b', 'trailing.', 'style', 'out']) {
    await expect(createFolder(vault, name)).rejects.toThrow()
  }
  await expect(createFolder(vault, 'Missing child', 'missing')).rejects.toThrow('does not exist')
  expect(directories.get(drafts)?.length).toBe(1)
})

test('moving a note uses current bytes, lands in the destination, and removes the source', async () => {
  const notes = addDirectory('notes')
  const drafts = addDirectory('notes/drafts', notes)
  const uri = addFile('note.typ', '#title[Current]\nBody changed on disk')
  const moved = await moveNoteToFolder(vault, noteFor(uri, '#title[Stale]\n'), 'notes/drafts')

  expect(moved.path).toBe('notes/drafts/note.typ')
  expect(moved.uri).toBe(uriFor('notes/drafts/note.typ'))
  expect(moved.title).toBe('Current')
  expect(moved.pdfUri).toBeUndefined()
  expect(files.has(uri)).toBe(false)
  expect(files.get(moved.uri)?.source).toBe('#title[Current]\nBody changed on disk')
  expect(createFileAsync).toHaveBeenCalledWith(drafts, 'note.typ', 'application/octet-stream')

  const nested = addFile('notes/deep.typ', '#title[Deep]\n', notes)
  const rootMoved = await moveNoteToFolder(
    vault,
    { ...noteFor(nested), path: 'notes/deep.typ' },
    ''
  )
  expect(rootMoved.path).toBe('deep.typ')
  expect(files.has(nested)).toBe(false)
  expect(files.get(rootMoved.uri)?.source).toBe('#title[Deep]\n')
})

test('moving a note rejects collisions, the same folder, missing folders, and unsafe paths', async () => {
  const notes = addDirectory('notes')
  addDirectory('notes/drafts', notes)
  const uri = addFile('note.typ', '#title[Keep]\n')
  addFile('notes/note.typ', '#title[Existing]\n', notes)

  await expect(moveNoteToFolder(vault, noteFor(uri), 'notes')).rejects.toThrow('already exists')
  await expect(moveNoteToFolder(vault, noteFor(uri), '')).rejects.toThrow('already in')
  await expect(moveNoteToFolder(vault, noteFor(uri), 'missing')).rejects.toThrow('does not exist')
  for (const path of ['../escape.typ', '.hidden.typ', 'notes/../../escape.typ', 'note.md']) {
    await expect(
      moveNoteToFolder(vault, { ...noteFor(uri), path }, 'notes/drafts')
    ).rejects.toThrow()
  }
  expect(files.get(uri)?.source).toBe('#title[Keep]\n')
  expect(files.get(uriFor('notes/note.typ'))?.source).toBe('#title[Existing]\n')
})

test('failed move writes keep the source and clean the destination copy', async () => {
  const notes = addDirectory('notes')
  addDirectory('notes/drafts', notes)
  const uri = addFile('note.typ', '#title[Keep me]\n')
  handleWriteError = new Error('Storage full')
  await expect(moveNoteToFolder(vault, noteFor(uri), 'notes/drafts')).rejects.toThrow(
    'Storage full'
  )
  expect(files.get(uri)?.source).toBe('#title[Keep me]\n')
  expect(files.has(uriFor('notes/drafts/note.typ'))).toBe(false)
})

test('note folder listing includes the root and safe existing nested folders only', async () => {
  const notes = addDirectory('notes')
  addDirectory('notes/drafts', notes)
  addDirectory('notes/archive', notes)
  const projects = addDirectory('projects')
  addDirectory('projects/deep', projects)
  for (const name of ['style', 'assets', 'fonts', 'packages', 'out', '.git']) {
    addDirectory(name)
  }
  for (const name of ['assets', 'fonts', 'packages', '.hidden']) {
    addDirectory(`notes/${name}`, notes)
  }
  for (const name of ['style', 'assets', 'fonts', 'packages', 'out']) {
    unreadable.add(uriFor(name))
  }
  expect(await listNoteDirectories(vault)).toEqual([
    '',
    'notes',
    'notes/archive',
    'notes/drafts',
    'projects',
    'projects/deep',
  ])
})

test('provider renaming or returning an existing URI cannot trigger an overwrite', async () => {
  const existing = addFile('other.typ', 'Existing source')
  createResult = existing
  await expect(createNote(vault, 'New', '')).rejects.toThrow('Nothing was written')
  expect(files.get(existing)?.source).toBe('Existing source')
  expect(writeAsStringAsync).not.toHaveBeenCalled()
})

test('trashing keeps the current bytes in the hidden trash and removes the note', async () => {
  const uri = addFile('note.typ', '#title[Current]\nBody changed on disk')
  const notes = addDirectory('notes')
  const nested = addFile('notes/deep.typ', '#title[Deep]\nNested body', notes)

  const trashed = await trashNote(vault, noteFor(uri, '#title[Stale]\n'))
  expect(trashed.path).toBe('.trash/note.typ')
  expect(files.has(uri)).toBe(false)
  expect(files.get(trashed.uri)?.source).toBe('#title[Current]\nBody changed on disk')
  expect((await scanVault(vault)).map((note) => note.path)).toEqual(['notes/deep.typ'])

  const nestedTrashed = await trashNote(vault, {
    ...noteFor(nested, '#title[Deep]\nNested body'),
    path: 'notes/deep.typ',
  })
  expect(nestedTrashed.path).toBe('.trash/notes/deep.typ')
  expect(files.has(nested)).toBe(false)
  expect(files.get(nestedTrashed.uri)?.source).toBe('#title[Deep]\nNested body')
  expect(await scanVault(vault)).toEqual([])
})

test('trashing a reused filename keeps existing trash entries intact', async () => {
  const trash = addDirectory('.trash')
  const old = addFile('.trash/note.typ', 'Older trash copy', trash)
  const uri = addFile('note.typ', 'New trash copy')

  const trashed = await trashNote(vault, noteFor(uri))
  expect(trashed.path).toMatch(/^\.trash\/note\.[0-9A-Za-z-]+\.typ$/u)
  expect(files.get(old)?.source).toBe('Older trash copy')
  expect(files.get(trashed.uri)?.source).toBe('New trash copy')
  expect(files.has(uri)).toBe(false)
})

test('failed trash writes keep the source and clean partial copies', async () => {
  const uri = addFile('note.typ', '#title[Keep me]\n')
  handleWriteError = new Error('Storage full')
  await expect(trashNote(vault, noteFor(uri))).rejects.toThrow('Storage full')
  expect(files.get(uri)?.source).toBe('#title[Keep me]\n')
  expect([...files.keys()].filter((path) => path.includes('/.trash'))).toHaveLength(0)
})

test('a failed source deletion keeps the source when it is still there', async () => {
  const uri = addFile('note.typ', '#title[Still here]\n')
  deleteError = new Error('Permission denied')
  deleteErrorFor = (target) => target === uri
  await expect(trashNote(vault, noteFor(uri))).rejects.toThrow('Permission denied')
  expect(files.get(uri)?.source).toBe('#title[Still here]\n')
  expect(files.get(uriFor('.trash/note.typ'))).toBeUndefined()
})

test('an unknown source after a failed deletion keeps the trash copy', async () => {
  const uri = addFile('note.typ', '#title[Keep me]\n')
  deleteError = new Error('Permission denied')
  deleteErrorFor = (target) => target === uri
  infoErrorFor = (target) => target === uri
  await expect(trashNote(vault, noteFor(uri))).rejects.toThrow('Permission denied')
  expect(files.get(uri)?.source).toBe('#title[Keep me]\n')
  expect(files.get(uriFor('.trash/note.typ'))?.source).toBe('#title[Keep me]\n')
})

test('a deletion that fails after removing the note keeps the trash copy', async () => {
  const uri = addFile('note.typ', '#title[Gone]\n')
  deleteAfterRemoveFor = (target) => target === uri

  const trashed = await trashNote(vault, noteFor(uri))

  expect(files.has(uri)).toBe(false)
  expect(files.get(trashed.uri)?.source).toBe('#title[Gone]\n')
})

test('trash rejects unsafe note paths before reading or writing', async () => {
  const uri = addFile('note.typ')
  for (const path of ['../escape.typ', '.hidden.typ', 'notes/../../escape.typ', 'note.md']) {
    await expect(trashNote(vault, { ...noteFor(uri), path })).rejects.toThrow()
  }
  expect(files.has(uri)).toBe(true)
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('moving a folder copies its tree and removes the source', async () => {
  const projects = addDirectory('projects')
  const drafts = addDirectory('projects/drafts', projects)
  const deep = addDirectory('projects/drafts/deep', drafts)
  addFile('projects/drafts/one.typ', '#title[One]\n', drafts)
  addFile('projects/drafts/deep/two.typ', '#title[Two]\n', deep)
  addFile('projects/drafts/image.png', 'image bytes', drafts)
  addDirectory('archive')

  const moved = await moveFolderToFolder(vault, 'projects/drafts', 'archive')

  expect(moved.path).toBe('archive/drafts')
  expect(directories.has(uriFor('projects/drafts'))).toBe(false)
  expect(files.has(uriFor('projects/drafts/one.typ'))).toBe(false)
  expect(copiedText('archive/drafts/one.typ')).toBe('#title[One]\n')
  expect(copiedText('archive/drafts/deep/two.typ')).toBe('#title[Two]\n')
  expect(copiedText('archive/drafts/image.png')).toBe('image bytes')
  expect(moved.notes.map((note) => note.nextUri).sort((a, b) => a.localeCompare(b))).toEqual([
    uriFor('archive/drafts/deep/two.typ'),
    uriFor('archive/drafts/one.typ'),
  ])
  expect((await scanVault(vault)).map((note) => note.path)).toEqual([
    'archive/drafts/deep/two.typ',
    'archive/drafts/one.typ',
  ])
})

test('moving a folder rejects collisions, itself, and unsafe paths', async () => {
  const notes = addDirectory('notes')
  addDirectory('notes/drafts', notes)
  const projects = addDirectory('projects')
  addDirectory('projects/notes', projects)

  await expect(moveFolderToFolder(vault, 'notes', '')).rejects.toThrow('already in')
  await expect(moveFolderToFolder(vault, 'notes', 'projects')).rejects.toThrow('already exists')
  await expect(moveFolderToFolder(vault, 'notes', 'notes')).rejects.toThrow('inside itself')
  await expect(moveFolderToFolder(vault, 'notes', 'notes/drafts')).rejects.toThrow('inside itself')
  await expect(moveFolderToFolder(vault, 'missing', 'projects')).rejects.toThrow('does not exist')
  for (const path of ['', '../escape', '.hidden', 'notes/../..', 'out']) {
    await expect(moveFolderToFolder(vault, path, 'projects')).rejects.toThrow()
  }
  expect(directories.has(uriFor('notes'))).toBe(true)
})

test('failed folder moves keep the source and clean the destination copy', async () => {
  const notes = addDirectory('notes')
  addFile('notes/one.typ', '#title[Keep me]\n', notes)
  addDirectory('archive')
  writeFailure = (target) => decodeURIComponent(target).includes('/archive/notes/')
  writeFailureError = new Error('Storage full')

  await expect(moveFolderToFolder(vault, 'notes', 'archive')).rejects.toThrow('Storage full')
  expect(files.get(uriFor('notes/one.typ'))?.source).toBe('#title[Keep me]\n')
  expect(directories.has(uriFor('archive/notes'))).toBe(false)
})

test('trashing a folder copies its tree into the hidden trash and removes the source', async () => {
  const notes = addDirectory('notes')
  const drafts = addDirectory('notes/drafts', notes)
  addFile('notes/drafts/one.typ', '#title[One]\n', drafts)
  addFile('notes/drafts/image.png', 'image bytes', drafts)

  const trashed = await trashFolder(vault, 'notes')

  expect(trashed.path).toMatch(/^\.trash\/notes\.[\dTZ-]+$/u)
  expect(copiedText(`${trashed.path}/drafts/one.typ`)).toBe('#title[One]\n')
  expect(copiedText(`${trashed.path}/drafts/image.png`)).toBe('image bytes')
  expect(directories.has(uriFor('notes'))).toBe(false)
  expect(await scanVault(vault)).toEqual([])
})

test('trashing a reused folder name keeps existing trash entries intact', async () => {
  const trash = addDirectory('.trash')
  const old = addDirectory('.trash/notes', trash)
  addFile('.trash/notes/old.typ', 'Older trash copy', old)
  addDirectory('notes')

  const trashed = await trashFolder(vault, 'notes')

  expect(trashed.path).toMatch(/^\.trash\/notes\.[0-9A-Za-z-]+$/u)
  expect(files.get(uriFor('.trash/notes/old.typ'))?.source).toBe('Older trash copy')
  expect(directories.has(uriFor('notes'))).toBe(false)
})

test('a failed folder deletion keeps the trash copy of every child', async () => {
  const notes = addDirectory('notes')
  addFile('notes/one.typ', '#title[Still here]\n', notes)
  deleteError = new Error('Permission denied')
  // Only the folder delete fails. The cleanup of the trash copy still works, so
  // the test fails if a partial delete throws the copy away.
  deleteErrorFor = (target) => target === uriFor('notes')

  setSystemTime(new Date('2025-01-02T03:04:05.678Z'))
  try {
    await expect(trashFolder(vault, 'notes')).rejects.toThrow('Permission denied')
    expect(files.get(uriFor('notes/one.typ'))?.source).toBe('#title[Still here]\n')
    expect(copiedText('.trash/notes.2025-01-02T03-04-05-678Z/one.typ')).toBe('#title[Still here]\n')
  } finally {
    setSystemTime()
  }
})

test('trash rejects unsafe folder paths before reading or writing', async () => {
  addDirectory('notes')
  for (const path of ['', '../escape', '.hidden', 'notes/../..', 'out']) {
    await expect(trashFolder(vault, path)).rejects.toThrow()
  }
  expect(directories.has(uriFor('notes'))).toBe(true)
  expect(createFileAsync).not.toHaveBeenCalled()
})

test('restoring a note writes the original bytes back and removes the trashed copy', async () => {
  const notes = addDirectory('notes')
  const uri = addFile('notes/note.typ', '#title[Current]\nBody changed on disk', notes)

  const trashed = await trashNote(vault, {
    ...noteFor(uri, '#title[Stale]\n'),
    path: 'notes/note.typ',
  })
  const restored = await restoreNote(vault, trashed, 'notes/note.typ')

  expect(restored).toEqual({
    path: 'notes/note.typ',
    uri,
    title: 'Current',
    source: '#title[Current]\nBody changed on disk',
    modifiedAt: null,
  })
  expect(files.get(uri)?.source).toBe('#title[Current]\nBody changed on disk')
  expect(files.has(trashed.uri)).toBe(false)
  expect((await scanVault(vault)).map((note) => note.path)).toEqual(['notes/note.typ'])
})

test('restoring a note creates folders that disappeared from its original path', async () => {
  const original = addDirectory('original')
  const uri = addFile('original/note.typ', '#title[Found]\n', original)
  const trashed = await trashNote(vault, {
    ...noteFor(uri, '#title[Found]\n'),
    path: 'original/note.typ',
  })

  await restoreNote(vault, trashed, 'new/deep/note.typ')

  expect(files.get(uriFor('new/deep/note.typ'))?.source).toBe('#title[Found]\n')
  expect(directories.has(uriFor('new'))).toBe(true)
  expect(directories.has(uriFor('new/deep'))).toBe(true)
  expect(files.has(trashed.uri)).toBe(false)
})

test('restoring a folder creates folders that disappeared from its original path', async () => {
  const projects = addDirectory('projects')
  const notes = addDirectory('projects/notes', projects)
  addFile('projects/notes/one.typ', '#title[One]\n', notes)
  const trashed = await trashFolder(vault, 'projects/notes')

  await restoreFolder(vault, trashed, 'gone/notes')

  expect(directories.has(uriFor('gone'))).toBe(true)
  expect(copiedText('gone/notes/one.typ')).toBe('#title[One]\n')
  expect(files.has(trashed.uri)).toBe(false)
})

test('trash listing finds trashed notes and folders with their original paths', async () => {
  const trash = addDirectory('.trash')
  const notes = addDirectory('.trash/notes', trash)
  const stamp = '2025-01-02T03-04-05-678Z'
  addFile('.trash/notes/copy.typ', '#title[Copy]\n', notes)
  addFile(`.trash/notes/first.${stamp}.typ`, '#title[First]\n', notes)
  const folder = addDirectory(`.trash/projects.${stamp}`, trash)
  addFile(`.trash/projects.${stamp}/inner.typ`, '#title[Inner]\n', folder)
  addDirectory(`.trash/projects.${stamp}/images`, folder)
  addFile('.trash/.hidden.typ', '#title[Hidden]\n', trash)
  const reports = addDirectory('reports')
  addFile('reports/summary.typ', '#title[Summary]\n', reports)
  const trashedReports = await trashFolder(vault, 'reports')

  expect(trashedOriginalPath(`.trash/notes/first.${stamp}.typ`)).toBe('notes/first.typ')
  expect(await listTrashedItems(vault)).toEqual([
    {
      uri: uriFor('.trash/notes/copy.typ'),
      path: 'notes/copy.typ',
      name: 'copy.typ',
      originalPath: 'notes/copy.typ',
      directory: false,
    },
    {
      uri: uriFor(`.trash/notes/first.${stamp}.typ`),
      path: `notes/first.${stamp}.typ`,
      name: 'first.typ',
      originalPath: 'notes/first.typ',
      directory: false,
    },
    {
      uri: uriFor(`.trash/projects.${stamp}`),
      path: `projects.${stamp}`,
      name: 'projects',
      originalPath: 'projects',
      directory: true,
    },
    {
      uri: trashedReports.uri,
      path: trashedReports.path.slice('.trash/'.length),
      name: 'reports',
      originalPath: 'reports',
      directory: true,
    },
  ])
})
test('trash listing reads each folder once instead of statting every entry', async () => {
  const trash = addDirectory('.trash')
  const notes = addDirectory('.trash/notes', trash)
  addFile('.trash/one.typ', '#title[One]\n', trash)
  addFile('.trash/notes/two.typ', '#title[Two]\n', notes)
  addDirectory('.trash/notes/images', notes)
  bulkMetadata = true
  detailedMetadataReads = 0
  directoryStatReads = 0
  sizeMetadataReads = 0

  expect(await listTrashedItems(vault)).toHaveLength(2)

  expect(detailedMetadataReads).toBe(0)
  expect(directoryStatReads).toBe(0)
  expect(sizeMetadataReads).toBe(0)
})

test('a trash listing is reused until the trash changes', async () => {
  const trash = addDirectory('.trash')
  addFile('.trash/note.typ', '#title[Note]\n', trash)

  const listed = await listTrashedItems(vault)
  expect(cachedTrashedItems(vault)).toEqual(listed)
  expect(cachedTrashedItems({ ...vault, uri: uriFor('other') })).toBeNull()

  const uri = addFile('next.typ', '#title[Next]\n')
  await trashNote(vault, noteFor(uri))
  expect(cachedTrashedItems(vault)).toBeNull()
})

test('a trash mutation during a listing cannot republish the old listing', async () => {
  const trash = addDirectory('.trash')
  addFile('.trash/note.typ', '#title[Note]\n', trash)
  const uri = addFile('next.typ', '#title[Next]\n')
  bulkMetadata = true
  await listTrashedItems(vault)

  // The provider answers the walk with the trash as it was when the read
  // arrived, and the mutation lands before the walk returns.
  listingGateUri = uriFor('.trash')
  const pending = listTrashedItems(vault)
  for (let wait = 0; wait < 50 && !listingGateReached; wait++)
    await new Promise((resolve) => setTimeout(resolve, 1))
  expect(listingGateReached).toBe(true)
  await trashNote(vault, noteFor(uri))
  releaseListingGate()

  expect(await pending).toHaveLength(1)
  expect(cachedTrashedItems(vault)).toBeNull()
  expect(await listTrashedItems(vault)).toHaveLength(2)
})

test('emptying the trash removes every trashed item and the trash folder', async () => {
  const trash = addDirectory('.trash')
  const notes = addDirectory('.trash/notes', trash)
  addFile('.trash/notes/one.typ', '#title[One]\n', notes)
  const folder = addDirectory('.trash/projects.2025-01-02T03-04-05-678Z', trash)
  addFile(`.trash/projects.2025-01-02T03-04-05-678Z/two.typ`, '#title[Two]\n', folder)
  expect(await listTrashedItems(vault)).toHaveLength(2)

  await emptyTrash(vault)

  expect(directories.has(trash)).toBe(false)
  expect([...files.keys()].filter((uri) => uri.includes('.trash'))).toEqual([])
  expect(await listTrashedItems(vault)).toEqual([])
  expect(cachedTrashedItems(vault)).toEqual([])
})

test('a trash listing waits for a removal that is already running', async () => {
  const trash = addDirectory('.trash')
  addFile('.trash/one.typ', '#title[One]\n', trash)
  expect(await listTrashedItems(vault)).toHaveLength(1)

  deleteGateUri = trash
  const emptying = emptyTrash(vault)
  for (let wait = 0; wait < 50 && !deleteGateReached; wait++)
    await new Promise((resolve) => setTimeout(resolve, 1))
  expect(deleteGateReached).toBe(true)

  // A sheet reopened while the trash is deleted must not walk a folder that is
  // still being removed.
  let listed = false
  const pending = listTrashedItems(vault).then((items) => {
    listed = true
    return items
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(listed).toBe(false)

  releaseDeleteGate()
  await emptying
  expect(await pending).toEqual([])
})

test('restoring a note rejects an existing destination name case-insensitively', async () => {
  const uri = addFile('note.typ', '#title[Trashed]\n')
  const trashed = await trashNote(vault, noteFor(uri, '#title[Trashed]\n'))
  const existing = addFile('Note.typ', '#title[Existing]\n')

  await expect(restoreNote(vault, trashed, 'note.typ')).rejects.toThrow(
    'Cannot restore "note.typ": a file with that name already exists.'
  )
  expect(files.get(existing)?.source).toBe('#title[Existing]\n')
  expect(files.get(trashed.uri)?.source).toBe('#title[Trashed]\n')
  expect(files.has(uriFor('note.typ'))).toBe(false)
})

test('a failed note restore cleans the destination and keeps the trashed copy', async () => {
  const uri = addFile('note.typ', '#title[Keep me]\n')
  const trashed = await trashNote(vault, noteFor(uri, '#title[Keep me]\n'))
  handleWriteError = new Error('Storage full')

  await expect(restoreNote(vault, trashed, 'note.typ')).rejects.toThrow(
    'Cannot restore "note.typ": Storage full'
  )
  expect(files.has(uriFor('note.typ'))).toBe(false)
  expect(files.get(trashed.uri)?.source).toBe('#title[Keep me]\n')
})

test('restoring a folder copies its tree back and removes the trashed folder', async () => {
  const projects = addDirectory('projects')
  const notes = addDirectory('projects/notes', projects)
  const drafts = addDirectory('projects/notes/drafts', notes)
  addFile('projects/notes/drafts/one.typ', '#title[One]\n', drafts)
  addFile('projects/notes/drafts/image.png', 'image bytes', drafts)

  const trashed = await trashFolder(vault, 'projects/notes')
  await restoreFolder(vault, trashed, 'projects/notes')

  expect(directories.has(trashed.uri)).toBe(false)
  expect(copiedText('projects/notes/drafts/one.typ')).toBe('#title[One]\n')
  expect(copiedText('projects/notes/drafts/image.png')).toBe('image bytes')
  expect(files.has(uriFor(`${trashed.path}/drafts/one.typ`))).toBe(false)
  expect((await scanVault(vault)).map((note) => note.path)).toEqual([
    'projects/notes/drafts/one.typ',
  ])
})

test('restoring a folder rejects an existing destination name case-insensitively', async () => {
  const notes = addDirectory('notes')
  addFile('notes/one.typ', '#title[One]\n', notes)
  const trashed = await trashFolder(vault, 'notes')
  addDirectory('Notes')

  await expect(restoreFolder(vault, trashed, 'notes')).rejects.toThrow(
    'Cannot restore "notes": a folder with that name already exists.'
  )
  expect(copiedText(`${trashed.path}/one.typ`)).toBe('#title[One]\n')
  expect(files.has(uriFor('notes/one.typ'))).toBe(false)
})

test('a failed folder restore removes the partial folder and keeps the trash copy', async () => {
  const notes = addDirectory('notes')
  const drafts = addDirectory('notes/drafts', notes)
  addFile('notes/drafts/one.typ', '#title[Keep me]\n', drafts)
  const trashed = await trashFolder(vault, 'notes')
  writeFailure = (target) =>
    decodeURIComponent(target).includes('primary:Vault/notes/drafts/one.typ')
  writeFailureError = new Error('Storage full')

  await expect(restoreFolder(vault, trashed, 'notes')).rejects.toThrow(
    'Cannot restore "notes": Storage full'
  )
  expect(directories.has(uriFor('notes'))).toBe(false)
  expect(copiedText(`${trashed.path}/drafts/one.typ`)).toBe('#title[Keep me]\n')
})

function noteFor(uri: string, source = '#title[Old]\n'): Note {
  return {
    uri,
    path: 'note.typ',
    title: 'Old',
    source,
    modifiedAt: null,
    pdfUri: uriFor('out/note.pdf'),
  }
}

test('save compares the original source and clears uncertain PDF availability', async () => {
  const uri = addFile('note.typ', '#title[Old]\n')
  const updated = await saveNote(noteFor(uri), '#title[New]\nEdited body')
  expect(updated.title).toBe('New')
  expect(updated.source).toBe('#title[New]\nEdited body')
  expect(updated).not.toHaveProperty('pdfUri')
  expect(files.get(uri)?.source).toBe(updated.source)
})

test('shorter Unicode saves truncate the file, close the handle, and clean staging files', async () => {
  const original = '#title[Old]\nA much longer original body.'
  const uri = addFile('note.typ', original)
  await saveNote(noteFor(uri, original), 'Über 📝\n')
  expect(files.get(uri)?.source).toBe('Über 📝\n')
  expect(handlesClosed).toBe(1)
  expect([...files.keys()].filter((path) => path.includes('typo-save-'))).toHaveLength(0)
})

test('failed writes still close their handle and remove staging files', async () => {
  const uri = addFile('note.typ', '#title[Old]\n')
  handleWriteError = new Error('Storage full')
  await expect(saveNote(noteFor(uri), 'Replacement')).rejects.toThrow('Storage full')
  expect(handlesClosed).toBe(1)
  expect([...files.keys()].filter((path) => path.includes('typo-save-'))).toHaveLength(0)
})

test('save rejects external changes and missing files without writing anything', async () => {
  const uri = addFile('note.typ', 'Syncthing edited this')
  await expect(saveNote(noteFor(uri), 'My edits')).rejects.toThrow('changed outside this editor')
  expect(writeAsStringAsync).not.toHaveBeenCalled()
  expect(files.get(uri)?.source).toBe('Syncthing edited this')
  files.delete(uri)
  await expect(saveNote(noteFor(uri), 'My edits')).rejects.toThrow('No such file')
  expect(writeAsStringAsync).not.toHaveBeenCalled()
})

test('saving the root template from the library validates placeholders', async () => {
  const uri = addFile('template.typ', '{{title}}')
  const note = { ...noteFor(uri, '{{title}}'), path: 'template.typ', title: 'Template' }
  await expect(saveNote(note, 'No title')).rejects.toThrow('must include {{title}}')
  expect(files.get(uri)?.source).toBe('{{title}}')
  await expect(saveNote({ ...note, path: 'Template.typ' }, 'No title')).rejects.toThrow(
    'must include {{title}}'
  )
  const saved = await saveNote(note, 'Title {{title}}')
  expect(saved.source).toBe('Title {{title}}')
  expect(files.get(uri)?.source).toBe('Title {{title}}')
})

test('a failed first template save removes the empty file', async () => {
  handleWriteError = new Error('Storage full')
  await expect(saveTemplate(vault, '{{title}}')).rejects.toThrow(
    'Cannot save the note template: Storage full'
  )
  expect(files.has(uriFor('template.typ'))).toBe(false)
})

test('PDF preparation copies binary content to distinct safe local cache URIs', async () => {
  const pdfUri = addFile('out/note.pdf', 'PDF binary bytes')
  const note = { ...noteFor(uriFor('note.typ')), path: '../../unsafe name.typ', pdfUri }
  const [first, second] = await Promise.all([preparePdf(note), preparePdf(note)])
  expect(first).not.toBe(second)
  for (const destination of [first, second]) {
    expect(destination).toMatch(
      /^file:\/\/\/private\/cache\/typo-pdfs\/note-[a-z0-9]+-[a-z0-9]+\.pdf$/u
    )
    expect(files.get(destination)?.source).toBe('PDF binary bytes')
    expect(copyAsync).toHaveBeenCalledWith({ from: pdfUri, to: destination })
  }
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('missing or failed PDFs are visible errors, not fabricated viewer paths', async () => {
  const note = noteFor(uriFor('note.typ'))
  delete note.pdfUri
  await expect(preparePdf(note)).rejects.toThrow('No current PDF')
  note.pdfUri = uriFor('out/note.pdf')
  copyError = new Error('Provider unavailable')
  await expect(preparePdf(note)).rejects.toThrow('Provider unavailable')
  expect([...files.keys()].filter((uri) => uri.startsWith('file:///private/cache/'))).toHaveLength(
    0
  )
})

test('unsupported document providers are rejected before replacing the saved folder', async () => {
  await pickVault()
  pickerUri = 'content://opaque.documents/tree/folder123'
  await expect(pickVault()).rejects.toThrow('Internal storage')
  expect(await readSavedVault()).toEqual(vault)
})

test('PDF cache is bounded and viewer cleanup cannot delete vault files', async () => {
  const pdfUri = addFile('out/note.pdf', 'PDF bytes')
  const note = { ...noteFor(uriFor('note.typ')), pdfUri }
  let last = ''
  for (let index = 0; index < 30; index++) last = await preparePdf(note)
  expect(
    [...files.keys()].filter((uri) => uri.startsWith('file:///private/cache/')).length
  ).toBeLessThanOrEqual(24)
  await releasePdf(last)
  expect(files.has(last)).toBe(false)
  await releasePdf(pdfUri)
  expect(files.has(pdfUri)).toBe(true)
})

function nameOf(uri: string): string {
  const encoded = uri.slice(uri.lastIndexOf('/') + 1)
  const decoded = decodeURIComponent(encoded)
  return decoded.includes('/')
    ? decoded.slice(decoded.lastIndexOf('/') + 1)
    : decoded.replace(/^[^:]*:/u, '')
}

function shareNote(path: string): Note {
  return { uri: uriFor(path), path, title: 'Note', source: '', modifiedAt: null }
}

function pdfBase64(body = '%PDF-1.7\nbody'): string {
  return Buffer.from(body, 'utf8').toString('base64')
}

function pdfBytes(body = '%PDF-1.7\nbody'): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(body)
}

function storedBytes(uri: string): Buffer {
  const file = files.get(uri)
  if (!file) throw new Error(`Missing file ${uri}`)
  return Buffer.from(fileBytes(file))
}

function childNamed(parent: string, name: string): string | undefined {
  return directories.get(parent)?.find((uri) => nameOf(uri) === name)
}

test('package downloads are staged before caching and subsequent reads work offline', async () => {
  const spec = { namespace: 'preview', name: 'test', version: '1.0.0' }
  const result = await packageArchive(spec)
  const destination = 'file:///private/documents/typo-packages/test-1.0.0.tar.gz'
  expect(result).toBe(Buffer.from(downloadedBytes).toString('base64'))
  expect(files.has(destination)).toBe(true)
  expect(downloadAsync.mock.calls[0][1]).not.toBe(destination)
  expect(moveAsync).toHaveBeenCalledTimes(1)
  expect(await packageArchive(spec)).toBe(result)
  expect(downloadAsync).toHaveBeenCalledTimes(1)
  expect([...files.keys()].some((uri) => uri.endsWith('.tmp'))).toBe(false)
})

test('failed package downloads clean partial files and permit a retry', async () => {
  const spec = { namespace: 'preview', name: 'test', version: '1.0.0' }
  downloadStatus = 503
  await expect(packageArchive(spec)).rejects.toThrow('503')
  expect(files.size).toBe(0)
  downloadStatus = 200
  await expect(packageArchive(spec)).resolves.toBe(Buffer.from(downloadedBytes).toString('base64'))
  expect(downloadAsync).toHaveBeenCalledTimes(2)
})

test('invalid cached archives are removed and non-preview packages never use the network', async () => {
  const spec = { namespace: 'preview', name: 'test', version: '1.0.0' }
  const uri = 'file:///private/documents/typo-packages/test-1.0.0.tar.gz'
  files.set(uri, { source: 'invalid' })
  await expect(packageArchive(spec)).rejects.toThrow('invalid archive')
  expect(files.has(uri)).toBe(false)
  await expect(packageArchive({ ...spec, namespace: 'local' })).rejects.toThrow('Place @local')
  expect(downloadAsync).not.toHaveBeenCalled()
})

test('source sharing writes the complete unsaved buffer to a private cache copy', async () => {
  const uri = addFile('notes/My Note.typ', '#title[Old]\nSaved')
  const note: Note = {
    uri,
    path: 'notes/My Note.typ',
    title: 'Old',
    source: '#title[Old]\nSaved',
    modifiedAt: 123000,
  }
  const buffer = '#title[New]\nUnsaved {{body}} buffer'
  const shared = await prepareSource(note, buffer)
  expect(shared).toMatch(
    /^file:\/\/\/private\/cache\/typo-sources\/src-[a-z0-9]+-[a-z0-9]+\/My%20Note\.typ$/u
  )
  expect(files.get(shared)?.source).toBe(buffer)
  expect(files.get(uri)?.source).toBe('#title[Old]\nSaved')
  expect(writeAsStringAsync.mock.calls.every(([target]) => target !== uri)).toBe(true)
  const second = await prepareSource(note, 'next buffer')
  expect(second).not.toBe(shared)
  expect(files.has(shared)).toBe(true)
})

test('source sharing URI-escapes filenames without changing the basename or buffer', async () => {
  const name = 'Über #100%.typ'
  const shared = await prepareSource(shareNote(`notes/${name}`), 'Complete 📝 buffer\n')
  expect(decodeURIComponent(shared.slice(shared.lastIndexOf('/') + 1))).toBe(name)
  expect(shared).not.toContain('#')
  expect(files.get(shared)?.source).toBe('Complete 📝 buffer\n')
})

test('source cache keeps at most 24 sessions and removes copies older than one day', async () => {
  const base = 'file:///private/cache/typo-sources/'
  const old = `${base}src-${(Date.now() - 25 * 60 * 60 * 1000).toString(36)}-1`
  directories.set(old, [`${old}/old.typ`])
  files.set(`${old}/old.typ`, { source: 'old source' })
  for (let index = 0; index < 30; index++) {
    await prepareSource(shareNote('note.typ'), `source ${index}`)
  }
  expect(files.has(`${old}/old.typ`)).toBe(false)
  const sessions = (await readCachedDirectory(base)).filter((name) => name.startsWith('src-'))
  expect(sessions.length).toBeLessThanOrEqual(24)
  expect(sessions.length).toBeGreaterThan(20)
})

test('a failed source cache write removes its session and never touches the vault', async () => {
  const uri = addFile('note.typ', '#title[Note]\n')
  writeFailure = (target) => target.includes('/typo-sources/')
  writeFailureError = new Error('Cache full')
  await expect(prepareSource(shareNote('note.typ'), 'buffer')).rejects.toThrow('Cache full')
  expect(files.get(uri)?.source).toBe('#title[Note]\n')
  const sessions = (await readCachedDirectory('file:///private/cache/typo-sources/')).filter(
    (name) => name.startsWith('src-')
  )
  expect(sessions).toEqual([])
})

test('source sharing rejects unsafe or non-Typst basenames before writing', async () => {
  for (const path of ['folder/note.txt', 'folder/', 'a\\b.typ', 'a\u0000b.typ']) {
    await expect(prepareSource(shareNote(path), 'buffer')).rejects.toThrow()
  }
  expect([...files.keys()].filter((uri) => uri.startsWith('file:///private/cache/'))).toHaveLength(
    0
  )
})

test('the vault template is the only template, and a missing file uses the default', async () => {
  expect(await readTemplate(vault)).toBe(DEFAULT_TEMPLATE)
  const rootTemplate = addFile('template.typ', '#import "style/lib.typ": *\n{{title}}\n{{body}}')
  const templates = addDirectory('templates')
  addFile('templates/essay.typ', 'Essay {{title}}\n\n{{body}}', templates)
  expect(await readTemplate(vault)).toBe(files.get(rootTemplate)?.source ?? '')
})

test('saving the template creates template.typ and then updates it', async () => {
  await saveTemplate(vault, '{{title}}\n\n{{body}}\n', DEFAULT_TEMPLATE)
  const uri = uriFor('template.typ')
  expect(createFileAsync).toHaveBeenCalledWith(root, 'template.typ', 'application/octet-stream')
  expect(files.get(uri)?.source).toBe('{{title}}\n\n{{body}}\n')
  await saveTemplate(vault, 'Updated {{title}}', '{{title}}\n\n{{body}}\n')
  expect(files.get(uri)?.source).toBe('Updated {{title}}')
  expect(await readTemplate(vault)).toBe('Updated {{title}}')
})

test('saving the template validates placeholders and detects outside changes', async () => {
  await expect(saveTemplate(vault, 'No fields')).rejects.toThrow('must include {{title}}')
  expect(createFileAsync).not.toHaveBeenCalled()
  const uri = addFile('template.typ', 'Old {{title}}')
  await expect(saveTemplate(vault, 'New {{title}}', 'Different {{title}}')).rejects.toThrow(
    'changed outside this editor'
  )
  expect(files.get(uri)?.source).toBe('Old {{title}}')
})

test('reading the template reports unreadable files', async () => {
  const template = addFile('template.typ', '{{title}}')
  unreadable.add(template)
  await expect(readTemplate(vault)).rejects.toThrow('Cannot read the note template')
})

test('the note index includes the root template like any other Typst file', async () => {
  addFile('template.typ', '{{title}}\n{{body}}')
  const templates = addDirectory('templates')
  addFile('templates/essay.typ', 'Essay {{title}}', templates)
  addFile('note.typ', '#title[Note]\n')
  const notes = await scanVault(vault)
  expect(notes.map((note) => note.path)).toEqual([
    'note.typ',
    'template.typ',
    'templates/essay.typ',
  ])
  expect(notes.find((note) => note.path === 'template.typ')?.title).toBe('Template')
  const inputs = await loadCompileFiles(vault)
  expect(inputs.map((file) => file.path)).toEqual([
    'note.typ',
    'template.typ',
    'templates/essay.typ',
  ])
})

test('new notes can use a portable template source and fall back to the default template', async () => {
  const portable = await createNote(vault, 'Portable', 'Body', '', '{{title}}\n\n{{body}}\n')
  expect(portable.source).toBe('Portable\n\nBody\n')
  expect(files.get(portable.uri)?.source).toBe(portable.source)
  const fallback = await createNote(vault, 'Fallback', 'Body')
  expect(fallback.source).toContain('#set page(margin: 2.5cm)')
  expect(fallback.source).not.toContain('style/lib.typ')
  expect(fallback.source).toContain('#title[Fallback]')
  await expect(createNote(vault, 'Broken', 'Body', '', 'No title field')).rejects.toThrow(
    'must include {{title}}'
  )
  expect(createFileAsync).toHaveBeenCalledTimes(2)
})

test('refresh reads same-size external rewrites even when timestamps do not change', async () => {
  const before = '#title[📝 Café]\nThe value is one.\n'
  const after = before.replace('one', 'two')
  const uri = addFile('note.typ', before)
  expect((await scanVault(vault))[0].source).toBe(before)
  expect((await loadCompileFiles(vault))[0].base64).toBe(Buffer.from(before).toString('base64'))
  files.set(uri, { ...files.get(uri), source: after })
  expect((await scanVault(vault))[0].source).toBe(after)
  expect((await loadCompileFiles(vault))[0].base64).toBe(Buffer.from(after).toString('base64'))
  expect(files.get(uri)?.modificationTime).toBe(123)
  expect(readText).toHaveBeenCalledTimes(2)
  expect(readBase64).toHaveBeenCalledTimes(2)
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('async compiler reads preserve binary bytes and Unicode text', async () => {
  const text = '\uFEFF#title[📝 Café]\r\nÜber das Lernen.\r\n'
  const uri = addFile('note.typ', text)
  const image = addFile('image.png', '')
  files.set(image, { source: '', bytes: new Uint8Array([0, 255, 128, 254, 0, 1]) })
  const inputs = await loadCompileFiles(vault)
  expect(inputs).toEqual([
    {
      path: 'image.png',
      base64: Buffer.from(fileBytes(files.get(image) as File)).toString('base64'),
    },
    { path: 'note.typ', base64: Buffer.from(text).toString('base64') },
  ])
  expect(readBase64.mock.calls.map(([path]) => path).sort()).toEqual([image, uri].sort())
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('native source reads preserve text, directory fallback and read failures', async () => {
  bulkMetadata = true
  const folder = addDirectory('folder.typ')
  addFile('folder.typ/nested.typ', '= Café\r\n📝', folder)
  expect((await scanVault(vault))[0].source).toBe('= Café\r\n📝')
  expect(readText).not.toHaveBeenCalled()
  const uri = addFile('unreadable.typ')
  unreadable.add(uri)
  expect((await scanVaultLibrary(vault)).skipped).toEqual(['unreadable.typ'])
  expect(readCount).toBe(0)
})

test('bulk compiler metadata preserves traversal and exact inputs without per-file getters', async () => {
  const folder = addDirectory('folder.typ')
  addFile('folder.typ/nested.typ', '= Nested', folder)
  addFile('note.typ', '= Café 📝')
  const binary = addFile('image.png')
  files.set(binary, { source: '', bytes: new Uint8Array([0, 255, 128, 0]) })
  const expected = await loadCompileFiles(vault)
  readVaultBase64.mockClear()
  listVaultEntries.mockClear()
  readDirectoryAsync.mockClear()
  sizeMetadataReads = 0
  bulkMetadata = true
  expect(await loadCompileFiles(vault)).toEqual(expected)
  expect(listVaultEntries.mock.calls.map(([uri]) => uri)).toEqual([root, folder])
  expect(readDirectoryAsync).not.toHaveBeenCalled()
  expect(sizeMetadataReads).toBe(0)
  expect(readVaultBase64.mock.calls).toHaveLength(3)
})

test('unknown bulk sizes use the existing size getter before content reads', async () => {
  bulkMetadata = true
  bulkUnknownSizes = true
  const uri = addFile('large.png')
  files.set(uri, { source: '', size: 33 * 1024 * 1024 })
  await expect(loadCompileFiles(vault)).rejects.toThrow('per-file limit')
  expect(sizeMetadataReads).toBe(1)
  expect(readBase64).not.toHaveBeenCalled()
  expect(readVaultBase64).not.toHaveBeenCalled()
})

test('bulk metadata errors are visible and never fall back to an incomplete scan', async () => {
  bulkMetadata = true
  bulkMetadataError = new Error('Access revoked')
  await expect(loadCompileFiles(vault)).rejects.toThrow('Access revoked')
  expect(readDirectoryAsync).not.toHaveBeenCalled()
  expect(readBase64).not.toHaveBeenCalled()
  expect(readVaultBase64).not.toHaveBeenCalled()
})

test('bulk preflight checks every directory before reading any compiler content', async () => {
  bulkMetadata = true
  addFile('small.typ')
  const folder = addDirectory('nested')
  const uri = addFile('nested/large.png', '', folder)
  files.set(uri, { source: '', size: 33 * 1024 * 1024 })
  await expect(loadCompileFiles(vault)).rejects.toThrow('per-file limit')
  expect(readBase64).not.toHaveBeenCalled()
  files.set(uri, { source: '', size: 25 * 1024 * 1024 })
  for (let i = 0; i < 4; i++) {
    const extra = addFile(`extra_${i}.png`)
    files.set(extra, { source: '', size: 25 * 1024 * 1024 })
  }
  await expect(loadCompileFiles(vault)).rejects.toThrow('total limit')
  expect(readBase64).not.toHaveBeenCalled()
  expect(readVaultBase64).not.toHaveBeenCalled()
})

test('native read limits remain visible if a file grows after metadata preflight', async () => {
  bulkMetadata = true
  addFile('growing.png')
  readVaultBase64.mockImplementationOnce((_uri, maxBytes) => {
    expect(maxBytes).toBe(32 * 1024 * 1024)
    return Promise.reject(
      Object.assign(new Error('File grew'), { code: 'ERR_TYPO_VAULT_FILE_LIMIT' })
    )
  })
  await expect(loadCompileFiles(vault)).rejects.toThrow(
    '"growing.png" exceeds the 32.0 MiB per-file limit'
  )
  expect(readBase64).not.toHaveBeenCalled()
})

test('bulk compiler refresh still reads same-size external rewrites', async () => {
  bulkMetadata = true
  const uri = addFile('note.typ', '= Old')
  const before = await loadCompileFiles(vault)
  files.set(uri, { source: '= New', modificationTime: 123 })
  expect(await loadCompileFiles(vault)).not.toEqual(before)
})

test('compiler file caches skip unchanged reads and keep one file array', async () => {
  bulkMetadata = true
  addFile('note.typ', '= One')
  addFile('image.png', '')
  const cache: CompileFileCache = { entries: new Map() }
  const first = await loadCompileFiles(vault, cache)
  readVaultBase64.mockClear()
  listVaultEntries.mockClear()
  expect(await loadCompileFiles(vault, cache)).toBe(first)
  expect(listVaultEntries.mock.calls.map(([uri]) => uri)).toEqual([root])
  expect(readVaultBase64).not.toHaveBeenCalled()
})

test('compiler file caches re-read changed stamps and expire after a minute', async () => {
  bulkMetadata = true
  const uri = addFile('note.typ', '= Old')
  const cache: CompileFileCache = { entries: new Map() }
  await loadCompileFiles(vault, cache)
  files.set(uri, { source: '= New', modificationTime: 124 })
  readVaultBase64.mockClear()
  expect((await loadCompileFiles(vault, cache))[0].base64).toBe(
    Buffer.from('= New').toString('base64')
  )
  expect(readVaultBase64).toHaveBeenCalledTimes(1)
  readVaultBase64.mockClear()
  for (const entry of cache.entries.values()) entry.readAt = 0
  expect((await loadCompileFiles(vault, cache))[0].base64).toBe(
    Buffer.from('= New').toString('base64')
  )
  expect(readVaultBase64).toHaveBeenCalledTimes(1)
})

test('compiler file caches are unused without a listing stamp and forget deleted files', async () => {
  addFile('note.typ', '= One')
  const unstamped: CompileFileCache = { entries: new Map() }
  await loadCompileFiles(vault, unstamped)
  readBase64.mockClear()
  await loadCompileFiles(vault, unstamped)
  expect(readBase64).toHaveBeenCalledTimes(1)

  bulkMetadata = true
  const uri = addFile('gone.typ', '= Gone')
  const cache: CompileFileCache = { entries: new Map() }
  await loadCompileFiles(vault, cache)
  files.delete(uri)
  const children = directories.get(root) ?? []
  children.splice(children.indexOf(uri), 1)
  expect((await loadCompileFiles(vault, cache)).map((file) => file.path)).toEqual(['note.typ'])
  expect([...cache.entries.keys()]).toEqual(['note.typ'])
})

test.each([false, true])(
  'compiler reads allow at most two bodies in flight, native=%s',
  async (native) => {
    bulkMetadata = native
    for (let index = 0; index < 40; index++) addFile(`note_${index}.typ`)
    expect(await loadCompileFiles(vault)).toHaveLength(40)
    expect(maximumReads).toBe(2)
    if (native) {
      expect(readVaultBase64).toHaveBeenCalledTimes(40)
      expect(readBase64).not.toHaveBeenCalled()
    } else expect(readBase64).toHaveBeenCalledTimes(40)
    expect(readAsStringAsync).not.toHaveBeenCalled()
  }
)

test('compiler inputs include supported vault files and skip output and unsupported media', async () => {
  const style = addDirectory('style')
  const styleTyp = addFile('style/lib.typ', '#let template = it => it', style)
  addFile('style/theme.yml', 'theme: parchment', style)
  const assets = addDirectory('assets')
  const logo = addFile('assets/logo.svg', '<svg></svg>', assets)
  addFile('assets/video.mp4', 'video', assets)
  addFile('assets/sound.mp3', 'audio', assets)
  addFile('assets/archive.zip', 'zip', assets)
  addFile('assets/old.pdf', '%PDF-1.7', assets)
  addFile('assets/app.apk', 'apk', assets)
  const fonts = addDirectory('fonts')
  addFile('fonts/body.ttf', 'font bytes', fonts)
  const out = addDirectory('out')
  addFile('out/note.pdf', '%PDF-1.7', out)
  addDirectory('.git')
  const templates = addDirectory('templates')
  addFile('templates/essay.typ', '{{title}}', templates)
  const bibliography = addFile('refs.bib', '@book{one}')
  addFile('data.csv', 'a,b')
  addFile('plugin.wasm', 'wasm')
  addFile('unsupported.bin', 'binary')
  const notes = addDirectory('notes')
  const nested = addFile('notes/deep.typ', '#title[Deep]', notes)
  const image = addFile('notes/image.png', 'png bytes', notes)
  const inputs = await loadCompileFiles(vault)
  expect(detailedMetadataReads).toBe(0)
  expect(inputs.map((file) => file.path)).toEqual([
    'assets/logo.svg',
    'data.csv',
    'fonts/body.ttf',
    'notes/deep.typ',
    'notes/image.png',
    'plugin.wasm',
    'refs.bib',
    'style/lib.typ',
    'style/theme.yml',
    'templates/essay.typ',
  ])
  const byPath = new Map(inputs.map((file) => [file.path, file.base64]))
  for (const [path, uri] of [
    ['style/lib.typ', styleTyp],
    ['assets/logo.svg', logo],
    ['refs.bib', bibliography],
    ['notes/deep.typ', nested],
    ['notes/image.png', image],
  ]) {
    expect(byPath.get(path)).toBe(storedBytes(uri).toString('base64'))
  }
})

test('portable package files stay out of the note index and retain internal resource directories', async () => {
  addFile('note.typ')
  let parent = root
  let path = ''
  for (const name of ['packages', 'local', 'test', '1.0.0']) {
    path = path ? `${path}/${name}` : name
    parent = addDirectory(path, parent)
  }
  addFile(`${path}/lib.typ`, '#let value = 1', parent)
  const templates = addDirectory(`${path}/templates`, parent)
  addFile(`${path}/templates/part.typ`, '#let part = 2', templates)
  const output = addDirectory(`${path}/out`, parent)
  addFile(`${path}/out/plugin.wasm`, 'plugin bytes', output)
  expect((await scanVault(vault)).map((note) => note.path)).toEqual(['note.typ'])
  const inputs = (await loadCompileFiles(vault)).map((file) => file.path)
  expect(inputs).toContain(`${path}/templates/part.typ`)
  expect(inputs).toContain(`${path}/out/plugin.wasm`)
})

test('compiler input bounds reject oversized files and totals before reading them', async () => {
  const big = addFile('big.png', 'small source')
  const bigFile = files.get(big)
  if (bigFile) bigFile.size = 32 * 1024 * 1024 + 1
  await expect(loadCompileFiles(vault)).rejects.toThrow('per-file limit')
  expect(readBase64).not.toHaveBeenCalled()
  expect(readAsStringAsync).not.toHaveBeenCalled()

  files.clear()
  directories.set(root, [])
  for (const name of ['one.png', 'two.png', 'three.png', 'four.png']) {
    const uri = addFile(name, 'small source')
    const file = files.get(uri)
    if (file) file.size = 30 * 1024 * 1024
  }
  await expect(loadCompileFiles(vault)).rejects.toThrow('total limit')
  expect(readBase64).not.toHaveBeenCalled()
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('unreadable compiler inputs fail with the input path', async () => {
  const style = addDirectory('style')
  const uri = addFile('style/lib.typ', '#let template = it => it', style)
  unreadable.add(uri)
  await expect(loadCompileFiles(vault)).rejects.toThrow(
    'Cannot read compiler input "style/lib.typ"'
  )
})

test('compiler reads retry once when a sync client replaces a file', async () => {
  bulkMetadata = true
  addFile('note.typ')
  readVaultBase64.mockImplementationOnce(() => Promise.reject(new Error('File is being replaced')))
  expect((await loadCompileFiles(vault))[0].path).toBe('note.typ')
  expect(readVaultBase64).toHaveBeenCalledTimes(2)
})

test('compiler collection fails safely on repeated directory URIs', async () => {
  const notes = addDirectory('notes')
  addFile('notes/note.typ', '#title[Note]\n', notes)
  directories.get(notes)?.push(notes)
  await expect(loadCompileFiles(vault)).rejects.toThrow('repeated directory')
  expect(readBase64).not.toHaveBeenCalled()
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('compiled PDFs replace output files with exact bytes and no stale trailing data', async () => {
  const source = '#title[Note]\nBody'
  const uri = addFile('note.typ', source)
  const note: Note = { uri, path: 'note.typ', title: 'Note', source, modifiedAt: null }
  const longPdf = `%PDF-1.7\n${'x'.repeat(200)}`
  const first = await writeCompiledPdf(vault, note, pdfBytes(longPdf))
  expect(first).toBe(uriFor('out/note.pdf'))
  expect(nameOf(first)).toBe('note.pdf')
  expect(storedBytes(first).toString('utf8')).toBe(longPdf)
  expect(childNamed(root, 'out')).toBeDefined()
  expect(files.get(uriFor('out/hashes/note.sha256'))?.source).toBe(`${sha256(source)}\n`)
  const shortPdf = '%PDF-1.7\nshort'
  const second = await writeCompiledPdf(vault, note, pdfBytes(shortPdf))
  expect(second).toBe(first)
  expect(storedBytes(first).toString('utf8')).toBe(shortPdf)
  expect(files.get(uriFor('out/hashes/note.sha256'))?.source).toBe(`${sha256(source)}\n`)
  expect(handlesClosed).toBe(5)
})

test('a shared PDF writer avoids rescanning output folders for each note', async () => {
  const one = addFile('one.typ', 'One')
  const two = addFile('two.typ', 'Two')
  const writer = createPdfWriter(vault)
  await writer.write({ ...noteFor(one, 'One'), path: 'one.typ' }, pdfBytes())
  const firstReads = readDirectoryAsync.mock.calls.length
  await writer.write({ ...noteFor(two, 'Two'), path: 'two.typ' }, pdfBytes())
  expect(readDirectoryAsync.mock.calls.length).toBe(firstReads)
  expect(files.get(uriFor('out/two.pdf'))?.bytes).toBeDefined()
})

test('repairing a stale hash does not touch the PDF', async () => {
  const source = '#title[Note]\nBody'
  const uri = addFile('note.typ', source)
  const note: Note = { uri, path: 'note.typ', title: 'Note', source, modifiedAt: null }
  const writer = createPdfWriter(vault)
  await writer.write(note, pdfBytes())
  const pdf = files.get(uriFor('out/note.pdf'))
  files.set(uriFor('out/hashes/note.sha256'), { source: `${'0'.repeat(64)}\n` })
  await writer.hash(note)
  expect(files.get(uriFor('out/hashes/note.sha256'))?.source).toBe(`${sha256(source)}\n`)
  expect(files.get(uriFor('out/note.pdf'))).toBe(pdf)
})

test('hash sidecars combine the note hash with the shared stamp', async () => {
  const source = '#title[Note]\nBody'
  const note: Note = {
    uri: addFile('note.typ', source),
    path: 'note.typ',
    title: 'Note',
    source,
    modifiedAt: null,
  }
  const shared = sha256('style and bibliography')
  await createPdfWriter(vault).hash(note, shared)
  expect(files.get(uriFor('out/hashes/note.sha256'))?.source).toBe(
    `${sha256(`${shared}${sha256(source)}\n`)}\n${shared}\n`
  )
})

test('scan reads the shared stamp from a hash sidecar', async () => {
  const source = '= Note'
  addFile('note.typ', source)
  const out = addDirectory('out')
  addFile('out/note.pdf', '%PDF-1.7', out)
  const hashes = addDirectory('out/hashes', out)
  const shared = sha256('style and bibliography')
  addFile(
    'out/hashes/note.sha256',
    `${sha256(`${shared}${sha256(source)}\n`)}\n${shared}\n`,
    hashes
  )
  const notes = await scanVault(vault)
  expect(notes[0]?.sharedHash).toBe(shared)
  expect(notes[0] && hasCurrentPdf(notes[0])).toBe(true)
})

test('PDF output lookup reads metadata only for the target path', async () => {
  const source = '#title[Note]\nBody'
  const uri = addFile('note.typ', source)
  const note: Note = { uri, path: 'note.typ', title: 'Note', source, modifiedAt: null }
  const out = addDirectory('out')
  addFile('out/note.pdf', '%PDF-1.7\nold', out)
  for (let index = 0; index < 60; index++) {
    addFile(`other_${index}.typ`)
    addFile(`out/other_${index}.pdf`, '%PDF-1.7', out)
  }
  const destination = await writeCompiledPdf(vault, note, pdfBytes())
  expect(destination).toBe(uriFor('out/note.pdf'))
  expect(detailedMetadataReads).toBeLessThan(6)
})

test('nested notes create matching out directories', async () => {
  const notes = addDirectory('notes')
  const uri = addFile('notes/deep.typ', '#title[Deep]\n', notes)
  const note: Note = {
    uri,
    path: 'notes/deep.typ',
    title: 'Deep',
    source: '#title[Deep]\n',
    modifiedAt: null,
  }
  const destination = await writeCompiledPdf(vault, note, pdfBytes())
  const out = childNamed(root, 'out')
  expect(out).toBeDefined()
  const nested = out ? childNamed(out, 'notes') : undefined
  expect(nested).toBeDefined()
  expect(nested ? childNamed(nested, 'deep.pdf') : undefined).toBe(destination)
  expect(destination).toBe(uriFor('out/notes/deep.pdf'))
  expect(nameOf(destination)).toBe('deep.pdf')
  expect(files.get(uriFor('out/hashes/notes/deep.sha256'))?.source).toBe(`${sha256(note.source)}\n`)
})

test('PDF creation rejects a provider URI outside the requested parent', async () => {
  const source = '#title[Note]\n'
  const uri = addFile('note.typ', source)
  const out = addDirectory('out')
  const hashes = addDirectory('out/hashes', out)
  addFile('out/hashes/note.sha256', 'old hash', hashes)
  const note: Note = { uri, path: 'note.typ', title: 'Note', source, modifiedAt: null }
  createResult = uriFor('elsewhere/note.pdf')
  await expect(writeCompiledPdf(vault, note, pdfBytes())).rejects.toThrow('requested PDF filename')
  expect(handlesClosed).toBe(1)
  expect(files.get(uri)?.source).toBe(source)
})

test('bad PDF bytes are rejected before the out folder or PDF is created', async () => {
  const source = '#title[Note]\n'
  const uri = addFile('note.typ', source)
  const note: Note = { uri, path: 'note.typ', title: 'Note', source, modifiedAt: null }
  await expect(writeCompiledPdf(vault, note, pdfBytes('not a pdf'))).rejects.toThrow('%PDF-')
  expect(childNamed(root, 'out')).toBeUndefined()
  expect([...files.keys()].some((path) => path.endsWith('note.pdf'))).toBe(false)
})

test('external source changes stop the PDF write and preserve the old PDF', async () => {
  const source = '#title[Old]\n'
  const uri = addFile('note.typ', source)
  const out = addDirectory('out')
  const oldPdf = addFile('out/note.pdf', '%PDF-1.7\nold longer content', out)
  files.set(uri, { source: 'Syncthing changed this file' })
  const note: Note = { uri, path: 'note.typ', title: 'Old', source, modifiedAt: null }
  await expect(writeCompiledPdf(vault, note, pdfBytes())).rejects.toThrow(
    'changed outside this editor'
  )
  expect(files.get(oldPdf)?.source).toBe('%PDF-1.7\nold longer content')
})

test('compiled output paths cannot escape the vault', async () => {
  for (const path of [
    '../escape.typ',
    '/absolute.typ',
    'notes/../note.typ',
    'out/note.typ',
    'templates/note.typ',
    'note.txt',
    '.hidden.typ',
  ]) {
    const note: Note = {
      uri: uriFor(path),
      path,
      title: 'Note',
      source: '#title[Note]\n',
      modifiedAt: null,
    }
    await expect(writeCompiledPdf(vault, note, pdfBytes())).rejects.toThrow()
  }
  expect(childNamed(root, 'out')).toBeUndefined()
  expect(files.size).toBe(0)
})

test('PDF manifests and private bytes survive storage recreation and remain vault-specific', async () => {
  const cache = pdfStorage(root)
  const uri = await cache.cache('content-key', pdfBase64())
  const record = {
    sourceHash: 'source',
    sharedHash: 'shared',
    fontsHash: 'fonts',
    dependencies: { 'style/lib.typ': 'style', 'missing.typ': null },
    uri,
  }
  await cache.save('nested/note.typ', record)
  const reopened = pdfStorage(root)
  expect(await reopened.read('nested/note.typ')).toEqual(record)
  expect(await reopened.bytes(uri)).toEqual(pdfBytes())
  expect(await reopened.stamp(uri)).not.toBeNull()
  expect(await pdfStorage(`${root}-other`).read('nested/note.typ')).toBeNull()
  expect(await reopened.read('different.typ')).toBeNull()
})

test('missing or corrupt PDF cache records are cache misses and invalid PDFs are rejected', async () => {
  const cache = pdfStorage(root)
  expect(await cache.read('note.typ')).toBeNull()
  await expect(cache.cache('bad', 'not a PDF')).rejects.toThrow('not return a PDF')
  const uri = await cache.cache('good', pdfBase64())
  await cache.save('note.typ', {
    sourceHash: 'source',
    sharedHash: 'shared',
    fontsHash: 'fonts',
    dependencies: {},
    uri,
  })
  files.delete(uri)
  expect(await cache.read('note.typ')).toBeNull()
  expect(await cache.stamp(uri)).toBeNull()
  const manifest = [...files.keys()].find((path) => path.endsWith('.json')) ?? ''
  files.set(manifest, { source: '{broken' })
  expect(await cache.read('note.typ')).toBeNull()
})

test('a cached record is statted once for the validation that follows it', async () => {
  const cache = pdfStorage(root)
  const uri = await cache.cache('stamp-key', pdfBase64())
  await cache.save('note.typ', {
    sourceHash: 's',
    sharedHash: 'shared',
    fontsHash: 'f',
    dependencies: {},
    uri,
  })
  sizeMetadataReads = 0
  expect(await cache.read('note.typ')).not.toBeNull()
  expect(await cache.stamp(uri)).not.toBeNull()
  expect(sizeMetadataReads).toBe(1)
  expect(await cache.stamp(uri)).not.toBeNull()
  expect(sizeMetadataReads).toBe(2)
})

test('an observed stamp expires so a deleted cache file is not validated', async () => {
  const cache = pdfStorage(root)
  const uri = await cache.cache('stamp-age', pdfBase64())
  await cache.save('note.typ', {
    sourceHash: 's',
    sharedHash: 'shared',
    fontsHash: 'f',
    dependencies: {},
    uri,
  })
  sizeMetadataReads = 0
  expect(await cache.read('note.typ')).not.toBeNull()
  try {
    setSystemTime(Date.now() + 10_000)
    files.delete(uri)
    expect(await cache.stamp(uri)).toBeNull()
    expect(sizeMetadataReads).toBe(2)
  } finally {
    setSystemTime()
  }
})

test('PDF cache prunes orphan drafts before writes without delaying cache reads', async () => {
  const cache = pdfStorage(root)
  const retained = await cache.cache('saved', pdfBase64())
  await cache.save('note.typ', {
    sourceHash: 'source',
    sharedHash: 'shared',
    fontsHash: 'fonts',
    dependencies: {},
    uri: retained,
  })
  const draft = await cache.cache('draft', pdfBase64())
  const source = addFile('note.typ')
  const output = addFile('note.pdf', '%PDF-1.7')
  const reopened = pdfStorage(root)
  await reopened.read('note.typ')
  expect(files.has(draft)).toBe(true)
  await reopened.cache('next-draft', pdfBase64())
  expect(files.has(retained)).toBe(true)
  expect(files.has(draft)).toBe(false)
  expect(files.has(source)).toBe(true)
  expect(files.has(output)).toBe(true)
})
