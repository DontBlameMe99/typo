import { expect, test } from 'bun:test'
import { highlightTypst, maxHighlightedLength, maxHighlightedTokens } from '../src/syntax-highlight'

// Past either budget the scanner stops and the sheet renders one unstyled
// run. The text always survives intact.
test('over the length budget renders plain', () => {
  const source = `#let x\n${'word '.repeat(maxHighlightedLength)}`
  expect(highlightTypst(source)).toEqual([{ text: source, style: null }])
})

test('over the token budget renders plain', () => {
  const source = '#f(a) '.repeat(800)
  expect(source.length).toBeLessThanOrEqual(maxHighlightedLength)
  expect(highlightTypst(source)).toEqual([{ text: source, style: null }])
})

test('under both budgets still styles', () => {
  const source = '#f(a) '.repeat(100)
  const tokens = highlightTypst(source)
  expect(tokens.length).toBeGreaterThan(1)
  expect(tokens.length).toBeLessThanOrEqual(maxHighlightedTokens)
  expect(tokens.map((token) => token.text).join('')).toBe(source)
})
