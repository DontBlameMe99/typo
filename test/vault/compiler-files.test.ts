import { beforeEach, expect, test } from 'bun:test'
import type { CompileFileCache } from '../../src/vault/vault-pdf'
import type { File } from '../helpers/vault'
import {
  addDirectory,
  addFile,
  directories,
  downloadAsync,
  downloadedBytes,
  fileBytes,
  files,
  listVaultEntries,
  loadCompileFiles,
  moveAsync,
  packageArchive,
  readAsStringAsync,
  readBase64,
  readDirectoryAsync,
  readText,
  readVaultBase64,
  resetFixture,
  root,
  scanVault,
  state,
  storedBytes,
  unreadable,
  vault,
} from '../helpers/vault'

beforeEach(resetFixture)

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
  state.downloadStatus = 503
  await expect(packageArchive(spec)).rejects.toThrow('503')
  expect(files.size).toBe(0)
  state.downloadStatus = 200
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
  state.bulkMetadata = true
  const folder = addDirectory('folder.typ')
  addFile('folder.typ/nested.typ', '= Café\r\n📝', folder)
  expect((await scanVault(vault))[0].source).toBe('= Café\r\n📝')
  expect(readText).not.toHaveBeenCalled()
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
  state.bulkMetadata = true
  expect(await loadCompileFiles(vault)).toEqual(expected)
})

test('bulk metadata errors are visible and never fall back to an incomplete scan', async () => {
  state.bulkMetadata = true
  state.bulkMetadataError = new Error('Access revoked')
  await expect(loadCompileFiles(vault)).rejects.toThrow('Access revoked')
  expect(readDirectoryAsync).not.toHaveBeenCalled()
  expect(readBase64).not.toHaveBeenCalled()
  expect(readVaultBase64).not.toHaveBeenCalled()
})

test('bulk preflight checks every directory before reading any compiler content', async () => {
  state.bulkMetadata = true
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
  state.bulkMetadata = true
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

test('compiler file caches skip unchanged reads and keep one file array', async () => {
  state.bulkMetadata = true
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
  state.bulkMetadata = true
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

  state.bulkMetadata = true
  const uri = addFile('gone.typ', '= Gone')
  const cache: CompileFileCache = { entries: new Map() }
  await loadCompileFiles(vault, cache)
  files.delete(uri)
  const children = directories.get(root) ?? []
  children.splice(children.indexOf(uri), 1)
  expect((await loadCompileFiles(vault, cache)).map((file) => file.path)).toEqual(['note.typ'])
  expect([...cache.entries.keys()]).toEqual(['note.typ'])
})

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
  expect(state.detailedMetadataReads).toBe(0)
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

test('unreadable compiler inputs fail with the input path', async () => {
  const style = addDirectory('style')
  const uri = addFile('style/lib.typ', '#let template = it => it', style)
  unreadable.add(uri)
  await expect(loadCompileFiles(vault)).rejects.toThrow(
    'Cannot read compiler input "style/lib.typ"'
  )
})

test('compiler reads retry once when a sync client replaces a file', async () => {
  state.bulkMetadata = true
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
