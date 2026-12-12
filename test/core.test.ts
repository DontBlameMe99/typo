import { describe, expect, spyOn, test } from 'bun:test'
import {
  buildNoteSource,
  deriveNoteTitle,
  extractTitle,
  isRootTemplate,
  noteFilename,
  notePreview,
  reconcileNotes,
  sortNotes,
  timestampedDerivedTitle,
  validateNoteTemplate,
} from '../src/core'
import { createNoteSearch } from '../src/search/engine'
import { foldSearchText, isAsciiText } from '../src/text'
import type { Note } from '../src/types'

const note = (path: string, source: string): Note => ({
  path,
  uri: `content://test/${path}`,
  title: extractTitle(source, path),
  source,
  modifiedAt: null,
})
const notes = [
  note('atomic_notes.typ', '#title[Atomic Notes]\nOne concept per note.\nUse LEGO bricks.'),
  note('uni/math/binary_search.typ', '#title[Binary Search]\nSearch a sorted list.'),
  note('writing.typ', '#title[Writing]\nBuild a concept from LEGO bricks.'),
]

describe('vault naming and templates', () => {
  test('matches the desktop filename convention', () => {
    expect(noteFilename('  Atomic Notes  ')).toBe('atomic_notes.typ')
  })
  test('rejects a lone-surrogate title with the friendly error', () => {
    expect(() => noteFilename('\uD800abc')).toThrow('Use a shorter title')
  })
  const stamp = new Date(2026, 0, 2, 3, 4, 5)
  test('derives a title from the first usable line of the body', () => {
    expect(deriveNoteTitle('Buy oat milk and basil\nSecond line brings more', stamp)).toBe(
      'Buy oat milk and basil'
    )
    expect(deriveNoteTitle('= Groceries for the week ahead now please', stamp)).toBe(
      'Groceries for the week ahead now'
    )
    expect(deriveNoteTitle('## - [ ] Call mom tomorrow morning about Sunday', stamp)).toBe(
      'Call mom tomorrow morning about Sunday'
    )
  })
  test('truncates a long first line to six words and a sensible length', () => {
    expect(deriveNoteTitle('one two three four five six seven eight', stamp)).toBe(
      'one two three four five six'
    )
    const long = deriveNoteTitle(
      'supercalifragilistic expialidocious antidisestablishmentarianism',
      stamp
    )
    expect(long.length).toBeLessThanOrEqual(60)
    expect(() => noteFilename(long)).not.toThrow()
  })
  test('falls back past a markup-only line and to a timestamp when nothing is usable', () => {
    expect(deriveNoteTitle('===\nReal thought here\nmore', stamp)).toBe('Real thought here')
    expect(deriveNoteTitle('***\n---', stamp)).toBe('Quick note 2026-01-02 030405')
    for (const blank of ['', '  \n\t '])
      expect(deriveNoteTitle(blank, stamp)).toBe('Quick note 2026-01-02 030405')
  })
  test('strips characters a filename rejects and stays filename-safe', () => {
    const derived = deriveNoteTitle('a/b:c*d?e"f<g>h|i\\j k', stamp)
    expect(derived).toBe('a b c d e f')
    expect(noteFilename(derived)).toBe('a_b_c_d_e_f.typ')
    expect(deriveNoteTitle('...hidden title words here now', stamp)).toBe(
      'hidden title words here now'
    )
    expect(deriveNoteTitle('Hello world.', stamp)).toBe('Hello world')
    expect(deriveNoteTitle('template\nmore thought here', stamp)).toBe('more thought here')
  })
  test('adds a timestamp suffix so a colliding derived title can retry', () => {
    const suffixed = timestampedDerivedTitle('Buy oat milk', stamp)
    expect(suffixed).toBe('Buy oat milk 030405')
    expect(noteFilename(suffixed)).toBe('buy_oat_milk_030405.typ')
    const cjk = timestampedDerivedTitle(deriveNoteTitle('你'.repeat(70), stamp), stamp)
    expect(cjk).toBe(`${'你'.repeat(57)} 030405`)
    expect(() => noteFilename(cjk)).not.toThrow()
  })

  test('applies portable templates with an escaped title, raw body, and one substitution pass', () => {
    expect(buildNoteSource('{{body}}', 'Text {{title}}', '{{title}}\n{{body}}')).toBe(
      '{{body}}\nText {{title}}'
    )
  })
  test('extracts nested and multiline titles without treating code as metadata', () => {
    expect(extractTitle('#title[An [inner] title]', 'other.typ')).toBe('An [inner] title')
    expect(extractTitle('#title[Unclosed', 'my_note.typ')).toBe('my note')
    expect(extractTitle('#title[a\\]b]', 'x.typ')).toBe('a]b')
    expect(extractTitle('#title[a\\\\]', 'x.typ')).toBe('a\\')
    expect(extractTitle('#title[]', 'my_note.typ')).toBe('my_note.typ')
    expect(extractTitle('no title', 'template.typ')).toBe('Template')
  })
  test('only the root template name counts, and templates must use known placeholders', () => {
    expect(isRootTemplate('Template.TYP')).toBe(true)
    expect(isRootTemplate('uni/template.typ')).toBe(false)
    expect(isRootTemplate('template.typ.bak')).toBe(false)
    expect(() => validateNoteTemplate('#title[{{title}}]\n{{body}}')).not.toThrow()
    expect(() => validateNoteTemplate('{{body}}')).toThrow('must include {{title}}')
    expect(() => validateNoteTemplate('{{title}} {{other}}')).toThrow('unknown placeholder')
  })
})

describe('sorting', () => {
  const sorted = [
    { ...note('beta.typ', '#title[Beta]'), modifiedAt: 100 },
    { ...note('alpha.typ', '#title[alpha]'), modifiedAt: 300 },
    { ...note('ten.typ', '#title[Note 10]'), modifiedAt: null },
    { ...note('two.typ', '#title[Note 2]'), modifiedAt: 200 },
  ]
  const titles = (sort: Parameters<typeof sortNotes>[1]) =>
    sortNotes(sorted, sort).map((item) => item.title)

  test('sorts by title case-insensitively and numerically', () => {
    expect(titles('name-asc')).toEqual(['alpha', 'Beta', 'Note 2', 'Note 10'])
    expect(titles('name-desc')).toEqual(['Note 10', 'Note 2', 'Beta', 'alpha'])
    expect(sortNotes(sorted, 'name-asc')).not.toBe(sorted)
  })

  test('sorts by modification time with unknown dates last', () => {
    expect(titles('modified-desc')).toEqual(['alpha', 'Note 2', 'Beta', 'Note 10'])
    expect(titles('modified-asc')).toEqual(['Beta', 'Note 2', 'alpha', 'Note 10'])
  })
  test('a note mutated between sorts is re-sorted by its new fields', () => {
    const items = sorted.map((item) => ({ ...item }))
    items[0].title = 'zzzzz'
    items[0].modifiedAt = 9999
    expect(sortNotes(items, 'name-asc').at(-1)?.title).toBe('zzzzz')
    expect(sortNotes(items, 'modified-desc')[0].title).toBe('zzzzz')
  })

  test('unknown dates sort after the epoch and the maximum date in both directions', () => {
    const items = [
      { ...note('a.typ', '#title[A]'), modifiedAt: null },
      { ...note('b.typ', '#title[B]'), modifiedAt: 0 },
      { ...note('c.typ', '#title[C]'), modifiedAt: 99999999999999 },
    ]
    expect(sortNotes(items, 'modified-desc').map((item) => item.path)).toEqual([
      'c.typ',
      'b.typ',
      'a.typ',
    ])
    expect(sortNotes(items, 'modified-asc').map((item) => item.path)).toEqual([
      'b.typ',
      'c.typ',
      'a.typ',
    ])
  })
})

describe('index refresh', () => {
  test('indexes created, changed, and deleted notes without replacing unchanged rows', async () => {
    const added = note('new_note.typ', '#title[New note]\nFresh text')
    const changed = note(notes[1].path, '#title[Changed]\nExternal text')
    const result = reconcileNotes(notes, [{ ...notes[0] }, changed, added])
    expect(result).not.toBe(notes)
    expect(result[0]).toBe(notes[0])
    expect(result[1]).toBe(changed)
    const withPdf = [
      { ...notes[0], pdfUri: 'content://test/out/atomic_notes.pdf' },
      ...notes.slice(1),
    ]
    expect(reconcileNotes(notes, withPdf)[0]).toBe(withPdf[0])
  })
})

describe('search', () => {
  const searchNotes = (items: Note[], query: string, mode: 'all' | 'names' | 'content') =>
    createNoteSearch(items)(query, mode)
  test('finds literal text case-insensitively with a line number', async () => {
    const results = await searchNotes(notes, 'LEGO', 'content')
    expect(results.map((result) => result.note.path)).toEqual(['atomic_notes.typ', 'writing.typ'])
    expect(results[0].line).toBe(3)
    expect(results[0].snippet).toBe('Use LEGO bricks.')
  })
  test('ranks literal matches before fuzzy matches across modes', async () => {
    const items = [
      note('loose.typ', '#title[Loud Evening Golden Oranges]'),
      note('body.typ', '#title[Body]\nLEGO bricks.'),
      note('lego.typ', '#title[LEGO]'),
    ]
    expect((await searchNotes(items, 'lego', 'all')).map((result) => result.note.path)).toEqual([
      'lego.typ',
      'body.typ',
      'loose.typ',
    ])
    expect((await searchNotes(items, 'lego', 'names')).map((result) => result.note.path)).toEqual([
      'lego.typ',
      'loose.typ',
    ])
  })
  test('updates the index in place after an autosave', async () => {
    const first = note('first.typ', '#title[First]\nLEGO bricks.')
    const second = note('second.typ', '#title[Second]\nNothing here.')
    const search = createNoteSearch([first, second])
    expect((await search('lego', 'content'))[0].note).toBe(first)
    search.update([
      { ...first, source: '#title[First]\nReplacement text.' },
      second,
      note('third.typ', '#title[Third]\nLEGO again.'),
    ])
    expect(await search('lego', 'content')).toHaveLength(1)
    expect((await search('replacement', 'content'))[0].note.path).toBe('first.typ')
    expect((await search('lego', 'content'))[0].note.path).toBe('third.typ')
  })

  // The line starts belong to the folded text, so an edit that adds or removes a
  // line has to drop them with the fold or the next query reports a stale line.
  test('an edit that adds a line above a match reports the new line', async () => {
    const search = createNoteSearch([note('a.typ', 'line one\nline two\nline three\n')])
    expect((await search('three', 'content'))[0].line).toBe(3)
    search.update([note('a.typ', 'line one\n\nline two\nline three\n')])
    const [result] = await search('three', 'content')
    expect(result.line).toBe(4)
    expect(result.snippet).toBe('line three')
  })

  // Multi-word queries compare folded terms against the folded name, so a term
  // only has to differ in case or accent to be dropped by a raw comparison.
  test('an edit is matched against its folded name and content', async () => {
    const search = createNoteSearch([
      note('Papers/alpha.typ', '#title[Papers Alpha]\nLEGO'),
      note('Papers/beta.typ', '#title[Papers Beta]\nNothing here.'),
    ])
    expect((await search('papers alpha', 'names')).map((r) => r.note.path)).toEqual([
      'Papers/alpha.typ',
      'Papers/beta.typ',
    ])
    search.update([note('Papers/alpha.typ', '#title[Papers Alpha]\nLEGO bricks')])
    expect(await search('papers alpha', 'all')).toHaveLength(1)
    // Only exists after the edit, so this fails if the fold survived it.
    expect((await search('bricks', 'content')).map((r) => r.note.path)).toEqual([
      'Papers/alpha.typ',
    ])
    expect((await search('lego bricks', 'content'))[0].note.path).toBe('Papers/alpha.typ')
  })
  test('maps folded offsets through characters that change length when folded', async () => {
    const source = '\uac00\ne\u0301 LEGO'
    const results = await createNoteSearch([note('a.typ', source)])('lego', 'content')
    expect(results[0].snippet).toBe('e\u0301 LEGO')
    expect(results[0].line).toBe(2)
  })

  test('does not reuse a hit when an edit folds to the same text', async () => {
    const search = createNoteSearch([note('a.typ', 'Café LEGO one')])
    expect((await search('lego', 'content'))[0].snippet).toBe('Café LEGO one')
    search.update([note('a.typ', 'Cafe LEGO one')])
    expect((await search('lego', 'content'))[0].snippet).toBe('Cafe LEGO one')
  })

  test('folding is mark free and idempotent, and ascii detection survives a long string', () => {
    expect(foldSearchText('Café Über')).toBe('cafe uber')
    expect(foldSearchText(foldSearchText('Café Über'))).toBe('cafe uber')
    expect(foldSearchText('\u0301\u0302')).toBe('')
    // A long non-ascii string sizes the scratch buffer. A short ascii string
    // after it must still read as ascii.
    expect(isAsciiText('é'.repeat(300))).toBe(false)
    expect(isAsciiText('plain text')).toBe(true)
    expect(isAsciiText('Café')).toBe(false)
  })

  test('keeps the best line and original line numbers across content chunks', async () => {
    const items = [
      note('first.typ', `${'Loud Evening Golden Oranges\n'.repeat(600)}LEGO`),
      note('second.typ', `${'Nothing here\n'.repeat(256)}Use LEGO bricks.`),
    ]
    const results = await createNoteSearch(items)('lego', 'content')
    expect(results.map((result) => [result.note.path, result.line, result.snippet])).toEqual([
      ['first.typ', 601, 'LEGO'],
      ['second.typ', 257, 'Use LEGO bricks.'],
    ])
  })
  test('abandons obsolete queries while sharing the lazily built content index', async () => {
    const search = createNoteSearch([
      note('large.typ', `${'Understanding algebra and probability.\n'.repeat(10000)}LEGO`),
    ])
    const obsolete = search('algebra', 'content')
    const latest = search('lego', 'content')
    expect(await obsolete).toEqual([])
    expect((await latest)[0].line).toBe(10001)
    expect(await search('lego', 'content', () => true)).toEqual([])
  })
  test('multi-term searches let timers run while scanning nonmatches', async () => {
    const items = Array.from({ length: 500 }, (_, index) =>
      note(`n${index}.typ`, 'Understanding algebra and calculus.\n'.repeat(2))
    )
    const search = createNoteSearch(items)
    await search.warm()
    // The budget reads performance.now, so advance it directly instead of
    // relying on the scan taking long enough on a fast or warm machine.
    let tick = 0
    const now = spyOn(performance, 'now').mockImplementation(() => (tick += 10))
    let timerRan = false
    const timer = setTimeout(() => {
      timerRan = true
    }, 0)
    try {
      await search('probability zzzmissing', 'content')
      expect(timerRan).toBe(true)
    } finally {
      clearTimeout(timer)
      now.mockRestore()
    }
  })
  test('reads the source line for notes whose folded text changes length', async () => {
    const items = [note('accent.typ', '#title[Accent]\nfirst\ne\u0301cole here\ne\u0301cole again')]
    const [result] = await searchNotes(items, 'école', 'content')
    expect(result.line).toBe(3)
    expect(result.snippet).toBe('e\u0301cole here')
  })
})

describe('library card copy', () => {
  test('previews the prose and skips the Typst scaffolding', () => {
    const entry = note(
      'card.typ',
      `#set page(margin: 2.5cm)
#let title(body) = align(center,
    text(weight: "bold", body))
#title[Card]
// a comment
= Heading
Oat milk, *lemons*, and [basil].
#align(center)[Still here.]`
    )
    expect(notePreview(entry)).toBe('Heading Oat milk, lemons, and basil. Still here.')
  })
})

describe('multi-term search', () => {
  const items = [
    note('weekly.typ', '#title[Weekly Goals]\nPlan the week ahead.'),
    note('uni/math/tut_woche_1.typ', '#title[Tut Woche 1]\nTutorial for week one.'),
    note('brag.typ', '#title[Brag Document]\nA document about trust and utility.'),
    note('deep.typ', '#title[Deep]\nTutorial and week notes.'),
    note('noise.typ', '#title[Noise]\nThe quick brown fox jumps over the lazy dog.'),
  ]
  test('requires a literal term match and ranks full coverage first', async () => {
    const results = await createNoteSearch(items)('tut week', 'all')
    expect(results.map((result) => result.note.title)).toEqual([
      'Tut Woche 1',
      'Deep',
      'Weekly Goals',
    ])
  })
})
