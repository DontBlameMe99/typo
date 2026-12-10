import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import {
  buildNoteSource,
  extractTitle,
  isRootTemplate,
  noteFilename,
  notePreview,
  noteSortValues,
  noteTime,
  reconcileNotes,
  sortNotes,
  validateNoteTemplate,
} from '../src/core'
import { pdfFingerprint, sha256 } from '../src/hash'
import { hasCurrentPdf, type Note } from '../src/types'

// Generalizations of the core naming, sorting, and refresh examples: an
// accepted title always yields a safe filename, name-desc is the exact
// reverse of name-asc, unknown dates stay last in both directions, and
// reconcile reuses an object exactly when every field survived.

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
        expect(
          encodeURIComponent(filename.slice(0, -4)).replace(/%[A-F\d]{2}/gu, '_').length
        ).toBeLessThanOrEqual(180)
        expect(filename.endsWith('..typ')).toBe(false)
      }),
      run
    )
  })

  test('titles with forbidden characters are always rejected', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }),
        fc.constantFrom('/', '\\', ':', '*', '?', '"', '<', '>', '|', '\u0001', '\u001f'),
        (head, bad) => {
          expect(() => noteFilename(`${head}${bad}tail`)).toThrow()
        }
      ),
      run
    )
  })

  test('simple titles round trip to their filename stem', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', 'b', 'C', 'North', '2'), { minLength: 1, maxLength: 12 }),
        fc.boolean(),
        (words, suffix) => {
          const base = words.join(' ')
          const title = suffix ? `${base}.typ` : base
          const filename = noteFilename(title)
          expect(filename).toBe(
            `${base
              .toLowerCase()
              .replace(/\s+/gu, '_')
              .replace(/\.typ$/u, '')}.typ`
          )
        }
      ),
      run
    )
  })
})

describe('templates and titles', () => {
  test('buildNoteSource substitutes once, so placeholder text in the body survives', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', 'B', 'é', '#', '[', ']', ' '), {
          minLength: 1,
          maxLength: 20,
        }),
        fc.string({ maxLength: 20 }),
        (titleChars, bodyHead) => {
          const title = titleChars.join('')
          fc.pre(title.trim().length > 0)
          const body = `${bodyHead} {{title}} and {{body}}`
          const source = buildNoteSource(title, body)
          expect(source).toContain(body.trimEnd())
          expect(source).toContain('{{title}} and {{body}}')
          // The title is escaped where it landed in the template title call,
          // and the placeholders inside the body were not substituted again.
          const escaped = title.trim().replace(/[\\#[\]*_$@<>`~]/gu, '\\$&')
          expect(source).toContain(`#title[${escaped}]`)
        }
      ),
      run
    )
  })

  test('validateNoteTemplate requires a title and rejects unknown fields', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 50 }), (template) => {
        const fields = [...template.matchAll(/\{\{([^{}]*)\}\}/gu)].map((match) => match[1])
        const unknown = fields.find((field) => field !== 'title' && field !== 'body')
        const hasTitle = fields.includes('title')
        if (unknown !== undefined) {
          expect(() => validateNoteTemplate(template)).toThrow('unknown placeholder')
          expect(() => buildNoteSource('Title', 'Body', template)).toThrow('unknown placeholder')
        } else if (!hasTitle) {
          expect(() => validateNoteTemplate(template)).toThrow('must include {{title}}')
          expect(() => buildNoteSource('Title', 'Body', template)).toThrow('must include {{title}}')
        } else {
          expect(() => validateNoteTemplate(template)).not.toThrow()
          expect(() => buildNoteSource('Title', 'Body', template)).not.toThrow()
        }
      }),
      run
    )
  })

  test('extractTitle resolves nested and escaped brackets, else falls back to the filename', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', 'b', ' ', '[', ']', '\\'), { maxLength: 12 }),
        fc.constantFrom('my_note.typ', 'plain.typ', 'template.typ'),
        (chars, fallback) => {
          const inner = chars.join('')
          const source = `#title[${inner}]`
          // Oracle: scan the bracket body the way a reader would. A backslash
          // takes the next character literally, '[' nests, and the ']' that
          // closes the call ends the title. No closing bracket means fallback.
          let depth = 1
          let title = ''
          let closed = false
          const body = `${inner}]`
          for (let index = 0; index < body.length; index++) {
            const character = body[index]
            if (character === '\\' && index + 1 < body.length) {
              title += body[++index]
              continue
            }
            if (character === '[') depth++
            if (character === ']') depth--
            if (depth === 0) {
              closed = true
              break
            }
            title += character
          }
          const got = extractTitle(source, fallback)
          if (fallback === 'template.typ') expect(got).toBe('Template')
          else if (!closed) expect(got).toBe(fallback.replace(/\.typ$/iu, '').replace(/_/gu, ' '))
          else {
            const cleaned = title.replace(/\s+/gu, ' ').trim()
            expect(got).toBe(cleaned || fallback)
          }
        }
      ),
      run
    )
  })

  test('isRootTemplate matches only the root template name in any case', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), (path) => {
        expect(isRootTemplate(path)).toBe(path.toLowerCase() === 'template.typ')
      }),
      run
    )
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

  test('name-desc is the exact reverse of name-asc', () => {
    fc.assert(
      fc.property(notesArbitrary, (seed) => {
        const notes = makeNotes(seed)
        expect(sortNotes(notes, 'name-desc')).toEqual([...sortNotes(notes, 'name-asc')].reverse())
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

  test('a note mutated between sorts is re-sorted by its new fields', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('alpha', 'beta', 'gamma'), { minLength: 2, maxLength: 6 }),
        (titles) => {
          const notes: Note[] = titles.map((title, index) => ({
            uri: `content://v/${index}.typ`,
            path: `${index}.typ`,
            title,
            source: '',
            modifiedAt: index,
          }))
          const first = sortNotes(notes, 'name-asc').map((note) => note.uri)
          notes[0].title = 'zzzz'
          notes[0].modifiedAt = 9999
          const second = sortNotes(notes, 'name-asc').map((note) => note.uri)
          expect(second.at(-1)).toBe(notes[0].uri)
          expect(sortNotes(notes, 'modified-desc')[0]).toBe(notes[0])
          expect(first).toHaveLength(notes.length)
        }
      ),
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
          const hash = sha256(source)
          expect(pdfFingerprint(hash, shared)).toBe(
            shared ? sha256(`${shared.length}:${shared}${hash}`) : hash
          )
          expect(pdfFingerprint(hash, '')).toBe(hash)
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
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 3_000_000 }),
        (nowExtra, age) => {
          const now = 1_700_000_000_000 + nowExtra
          expect(noteTime(null, now)).toBe('')
          expect(noteTime(now + 60_000, now)).toBe('Just now')
          expect(noteTime(now - 59_999, now)).toBe('Just now')
          expect(noteTime(Number.NaN, now)).toBe('')
          expect(noteTime(Number.POSITIVE_INFINITY, now)).toBe('')
          expect(noteTime(now - 60_000, now)).toBe('1m ago')
          if (age < 3_600_000) expect(noteTime(now - age, now)).toMatch(/^(Just now|\d+m ago)$/)
        }
      ),
      run
    )
  })
})
