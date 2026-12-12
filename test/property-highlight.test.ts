import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { highlightTypst } from '../src/syntax-highlight'
import { palettes, syntaxColors } from '../src/theme-data'

// The quick-sheet highlighter (#189) may style text however it likes, but it
// must never change the text: tokens concatenate back to the source, carry
// no empties, and never repeat a style back to back.
const run = { numRuns: 200, seed: 20261210 } as const
const styles = new Set(Object.keys(syntaxColors(palettes.mocha)))

const fragment = fc.constantFrom(
  '#title[N]',
  '#let x',
  '*bold*',
  '_em_',
  '`raw`',
  '```\nfenced\n```',
  '$x^2$',
  '// note',
  '/* block',
  'text',
  '123',
  'https://example.com',
  '"quoted"',
  '#set page()',
  '= Heading',
  '- item',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  ':',
  ';',
  '\n',
  ' ',
  'é',
  '📝',
  '\\',
  '@',
  '~'
)
const fragments = fc.array(fragment, { maxLength: 20 }).map((parts) => parts.join(''))

test('tokens reproduce the source with no empty or repeated adjacent styles', () => {
  fc.assert(
    fc.property(fragments, (source) => {
      const tokens = highlightTypst(source)
      expect(tokens.map((token) => token.text).join('')).toBe(source)
      for (let index = 0; index < tokens.length; index++) {
        expect(tokens[index].text.length).toBeGreaterThan(0)
        const style = tokens[index].style
        if (style !== null) expect(styles.has(style)).toBe(true)
        if (index > 0) expect(tokens[index].style).not.toBe(tokens[index - 1].style)
      }
    }),
    run
  )
})

test('unclosed constructs still preserve the whole source', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('`', '```', '"', '/*', '$', '*', '_', '#', '//'),
      fc.string({ maxLength: 30 }),
      (opener, rest) => {
        const source = `${opener}${rest}`
        expect(
          highlightTypst(source)
            .map((token) => token.text)
            .join('')
        ).toBe(source)
      }
    ),
    run
  )
})

test('urls are not read as comments and known sources survive unchanged', () => {
  for (const source of [
    'Read https://example.org//notes now',
    '`unclosed',
    '```typst\n#literal(auto)',
    '#text[// a comment\n]',
  ])
    expect(
      highlightTypst(source)
        .map((token) => token.text)
        .join('')
    ).toBe(source)
})

test('emphasis tokens are exact across paragraphs and nesting', () => {
  expect(highlightTypst('*gone\n\nstill *strong* here')).toEqual([
    { text: '*', style: 'operator' },
    { text: 'gone\n\nstill ', style: null },
    { text: '*', style: 'operator' },
    { text: 'strong', style: 'strong' },
    { text: '*', style: 'operator' },
    { text: ' here', style: null },
  ])
  expect(highlightTypst('*outer _inner_ end*')).toEqual([
    { text: '*', style: 'operator' },
    { text: 'outer ', style: 'strong' },
    { text: '_', style: 'operator' },
    { text: 'inner', style: 'italic' },
    { text: '_', style: 'operator' },
    { text: ' end', style: 'strong' },
    { text: '*', style: 'operator' },
  ])
  expect(highlightTypst('*a*\nb\n*c*')).toEqual([
    { text: '*', style: 'operator' },
    { text: 'a', style: 'strong' },
    { text: '*', style: 'operator' },
    { text: '\nb\n', style: null },
    { text: '*', style: 'operator' },
    { text: 'c', style: 'strong' },
    { text: '*', style: 'operator' },
  ])
})
