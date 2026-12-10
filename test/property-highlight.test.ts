import { describe, expect, test } from 'bun:test'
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

describe('highlightTypst', () => {
  test('tokens always reproduce the source over fragment soup', () => {
    fc.assert(
      fc.property(fragments, (source) => {
        const tokens = highlightTypst(source)
        expect(tokens.map((token) => token.text).join('')).toBe(source)
      }),
      run
    )
  })

  test('tokens always reproduce arbitrary unicode soup', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (source) => {
        const tokens = highlightTypst(source)
        expect(tokens.map((token) => token.text).join('')).toBe(source)
      }),
      run
    )
  })

  test('no empty tokens, no repeated adjacent styles, only known styles', () => {
    fc.assert(
      fc.property(fragments, (source) => {
        const tokens = highlightTypst(source)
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
})
