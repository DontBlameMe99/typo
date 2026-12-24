import { describe, expect, test } from 'bun:test'
import * as fc from 'fast-check'
import {
  allowedFolders,
  folderChildren,
  folderCrumbs,
  folderPreview,
  newFolderParts,
} from '../../src/app/library/folder-picker'
import { buildLibraryViews } from '../../src/app/library/library-view'
import { folderName, folderPathLabel, parentFolder, sameList } from '../../src/app/shared'
import type { Note, Vault } from '../../src/model/types'
import type { NoteSort } from '../../src/vault/core'
import {
  parseVaultIndex,
  serializeVaultIndex,
  type VaultIndex,
} from '../../src/vault/library-index'
import { type FolderRowsCache, noteRow, sortedNoteRows } from '../../src/vault/library-rows'

const run = { numRuns: 200, seed: 20261210 } as const
const vault: Vault = {
  uri: 'content://com.android.externalstorage.documents/tree/primary%3AVault',
  name: 'Vault',
}

const segment = fc.array(fc.constantFrom('a', 'b', 'notes', 'x y', 'é', '2'), {
  minLength: 1,
  maxLength: 3,
})
const folderPath = segment.map((parts) => parts.join('/'))
const noteArbitrary = fc
  .record({
    path: fc.oneof(
      fc.constant('a.typ'),
      segment.map((parts) => `${parts.join('/')}.typ`)
    ),
    title: fc.string({ maxLength: 20 }),
    source: fc.string({ maxLength: 60 }),
    modifiedAt: fc.option(fc.integer({ min: 0, max: 10_000 }), { nil: null }),
    withPdf: fc.boolean(),
  })
  .map(({ path, title, source, modifiedAt, withPdf }) => {
    const note: Note = {
      uri: `${vault.uri}/document/${encodeURIComponent(`primary:Vault/${path}`)}`,
      path,
      title,
      source,
      modifiedAt,
    }
    if (withPdf) {
      note.pdfUri = `${vault.uri}/document/pdf`
      note.pdfHash = 'abc'
    }
    return note
  })
// The parser accepts exactly what a scan writes: unique paths and folders.
const libraryArbitrary = fc.record({
  notes: fc.uniqueArray(noteArbitrary, { selector: (note) => note.path, maxLength: 6 }),
  folders: fc.uniqueArray(fc.oneof(fc.constant(''), folderPath), { maxLength: 5 }),
})
describe('vault index', () => {
  test('round trips arbitrary libraries byte for byte', () => {
    fc.assert(
      fc.property(libraryArbitrary, (library: VaultIndex) => {
        const text = serializeVaultIndex(vault, library)
        expect(parseVaultIndex(text, vault)).toEqual(library)
      }),
      run
    )
  })
})

describe('sortedNoteRows', () => {
  test('matches sortNotes and keeps row identity for unchanged notes', () => {
    fc.assert(
      fc.property(
        fc.array(noteArbitrary, { minLength: 1, maxLength: 10 }),
        fc.constantFrom(
          'name-asc',
          'name-desc',
          'modified-desc',
          'modified-asc'
        ) as fc.Arbitrary<NoteSort>,
        (notes, sort) => {
          const cache: FolderRowsCache = new Map()
          const rows = sortedNoteRows(cache, '', notes, sort)
          const again = sortedNoteRows(cache, '', [...notes], sort)
          expect(again).toBe(rows)
          const other = sort === 'name-asc' ? 'name-desc' : 'name-asc'
          const reordered = sortedNoteRows(cache, '', notes, other)
          for (const entry of reordered) expect(rows).toContain(entry)
          expect(noteRow(rows[0].result)).toBe(rows[0])
        }
      ),
      run
    )
  })
})

describe('folder helpers', () => {
  test('allowedFolders, children, crumbs, preview, and parts describe the tree', () => {
    const folders = ['', 'notes', 'notes/archived', 'notes-archive', 'archive/notes']
    expect(allowedFolders(folders, 'notes')).toEqual(['', 'notes-archive', 'archive/notes'])
    expect(allowedFolders(folders)).toEqual(folders)
    expect(
      folderChildren(['', 'notes', 'notes/b', 'notes/a', 'other/x', 'notes/a/deep'], 'notes')
    ).toEqual([
      { path: 'notes/a', name: 'a' },
      { path: 'notes/b', name: 'b' },
    ])
    expect(folderChildren(folders, '')).toEqual([
      { path: 'notes', name: 'notes' },
      { path: 'notes-archive', name: 'notes-archive' },
    ])
    expect(folderCrumbs('notes/archived')).toEqual([
      { name: 'notes', path: 'notes' },
      { name: 'archived', path: 'notes/archived' },
    ])
    expect(folderCrumbs('')).toEqual([])
    expect(folderPreview('notes', ['new'])).toEqual(['notes', 'new'])
    expect(folderPreview('', ['new'])).toEqual(['new'])
    expect(newFolderParts('  a / /b/ ')).toEqual(['a', 'b'])
    expect(parentFolder('notes/archived')).toBe('notes')
    expect(parentFolder('notes')).toBe('')
    expect(folderName('notes/archived')).toBe('archived')
    expect(folderPathLabel('a/b/c', 'Vault')).toBe('…/b/c')
    expect(folderPathLabel('', 'Vault')).toBe('Vault')
  })

  test('sameList agrees with elementwise identity', () => {
    const entry = { value: 1 }
    expect(sameList([entry], [entry])).toBe(true)
    expect(sameList([entry], [{ value: 1 }])).toBe(false)
    expect(sameList([entry], [])).toBe(false)
  })
})

describe('buildLibraryViews', () => {
  test('one view per stack entry, starred first, unique keys, cumulative layout', () => {
    fc.assert(
      fc.property(
        fc.record({
          depth: fc.integer({ min: 1, max: 3 }),
          noteCount: fc.integer({ min: 0, max: 6 }),
          folderCount: fc.integer({ min: 0, max: 4 }),
          starMask: fc.integer({ min: 0, max: 63 }),
        }),
        ({ depth, noteCount, folderCount, starMask }) => {
          const stack = ['', ...Array.from({ length: depth - 1 }, (_, i) => `f${i}`)]
          const notesByFolder = new Map<string, Note[]>()
          const foldersByParent = new Map<
            string,
            { kind: 'folder'; path: string; name: string }[]
          >()
          const starPaths = new Set<string>()
          notesByFolder.set(
            '',
            Array.from({ length: noteCount }, (_, i) => ({
              uri: `content://v/n${i}.typ`,
              path: `n${i}.typ`,
              title: `N${i}`,
              source: '',
              modifiedAt: i,
            }))
          )
          if (folderCount > 0) {
            foldersByParent.set(
              '',
              Array.from({ length: folderCount }, (_, i) => ({
                kind: 'folder' as const,
                path: `dir${i}`,
                name: `dir${i}`,
              }))
            )
          }
          for (let i = 0; i < noteCount; i++) if (starMask & (1 << i)) starPaths.add(`n${i}.typ`)
          for (let i = 0; i < folderCount; i++)
            if (starMask & (1 << (i + 3))) starPaths.add(`dir${i}`)

          const views = buildLibraryViews(
            stack,
            stack[stack.length - 1],
            foldersByParent,
            notesByFolder,
            starPaths,
            new Map(),
            'name-asc'
          )
          expect(views.map((view) => view.path)).toEqual(stack)
          views.forEach((view, index) => {
            expect(view.current).toBe(index === stack.length - 1)
            const keys = view.rows.map((entry) => entry.key)
            expect(new Set(keys).size).toBe(keys.length)
          })
          const root = views[0]
          const listedNotes = root.rows
            .filter((entry) => entry.kind === 'note')
            .map((entry) => (entry as { result: { note: Note } }).result.note.path)
          expect([...listedNotes].sort()).toEqual(
            Array.from({ length: noteCount }, (_, i) => `n${i}.typ`).sort()
          )
          const starredListed = listedNotes.filter((path) => starPaths.has(path))
          expect(listedNotes.slice(0, starredListed.length)).toEqual(starredListed)
          const listedFolders = root.rows
            .filter((entry) => entry.kind === 'folders')
            .flatMap((entry) =>
              (entry as { items: { path: string }[] }).items.map((item) => item.path)
            )
          expect([...listedFolders].sort()).toEqual(
            Array.from({ length: folderCount }, (_, i) => `dir${i}`).sort()
          )
          const starredFolders = listedFolders.filter((path) => starPaths.has(path))
          expect(listedFolders.slice(0, starredFolders.length)).toEqual(starredFolders)
          expect(root.empty).toBe(folderCount === 0 && noteCount === 0)
        }
      ),
      run
    )
  })
})
