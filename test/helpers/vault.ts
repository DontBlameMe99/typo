import { expect, mock } from 'bun:test'
import { deferred } from '../../src/model/deferred'
import type { Note } from '../../src/model/types'

export type File = {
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

export const state = {
  granted: true,
  permissionError: undefined as Error | undefined,
  readCount: 0,
  maximumReads: 0,
  detailedMetadataReads: 0,
  bulkMetadata: false,
  bulkUnknownSizes: false,
  bulkMetadataError: undefined as Error | undefined,
  createResult: undefined as string | undefined,
  copyError: undefined as Error | undefined,
  deleteError: undefined as Error | undefined,
  deleteErrorFor: undefined as ((uri: string) => boolean) | undefined,
  deleteAfterRemoveFor: undefined as ((uri: string) => boolean) | undefined,
  infoErrorFor: undefined as ((uri: string) => boolean) | undefined,
  pickerUri: root,
  handlesClosed: 0,
  handleWriteError: undefined as Error | undefined,
  writeFailure: undefined as ((uri: string) => boolean) | undefined,
  writeFailureError: undefined as Error | undefined,
  downloadStatus: 200,
}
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
  if (state.infoErrorFor?.(uri)) throw new Error('Info permission denied')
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
  state.readCount++
  state.maximumReads = Math.max(state.maximumReads, state.readCount)
  try {
    await Promise.resolve()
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
    state.readCount--
  }
}
const readAsStringAsync = mock(readFile)
const readText = mock((uri: string) => readFile(uri))
const readBase64 = mock((uri: string) => readFile(uri, { encoding: 'base64' }))
const writeAsStringAsync = mock(
  async (uri: string, source: string, options?: { encoding?: string }) => {
    if (state.writeFailure?.(uri)) throw state.writeFailureError ?? new Error('Write failed')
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
  if (state.deleteError && (!state.deleteErrorFor || state.deleteErrorFor(uri)))
    throw state.deleteError
  if (gates.deleteUri === uri) {
    gates.deleteUri = null
    gates.deleteEntered.resolve()
    await gates.deleteRelease.promise
  }
  removeEntry(uri)
  if (state.deleteAfterRemoveFor?.(uri))
    throw new Error('Provider reported a failure after removing it')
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
  if (state.createResult) return state.createResult
  if (parent === root) return addFile(name, '')
  const uri = childUri(parent, name)
  if (files.has(uri) || directories.has(uri)) throw new Error('Already exists')
  files.set(uri, { source: '' })
  directories.get(parent)?.push(uri)
  return uri
})
const copyAsync = mock(async ({ from, to }: { from: string; to: string }) => {
  if (state.copyError) {
    files.set(to, { source: 'partial copy' })
    throw state.copyError
  }
  const file = files.get(from)
  if (!file) throw new Error('PDF missing')
  files.set(to, { ...file })
})
const downloadAsync = mock(async (_url: string, uri: string) => {
  files.set(uri, { source: '', bytes: downloadedBytes })
  return { status: state.downloadStatus, uri }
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

export const gates = {
  listingUri: null as string | null,
  listingEntered: deferred<void>(),
  listingRelease: deferred<void>(),
  deleteUri: null as string | null,
  deleteEntered: deferred<void>(),
  deleteRelease: deferred<void>(),
}
const listVaultEntries = mock(async (uri: string) => {
  if (!state.bulkMetadata) return null
  if (state.bulkMetadataError) throw state.bulkMetadataError
  if (unreadable.has(uri)) throw new Error('Directory access denied')
  const children = directories.get(uri)
  if (!children) throw new Error('No such directory')
  const snapshot = [...children]
  if (gates.listingUri === uri) {
    gates.listingUri = null
    gates.listingEntered.resolve()
    await gates.listingRelease.promise
  }
  return snapshot.map((child) => {
    const file = files.get(child)
    return {
      uri: child,
      isDirectory: directories.has(child),
      size: state.bulkUnknownSizes || !file ? undefined : (file.size ?? fileBytes(file).length),
      modificationTime:
        file?.modificationTime === undefined ? undefined : file.modificationTime * 1000,
    }
  })
})
const readVaultText = mock((uri: string) => (state.bulkMetadata ? readFile(uri) : null))
const readVaultBase64 = mock((uri: string, _maxBytes: number) =>
  state.bulkMetadata ? readFile(uri, { encoding: 'base64' }) : null
)
mock.module('../../src/vault/vault-native', () => ({
  listVaultEntries,
  readVaultText,
  readVaultBase64,
}))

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
      if (state.writeFailure?.(this.uri)) throw state.writeFailureError ?? new Error('Write failed')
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
          if (state.handleWriteError) throw state.handleWriteError
          files.set(this.uri, { source: new TextDecoder().decode(bytes), bytes })
        },
        close: () => {
          state.handlesClosed++
        },
      }
    }
    get modificationTime() {
      const time = files.get(this.uri)?.modificationTime
      return time === undefined ? null : time * 1000
    }
    get size() {
      const file = files.get(this.uri)
      return file ? (file.size ?? fileBytes(file).length) : null
    }
    info() {
      state.detailedMetadataReads++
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
      if (state.permissionError) throw state.permissionError
      return state.granted ? { granted: true, directoryUri: state.pickerUri } : { granted: false }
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
} = await import('../../src/vault/vault')
const { preparePdf, releasePdf, loadCompileFiles, writeCompiledPdf, createPdfWriter } =
  await import('../../src/vault/vault-pdf')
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
} = await import('../../src/vault/vault-trash')
const { packageArchive } = await import('../../src/compiler/packages')
const { pdfStorage } = await import('../../src/compiler/pdf-storage')
const { invalidateVaultIndex, loadVaultIndexSync, storeVaultIndex } = await import(
  '../../src/vault/library-cache'
)
const { loadStarsSync, storeStars } = await import('../../src/vault/stars')

const { appendToNoteAtPath, newFolderName } = await import('../../src/vault/vault')
const { boundedMap, documentName, listingStamp, retryOnce } = await import(
  '../../src/vault/vault-io'
)
const { readQuickAppendTarget, storeQuickAppendTarget } = await import(
  '../../src/vault/quick-append-config'
)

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

export async function resetFixture() {
  state.detailedMetadataReads = 0
  state.bulkMetadata = false
  state.bulkUnknownSizes = false
  state.bulkMetadataError = undefined
  gates.listingUri = null
  gates.listingEntered = deferred<void>()
  gates.listingRelease = deferred<void>()
  gates.deleteUri = null
  gates.deleteEntered = deferred<void>()
  gates.deleteRelease = deferred<void>()
  files.clear()
  directories.clear()
  directories.set(root, [])
  unreadable.clear()
  state.granted = true
  state.permissionError = undefined
  state.readCount = 0
  state.maximumReads = 0
  state.createResult = undefined
  state.copyError = undefined
  state.deleteError = undefined
  state.deleteErrorFor = undefined
  state.deleteAfterRemoveFor = undefined
  state.infoErrorFor = undefined
  state.pickerUri = root
  state.handlesClosed = 0
  state.handleWriteError = undefined
  state.writeFailure = undefined
  state.writeFailureError = undefined
  state.downloadStatus = 200
  await emptyTrash(vault)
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
}

export {
  addDirectory,
  addFile,
  appendToNoteAtPath,
  boundedMap,
  cachedTrashedItems,
  childNamed,
  copiedText,
  createFileAsync,
  createFolder,
  createNote,
  createPdfWriter,
  deleteAsync,
  directories,
  documentName,
  downloadAsync,
  downloadedBytes,
  emptyTrash,
  fileBytes,
  files,
  getInfoAsync,
  importTypDocument,
  invalidateVaultIndex,
  listingStamp,
  listNoteDirectories,
  listTrashedItems,
  listVaultEntries,
  loadCompileFiles,
  loadStarsSync,
  loadVaultIndexSync,
  moveAsync,
  moveFolderToFolder,
  moveNoteToFolder,
  nameOf,
  newFolderName,
  noteFor,
  packageArchive,
  pdfBase64,
  pdfBytes,
  pdfStorage,
  pickVault,
  preparePdf,
  prepareSource,
  readAsStringAsync,
  readBase64,
  readDirectoryAsync,
  readNote,
  readQuickAppendTarget,
  readSavedVaultSync,
  readTemplate,
  readText,
  readVaultBase64,
  readVaultText,
  releasePdf,
  restoreFolder,
  restoreNote,
  retryOnce,
  root,
  saveNote,
  saveTemplate,
  scanVault,
  scanVaultLibrary,
  sharedTypName,
  sharedTypSource,
  shareNote,
  storedBytes,
  storeQuickAppendTarget,
  storeStars,
  storeVaultIndex,
  syncReads,
  trashedOriginalPath,
  trashFolder,
  trashNote,
  unreadable,
  uriFor,
  vault,
  vaultReachable,
  writeAsStringAsync,
  writeCompiledPdf,
}
