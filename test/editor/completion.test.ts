import { describe, expect, test } from 'bun:test'
import { type ChangeSet, EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { commandCompletion } from '../../src/editor/completion'
import { isSyntaxStale, mapSyntaxRanges, setSyntaxRanges } from '../../src/editor/ghost'
import { isLiteralPosition } from '../../src/editor/literal'

const suggestion = (lineBefore: string, context = '', lineAfter = '') =>
  commandCompletion({ lineBefore, lineAfter, context })

describe('Typst command completion', () => {
  test('suggests title for a bare hash and narrows as the user types', () => {
    expect(suggestion('#')).toBe('title')
    expect(suggestion('#title')).toBeNull()
  })

  test('stays quiet when the caret is inside an existing name', () => {
    expect(suggestion('#ti', '', 'tle')).toBeNull()
    expect(suggestion('#te', '', 'xt("hello")')).toBeNull()
    expect(suggestion('#', '', 'title[Demo]')).toBeNull()
    expect(suggestion('#to', '', '-uppercase')).toBeNull()
  })

  test('only completes a command directly at the caret', () => {
    expect(suggestion('#text("a") #ti')).toBe('tle')
    expect(suggestion('##tit')).toBeNull()
    expect(suggestion('foo\\#tit')).toBeNull()
  })

  test('does not confuse a URL with a line comment', () => {
    expect(suggestion('https://example.com #tit')).toBe('le')
  })
})

describe('symbols in the note', () => {
  test('ranks commands the note already uses above generic ones', () => {
    const context = '#let width = 5\n#figure(image("chart.png"), caption: [Growth])\n'
    expect(suggestion('#', context)).toBe('figure')
    expect(suggestion('#f', context)).toBe('igure')
  })

  test('completes functions defined with #let', () => {
    const context = '#let widget(body) = box(body)\n'
    expect(suggestion('#wid', context)).toBe('get')
    expect(suggestion('#', context)).toBe('widget')
  })
})

describe('literal positions', () => {
  test('counts a caret inside a comment or string as a literal position', () => {
    expect(isLiteralPosition([{ from: 4, to: 20, style: 'comment' }], 5)).toBe(true)
    expect(isLiteralPosition([{ from: 0, to: 20, style: 'string' }], 12)).toBe(true)
    expect(isLiteralPosition([{ from: 0, to: 20, style: 'string' }], 20)).toBe(false)
  })
  test('preserves literal boundaries across inserts and deletions', () => {
    const source = 'a'.repeat(100)
    const ranges = [
      { from: 5, to: 12, style: 'number' },
      { from: 20, to: 30, style: 'string' },
      { from: 40, to: 50, style: 'raw' },
      { from: 60, to: 70, style: 'comment' },
    ]
    const steps: { changes: ChangeSet; inverse: ChangeSet }[] = []
    let mapped = ranges
    let state = EditorState.create({ doc: source })
    for (const edit of [
      { from: 25, to: 28, insert: ' replacement ' },
      { from: 42, to: 48, insert: 'x' },
      { from: 8, to: 8, insert: 'abc' },
    ]) {
      const transaction = state.update({ changes: edit })
      steps.push({
        changes: transaction.changes,
        inverse: transaction.changes.invert(transaction.startState.doc),
      })
      mapped = mapped.map(({ from, to, style }) => ({
        from: transaction.changes.mapPos(from, 1),
        to: transaction.changes.mapPos(to, -1),
        style,
      }))
      state = transaction.state
      for (let pos = 0; pos <= state.doc.length; pos++)
        expect(isLiteralPosition(ranges, pos, steps)).toBe(isLiteralPosition(mapped, pos))
    }
  })
  test('drops stale syntax history and recovers with fresh ranges', () => {
    const source = 'a'.repeat(100)
    const view = {} as EditorView
    let state = EditorState.create({ doc: source })
    setSyntaxRanges(view, state.doc, [{ from: 10, to: 20, style: 'string' }])
    for (let index = 0; index < 33; index++) {
      const transaction = state.update({ changes: { from: source.length + index, insert: 'x' } })
      state = transaction.state
      mapSyntaxRanges(view, transaction.startState.doc, state.doc, transaction.changes)
    }
    expect(isSyntaxStale(view)).toBe(true)
    setSyntaxRanges(view, state.doc, [{ from: 10, to: 20, style: 'string' }])
    expect(isSyntaxStale(view)).toBe(false)
  })
})
