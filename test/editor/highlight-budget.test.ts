import { expect, test } from 'bun:test'
import { highlightTypst, maxHighlightedLength } from '../../src/editor/syntax-highlight'

test('over the length budget renders plain', () => {
  const source = `#let x\n${'word '.repeat(maxHighlightedLength)}`
  expect(highlightTypst(source)).toEqual([{ text: source, style: null }])
})

test('over the token budget renders plain', () => {
  const source = '#f(a) '.repeat(800)
  expect(source.length).toBeLessThanOrEqual(maxHighlightedLength)
  expect(highlightTypst(source)).toEqual([{ text: source, style: null }])
})
