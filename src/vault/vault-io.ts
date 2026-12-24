import { Directory, File, FileMode } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import type { Vault } from '../model/types'
import { errorMessage } from '../text/text'
import { listVaultEntries } from './vault-native'

export const SAF = FileSystem.StorageAccessFramework
export const IO_CONCURRENCY = 24
const READ_RETRY_DELAY = 150
const OUTPUT_LISTING_MAX_AGE = 15_000
const OUTPUT_LISTING_CACHE_LIMIT = 64
const excludedDirectories = new Set(['style', 'assets', 'packages', 'out', '.direnv', '.git'])
export const compileExcludedDirectories = new Set(['out', '.direnv', '.git'])
export const noteExcludedDirectories = new Set([...excludedDirectories, 'fonts'])
let writeSequence = 0

type EntryInfo = { exists: boolean; isDirectory: boolean; modificationTime?: number; size?: number }

export type ListedEntry = { uri: string; name: string; info: EntryInfo }

export type OutputListings = Map<
  string,
  { readAt: number; entries: { uri: string; name: string }[] }
>

export function message(error: unknown): string {
  return errorMessage(error)
}

export async function discard(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})
}

export function relativeSegments(value: string, error: string, allowEmpty = false): string[] {
  if (allowEmpty && value === '') return []
  if (
    !value ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.includes('\\') ||
    /[\p{Cc}]/u.test(value)
  ) {
    throw new Error(error)
  }
  const segments = value.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error(error)
  }
  return segments
}

export async function retryOnce<T>(
  read: () => T | Promise<T>,
  shouldRetry: (error: unknown) => boolean = () => true
): Promise<T> {
  try {
    return await read()
  } catch (error) {
    let retry = false
    try {
      retry = shouldRetry(error)
    } catch {
      // A throwing checker gates nothing: keep the original read error.
    }
    if (!retry) throw error
    await new Promise((resolve) => setTimeout(resolve, READ_RETRY_DELAY))
    return await read()
  }
}

export function documentId(uri: string): string {
  return decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1))
}
export function documentName(uri: string): string {
  let decoded: string
  try {
    decoded = documentId(uri)
  } catch {
    throw new Error('The document provider returned an unsupported document name.')
  }
  const name = decoded.includes('/')
    ? decoded.slice(decoded.lastIndexOf('/') + 1)
    : decoded.replace(/^[^:]*:/u, '')
  if (!name || name === '.' || name === '..' || /[/\\\p{Cc}]/u.test(name)) {
    throw new Error('The document provider returned an unsupported document name.')
  }
  return name
}

export function modifiedAt(info: { modificationTime?: number }): number | null {
  return typeof info.modificationTime === 'number' && Number.isFinite(info.modificationTime)
    ? info.modificationTime
    : null
}

export function listingStamp(info: EntryInfo): string | undefined {
  const modified = modifiedAt(info)
  return modified !== null && typeof info.size === 'number' && Number.isFinite(info.size)
    ? `${modified}:${info.size}`
    : undefined
}

export async function entryInfo(uri: string): Promise<EntryInfo> {
  if (new Directory(uri).exists) return { exists: true, isDirectory: true }
  const info = new File(uri).info()
  return { ...info, isDirectory: false }
}

export async function boundedMap<T, R>(
  items: T[],
  work: (item: T) => Promise<R>,
  concurrency = IO_CONCURRENCY
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let failed = false
  let failure: unknown
  let lastYield = performance.now()
  let yielding: Promise<void> | undefined
  await Promise.all(
    Array.from(
      { length: Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length)) },
      async () => {
        while (!failed && next < items.length) {
          try {
            while (yielding || performance.now() - lastYield >= 8) {
              yielding ??= new Promise<void>((resolve) =>
                setTimeout(() => {
                  lastYield = performance.now()
                  yielding = undefined
                  resolve()
                }, 0)
              )
              await yielding
            }
            if (failed || next === items.length) return
            const index = next++
            results[index] = await work(items[index])
          } catch (error) {
            failed = true
            failure ??= error
          }
        }
      }
    )
  )
  if (failed) throw failure
  return results
}

export function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1)
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot).toLowerCase()
}

export async function listedEntries(
  uri: string,
  context: string,
  skipHidden = false,
  metadata: 'full' | 'compile' | 'directories' = 'full',
  include: (name: string) => boolean = () => true
): Promise<ListedEntry[]> {
  let uris: string[]
  let bulk: Awaited<ReturnType<typeof listVaultEntries>> = null
  try {
    if (metadata === 'compile') bulk = await listVaultEntries(uri)
    uris = bulk ? bulk.map((entry) => entry.uri) : await SAF.readDirectoryAsync(uri)
  } catch (error) {
    throw new Error(`Cannot read the folder "${context}": ${message(error)}`)
  }
  const byUri = new Map(bulk?.map((entry) => [entry.uri, entry]))
  const included = uris
    .map((child) => ({ child, name: documentName(child) }))
    .filter(({ name }) => !(skipHidden && name.startsWith('.')) && include(name))
  const entries = await boundedMap(included, async ({ child, name }) => {
    let info: EntryInfo
    const entry = byUri.get(child)
    if (entry) {
      const size = entry.isDirectory ? undefined : (entry.size ?? new File(child).size)
      info = {
        exists: size !== null,
        isDirectory: entry.isDirectory,
        modificationTime: entry.modificationTime,
        size: size ?? undefined,
      }
    } else if (metadata !== 'full') {
      if (new Directory(child).exists) info = { exists: true, isDirectory: true }
      else {
        if (metadata === 'directories') return null
        const size = new File(child).size
        info = { exists: size !== null, isDirectory: false, size: size ?? undefined }
      }
    } else info = await entryInfo(child)
    if (!info.exists) {
      throw new Error(`Cannot read "${name}" in "${context}". It disappeared or access was denied.`)
    }
    return { uri: child, name, info }
  })
  return entries.filter((entry): entry is ListedEntry => entry !== null)
}

export async function entriesNamed(
  uri: string,
  label: string,
  name: string
): Promise<ListedEntry[]> {
  return listedEntries(
    uri,
    label,
    true,
    'full',
    (entry) => entry.toLowerCase() === name.toLowerCase()
  )
}

function isChildUri(parent: string, child: string, name: string): boolean {
  // SAF encodes the full child path in a document ID instead of
  // extending the parent URI.
  const tree = parent.split('/document/')[0]
  const parentId = documentId(parent)
  const childId = documentId(child)
  return child.startsWith(`${tree}/document/`) && childId === `${parentId}/${name}`
}

export function checkCreated(
  parent: string,
  created: string,
  requested: string,
  existing: readonly { uri: string }[],
  caseInsensitive = false
): { ok: boolean; actual: string } {
  const actual = documentName(created)
  const matches = caseInsensitive
    ? actual.toLowerCase() === requested.toLowerCase()
    : actual === requested
  return {
    ok:
      matches &&
      isChildUri(parent, created, actual) &&
      !existing.some((entry) => entry.uri === created),
    actual,
  }
}

export async function createVaultFile(
  parent: string,
  name: string,
  existing: readonly { uri: string }[],
  notCreated: string,
  caseInsensitive = false
): Promise<string> {
  const created = await SAF.createFileAsync(parent, name, 'application/octet-stream')
  if (!checkCreated(parent, created, name, existing, caseInsensitive).ok)
    throw new Error(notCreated)
  return created
}

export async function outputEntries(
  parent: string,
  name: string,
  context: string,
  cache?: OutputListings
): Promise<ListedEntry[]> {
  if (!cache) return entriesNamed(parent, context, name)
  let listing = cache.get(parent)
  if (!listing || Date.now() - listing.readAt > OUTPUT_LISTING_MAX_AGE) {
    const uris = await SAF.readDirectoryAsync(parent)
    listing = { readAt: Date.now(), entries: uris.map((uri) => ({ uri, name: documentName(uri) })) }
    if (cache.size >= OUTPUT_LISTING_CACHE_LIMIT) cache.clear()
    cache.set(parent, listing)
  }
  return Promise.all(
    listing.entries
      .filter((entry) => entry.name.toLowerCase() === name.toLowerCase())
      .map(async (entry) => ({ ...entry, info: await entryInfo(entry.uri) }))
  )
}

function rememberOutput(cache: OutputListings | undefined, parent: string, uri: string) {
  cache?.get(parent)?.entries.push({ uri, name: documentName(uri) })
}

type EnsureKind = { directory: true } | { directory: false; mimeType: string; kind: string }

async function ensureEntry(
  parent: string,
  name: string,
  context: string,
  cache: OutputListings | undefined,
  kind: EnsureKind
): Promise<string> {
  const entries = await outputEntries(parent, name, context, cache)
  if (entries.length > 1) {
    throw new Error(
      `Cannot write "${context}": more than one "${name}" ${kind.directory ? 'entry' : 'file'} exists.`
    )
  }
  const existing = entries[0]
  if (existing) {
    if (kind.directory && !existing.info.isDirectory) {
      throw new Error(`Cannot write "${context}": "${existing.name}" is a file, not a directory.`)
    }
    if (!kind.directory && existing.info.isDirectory) {
      throw new Error(`Cannot write "${context}": "${existing.name}" is a directory, not a file.`)
    }
    return existing.uri
  }
  const created = kind.directory
    ? await SAF.makeDirectoryAsync(parent, name)
    : await SAF.createFileAsync(parent, name, kind.mimeType)
  const { ok, actual } = checkCreated(parent, created, name, entries, true)
  if (!ok) {
    throw new Error(
      kind.directory
        ? `The document provider created "${actual}" instead of "${name}". Nothing was written.`
        : `The document provider did not create the requested ${kind.kind} "${name}". Nothing was written.`
    )
  }
  rememberOutput(cache, parent, created)
  return created
}

export async function ensureVaultDirectory(
  parent: string,
  name: string,
  context: string,
  cache?: OutputListings
): Promise<string> {
  return ensureEntry(parent, name, context, cache, { directory: true })
}
export async function ensureVaultFile(
  parent: string,
  name: string,
  context: string,
  mimeType: string,
  kind: string,
  cache?: OutputListings
): Promise<string> {
  return ensureEntry(parent, name, context, cache, { directory: false, mimeType, kind })
}
export function noteDirectorySegments(
  directory: string,
  message = `Cannot create a note in "${directory}": the folder path is not safe.`,
  allowEmpty = true
): string[] {
  const segments = relativeSegments(directory, message, allowEmpty)
  for (const segment of segments) {
    if (segment.startsWith('.') || noteExcludedDirectories.has(segment.toLowerCase())) {
      throw new Error(message)
    }
  }
  return segments
}

export function notePathSegments(path: string): string[] {
  const segments = relativeSegments(path, 'Cannot move this note to trash: the path is not safe.')
  for (const segment of segments) {
    if (segment.startsWith('.')) {
      throw new Error('Cannot move this note to trash: the path is not safe.')
    }
  }
  if (!/\.typ$/iu.test(segments.at(-1) ?? '')) {
    throw new Error('Cannot move this note to trash: only Typst notes can be trashed.')
  }
  return segments
}

export async function resolveNoteDirectory(
  vault: Vault,
  segments: string[],
  action = 'create a note in',
  createMissing = false
): Promise<{ uri: string; path: string; label: string }> {
  let uri = vault.uri
  let path = ''
  for (const segment of segments) {
    const entries = await entriesNamed(uri, path || vault.name, segment)
    const matches = entries.filter(
      (entry) => entry.info.isDirectory && entry.name.toLowerCase() === segment.toLowerCase()
    )
    if (matches.length > 1) {
      throw new Error(
        `Cannot ${action} "${segments.join('/')}": more than one "${segment}" folder exists.`
      )
    }
    const match = matches[0]
    if (!match) {
      if (!createMissing) {
        throw new Error(`Cannot ${action} "${segments.join('/')}": the folder does not exist.`)
      }
      const created = await SAF.makeDirectoryAsync(uri, segment)
      const check = checkCreated(uri, created, segment, entries, true)
      if (!check.ok) {
        await discard(created)
        throw new Error(
          `Cannot ${action} "${segments.join('/')}": the document provider created "${check.actual}" instead of "${segment}".`
        )
      }
      path = path ? `${path}/${check.actual}` : check.actual
      uri = created
      continue
    }
    path = path ? `${path}/${match.name}` : match.name
    uri = match.uri
  }
  return { uri, path, label: path || vault.name }
}

export async function writeBytesTruncated(uri: string, bytes: Uint8Array): Promise<void> {
  // SAF ordinary write mode can leave trailing bytes when a file gets shorter.
  const handle = new File(uri).open(FileMode.Truncate)
  try {
    await handle.writeBytes(bytes)
  } finally {
    handle.close()
  }
}

export async function writeSource(uri: string, source: string): Promise<void> {
  if (!FileSystem.cacheDirectory) throw new Error('Private cache storage is unavailable.')
  const staging = `${FileSystem.cacheDirectory}typo-save-${Date.now()}-${++writeSequence}.tmp`
  try {
    await FileSystem.writeAsStringAsync(staging, source)
    const bytes = await new File(staging).bytes()
    await writeBytesTruncated(uri, bytes)
  } finally {
    await discard(staging)
  }
}

export async function writeVerifiedFile(
  uri: string,
  source: string,
  unverified: string
): Promise<void> {
  await writeSource(uri, source)
  if ((await FileSystem.readAsStringAsync(uri)) !== source) throw new Error(unverified)
}

export async function writeVerifiedCopyAndRemove(
  destinationUri: string,
  source: string,
  sourceUri: string,
  unverified: string
): Promise<void> {
  let removing = false
  try {
    await writeVerifiedFile(destinationUri, source, unverified)
    removing = true
    try {
      await FileSystem.deleteAsync(sourceUri, { idempotent: false })
    } catch (cause) {
      // A provider can report a delete failure after removing the document, so
      // only drop the copy when the source is confirmed present. An unknown
      // answer keeps the copy instead of risking the note.
      const exists = await FileSystem.getInfoAsync(sourceUri)
        .then((info) => info.exists)
        .catch(() => undefined)
      if (exists !== false) {
        if (exists) removing = false
        throw cause
      }
    }
  } catch (cause) {
    if (!removing) await discard(destinationUri)
    throw cause
  }
}

const noteWrites = new Map<string, Promise<void>>()

export async function withNoteWrite<T>(uri: string, work: () => Promise<T>): Promise<T> {
  const previous = noteWrites.get(uri) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  noteWrites.set(uri, tail)
  await previous
  try {
    return await work()
  } finally {
    release()
    if (noteWrites.get(uri) === tail) noteWrites.delete(uri)
  }
}
