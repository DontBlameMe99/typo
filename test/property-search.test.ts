import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { createNoteSearch } from '../src/search/engine'
import { foldSearchText } from '../src/text'
import type { Note } from '../src/types'

// Metamorphic properties of the note search index: a literal term present in
// a note must find it, reported lines must contain the hit, and searching
// after any sequence of updates must match a fresh index over the same
// notes. The last property is the stale-cache bug class as a whole.

const run = { numRuns: 60, seed: 20261210 } as const

const words = ['garden', 'notes', 'typst', 'Café', 'über', 'Report', 'a', 'line'] as const
const word = fc
  .array(fc.constantFrom(...words), { minLength: 1, maxLength: 4 })
  .map((parts) => parts.join(' '))
type RawNote = { pathWord: string; title: string; lines: string[] }

const rawNoteArbitrary = fc.record({
  pathWord: fc.constantFrom(...words),
  title: word,
  lines: fc.array(word, { maxLength: 4 }),
})

function notesOf(raw: RawNote[]): Note[] {
  return raw.map(({ pathWord, title, lines }, index) => ({
    uri: `content://vault/document/${index}.typ`,
    path: `${pathWord}_${index}.typ`,
    title,
    source: `#title[${title}]\n${lines.join('\n')}`,
    modifiedAt: index,
  }))
}

const summarize = (results: Awaited<ReturnType<ReturnType<typeof createNoteSearch>>>) =>
  results.map((result) => ({
    path: result.note.path,
    line: result.line,
    snippet: result.snippet,
  }))

describe('note search', () => {
  test('results are unique, drawn from the current notes, and point at real lines', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(rawNoteArbitrary, { minLength: 1, maxLength: 8 }),
        fc.constantFrom(...words),
        fc.constantFrom('all', 'names', 'content') as fc.Arbitrary<'all' | 'names' | 'content'>,
        async (raw, query, mode) => {
          const notes = notesOf(raw)
          const results = await createNoteSearch(notes)(query, mode)
          const paths = results.map((result) => result.note.path)
          expect(new Set(paths).size).toBe(paths.length)
          for (const result of results)
            expect(notes.some((note) => note === result.note)).toBe(true)
          if (mode !== 'names') {
            for (const result of results) {
              if (result.line === undefined) continue
              const lines = result.note.source.split('\n')
              const line = lines[result.line - 1] ?? ''
              expect(foldSearchText(line)).toContain(foldSearchText(query))
            }
          }
        }
      ),
      run
    )
  })

  test('a literal term in the content finds its note in content and all modes', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(rawNoteArbitrary, { minLength: 1, maxLength: 6 }),
        fc.constantFrom(...words),
        async (raw, term) => {
          const notes = notesOf(raw)
          const foldedTerm = foldSearchText(term)
          fc.pre(foldedTerm.length > 0)
          for (const mode of ['content', 'all'] as const) {
            const results = await createNoteSearch(notes)(term, mode)
            const paths = new Set(results.map((result) => result.note.path))
            for (const note of notes) {
              const inContent = note.source
                .split('\n')
                .some((line) => foldSearchText(line).includes(foldedTerm))
              if (inContent) expect(paths.has(note.path)).toBe(true)
            }
          }
        }
      ),
      run
    )
  })

  test('after any update sequence the index answers like a fresh one', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(rawNoteArbitrary, { minLength: 1, maxLength: 6 }),
        fc.array(word, { maxLength: 3 }),
        fc.constantFrom(...words, ''),
        async (raw, edits, query) => {
          const initial = notesOf(raw)
          const search = createNoteSearch(initial)
          await search(query, 'all')
          let current = initial
          // Edit one note at a time from the generated words, as a scan
          // delivering new objects would.
          current = current.map((note, index) => {
            const edit = edits[index % Math.max(edits.length, 1)]
            return edit ? { ...note, source: `${note.source}\n${edit}` } : note
          })
          search.update(current)
          await search.warm()
          const updated = summarize(await search(query, 'all'))
          const fresh = summarize(await createNoteSearch(current)(query, 'all'))
          expect(updated).toEqual(fresh)
          // Removing every note empties the index.
          search.update([])
          expect(await search(query, 'all')).toEqual(
            query.trim() ? await createNoteSearch([])(query, 'all') : []
          )
        }
      ),
      run
    )
  })

  test('empty queries return everything and mark-only queries return nothing', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(rawNoteArbitrary, { maxLength: 6 }), async (raw) => {
        const notes = notesOf(raw)
        const search = createNoteSearch(notes)
        expect((await search('', 'all')).map((result) => result.note.path)).toEqual(
          notes.map((note) => note.path)
        )
        expect(await search('́̂', 'all')).toEqual([])
        expect(await search('garden', 'all', () => true)).toEqual([])
      }),
      run
    )
  })
})
