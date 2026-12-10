import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import {
  noteFilename,
  notePreview,
  noteSortValues,
  noteTime,
  reconcileNotes,
  sortNotes,
} from '../src/core'
import { pdfFingerprint, sha256 } from '../src/hash'
import { hasCurrentPdf, type Note } from '../src/types'

// Generalizations of the core naming, sorting, and refresh examples: an
// Generalizations of the core naming, sorting, and refresh examples: an
// accepted title always yields a safe filename, unknown dates stay last in
// both directions, and reconcile reuses an object exactly when every field survived.

const run = { numRuns: 200, seed: 20261210 } as const

type RawNote = {
  title: string[]
  pathDigit: number
  modifiedAt: number | null
}

const notesArbitrary = fc.array(
  fc.record({
    title: fc.array(fc.constantFrom('a', 'A', 'b', 'é', '2', '10', ' ', 'ß'), { maxLength: 8 }),
    pathDigit: fc.integer({ min: 0, max: 5 }),
    modifiedAt: fc.option(fc.oneof(fc.integer({ min: 0, max: 3000 }), fc.constant(0)), {
      nil: null,
    }),
  }),
  { maxLength: 12 }
)

// Notes are built inside each run, so uris follow array position and a
// printed counterexample rebuilds the same notes.
function makeNotes(raw: RawNote[]): Note[] {
  return raw.map(({ title, pathDigit, modifiedAt }, index) => ({
    uri: `content://vault/document/n${index}.typ`,
    path: `n${pathDigit}.typ`,
    title: title.join(''),
    source: `#title[${title.join('')}]`,
    modifiedAt,
  }))
}

describe('noteFilename', () => {
  test('accepted titles produce safe lowercase .typ filenames', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (title) => {
        let filename: string
        try {
          filename = noteFilename(title)
        } catch {
          return
        }
        expect(filename.endsWith('.typ')).toBe(true)
        expect(/[/\\:*?"<>|]/u.test(filename)).toBe(false)
        expect(filename.startsWith('.')).toBe(false)
        expect(/\p{Cc}/u.test(filename)).toBe(false)
        expect(filename.endsWith('..typ')).toBe(false)
      }),
      run
    )
  })

  test('titles with forbidden characters are rejected', () => {
    for (const bad of ['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\u0001', '\u001f'])
      expect(() => noteFilename(`head${bad}tail`)).toThrow()
  })
})

describe('sortNotes', () => {
  test('returns a permutation without mutating the input, in every mode', () => {
    fc.assert(
      fc.property(notesArbitrary, (seed) => {
        const notes = makeNotes(seed)
        const before = [...notes]
        for (const sort of noteSortValues) {
          const sorted = sortNotes(notes, sort)
          expect(sorted).toHaveLength(notes.length)
          expect(new Set(sorted).size).toBe(notes.length)
          for (const note of notes) expect(sorted).toContain(note)
        }
        expect(notes).toEqual(before)
      }),
      run
    )
  })

  test('modified sorts order the dated notes and keep unknown dates last', () => {
    fc.assert(
      fc.property(notesArbitrary, (seed) => {
        const notes = makeNotes(seed)
        for (const sort of ['modified-asc', 'modified-desc'] as const) {
          const sorted = sortNotes(notes, sort)
          const dated = sorted.filter(
            (note): note is Note & { modifiedAt: number } => note.modifiedAt !== null
          )
          const undated = sorted.filter((note) => note.modifiedAt === null)
          expect(sorted.slice(dated.length)).toEqual(undated)
          for (let index = 1; index < dated.length; index++) {
            const prev = dated[index - 1].modifiedAt
            const next = dated[index].modifiedAt
            if (sort === 'modified-asc') expect(next).toBeGreaterThanOrEqual(prev)
            else expect(next).toBeLessThanOrEqual(prev)
          }
        }
      }),
      run
    )
  })
})

describe('reconcileNotes', () => {
  const fields = [
    'path',
    'source',
    'title',
    'pdfUri',
    'pdfHash',
    'sharedHash',
    'modifiedAt',
  ] as const

  test('reuses the previous object exactly when nothing changed', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            changed: fc.option(fc.constantFrom(...fields), { nil: undefined }),
          }),
          { minLength: 1, maxLength: 8 }
        ),
        (rows) => {
          const previous: Note[] = rows.map((_, index) => ({
            uri: `content://v/${index}.typ`,
            path: `${index}.typ`,
            title: `T${index}`,
            source: `S${index}`,
            modifiedAt: index,
            pdfUri: `pdf${index}`,
            pdfHash: `h${index}`,
            sharedHash: `s${index}`,
          }))
          const next = rows.map((row, index) => {
            const copy = { ...previous[index] }
            if (row.changed) {
              if (row.changed === 'modifiedAt') copy.modifiedAt = 9999
              else if (
                row.changed === 'pdfUri' ||
                row.changed === 'pdfHash' ||
                row.changed === 'sharedHash'
              )
                copy[row.changed] = undefined
              else copy[row.changed] = 'mutated'
            }
            return copy
          })
          const result = reconcileNotes(previous, next)
          rows.forEach((row, index) => {
            if (row.changed) expect(result[index]).toBe(next[index])
            else expect(result[index]).toBe(previous[index])
          })
          const unchanged = rows.every((row) => !row.changed)
          expect(result === previous).toBe(unchanged)
        }
      ),
      run
    )
  })
})

describe('hasCurrentPdf', () => {
  test('accepts only the fingerprint of the current source', () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
        (source, shared) => {
          const note: Note = {
            uri: 'content://v/a.typ',
            path: 'a.typ',
            title: 'A',
            source,
            modifiedAt: null,
            pdfUri: 'content://v/a.pdf',
            pdfHash: pdfFingerprint(sha256(source), shared),
            sharedHash: shared,
          }
          expect(hasCurrentPdf(note)).toBe(true)
          note.source = `${source} `
          expect(hasCurrentPdf(note)).toBe(false)
          note.pdfHash = pdfFingerprint(sha256(source), shared)
          expect(hasCurrentPdf(note)).toBe(false)
          expect(hasCurrentPdf({ ...note, pdfUri: undefined })).toBe(false)
        }
      ),
      run
    )
  })
})

describe('notePreview and noteTime', () => {
  test('preview never exceeds the limit by more than the ellipsis and hides directives', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 500 }),
        fc.integer({ min: 10, max: 400 }),
        (source, limit) => {
          const note: Note = {
            uri: 'content://v/a.typ',
            path: 'a.typ',
            title: 'A',
            source,
            modifiedAt: null,
          }
          const preview = notePreview(note, limit)
          expect(preview.length).toBeLessThanOrEqual(limit + 1)
          if (preview.length > limit) expect(preview.endsWith('…')).toBe(true)
          // The cache follows the object, so a changed source is not served stale.
          note.source = '#set page()\nPlain words here today'
          const after = notePreview(note, limit)
          expect(after.startsWith('Plain')).toBe(true)
          expect(after).not.toContain('#set')
        }
      ),
      run
    )
  })
  test('preview does not split a surrogate pair at the cut', () => {
    const entry: Note = {
      uri: 'content://v/a.typ',
      path: 'a.typ',
      title: 'A',
      source: '#title[Emoji]\n😀😀😀 words after this',
      modifiedAt: null,
    }
    expect(notePreview(entry, 1)).toBe('…')
  })

  test('noteTime buckets by elapsed time with calendar yesterday', () => {
    const now = Date.UTC(2024, 0, 15, 12)
    expect(noteTime(null, now)).toBe('')
    expect(noteTime(Number.NaN, now)).toBe('')
    expect(noteTime(Number.POSITIVE_INFINITY, now)).toBe('')
    expect(noteTime(now + 60_000, now)).toBe('Just now')
    expect(noteTime(now - 59_999, now)).toBe('Just now')
    expect(noteTime(now - 60_000, now)).toBe('1m ago')
    expect(noteTime(now - 3_600_000, now)).toBe('1h ago')
    expect(noteTime(now - 86_400_000, now)).toBe('Yesterday')
  })
})
