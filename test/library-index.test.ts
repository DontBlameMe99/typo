import { describe, expect, test } from 'bun:test'
import { parseVaultIndex, serializeVaultIndex } from '../src/library-index'
import type { Note, Vault } from '../src/types'

const vault: Vault = {
  uri: 'content://com.android.externalstorage.documents/tree/primary%3AVault',
  name: 'Vault',
}

const VERSION = 4

function note(path: string, source = '#title[Note]\n'): Note {
  return {
    uri: `${vault.uri}/document/${encodeURIComponent(`primary:Vault/${path}`)}`,
    path,
    title: 'Note',
    source,
    modifiedAt: 1,
  }
}

// The cache is a JSON header line followed by the raw sources. Building the
// header by hand lets a test reach the field checks that a valid file passes.
function cache(header: Record<string, unknown>, sources = ''): string {
  return `${JSON.stringify(header)}\n${sources}`
}

function header(notes: unknown, folders: unknown, sourceLengths: unknown) {
  return { version: VERSION, vault: vault.uri, notes, folders, sourceLengths }
}

describe('vault index', () => {
  test('round trips notes with their sources, folders, and PDF metadata', () => {
    const library = {
      notes: [
        note('a.typ', '#title[A]'),
        { ...note('b.typ', '#title[B]'), pdfUri: 'content://pdf', pdfHash: 'abc' },
      ],
      folders: ['', 'data', 'uni'],
    }
    expect(parseVaultIndex(serializeVaultIndex(vault, library), vault)).toEqual(library)
  })

  test('rejects notes whose date or PDF fields have the wrong shape', () => {
    const bad = (patch: Record<string, unknown>) =>
      parseVaultIndex(cache(header([{ ...note('a.typ', ''), ...patch }], [''], [0])), vault)
    expect(bad({ modifiedAt: 'not-a-number' })).toBeNull()
    expect(bad({ modifiedAt: -1 })).toBeNull()
    expect(bad({ modifiedAt: 1.5 })).toBeNull()
    expect(bad({ pdfUri: 42 })).toBeNull()
    expect(bad({ pdfHash: {} })).toBeNull()
    expect(bad({ sharedHash: 7 })).toBeNull()
  })

  test('round trips sources that are not JSON-safe', () => {
    const source = '"quoted" \\backslash\\ \ttab\nnewline 📝 \u0000 nul\r\n'
    const library = { notes: [note('a.typ', source)], folders: [''] }
    const parsed = parseVaultIndex(serializeVaultIndex(vault, library), vault)
    expect(parsed?.notes[0].source).toBe(source)
  })

  test('rejects another format version or vault', () => {
    const text = serializeVaultIndex(vault, { notes: [note('a.typ')], folders: [''] })
    expect(
      parseVaultIndex(text.replace(`"version":${VERSION}`, `"version":${VERSION - 1}`), vault)
    ).toBeNull()
    expect(parseVaultIndex(text, { ...vault, uri: `${vault.uri}/other` })).toBeNull()
  })

  test('rejects notes from another vault and malformed entries', () => {
    const foreign = { ...note('a.typ', ''), uri: 'content://other/document/a.typ' }
    expect(parseVaultIndex(cache(header([foreign], [''], [0])), vault)).toBeNull()
    expect(
      parseVaultIndex(cache(header([{ ...note('a.typ', ''), source: 1 }], [''], [0])), vault)
    ).toBeNull()
    expect(parseVaultIndex(cache(header([null], [''], [0])), vault)).toBeNull()
  })

  test('rejects lengths that do not describe the sources exactly', () => {
    const one = [note('a.typ', '')]
    const check = (lengths: unknown, sources: string) =>
      parseVaultIndex(cache(header(one, [''], lengths), sources), vault)
    expect(check([0, 0], '')).toBeNull()
    expect(check([-1], '')).toBeNull()
    expect(check([0], 'extra')).toBeNull()
    expect(check([1], '')).toBeNull()
    expect(check([0], '')).toEqual({ notes: [note('a.typ', '')], folders: [''] })
  })

  test('rejects invalid JSON and an empty library', () => {
    expect(parseVaultIndex('not JSON', vault)).toBeNull()
    expect(
      parseVaultIndex(serializeVaultIndex(vault, { notes: [], folders: [''] }), vault)
    ).toEqual({ notes: [], folders: [''] })
  })
})
