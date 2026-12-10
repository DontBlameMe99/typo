import * as FileSystem from 'expo-file-system/legacy'
import { extractTitle } from './core'
import type { Note, Vault } from './types'
import {
  checkCreated,
  createVaultFile,
  discard,
  ensureVaultDirectory,
  entriesNamed,
  type ListedEntry,
  listedEntries,
  message,
  noteDirectorySegments,
  noteExcludedDirectories,
  notePathSegments,
  outputEntries,
  resolveNoteDirectory,
  SAF,
  writeVerifiedFile,
} from './vault-io'

export type TrashedNote = { uri: string; path: string }

const UNIQUE_NAME_ATTEMPTS = 100
const TRASH_STAMP = /\.(\d{4}-\d{2}-\d{2}T[\d-]+Z(?:-\d+)?)(?=\.typ$|$)/u
const TRASH_LISTING_LIMIT = 200
const TRASH_LISTING_DEPTH = 8
const TRASH_DIRECTORY = '.trash'
const FOLDER_PATH_MESSAGE = 'Cannot move this folder: the folder path is not safe.'

async function ensureTrashRoot(vault: Vault): Promise<string> {
  const entries = await listedEntries(
    vault.uri,
    vault.name,
    false,
    'full',
    (name) => name.toLowerCase() === '.trash'
  )
  if (entries.length > 1) {
    throw new Error('Cannot move this note to trash: more than one ".trash" folder exists.')
  }
  const existing = entries[0]
  if (existing) {
    if (!existing.info.isDirectory) {
      throw new Error('Cannot move this note to trash: ".trash" is a file, not a folder.')
    }
    return existing.uri
  }
  const created = await SAF.makeDirectoryAsync(vault.uri, '.trash')
  if (!checkCreated(vault.uri, created, '.trash', entries, true).ok) {
    throw new Error('The document provider did not create the requested trash folder.')
  }
  return created
}

async function trashParent(
  vault: Vault,
  segments: string[]
): Promise<{ uri: string; path: string }> {
  let uri = await ensureTrashRoot(vault)
  let path = '.trash'
  for (const segment of segments) {
    uri = await ensureVaultDirectory(uri, segment, `${path}/${segment}`)
    path = `${path}/${segment}`
  }
  return { uri, path }
}

async function uniqueOutputName(
  parent: string,
  path: string,
  name: string,
  error: string,
  variant: (stamp: string, attempt: number) => string,
  stampFirst = false
): Promise<{ name: string; matches: ListedEntry[] }> {
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
  for (let attempt = 0; attempt < UNIQUE_NAME_ATTEMPTS; attempt++) {
    const candidate =
      attempt === 0 && !stampFirst ? name : variant(stamp, stampFirst ? attempt + 1 : attempt)
    const matches = await outputEntries(parent, candidate, `${path}/${candidate}`)
    if (!matches.length) return { name: candidate, matches }
  }
  throw new Error(error)
}

async function trashDestination(
  parent: string,
  path: string,
  name: string
): Promise<{ name: string; matches: ListedEntry[] }> {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  return uniqueOutputName(
    parent,
    path,
    name,
    `Cannot move this note to trash: no available name in "${path}".`,
    (stamp, attempt) => `${stem}.${stamp}${attempt === 1 ? '' : `-${attempt}`}${extension}`
  )
}

export async function trashNote(vault: Vault, note: Note): Promise<TrashedNote> {
  forgetTrashedListing()
  const segments = notePathSegments(note.path)
  const source = await FileSystem.readAsStringAsync(note.uri)
  const { uri: parent, path } = await trashParent(vault, segments.slice(0, -1))
  const destination = await trashDestination(parent, path, segments.at(-1) ?? '')
  const uri = await createVaultFile(
    parent,
    destination.name,
    destination.matches,
    'The document provider did not create the requested trash filename.',
    true
  )
  let removing = false
  try {
    await writeVerifiedFile(uri, source, 'The trash copy could not be verified.')
    removing = true
    try {
      await FileSystem.deleteAsync(note.uri, { idempotent: false })
    } catch (cause) {
      // A provider can report a delete failure after removing the document, so
      // only drop the trash copy when the source is confirmed present. An
      // unknown answer keeps the trash copy instead of risking the note.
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
    throw new Error(`Cannot move "${note.path}" to trash: ${message(cause)}`)
  } finally {
    forgetTrashedListing()
  }
  return { uri, path: `${path}/${destination.name}` }
}

type MovedFolder = {
  path: string
  notes: { uri: string; nextUri: string }[]
}

async function copyVaultFile(source: string, destination: string): Promise<void> {
  const base64 = await FileSystem.readAsStringAsync(source, { encoding: 'base64' })
  await FileSystem.writeAsStringAsync(destination, base64, { encoding: 'base64' })
  const written = await FileSystem.readAsStringAsync(destination, { encoding: 'base64' })
  if (written !== base64) throw new Error('The copied file could not be verified.')
}

async function copyVaultTree(
  source: string,
  destination: string,
  context: string,
  relative = '',
  copied: MovedFolder['notes'] = []
): Promise<MovedFolder['notes']> {
  const entries = await listedEntries(source, context, false, 'full')
  const excluded = relative
    .split('/')
    .some((segment) => noteExcludedDirectories.has(segment.toLowerCase()))
  for (const entry of entries) {
    const path = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.info.isDirectory) {
      const created = await SAF.makeDirectoryAsync(destination, entry.name)
      if (!checkCreated(destination, created, entry.name, []).ok) {
        throw new Error(`The document provider did not create "${entry.name}" during the copy.`)
      }
      await copyVaultTree(entry.uri, created, `${context}/${entry.name}`, path, copied)
      continue
    }
    const created = await createVaultFile(
      destination,
      entry.name,
      [],
      `The document provider did not create "${entry.name}" during the copy.`
    )
    await copyVaultFile(entry.uri, created)
    if (!excluded && !entry.name.startsWith('.') && /\.typ$/iu.test(entry.name)) {
      copied.push({ uri: entry.uri, nextUri: created })
    }
  }
  return copied
}

async function newFolderAt(parent: { uri: string; path: string }, name: string): Promise<string> {
  const existing = await outputEntries(parent.uri, name, `${parent.path || 'notes'}/${name}`)
  if (existing.length) {
    throw new Error(
      existing[0].info.isDirectory
        ? `A folder named "${existing[0].name}" already exists here.`
        : `A file named "${existing[0].name}" already exists here.`
    )
  }
  const created = await SAF.makeDirectoryAsync(parent.uri, name)
  const { ok, actual } = checkCreated(parent.uri, created, name, [])
  if (!ok) {
    throw new Error(`The document provider created "${actual}" instead of "${name}".`)
  }
  return created
}

export async function moveFolderToFolder(
  vault: Vault,
  path: string,
  directory: string
): Promise<MovedFolder> {
  const segments = noteDirectorySegments(path, FOLDER_PATH_MESSAGE, false)
  const source = await resolveNoteDirectory(vault, segments, 'move this folder')
  const target = await resolveNoteDirectory(
    vault,
    noteDirectorySegments(directory),
    'move this folder'
  )
  const currentParent = segments.length > 1 ? segments.slice(0, -1).join('/') : ''
  if (target.path === currentParent) {
    throw new Error(`This folder is already in "${target.label}".`)
  }
  if (target.path === source.path || target.path.startsWith(`${source.path}/`)) {
    throw new Error('A folder cannot be moved inside itself.')
  }
  const name = segments.at(-1) ?? ''
  const created = await newFolderAt(target, name)
  let notes: MovedFolder['notes']
  let removing = false
  try {
    notes = await copyVaultTree(source.uri, created, source.path)
    removing = true
    await FileSystem.deleteAsync(source.uri, { idempotent: false })
  } catch (cause) {
    if (!removing) await discard(created)
    throw new Error(`Cannot move "${source.path}": ${message(cause)}`)
  }
  return { path: target.path ? `${target.path}/${name}` : name, notes }
}

async function trashFolderName(parent: string, path: string, name: string): Promise<string> {
  const result = await uniqueOutputName(
    parent,
    path,
    name,
    `Cannot move this folder to trash: no available name in "${path}".`,
    (stamp, attempt) => `${name}.${stamp}${attempt === 1 ? '' : `-${attempt}`}`,
    true
  )
  return result.name
}

export async function trashFolder(vault: Vault, path: string): Promise<TrashedNote> {
  forgetTrashedListing()
  const segments = noteDirectorySegments(path, FOLDER_PATH_MESSAGE, false)
  const source = await resolveNoteDirectory(vault, segments, 'move this folder to trash')
  const { uri: parent, path: trashPath } = await trashParent(vault, segments.slice(0, -1))
  const destination = await trashFolderName(parent, trashPath, segments.at(-1) ?? '')
  const created = await SAF.makeDirectoryAsync(parent, destination)
  if (!checkCreated(parent, created, destination, [], true).ok) {
    await discard(created)
    throw new Error('The document provider did not create the requested trash folder.')
  }
  let removing = false
  try {
    await copyVaultTree(source.uri, created, source.path)
    removing = true
    // A folder delete is not atomic: part of the tree can be gone before the
    // provider reports a failure, so the trash copy always stays on error.
    await FileSystem.deleteAsync(source.uri, { idempotent: false })
  } catch (cause) {
    if (!removing) await discard(created)
    throw new Error(`Cannot move "${source.path}" to trash: ${message(cause)}`)
  } finally {
    forgetTrashedListing()
  }
  return { uri: created, path: `${trashPath}/${destination}` }
}

export type TrashedItem = {
  uri: string
  path: string
  name: string
  originalPath: string
  directory: boolean
}

export function trashedOriginalPath(path: string): string {
  const segments = path.split('/').filter((part) => part && part.toLowerCase() !== '.trash')
  if (!segments.length) return ''
  segments[segments.length - 1] = segments[segments.length - 1].replace(TRASH_STAMP, '')
  return segments.join('/')
}

function isTrashDirectory(name: string): boolean {
  return name.toLowerCase() === TRASH_DIRECTORY
}

async function trashRoot(vault: Vault): Promise<ListedEntry | undefined> {
  const roots = await listedEntries(vault.uri, vault.name, false, 'compile', isTrashDirectory)
  return roots.find((entry) => entry.info.isDirectory)
}

// SAF encodes the whole document path in the final URI segment, so a child
// document does not start with its parent URI plus a slash.
function inTrash(root: ListedEntry, uri: string): boolean {
  if (uri.startsWith(`${root.uri}/`)) return true
  try {
    const id = decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1))
    const rootId = decodeURIComponent(root.uri.slice(root.uri.lastIndexOf('/') + 1))
    return id.startsWith(`${rootId}/`)
  } catch {
    return false
  }
}

// Opening the sheet again shows the listing the last walk produced instead of
// reading the same trash folders again. Every trash mutation drops it, and a
// walk that overlapped one describes the trash as it was before, so it may not
// publish.
let trashedListing: { vault: string; items: TrashedItem[] } | null = null
let trashGeneration = 0
// A sheet can reopen while the trash is being removed. A walk that starts then
// describes a half-deleted folder, so it waits for the removal to settle.
let trashRemoval: Promise<void> | null = null
let removalSequence = 0

function forgetTrashedListing() {
  trashGeneration++
  trashedListing = null
}

export function cachedTrashedItems(vault: Vault): TrashedItem[] | null {
  return trashedListing?.vault === vault.uri ? trashedListing.items : null
}

export async function listTrashedItems(vault: Vault): Promise<TrashedItem[]> {
  await trashRemoval?.catch(() => {})
  const generation = trashGeneration
  const root = await trashRoot(vault)
  if (!root) {
    if (generation === trashGeneration) trashedListing = { vault: vault.uri, items: [] }
    return []
  }

  const found: TrashedItem[] = []
  const walk = async (parent: string, path: string, depth: number): Promise<void> => {
    if (depth > TRASH_LISTING_DEPTH || found.length >= TRASH_LISTING_LIMIT) return
    // Provider metadata lists a whole folder in one call. Statting every entry
    // instead keeps the bridge busy long enough to stall the sheet.
    const entries = await listedEntries(parent, path || TRASH_DIRECTORY, true, 'compile')
    for (const entry of entries) {
      if (found.length >= TRASH_LISTING_LIMIT) break
      if (entry.name.startsWith('.')) continue
      const childPath = path ? `${path}/${entry.name}` : entry.name
      const originalPath = trashedOriginalPath(childPath)
      // A stamped folder is the trashed folder itself. Other folders mirror the
      // original parent path and hold whatever was trashed from inside it.
      const item =
        entry.info.isDirectory && originalPath === childPath
          ? null
          : entry.info.isDirectory || /\.typ$/iu.test(entry.name)
            ? {
                uri: entry.uri,
                path: childPath,
                name: entry.name.replace(TRASH_STAMP, ''),
                originalPath,
                directory: entry.info.isDirectory,
              }
            : null
      if (item) found.push(item)
      else if (entry.info.isDirectory) await walk(entry.uri, childPath, depth + 1)
    }
  }
  await walk(root.uri, '', 0)
  const items = found.sort(
    (a, b) => a.originalPath.localeCompare(b.originalPath) || a.path.localeCompare(b.path)
  )
  if (generation === trashGeneration) trashedListing = { vault: vault.uri, items }
  return items
}

export async function emptyTrash(vault: Vault): Promise<void> {
  const sequence = ++removalSequence
  const removal = (async () => {
    forgetTrashedListing()
    try {
      const root = await trashRoot(vault)
      if (!root) return
      await FileSystem.deleteAsync(root.uri, { idempotent: true })
    } finally {
      forgetTrashedListing()
    }
  })()
  trashRemoval = removal
  try {
    await removal
  } finally {
    if (removalSequence === sequence) trashRemoval = null
  }
}

export async function restoreNote(
  vault: Vault,
  trashed: TrashedNote,
  originalPath: string
): Promise<Note> {
  forgetTrashedListing()
  const root = await trashRoot(vault)
  if (!root || !inTrash(root, trashed.uri))
    throw new Error('Cannot restore the note: the trashed note is not in this vault trash.')
  const segments = notePathSegments(originalPath)
  const filename = segments.at(-1) ?? ''
  const parent = await resolveNoteDirectory(
    vault,
    segments.slice(0, -1),
    'restore a note into',
    true
  )
  const existing = await entriesNamed(parent.uri, parent.label, filename)
  if (existing.length) {
    throw new Error(`Cannot restore "${originalPath}": a file with that name already exists.`)
  }
  const source = await FileSystem.readAsStringAsync(trashed.uri)
  const uri = await createVaultFile(
    parent.uri,
    filename,
    existing,
    `Cannot restore "${originalPath}": the document provider did not create the requested filename.`
  )
  try {
    await writeVerifiedFile(uri, source, 'The restored copy could not be verified.')
  } catch (cause) {
    await discard(uri)
    throw new Error(`Cannot restore "${originalPath}": ${message(cause)}`)
  }
  await discard(trashed.uri)
  forgetTrashedListing()
  return {
    path: originalPath,
    uri,
    title: extractTitle(source, filename),
    source,
    modifiedAt: null,
  }
}

export async function restoreFolder(
  vault: Vault,
  trashed: TrashedNote,
  originalPath: string
): Promise<void> {
  forgetTrashedListing()
  const root = await trashRoot(vault)
  if (!root || !inTrash(root, trashed.uri))
    throw new Error('Cannot restore the folder: the trashed folder is not in this vault trash.')
  const segments = noteDirectorySegments(originalPath, FOLDER_PATH_MESSAGE, false)
  const name = segments.at(-1) ?? ''
  const parent = await resolveNoteDirectory(
    vault,
    segments.slice(0, -1),
    'restore a folder into',
    true
  )
  const existing = await entriesNamed(parent.uri, parent.label, name)
  if (existing.length) {
    throw new Error(`Cannot restore "${originalPath}": a folder with that name already exists.`)
  }
  const created = await SAF.makeDirectoryAsync(parent.uri, name)
  if (!checkCreated(parent.uri, created, name, [], true).ok) {
    await discard(created)
    throw new Error(
      `Cannot restore "${originalPath}": the document provider did not create the requested folder.`
    )
  }
  try {
    await copyVaultTree(trashed.uri, created, originalPath)
  } catch (cause) {
    await discard(created)
    throw new Error(`Cannot restore "${originalPath}": ${message(cause)}`)
  }
  await discard(trashed.uri)
  forgetTrashedListing()
}
