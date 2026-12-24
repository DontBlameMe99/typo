import { beforeEach, expect, setSystemTime, test } from 'bun:test'
import {
  addDirectory,
  addFile,
  cachedTrashedItems,
  copiedText,
  directories,
  emptyTrash,
  files,
  gates,
  listTrashedItems,
  moveFolderToFolder,
  noteFor,
  resetFixture,
  restoreFolder,
  restoreNote,
  scanVault,
  state,
  trashedOriginalPath,
  trashFolder,
  trashNote,
  uriFor,
  vault,
} from '../helpers/vault'

beforeEach(resetFixture)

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
  state.handleWriteError = new Error('Storage full')
  await expect(trashNote(vault, noteFor(uri))).rejects.toThrow('Storage full')
  expect(files.get(uri)?.source).toBe('#title[Keep me]\n')
  expect([...files.keys()].filter((path) => path.includes('/.trash'))).toHaveLength(0)
})

test('a failed source deletion keeps the source when it is still there', async () => {
  const uri = addFile('note.typ', '#title[Still here]\n')
  state.deleteError = new Error('Permission denied')
  state.deleteErrorFor = (target) => target === uri
  await expect(trashNote(vault, noteFor(uri))).rejects.toThrow('Permission denied')
  expect(files.get(uri)?.source).toBe('#title[Still here]\n')
  expect(files.get(uriFor('.trash/note.typ'))).toBeUndefined()
})

test('an unknown source after a failed deletion keeps the trash copy', async () => {
  const uri = addFile('note.typ', '#title[Keep me]\n')
  state.deleteError = new Error('Permission denied')
  state.deleteErrorFor = (target) => target === uri
  state.infoErrorFor = (target) => target === uri
  await expect(trashNote(vault, noteFor(uri))).rejects.toThrow('Permission denied')
  expect(files.get(uri)?.source).toBe('#title[Keep me]\n')
  expect(files.get(uriFor('.trash/note.typ'))?.source).toBe('#title[Keep me]\n')
})

test('a deletion that fails after removing the note keeps the trash copy', async () => {
  const uri = addFile('note.typ', '#title[Gone]\n')
  state.deleteAfterRemoveFor = (target) => target === uri

  const trashed = await trashNote(vault, noteFor(uri))

  expect(files.has(uri)).toBe(false)
  expect(files.get(trashed.uri)?.source).toBe('#title[Gone]\n')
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
  expect(directories.has(uriFor('notes'))).toBe(true)
})

test('failed folder moves keep the source and clean the destination copy', async () => {
  const notes = addDirectory('notes')
  addFile('notes/one.typ', '#title[Keep me]\n', notes)
  addDirectory('archive')
  state.writeFailure = (target) => decodeURIComponent(target).includes('/archive/notes/')
  state.writeFailureError = new Error('Storage full')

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
  state.deleteError = new Error('Permission denied')
  state.deleteErrorFor = (target) => target === uriFor('notes')

  setSystemTime(new Date('2025-01-02T03:04:05.678Z'))
  try {
    await expect(trashFolder(vault, 'notes')).rejects.toThrow('Permission denied')
    expect(files.get(uriFor('notes/one.typ'))?.source).toBe('#title[Still here]\n')
    expect(copiedText('.trash/notes.2025-01-02T03-04-05-678Z/one.typ')).toBe('#title[Still here]\n')
  } finally {
    setSystemTime()
  }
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
  state.bulkMetadata = true
  await listTrashedItems(vault)

  gates.listingUri = uriFor('.trash')
  const pending = listTrashedItems(vault)
  await gates.listingEntered.promise
  await trashNote(vault, noteFor(uri))
  gates.listingRelease.resolve()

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

  gates.deleteUri = trash
  const emptying = emptyTrash(vault)
  await gates.deleteEntered.promise

  let listed = false
  const pending = listTrashedItems(vault).then((items) => {
    listed = true
    return items
  })
  await Promise.resolve()
  expect(listed).toBe(false)

  gates.deleteRelease.resolve()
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
  state.handleWriteError = new Error('Storage full')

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
  state.writeFailure = (target) =>
    decodeURIComponent(target).includes('primary:Vault/notes/drafts/one.typ')
  state.writeFailureError = new Error('Storage full')

  await expect(restoreFolder(vault, trashed, 'notes')).rejects.toThrow(
    'Cannot restore "notes": Storage full'
  )
  expect(directories.has(uriFor('notes'))).toBe(false)
  expect(copiedText(`${trashed.path}/drafts/one.typ`)).toBe('#title[Keep me]\n')
})

test('trash listings are capped at the limit', async () => {
  const trash = addDirectory('.trash')
  for (let index = 0; index < 205; index++)
    addFile(`.trash/item${String(index).padStart(3, '0')}.typ`, '#title[I]\n', trash)
  state.bulkMetadata = true
  const items = await listTrashedItems(vault)
  expect(items).toHaveLength(200)
  expect(items[0].originalPath).toBe('item000.typ')
})

test('only the leading trash segment is stripped from original paths', () => {
  expect(trashedOriginalPath('.trash/a/.trash/b.typ')).toBe('a/.trash/b.typ')
})
