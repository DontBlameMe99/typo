import { describe, expect, test } from 'bun:test'
import { appendToEnd, appendToSection } from '../../src/vault/append'

const source = `#title[Ideas]

= Quick Note

-

= Hosting
- Local AI via Framework desktop
`

describe('quick append insertion', () => {
  test('stays before the next heading of the same level', () => {
    const nested = `= Quick Note
== Today
- Old
== Later
- Keep

= Hosting
`
    expect(appendToSection(nested, 'Quick Note', 'New')).toBe(`= Quick Note
== Today
- Old
== Later
- Keep
- New

= Hosting
`)
  })

  test('reports a missing section', () => {
    expect(() => appendToSection(source, 'Inbox', 'Hi')).toThrow(
      'The section "Inbox" was not found. The note was left unchanged.'
    )
  })

  test('reports a duplicate section', () => {
    const duplicate = `${source}\n= Quick Note\n-\n`
    expect(() => appendToSection(duplicate, 'Quick Note', 'Hi')).toThrow(
      'More than one "Quick Note" section exists. The note was left unchanged.'
    )
  })
})

describe('share insertion', () => {
  test('fills a trailing empty bullet with plain text', () => {
    expect(appendToEnd('= Ideas\n+ First\n+\n', 'Second')).toBe('= Ideas\n+ First\nSecond\n')
    expect(appendToEnd(source, 'From a shared link')).toBe(`#title[Ideas]

= Quick Note

-

= Hosting
- Local AI via Framework desktop

From a shared link
`)
  })

  test('keeps shared continuation lines without adding bullets or indent', () => {
    expect(appendToEnd('= Ideas\n\n', 'Buy milk\nCall Ana')).toBe('= Ideas\n\nBuy milk\nCall Ana\n')
  })

  test('separates a snippet that replaces a trailing placeholder after prose', () => {
    expect(appendToEnd('Existing paragraph\n-\n', 'Shared paragraph')).toBe(
      'Existing paragraph\n\nShared paragraph\n'
    )
    expect(appendToEnd('= Ideas\r\n', 'Hi')).toBe('= Ideas\r\n\r\nHi\r\n')
  })

  test('escapes Typst markup in shared text', () => {
    expect(appendToEnd('= Ideas\n', '- item $5 // https://example.com')).toBe(
      '= Ideas\n\n\\- item \\$5 \\/\\/ https:\\/\\/example.com\n'
    )
  })
  test('escapes numbered list items in shared text', () => {
    expect(appendToEnd('= Ideas\n', '1. First\n10. Tenth')).toBe(
      '= Ideas\n\n\\1. First\n\\10. Tenth\n'
    )
  })

  test('rejects empty text', () => {
    expect(() => appendToEnd('= Ideas\n', ' \n')).toThrow('Write something to append first.')
  })
})
