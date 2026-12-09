import { describe, expect, test } from 'bun:test'
import { highlightTypst } from '../src/syntax-highlight'

function expectStyle(source: string, text: string, style: string | null) {
  const tokens = highlightTypst(source)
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
  let offset = 0
  for (let index = from; index < from + text.length; index++) {
    while (tokens.length > 0 && offset + tokens[0].text.length <= index) {
      offset += tokens[0].text.length
      tokens.shift()
    }
    expect(tokens[0]?.style).toBe(style)
  }
}

function expectPreserved(source: string) {
  expect(
    highlightTypst(source)
      .map((token) => token.text)
      .join('')
  ).toBe(source)
}

describe('highlightTypst', () => {
  test('highlights code, markup, headings, and comments', () => {
    const source = '#let answer = 42\n#text("Hello")\n= Heading\n// A comment\n'
    expectPreserved(source)
    for (const [text, style] of [
      ['#let', 'keyword'],
      ['answer', 'variable'],
      ['42', 'number'],
      ['text', 'function'],
      ['"Hello"', 'string'],
      ['= Heading', 'heading'],
      ['// A comment', 'comment'],
    ] as const)
      expectStyle(source, text, style)
  })

  test('keeps headings and strong text across nested markup', () => {
    const source = '= Title *bold _nested_* #text(fill: red)[hello] $ x + 2 $\n'
    expectPreserved(source)
    for (const [text, style] of [
      ['= Title ', 'heading'],
      ['bold ', 'strong'],
      ['nested', 'italic'],
      ['text', 'function'],
      ['fill', 'property'],
      ['red', 'variable'],
      ['hello', 'heading'],
      ['x', 'variable'],
      ['2', 'number'],
      ['$', 'operator'],
    ] as const)
      expectStyle(source, text, style)
  })

  test('highlights fields, keywords, operators, and statement values', () => {
    const source = `#let data = (value: none, enabled: true, width: 12pt)
#let next = x => x + 1
#{ data.value += 1 }
#show: template
#data.at(0)
`
    expectPreserved(source)
    for (const [text, style] of [
      ['value', 'property'],
      ['none', 'keyword'],
      ['enabled', 'property'],
      ['true', 'keyword'],
      ['=>', 'operator'],
      ['+=', 'operator'],
      ['template', 'function'],
      ['at', 'function'],
    ] as const)
      expectStyle(source, text, style)
  })

  test('covers links, escapes, raw text, and math identifiers', () => {
    const source = `https://example.org <demo> @demo
\\* ~
\`#literal(auto)\`
\`\`\`typst
#literal(auto)
\`\`\`
$ frac(a, b) + alpha_2 = x^2 $
`
    expectPreserved(source)
    for (const [text, style] of [
      ['https://example.org', 'link'],
      ['<demo>', 'link'],
      ['@demo', 'link'],
      ['\\*', 'operator'],
      ['~', 'operator'],
      ['`#literal(auto)`', 'raw'],
      ['```typst\n#literal(auto)\n```', 'raw'],
      ['frac', 'function'],
      ['alpha', 'variable'],
      ['^', 'operator'],
    ] as const)
      expectStyle(source, text, style)
  })

  test('does not read a URL as a comment and keeps text unchanged', () => {
    for (const source of [
      'Read https://example.org//notes now',
      '/* outer /* inner */ still */',
      '*unclosed',
      '_unclosed',
      '#let broken = (',
      '`unclosed',
      '$unclosed',
      'Issue #2 and # text',
      'Cost is #5 total',
      'C# is fine',
      '#text[unclosed',
      '#emph[unclosed\n\nmore paragraph text here',
      'before #text[after text',
      'The ticket costs $20 today.',
    ])
      expectPreserved(source)
  })

  test('content blocks keep skipped tokens once', () => {
    for (const source of [
      '#text[// a comment\n]',
      '#text[/* a comment */]',
      '#text[`raw`]',
      '#text["a string"]',
    ])
      expectPreserved(source)
  })
})
