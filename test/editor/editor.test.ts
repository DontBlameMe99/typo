import { beforeAll, expect, test } from 'bun:test'
import type { Language } from 'web-tree-sitter'
import { applyEditorChange, editorMessage, normalizeSource } from '../../src/editor/protocol'
import { replacementEdit, TypstSyntax, typstLanguage } from '../../src/editor/syntax'
import { inlineJson } from '../../src/runtime/web-page'

let language: Language
beforeAll(async () => {
  language = await typstLanguage(
    new Uint8Array(
      await Bun.file('node_modules/web-tree-sitter/web-tree-sitter.wasm').arrayBuffer()
    ),
    new Uint8Array(
      await Bun.file('node_modules/@lumis-sh/wasm-typst/tree-sitter-typst.wasm').arrayBuffer()
    )
  )
})

function expectStyle(
  source: string,
  highlights: ReturnType<TypstSyntax['highlights']>,
  text: string,
  style: string | undefined
) {
  let from = source.indexOf(text)
  if (/^\w+$/u.test(text)) {
    while (
      from !== -1 &&
      (/[\p{L}\p{N}]$/u.test(source.slice(0, from)) ||
        /^[\p{L}\p{N}]/u.test(source.slice(from + text.length)))
    )
      from = source.indexOf(text, from + 1)
  }
  expect(from).toBeGreaterThanOrEqual(0)
  for (let index = from; index < from + text.length; index++)
    expect(highlights.find((item) => item.from <= index && item.to > index)?.style).toBe(style)
}

test('parses a long line whose chunk cap lands inside a surrogate pair', () => {
  const head = '#let x = '
  const source = `${head}${'a'.repeat(4095 - head.length)}𝔸\n= End`
  const syntax = new TypstSyntax(language)
  try {
    const highlights = syntax.highlights(source)
    expectStyle(source, highlights, '#let', 'keyword')
    expectStyle(source, highlights, '= End', 'heading')
  } finally {
    syntax.destroy()
  }
})

test('incremental edits match a fresh parse across Unicode and multiple lines', () => {
  const incremental = new TypstSyntax(language)
  const fresh = new TypstSyntax(language)
  try {
    for (const source of [
      'Über 📝\n#let x = 1',
      '/* unfinished\n#text("📝")',
      '/* finished */\n#text("📝")',
      '',
      '#let a = 1\n#let b = 2\n#let c = 3\n',
      '#let a = 1\n#let b = 2\n\n\n#let c = 3\n',
    ]) {
      const highlights = incremental.highlights(source)
      expect(highlights).toEqual(fresh.highlights(source))
      for (let index = 1; index < highlights.length; index++)
        expect(highlights[index].from).toBeGreaterThanOrEqual(highlights[index - 1].to)
    }
  } finally {
    incremental.destroy()
    fresh.destroy()
  }
})

test('a viewport before the first node after an edit does not crash', () => {
  const syntax = new TypstSyntax(language)
  try {
    syntax.highlights('   #let x = 1\n')
    const edited = '#let x = 2\n'
    const fresh = new TypstSyntax(language)
    try {
      expect(syntax.highlights(edited, { from: 0, to: 1 })).toEqual(
        fresh.highlights(edited, { from: 0, to: 1 })
      )
      expect(syntax.highlights(edited, { from: 10, to: 11 })).toEqual(
        fresh.highlights(edited, { from: 10, to: 11 })
      )
    } finally {
      fresh.destroy()
    }
  } finally {
    syntax.destroy()
  }
})

function clippedHighlights(source: string, range: { from: number; to: number }) {
  const syntax = new TypstSyntax(language)
  try {
    return syntax
      .highlights(source)
      .map((item) => ({
        ...item,
        from: Math.max(item.from, range.from),
        to: Math.min(item.to, range.to),
      }))
      .filter((item) => item.from < item.to)
  } finally {
    syntax.destroy()
  }
}

test('windowed reparses match a fresh full parse after edits', () => {
  const lines = Array.from({ length: 300 }, (_, index) => `#let value${index} = ${index}`)
  lines.splice(120, 0, '/* multiline', 'comment */', '```typst', '#raw(text)', '```')
  lines.splice(230, 0, '= Heading *bold _nested_*', '$ frac(alpha, 2) $')
  const source = lines.join('\n')
  const incremental = new TypstSyntax(language)
  try {
    incremental.highlights(source, { from: 0, to: 1000 })
    const deep = source.indexOf('#let value180')
    incremental.highlights(source, { from: deep, to: deep + 1000 })
    const edited = source
      .replace('#let value180 = 180', '#let value180 = "📝"\n#let inserted = 1234')
      .replace('#raw(text)', '#raw("🎉")')
    for (const needle of ['#let value220', '#raw("🎉")', '= Heading', '$ frac']) {
      const at = edited.indexOf(needle)
      const range = { from: Math.max(0, at - 100), to: Math.min(edited.length, at + 500) }
      expect(incremental.highlights(edited, range)).toEqual(clippedHighlights(edited, range))
    }
    const moved = edited.replace('= Heading', '= Changed')
    const at = moved.indexOf('#let value280')
    const range = { from: at, to: moved.length }
    expect(incremental.highlights(moved, range)).toEqual(clippedHighlights(moved, range))
    expect(
      incremental.highlights(`${moved}\n#let tail = 99`, { from: at, to: moved.length + 16 })
    ).toEqual(clippedHighlights(`${moved}\n#let tail = 99`, { from: at, to: moved.length + 16 }))
  } finally {
    incremental.destroy()
  }
})

test('a partial opening parse stays exact when its visible prefix changes', () => {
  const source = Array.from({ length: 1000 }, (_, index) => `#let value${index} = ${index}`).join(
    '\n'
  )
  const incremental = new TypstSyntax(language)
  try {
    incremental.highlights(source, { from: 0, to: 1000 })
    const edited = source.replace('#let value10 = 10', '#let value10 = "📝"\n#let extra = 42')
    const range = { from: 0, to: 1000 }
    expect(incremental.highlights(edited, range)).toEqual(clippedHighlights(edited, range))
  } finally {
    incremental.destroy()
  }
})

test('replacement offsets do not split surrogate pairs', () => {
  const edit = replacementEdit('A📝B', 'A🎉B')
  expect(edit.startIndex).toBe(1)
  expect(edit.oldEndIndex).toBe(3)
  expect(edit.newEndIndex).toBe(3)
  expect(replacementEdit('one\ntwo', 'one\nthree').newEndPosition).toEqual({ row: 1, column: 5 })
})

test('replacement edits stay exact on notes longer than one diff chunk', () => {
  const source = Array.from({ length: 600 }, (_, i) => `Line ${i} // note`).join('\n')
  const appended = replacementEdit(source, `${source}\ntail`)
  expect(appended.startPosition).toEqual({ row: 599, column: 16 })
  expect(appended.oldEndPosition).toEqual({ row: 599, column: 16 })
  expect(appended.newEndPosition).toEqual({ row: 600, column: 4 })
})

test('a reused editor ignores changes, saves, paints, and focus from another note', () => {
  const edit = { from: 0, to: 3, insert: 'new' }
  const change = { type: 'change', documentId: 'note-a:3', session: 1, change: edit } as const
  const save = { type: 'save', documentId: 'note-a:3', session: 1 } as const
  const painted = { type: 'painted', documentId: 'note-a:3', session: 1 } as const
  const focus = { type: 'focus', documentId: 'note-a:3', session: 1, focused: true } as const
  expect(editorMessage(JSON.stringify(change), 'note-a:3')).toEqual(change)
  const escaped = { ...change, change: { from: 0, to: 3, insert: 'a"b\\c\nd' } }
  expect(editorMessage(JSON.stringify(escaped), 'note-a:3')).toEqual(escaped)
  expect(
    editorMessage(
      '{"change":{"insert":"new","to":3,"from":0},"session":1,"documentId":"note-a:3","type":"change"}',
      'note-a:3'
    )
  ).toEqual(change)
  expect(editorMessage(JSON.stringify(save), 'note-a:3')).toEqual(save)
  expect(editorMessage(JSON.stringify(painted), 'note-a:3')).toEqual(painted)
  expect(editorMessage(JSON.stringify(focus), 'note-a:3')).toEqual(focus)
  for (const message of [change, save, painted, focus]) {
    expect(editorMessage(JSON.stringify(message), 'note-b:2')).toBeNull()
    expect(editorMessage(JSON.stringify(message), 'note-a:1')).toBeNull()
  }
})

test('editor place reports carry caret, scroll, and focus for the matching note only', () => {
  const place = {
    type: 'place',
    documentId: 'note-a:3',
    session: 1,
    place: { selection: { from: 4, to: 9 }, scrollTop: 260, focused: true },
  } as const
  expect(editorMessage(JSON.stringify(place), 'note-a:3')).toEqual(place)
  expect(editorMessage(JSON.stringify(place), 'note-b:2')).toBeNull()
  const invalid = [
    { ...place, place: { selection: { from: 9, to: 4 }, scrollTop: 260, focused: true } },
    { ...place, place: { selection: { from: -1, to: 4 }, scrollTop: 260, focused: true } },
    { ...place, place: { selection: { from: 4, to: 9 }, scrollTop: -1, focused: true } },
    { ...place, place: { selection: { from: 4, to: 9 }, scrollTop: 260, focused: 'yes' } },
    { ...place, place: { selection: { from: 4.5, to: 9 }, scrollTop: 260, focused: true } },
  ]
  for (const message of invalid)
    expect(() => editorMessage(JSON.stringify(message), 'note-a:3')).toThrow(
      'Invalid editor message.'
    )
})

test('normalizes line endings before applying editor offsets', () => {
  const mirror = normalizeSource('one\r\ntwo')
  expect(applyEditorChange(mirror, { from: 4, to: 4, insert: 'X' })).toBe('one\nXtwo')
})

test('editor changes replace one span and reject out-of-bounds edits', () => {
  expect(applyEditorChange('hello world', { from: 6, to: 11, insert: 'there' })).toBe('hello there')
  expect(applyEditorChange('a📝b', { from: 1, to: 3, insert: '🎉' })).toBe('a🎉b')
  expect(applyEditorChange('abc', { from: 3, to: 3, insert: '!' })).toBe('abc!')
  expect(applyEditorChange('abc', { from: 0, to: 0, insert: '!' })).toBe('!abc')
  expect(() => applyEditorChange('abc', { from: 0, to: 4, insert: '' })).toThrow('invalid change')
  expect(() => applyEditorChange('abc', { from: 2, to: 1, insert: '' })).toThrow('invalid change')
})

test('source and bridge data cannot terminate an inline script', () => {
  const source = '</script><script>alert("x")</script>\u2028\u2029'
  const encoded = inlineJson({ source })
  expect(encoded).not.toContain('<')
  expect(encoded).not.toContain('\u2028')
  expect(JSON.parse(encoded)).toEqual({ source })
})
