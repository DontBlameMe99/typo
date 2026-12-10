import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import {
  allowedFolders,
  folderChildren,
  folderCrumbs,
  folderPreview,
  newFolderParts,
} from '../src/app/folder-picker'
import { buildLibraryViews } from '../src/app/library-view'
import { folderName, folderPathLabel, parentFolder, sameList } from '../src/app/shared'
import { type NoteSort, sortNotes } from '../src/core'
import { parseVaultIndex, serializeVaultIndex, type VaultIndex } from '../src/library-index'
import {
  CARD_HEIGHT,
  CHIP_HEIGHT,
  type FolderRowsCache,
  layoutRows,
  noteRow,
  ROW_GAP,
  rowLayout,
  sortedNoteRows,
} from '../src/library-rows'
import { runtimeDirectory } from '../src/runtime-cache'
import type { Note, Vault } from '../src/types'

// Library data shapes: the on-disk index round trips and rejects tampering,
// row layouts are cumulative, folder helpers only ever describe the tree
// they were given, and the runtime directory changes with every input.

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
const libraryArbitrary = fc.record({
  notes: fc.array(noteArbitrary, { maxLength: 6 }),
  folders: fc.array(fc.oneof(fc.constant(''), folderPath), { maxLength: 5 }),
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

  test('single-field tampering is rejected', () => {
    fc.assert(
      fc.property(
        libraryArbitrary,
        fc.constantFrom('version', 'vault', 'length', 'tail', 'foreign', 'title'),
        (library, tamper) => {
          fc.pre(library.notes.length > 0)
          const text = serializeVaultIndex(vault, library)
          const [head, ...tailParts] = text.split('\n')
          const header = JSON.parse(head) as Record<string, unknown>
          const tail = tailParts.join('\n')
          const rebuild = () => `${JSON.stringify(header)}\n${tail}`
          if (tamper === 'version') header.version = 3
          else if (tamper === 'vault') header.vault = `${vault.uri}/other`
          else if (tamper === 'length') (header.sourceLengths as number[])[0] += 1
          else if (tamper === 'tail') {
            expect(parseVaultIndex(`${text}x`, vault)).toBeNull()
            expect(parseVaultIndex(text.slice(0, -1), vault)).toBeNull()
            return
          } else if (tamper === 'foreign') {
            ;(header.notes as Record<string, unknown>[])[0] = {
              ...(header.notes as Record<string, unknown>[])[0],
              uri: 'content://other/document/a.typ',
            }
          } else {
            ;(header.notes as Record<string, unknown>[])[0] = {
              ...(header.notes as Record<string, unknown>[])[0],
              title: 1,
            }
          }
          expect(parseVaultIndex(rebuild(), vault)).toBeNull()
          expect(parseVaultIndex(text, { ...vault, uri: `${vault.uri}/other` })).toBeNull()
        }
      ),
      run
    )
  })
})

describe('layoutRows', () => {
  const row = fc.oneof(
    fc.record({
      kind: fc.constant('space' as const),
      height: fc.integer({ min: 0, max: 100 }),
    }),
    fc.record({
      kind: fc.constant('folders' as const),
      items: fc.array(
        fc.record({
          kind: fc.constant('folder' as const),
          path: fc.string({ maxLength: 8 }),
          name: fc.string({ maxLength: 8 }),
        }),
        { maxLength: 3 }
      ),
    }),
    fc.record({
      kind: fc.constant('note' as const),
      result: fc.record({
        note: fc.record({
          uri: fc.string({ maxLength: 12 }),
          path: fc.string({ maxLength: 12 }),
          title: fc.string({ maxLength: 12 }),
          source: fc.string({ maxLength: 12 }),
          modifiedAt: fc.constant(0),
        }),
      }),
    })
  )

  test('offsets are the cumulative row lengths', () => {
    fc.assert(
      fc.property(fc.array(row, { maxLength: 12 }), (rows) => {
        const withKeys = rows.map((entry, index) => ({ ...entry, key: `k${index}` }))
        const layout = layoutRows(withKeys)
        let offset = 0
        withKeys.forEach((entry, index) => {
          const length =
            entry.kind === 'space'
              ? entry.height
              : entry.kind === 'folders'
                ? CHIP_HEIGHT + ROW_GAP
                : CARD_HEIGHT + ROW_GAP
          expect(layout[index]).toEqual({ length, offset })
          expect(rowLayout(layout, index)).toEqual({ length, offset, index })
          offset += length
        })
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
          expect(rows.map((entry) => entry.result.note)).toEqual(sortNotes(notes, sort))
          // Same note objects in a fresh array: the identical rows array.
          const again = sortedNoteRows(cache, '', [...notes], sort)
          expect(again).toBe(rows)
          // A new sort reorders but reuses each note's row.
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
  const pathList = fc.array(fc.oneof(fc.constant(''), folderPath), { maxLength: 10 })

  test('allowedFolders removes exactly the excluded tree and its descendants', () => {
    fc.assert(
      fc.property(pathList, fc.option(folderPath, { nil: undefined }), (folders, exclude) => {
        const allowed = allowedFolders(folders, exclude)
        expect(allowed).toEqual(
          folders.filter(
            (path) => exclude === undefined || (path !== exclude && !path.startsWith(`${exclude}/`))
          )
        )
        if (exclude !== undefined) {
          expect(allowed).not.toContain(exclude)
          expect(allowed.some((path) => path.startsWith(`${exclude}/`))).toBe(false)
          // Siblings that merely share a name prefix survive.
          expect(allowedFolders([`${exclude}-archive`], exclude)).toEqual([`${exclude}-archive`])
        }
      }),
      run
    )
  })

  test('folderChildren lists direct non-root children sorted by name', () => {
    fc.assert(
      fc.property(pathList, fc.oneof(fc.constant(''), folderPath), (folders, current) => {
        const children = folderChildren(folders, current)
        const expected = folders
          .filter((path) => path !== '' && parentFolder(path) === current)
          .map((path) => ({ path, name: folderName(path) }))
          .sort((a, b) => a.name.localeCompare(b.name))
        expect(children).toEqual(expected)
      }),
      run
    )
  })

  test('crumbs, preview, and new folder parts describe the same path', () => {
    fc.assert(
      fc.property(folderPath, fc.array(segment, { maxLength: 3 }), (path, parts) => {
        const crumbs = folderCrumbs(path)
        expect(crumbs).toHaveLength(path.split('/').length)
        crumbs.forEach((crumb, index) => {
          expect(crumb.path).toBe(
            path
              .split('/')
              .slice(0, index + 1)
              .join('/')
          )
          expect(crumb.name).toBe(path.split('/')[index])
        })
        expect(folderCrumbs('')).toEqual([])
        const preview = folderPreview(path, parts.flat())
        expect(preview.slice(0, path.split('/').length)).toEqual(path.split('/'))
        expect(newFolderParts(parts.flat().join('/'))).toEqual(
          parts
            .flat()
            .map((part) => part.trim())
            .filter(Boolean)
        )
        expect(newFolderParts('  a / /b/ ')).toEqual(['a', 'b'])
      }),
      run
    )
  })

  test('parentFolder and folderName split at the last slash', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (path) => {
        const parent = parentFolder(path)
        const name = folderName(path)
        expect(path.includes('/') ? `${parent}/${name}` : name).toBe(path)
        expect(name).not.toContain('/')
        expect(folderPathLabel(path, 'Vault')).toContain(name)
      }),
      run
    )
  })
})

describe('sameList', () => {
  test('agrees with elementwise identity', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 6 }),
        fc.boolean(),
        (values, mutate) => {
          const objects = values.map((value) => ({ value }))
          const copy = [...objects]
          if (mutate && copy.length > 0) copy[0] = { value: 99 }
          const expected =
            copy.length === objects.length && copy.every((entry, index) => entry === objects[index])
          expect(sameList(objects, copy)).toBe(expected)
          expect(sameList(objects, objects)).toBe(true)
        }
      ),
      run
    )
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
            const top = view.path === '' ? 0 : 1
            view.rows.forEach((_entry, rowIndex) => {
              const framed = view.getItemLayout(null, rowIndex)
              expect(framed.index).toBe(rowIndex)
              if (rowIndex > top) expect(framed.offset).toBeGreaterThan(0)
            })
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

describe('runtimeDirectory', () => {
  const resources = fc.array(
    fc.tuple(fc.string({ minLength: 1, maxLength: 12 }), fc.string({ maxLength: 8 })),
    { maxLength: 4 }
  )

  test('is deterministic and changes with the kind, the shell, or any resource', () => {
    fc.assert(
      fc.property(fc.string(), resources, (html, assets) => {
        const base = runtimeDirectory('file:///cache/', 'pdf', html, assets)
        expect(
          runtimeDirectory(
            'file:///cache/',
            'pdf',
            html,
            assets.map(([n, h]) => [n, h])
          )
        ).toBe(base)
        expect(runtimeDirectory('file:///cache/', 'editor', html, assets)).not.toBe(base)
        expect(runtimeDirectory('file:///cache/', 'pdf', `${html}x`, assets)).not.toBe(base)
        assets.forEach((_, index) => {
          const changed = assets.map(([name, hash], at): [string, string] =>
            at === index ? [name, `${hash}!`] : [name, hash]
          )
          expect(runtimeDirectory('file:///cache/', 'pdf', html, changed)).not.toBe(base)
        })
        expect(base.startsWith('file:///cache/typo-runtime/pdf-')).toBe(true)
        expect(base.endsWith('/')).toBe(true)
      }),
      run
    )
  })
})
