import { beforeEach, expect, test } from 'bun:test'
import { pdfFingerprint, sha256 } from '../../src/model/hash'
import { hasCurrentPdf, type Note } from '../../src/model/types'
import {
  addDirectory,
  addFile,
  childNamed,
  createPdfWriter,
  files,
  nameOf,
  noteFor,
  pdfBase64,
  pdfBytes,
  pdfStorage,
  preparePdf,
  readAsStringAsync,
  releasePdf,
  resetFixture,
  root,
  scanVault,
  state,
  storedBytes,
  uriFor,
  vault,
  writeCompiledPdf,
} from '../helpers/vault'

beforeEach(resetFixture)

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
  }
  expect(readAsStringAsync).not.toHaveBeenCalled()
})

test('missing or failed PDFs are visible errors, not fabricated viewer paths', async () => {
  const note = noteFor(uriFor('note.typ'))
  delete note.pdfUri
  await expect(preparePdf(note)).rejects.toThrow('No current PDF')
  note.pdfUri = uriFor('out/note.pdf')
  state.copyError = new Error('Provider unavailable')
  await expect(preparePdf(note)).rejects.toThrow('Provider unavailable')
  expect([...files.keys()].filter((uri) => uri.startsWith('file:///private/cache/'))).toHaveLength(
    0
  )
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
  expect(state.handlesClosed).toBe(5)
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
    `${pdfFingerprint(sha256(source), shared)}\n${shared}\n`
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
    `${pdfFingerprint(sha256(source), shared)}\n${shared}\n`,
    hashes
  )
  const notes = await scanVault(vault)
  expect(notes[0]?.sharedHash).toBe(shared)
  expect(notes[0] && hasCurrentPdf(notes[0])).toBe(true)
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
  state.createResult = uriFor('elsewhere/note.pdf')
  await expect(writeCompiledPdf(vault, note, pdfBytes())).rejects.toThrow('requested PDF filename')
  expect(state.handlesClosed).toBe(1)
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
  for (const path of ['../escape.typ', 'out/note.typ', '.hidden.typ']) {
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

test('an observed stamp expires so a deleted cache file is not validated', async () => {
  let now = 1_700_000_000_000
  const cache = pdfStorage(root, () => now)
  const uri = await cache.cache('stamp-age', pdfBase64())
  await cache.save('note.typ', {
    sourceHash: 's',
    sharedHash: 'shared',
    fontsHash: 'f',
    dependencies: {},
    uri,
  })
  expect(await cache.read('note.typ')).not.toBeNull()
  now += 10_000
  files.delete(uri)
  expect(await cache.stamp(uri)).toBeNull()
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
