import { File, FileMode } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import { pdfFingerprint, sha256 } from './hash'
import type { Note, Vault } from './types'
import {
  boundedMap,
  compileExcludedDirectories,
  discard,
  ensureVaultDirectory,
  ensureVaultFile,
  ensureVaultPdf,
  extensionOf,
  formatMiB,
  listedEntries,
  listingStamp,
  message,
  type OutputListings,
  relativeSegments,
  retryOnce,
  writeSource,
} from './vault-io'
import { readVaultBase64 } from './vault-native'

type CompileFile = {
  path: string
  base64: string
}

// Provider listing stamps for files that were already read, so a periodic
// refresh does not read the whole vault again.
export type CompileFileCache = {
  entries: Map<
    string,
    { uri: string; stamp: string; size: number; readAt: number; file: CompileFile }
  >
  files?: CompileFile[]
}

// A file can grow after preflight, so allow for full-size results in flight.
const COMPILE_READ_CONCURRENCY = 2
const MAX_COMPILE_FILE = 32 * 1024 * 1024
const MAX_COMPILE_TOTAL = 100 * 1024 * 1024
// A provider can rewrite a file without changing its size or modification time,
// so a stamp only stands in for a read for a minute before the file is read again.
const COMPILE_STAMP_MAX_AGE = 60_000
const PDF_CACHE_MAX_COPIES = 24
const PDF_CACHE_MAX_AGE = 86_400_000
const compileExtensions = new Set([
  '.typ',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ttf',
  '.otf',
  '.ttc',
  '.yml',
  '.yaml',
  '.bib',
  '.json',
  '.csv',
  '.xml',
  '.toml',
  '.txt',
  '.wasm',
])
const reservedNoteDirectories = new Set(['out', 'packages', '.direnv', '.git'])
let pdfSequence = 0

function decodedSize(base64: string): number {
  const compact = /\s/u.test(base64) ? base64.replace(/\s+/gu, '') : base64
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((compact.length * 3) / 4) - padding)
}

function assertPdfBase64(pdfBase64: string): void {
  // "%PDF-" encodes to the start of this base64 prefix.
  const compact =
    typeof pdfBase64 === 'string' && /\s/u.test(pdfBase64)
      ? pdfBase64.replace(/\s+/gu, '')
      : pdfBase64
  if (typeof compact !== 'string' || !compact.startsWith('JVBERi0')) {
    throw new Error(
      'The compiler returned data that is not a PDF (missing the %PDF- signature). The existing PDF was left unchanged.'
    )
  }
}

function pdfOutput(path: string): { directories: string[]; filename: string; path: string } {
  const segments = relativeSegments(
    path,
    `Cannot write the PDF for "${path}": the note path is not a safe relative path.`
  )
  const source = segments[segments.length - 1]
  const stem = source.replace(/\.typ$/iu, '')
  if (!/\.typ$/iu.test(source) || !stem || stem === '.' || stem === '..' || stem.startsWith('.')) {
    throw new Error(
      `Cannot write the PDF for "${path}": only safe, non-hidden .typ notes can be compiled.`
    )
  }
  const directories = segments.slice(0, -1)
  if (directories.some((directory) => reservedNoteDirectories.has(directory.toLowerCase()))) {
    throw new Error(
      `Cannot write the PDF for "${path}": notes in reserved folders are not compiled.`
    )
  }
  const filename = `${stem}.pdf`
  return { directories, filename, path: ['out', ...directories, filename].join('/') }
}

export async function loadCompileFiles(
  vault: Vault,
  cache?: CompileFileCache
): Promise<CompileFile[]> {
  const collected: { uri: string; path: string; size?: number; stamp?: string }[] = []
  const pending = [{ uri: vault.uri, path: '' }]
  const seen = new Set<string>()
  for (let index = 0; index < pending.length; index++) {
    const directory = pending[index]
    if (seen.has(directory.uri)) {
      throw new Error(`Cannot collect compiler files: repeated directory at "${directory.path}".`)
    }
    seen.add(directory.uri)
    const entries = await listedEntries(
      directory.uri,
      directory.path || vault.name,
      true,
      'compile'
    )
    for (const entry of entries) {
      const path = directory.path ? `${directory.path}/${entry.name}` : entry.name
      if (entry.name.startsWith('.')) continue
      const lower = entry.name.toLowerCase()
      if (entry.info.isDirectory) {
        if (directory.path === '' && compileExcludedDirectories.has(lower)) continue
        pending.push({ uri: entry.uri, path })
        continue
      }
      if (!compileExtensions.has(extensionOf(entry.name))) continue
      if (
        path.startsWith('/') ||
        path.split('/').some((segment) => !segment || segment === '.' || segment === '..')
      ) {
        throw new Error(`Cannot collect compiler files: unsafe path "${path}".`)
      }
      collected.push({
        uri: entry.uri,
        path,
        size: entry.info.size,
        stamp: listingStamp(entry.info),
      })
    }
  }
  let knownTotal = 0
  for (const file of collected) {
    if (typeof file.size !== 'number') continue
    if (file.size > MAX_COMPILE_FILE) {
      throw new Error(
        `Cannot collect compiler files: "${file.path}" is ${formatMiB(file.size)} MiB, above the ${formatMiB(MAX_COMPILE_FILE)} MiB per-file limit.`
      )
    }
    knownTotal += file.size
  }
  if (knownTotal > MAX_COMPILE_TOTAL) {
    throw new Error(
      `Cannot collect compiler files: ${formatMiB(knownTotal)} MiB exceeds the ${formatMiB(MAX_COMPILE_TOTAL)} MiB total limit.`
    )
  }
  let actualTotal = 0
  let reused = true
  const now = Date.now()
  const files = await boundedMap(
    collected,
    async (file) => {
      const known = cache?.entries.get(file.path)
      if (
        known &&
        known.uri === file.uri &&
        file.stamp !== undefined &&
        known.stamp === file.stamp &&
        now - known.readAt < COMPILE_STAMP_MAX_AGE
      ) {
        actualTotal += known.size
        return known.file
      }
      reused = false
      const read = () => readVaultBase64(file.uri, MAX_COMPILE_FILE) ?? new File(file.uri).base64()
      const limited = (error: unknown) =>
        error !== null &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ERR_TYPO_VAULT_FILE_LIMIT'
      let base64: string
      try {
        base64 = await retryOnce(read, (error) => !limited(error))
      } catch (error) {
        if (limited(error)) {
          throw new Error(
            `Cannot collect compiler files: "${file.path}" exceeds the ${formatMiB(MAX_COMPILE_FILE)} MiB per-file limit.`
          )
        }
        throw new Error(`Cannot read compiler input "${file.path}": ${message(error)}`)
      }
      const size = decodedSize(base64)
      if (size > MAX_COMPILE_FILE) {
        throw new Error(
          `Cannot collect compiler files: "${file.path}" is ${formatMiB(size)} MiB, above the ${formatMiB(MAX_COMPILE_FILE)} MiB per-file limit.`
        )
      }
      actualTotal += size
      if (actualTotal > MAX_COMPILE_TOTAL) {
        throw new Error(
          `Cannot collect compiler files: ${formatMiB(actualTotal)} MiB exceeds the ${formatMiB(MAX_COMPILE_TOTAL)} MiB total limit.`
        )
      }
      const compiled = { path: file.path, base64 }
      cache?.entries.set(file.path, {
        uri: file.uri,
        stamp: file.stamp ?? '',
        size,
        readAt: now,
        file: compiled,
      })
      return compiled
    },
    COMPILE_READ_CONCURRENCY
  )
  files.sort((a, b) => a.path.localeCompare(b.path))
  if (!cache) return files
  const previous = cache.files
  // Reuse the array itself so unchanged refreshes stay free for callers that
  // compare snapshots by identity.
  if (
    reused &&
    previous &&
    previous.length === files.length &&
    files.every((file, index) => previous[index] === file)
  )
    return previous
  cache.files = files
  if (cache.entries.size > files.length) {
    const paths = new Set(files.map((file) => file.path))
    for (const path of cache.entries.keys()) if (!paths.has(path)) cache.entries.delete(path)
  }
  return files
}

export function createPdfWriter(vault: Vault) {
  const listings: OutputListings = new Map()
  return {
    write: (note: Note, base64: string, sharedHash?: string) =>
      writeCompiledPdf(vault, note, base64, listings, sharedHash),
    hash: (note: Note, sharedHash?: string) => writePdfHash(vault, note, listings, sharedHash),
  }
}

function hashFileValue(note: Note, sharedHash?: string): string {
  const value = pdfFingerprint(sha256(note.source), sharedHash)
  return sharedHash ? `${value}\n${sharedHash}\n` : `${value}\n`
}

async function writePdfHash(
  vault: Vault,
  note: Note,
  listings?: OutputListings,
  sharedHash?: string
): Promise<void> {
  const output = pdfOutput(note.path)
  const root = await ensureVaultDirectory(vault.uri, 'out', vault.name, listings)
  await writeHashFile(root, output, hashFileValue(note, sharedHash), listings)
}

async function writeHashFile(
  root: string,
  output: { directories: string[]; filename: string; path: string },
  value: string,
  listings?: OutputListings
): Promise<void> {
  let parent = await ensureVaultDirectory(root, 'hashes', `${output.path} hash`, listings)
  for (const directory of output.directories) {
    parent = await ensureVaultDirectory(parent, directory, `${output.path} hash`, listings)
  }
  const name = output.filename.replace(/\.pdf$/iu, '.sha256')
  const uri = await ensureVaultFile(
    parent,
    name,
    `${output.path} hash`,
    'application/octet-stream',
    'hash filename',
    listings
  )
  try {
    if ((await FileSystem.readAsStringAsync(uri)) === value) return
  } catch {
    // A missing or unreadable hash is rewritten.
  }
  await writeSource(uri, value)
}

export async function writeCompiledPdf(
  vault: Vault,
  note: Note,
  pdfBase64: string,
  listings?: OutputListings,
  sharedHash?: string
): Promise<string> {
  const output = pdfOutput(note.path)
  assertPdfBase64(pdfBase64)
  if (!FileSystem.cacheDirectory) throw new Error('Private cache storage is unavailable.')
  const staging = `${FileSystem.cacheDirectory}typo-pdf-${Date.now()}-${++pdfSequence}.tmp`
  try {
    let bytes: Uint8Array
    try {
      await FileSystem.writeAsStringAsync(staging, pdfBase64, { encoding: 'base64' })
      bytes = await new File(staging).bytes()
    } catch (error) {
      throw new Error(`Cannot decode the compiled PDF: ${message(error)}`)
    }
    if (bytes.length < 5 || new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') {
      throw new Error(
        'The compiler returned data that is not a PDF (missing the %PDF- signature). The existing PDF was left unchanged.'
      )
    }
    let current: string
    try {
      current = await FileSystem.readAsStringAsync(note.uri)
    } catch (error) {
      throw new Error(
        `Cannot write the PDF for "${note.path}": cannot read the note: ${message(error)}`
      )
    }
    if (current !== note.source) {
      throw new Error(
        `Cannot write the PDF for "${note.path}": the note changed outside this editor, possibly through Syncthing. Reopen it and compile again; the existing PDF was left unchanged.`
      )
    }
    const root = await ensureVaultDirectory(vault.uri, 'out', vault.name, listings)
    // Invalidate the sidecar before replacing the PDF so a failed hash write cannot
    // leave an old hash matching the new PDF.
    await writeHashFile(root, output, '', listings)
    let parent = root
    for (const directory of output.directories) {
      parent = await ensureVaultDirectory(parent, directory, output.path, listings)
    }
    const destination = await ensureVaultPdf(parent, output.filename, output.path, listings)
    try {
      // SAF's ordinary write mode can leave old trailing bytes when a PDF gets shorter.
      const handle = new File(destination).open(FileMode.Truncate)
      try {
        await handle.writeBytes(bytes)
      } finally {
        handle.close()
      }
    } catch (error) {
      throw new Error(`Cannot write the compiled PDF to "${output.path}": ${message(error)}`)
    }
    await writeHashFile(root, output, hashFileValue(note, sharedHash), listings)
    return destination
  } catch (cause) {
    listings?.clear()
    throw cause
  } finally {
    await discard(staging)
  }
}

export async function preparePdf(note: Note): Promise<string> {
  if (!note.pdfUri) {
    throw new Error(
      'No current PDF is available for this note. Wait for compilation and try again.'
    )
  }
  if (!FileSystem.cacheDirectory) throw new Error('Private cache storage is unavailable.')
  const directory = `${FileSystem.cacheDirectory}typo-pdfs/`
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true })
  const cached = (await FileSystem.readDirectoryAsync(directory))
    .filter((name) => /^note-[a-z0-9]+-[a-z0-9]+\.pdf$/u.test(name))
    .sort((a, b) => Number.parseInt(b.split('-')[1], 36) - Number.parseInt(a.split('-')[1], 36))
  await Promise.all(
    cached
      .filter(
        (name, index) =>
          index >= PDF_CACHE_MAX_COPIES - 1 ||
          Date.now() - Number.parseInt(name.split('-')[1], 36) > PDF_CACHE_MAX_AGE
      )
      .map((name) => FileSystem.deleteAsync(`${directory}${name}`, { idempotent: true }))
  )
  let destination: string
  do {
    destination = `${directory}note-${Date.now().toString(36)}-${(++pdfSequence).toString(36)}.pdf`
  } while ((await FileSystem.getInfoAsync(destination)).exists)
  try {
    await FileSystem.copyAsync({ from: note.pdfUri, to: destination })
  } catch (error) {
    await discard(destination)
    throw new Error(
      `Cannot prepare this PDF. It may have changed during synchronization: ${message(error)}`
    )
  }
  return destination
}

export async function releasePdf(uri: string): Promise<void> {
  const prefix = `${FileSystem.cacheDirectory}typo-pdfs/`
  if (uri.startsWith(prefix) && /^note-[a-z0-9]+-[a-z0-9]+\.pdf$/u.test(uri.slice(prefix.length))) {
    await FileSystem.deleteAsync(uri, { idempotent: true })
  }
}
