import { beforeEach, expect, test } from 'bun:test'
import { sha256 } from '../../src/model/hash'
import { hasCurrentPdf } from '../../src/model/types'
import type { ScanStamps } from '../../src/vault/vault'
import {
  addDirectory,
  addFile,
  directories,
  files,
  invalidateVaultIndex,
  loadStarsSync,
  loadVaultIndexSync,
  noteFor,
  pickVault,
  readAsStringAsync,
  readDirectoryAsync,
  readNote,
  readSavedVaultSync,
  readText,
  readVaultText,
  resetFixture,
  root,
  scanVault,
  scanVaultLibrary,
  state,
  storeStars,
  storeVaultIndex,
  syncReads,
  unreadable,
  uriFor,
  vault,
  vaultReachable,
  writeAsStringAsync,
} from '../helpers/vault'

beforeEach(resetFixture)

test('selection persists only URI/name in private documents', async () => {
  expect(readSavedVaultSync()).toBeNull()
  expect(await pickVault()).toEqual(vault)
  expect(writeAsStringAsync).toHaveBeenCalledWith(
    'file:///private/documents/typo-vault.json',
    JSON.stringify(vault)
  )
  expect(readSavedVaultSync()).toEqual(vault)
})

test('picker cancellation preserves selection while real picker errors propagate', async () => {
  await pickVault()
  state.granted = false
  expect(await pickVault()).toBeNull()
  expect(readSavedVaultSync()).toEqual(vault)
  state.permissionError = new Error('Picker unavailable')
  await expect(pickVault()).rejects.toThrow('Picker unavailable')
})

test('corrupt selections are visible errors rather than empty vaults', async () => {
  files.set('file:///private/documents/typo-vault.json', { source: 'not JSON' })
  expect(() => readSavedVaultSync()).toThrow('Cannot load the saved vault')
  files.set('file:///private/documents/typo-vault.json', {
    source: JSON.stringify({ uri: 'file:///external/', name: 'Invalid' }),
  })
  expect(() => readSavedVaultSync()).toThrow('invalid')
})

test('a saved folder is unreachable when it cannot be listed', async () => {
  await pickVault()
  expect(await vaultReachable(vault)).toBe(true)

  state.bulkMetadata = true
  expect(await vaultReachable(vault)).toBe(true)
  state.bulkMetadataError = new Error('Permission Denial: opening provider')
  expect(await vaultReachable(vault)).toBe(false)

  state.bulkMetadata = false
  unreadable.add(root)
  expect(await vaultReachable(vault)).toBe(false)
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

test('scan matches out/hashes source hashes so compiled notes can skip compilation', async () => {
  state.bulkMetadata = true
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

test('scan still visits directories whose names end in .typ', async () => {
  const directory = addDirectory('folder.typ')
  addFile('folder.typ/note.typ', '= Nested', directory)
  expect((await scanVault(vault)).map((note) => note.path)).toEqual(['folder.typ/note.typ'])
})

test('native bulk metadata supplies modification times without extra file reads', async () => {
  state.bulkMetadata = true
  addFile('older.typ')
  const newer = addFile('newer.typ')
  files.set(newer, { source: '#title[Test]\n', modificationTime: 456 })
  expect((await scanVault(vault)).map(({ path, modifiedAt }) => ({ path, modifiedAt }))).toEqual([
    { path: 'newer.typ', modifiedAt: 456000 },
    { path: 'older.typ', modifiedAt: 123000 },
  ])
})

test('scan stamps skip unchanged note and hash reads', async () => {
  state.bulkMetadata = true
  const uri = addFile('note.typ', '= One')
  const out = addDirectory('out')
  addFile('out/note.pdf', '%PDF-1.7', out)
  const hashes = addDirectory('out/hashes', out)
  addFile('out/hashes/note.sha256', `${'a'.repeat(64)}\n${'b'.repeat(64)}\n`, hashes)
  const stamps: ScanStamps = new Map()
  const first = await scanVaultLibrary(vault, undefined, undefined, undefined, stamps)
  expect(first.notes[0].source).toBe('= One')
  expect(first.notes[0].pdfHash).toBe('a'.repeat(64))
  expect(first.notes[0].sharedHash).toBe('b'.repeat(64))
  const reads = readVaultText.mock.calls.length
  expect(reads).toBeGreaterThan(0)
  const second = await scanVaultLibrary(vault, undefined, undefined, undefined, stamps)
  expect(readVaultText.mock.calls.length).toBe(reads)
  expect(second.notes).toEqual(first.notes)
  files.set(uri, { source: '= Two', modificationTime: 124 })
  const third = await scanVaultLibrary(vault, undefined, undefined, undefined, stamps)
  expect(third.notes[0].source).toBe('= Two')
  expect(readVaultText.mock.calls.length).toBeGreaterThan(reads)
})

test('scan stamps expire after a minute', async () => {
  state.bulkMetadata = true
  const uri = addFile('note.typ', '= One')
  const stamps: ScanStamps = new Map()
  const now = 1_700_000_000_000
  const scan = () => scanVaultLibrary(vault, undefined, undefined, undefined, stamps, () => now)
  await scan()
  const stamp = stamps.get(uri)
  if (!stamp) throw new Error('Missing scan stamp.')
  stamp.readAt = now - 61_000
  const reads = readVaultText.mock.calls.length
  const again = await scan()
  expect(again.notes[0].source).toBe('= One')
  expect(readVaultText.mock.calls.length).toBeGreaterThan(reads)
})

test('scan stamps from the future are not trusted', async () => {
  state.bulkMetadata = true
  const uri = addFile('note.typ', '= One')
  const stamps: ScanStamps = new Map()
  const now = 1_700_000_000_000
  const scan = () => scanVaultLibrary(vault, undefined, undefined, undefined, stamps, () => now)
  await scan()
  const stamp = stamps.get(uri)
  if (!stamp) throw new Error('Missing scan stamp.')
  stamp.readAt = now + 61_000
  const reads = readVaultText.mock.calls.length
  await scan()
  expect(readVaultText.mock.calls.length).toBeGreaterThan(reads)
})

test('scan stamps are never stored without a listing size', async () => {
  state.bulkMetadata = true
  state.bulkUnknownSizes = true
  addFile('note.typ', '= One')
  const stamps: ScanStamps = new Map()
  await scanVaultLibrary(vault, undefined, undefined, undefined, stamps)
  expect(stamps.size).toBe(0)
  const reads = readVaultText.mock.calls.length
  await scanVaultLibrary(vault, undefined, undefined, undefined, stamps)
  expect(readVaultText.mock.calls.length).toBeGreaterThan(reads)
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
  expect(batches[0]).toBe(0)
  expect(folderBatches[0]).toEqual(['', 'notes'])
  expect(batches.at(-1)).toBe(20)
  expect(readDirectoryAsync.mock.calls.map(([uri]) => uri)).toEqual([root, folder, output])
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
  expect(state.readCount).toBe(0)
  expect(readText.mock.calls.length).toBeLessThan(128)
  expect(readDirectoryAsync.mock.calls.map(([uri]) => uri)).toEqual([root, folder])
})

test('library snapshots reopen without reading source files and remain isolated by vault', async () => {
  const uri = addFile('note.typ')
  const note = noteFor(uri)
  await storeVaultIndex(vault, { notes: [note], folders: ['', 'data'] })
  expect(loadVaultIndexSync(vault)).toEqual({ notes: [note], folders: ['', 'data'] })
  expect(syncReads.some((path) => path === uri)).toBe(false)
  expect(loadVaultIndexSync({ ...vault, uri: `${root}-other` })).toBeNull()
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
  state.writeFailure = (path) => path.includes('.writing')
  state.writeFailureError = new Error('Disk full')
  await expect(storeVaultIndex(vault, { notes: [], folders: [''] })).rejects.toThrow('Disk full')
  expect(loadVaultIndexSync(vault)).toEqual({ notes: [note], folders: [''] })
})

test('stars persist per vault in private documents', async () => {
  await storeStars(vault, ['notes/a.typ', 'notes'])
  expect(loadStarsSync(vault)).toEqual(['notes/a.typ', 'notes'])
  expect(loadStarsSync({ ...vault, uri: `${root}-other` })).toEqual([])
  const uri = [...files.keys()].find((path) => path.includes('typo-stars/')) ?? ''
  files.set(uri, { source: JSON.stringify({ version: 1, vault: root, stars: ['a.typ', 7] }) })
  expect(loadStarsSync(vault)).toEqual(['a.typ'])
  files.set(uri, { source: '{broken' })
  expect(loadStarsSync(vault)).toEqual([])
})

test('scan bounds source reads and reports every completed note', async () => {
  for (let index = 0; index < 40; index++) addFile(`note_${index}.typ`)
  expect(await scanVault(vault)).toHaveLength(40)
  expect(state.maximumReads).toBeGreaterThan(1)
  expect(state.maximumReads).toBeLessThanOrEqual(24)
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
  expect(state.readCount).toBe(0)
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

test('unsupported document providers are rejected before replacing the saved folder', async () => {
  await pickVault()
  state.pickerUri = 'content://opaque.documents/tree/folder123'
  await expect(pickVault()).rejects.toThrow('Internal storage')
  expect(readSavedVaultSync()).toEqual(vault)
})
