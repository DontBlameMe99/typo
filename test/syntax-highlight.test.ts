import { expect, test } from 'bun:test'
import { highlightTypst } from '../src/syntax-highlight'

function expectPreserved(source: string) {
  expect(
    highlightTypst(source)
      .map((token) => token.text)
      .join('')
  ).toBe(source)
}

test('does not read a URL as a comment and keeps text unchanged', () => {
  for (const source of [
    'Read https://example.org//notes now',
    '`unclosed',
    '```typst\n#literal(auto)',
    '#text[// a comment\n]',
  ])
    expectPreserved(source)
})
