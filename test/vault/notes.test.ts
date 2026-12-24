import { beforeEach, expect, test } from 'bun:test'
import type { Note } from '../../src/model/types'
import { DEFAULT_TEMPLATE } from '../../src/vault/core'
import {
  addDirectory,
  addFile,
  createFileAsync,
  createFolder,
  createNote,
  directories,
  files,
  importTypDocument,
  listNoteDirectories,
  moveNoteToFolder,
  noteFor,
  prepareSource,
  readTemplate,
  resetFixture,
  root,
  saveNote,
  saveTemplate,
  scanVault,
  sharedTypName,
  sharedTypSource,
  shareNote,
  state,
  unreadable,
  uriFor,
  vault,
  writeAsStringAsync,
} from '../helpers/vault'

beforeEach(resetFixture)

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
  for (const name of ['../escape.typ']) {
    expect(() => sharedTypName(name)).toThrow('safe name')
  }
  expect(() => sharedTypSource(new TextEncoder().encode('a\u0000b'))).toThrow('plain text')
  const bytes = new TextEncoder().encode('= Shared')
  await expect(importTypDocument(vault, '', 'template.typ', bytes)).rejects.toThrow('reserved')
  expect(createFileAsync).not.toHaveBeenCalled()
})

test('a failed shared import removes the empty note it created', async () => {
  const target = uriFor('failed.typ')
  state.handleWriteError = new Error('Write failed')
  await expect(
    importTypDocument(vault, '', 'failed.typ', new TextEncoder().encode('= Failed'))
  ).rejects.toThrow('Cannot import "failed.typ"')
  expect(files.has(target)).toBe(false)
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
  for (const name of ['.hidden']) {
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
  state.handleWriteError = new Error('Storage full')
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
  state.createResult = existing
  await expect(createNote(vault, 'New', '')).rejects.toThrow('Nothing was written')
  expect(files.get(existing)?.source).toBe('Existing source')
  expect(writeAsStringAsync).not.toHaveBeenCalled()
})

test('save compares the original source and clears uncertain PDF availability', async () => {
  const uri = addFile('note.typ', '#title[Old]\n')
  const updated = await saveNote(noteFor(uri), '#title[New]\nEdited body')
  expect(updated.title).toBe('New')
  expect(updated.source).toBe('#title[New]\nEdited body')
  expect(updated).not.toHaveProperty('pdfUri')
  expect(files.get(uri)?.source).toBe(updated.source)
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
  const saved = await saveNote(note, 'Title {{title}}')
  expect(saved.source).toBe('Title {{title}}')
  expect(files.get(uri)?.source).toBe('Title {{title}}')
})

test('a failed first template save removes the empty file', async () => {
  state.handleWriteError = new Error('Storage full')
  await expect(saveTemplate(vault, '{{title}}')).rejects.toThrow(
    'Cannot save the note template: Storage full'
  )
  expect(files.has(uriFor('template.typ'))).toBe(false)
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
})
