import { describe, expect, test } from 'bun:test'
import { autoEdit } from '../../src/editor/typing'

const next = (line: string) => {
  const edit = autoEdit(line, line.length, '\n')
  if (!edit) throw new Error(`No list edit for ${line}`)
  expect(edit.cursor).toBe(edit.from + edit.insert.length)
  return line.slice(0, edit.from) + edit.insert + line.slice(edit.to)
}

const applyEdit = (line: string, edit: ReturnType<typeof autoEdit>) => {
  if (!edit) throw new Error(`No edit for ${line}`)
  return line.slice(0, edit.from) + edit.insert + line.slice(edit.to)
}

describe('Typst typing', () => {
  test('increments an ordered marker beyond float precision', () => {
    expect(next('999999999999999999999. item')).toBe(
      '999999999999999999999. item\n1000000000000000000000. '
    )
    expect(autoEdit('\u{1D538}x', 1, '`')).toBeNull()
    expect(autoEdit('abc', 99, '`')).toBeNull()
    expect(autoEdit('abc', -1, '`')).toBeNull()
    expect(autoEdit('abc', 1.5, '`')).toBeNull()
  })

  test('ignores lines that are not list items', () => {
    expect(autoEdit('-not a list', 11, '\n')).toBeNull()
  })

  test('pairs backticks and quotes around the caret', () => {
    expect(autoEdit('code ', 5, '`')).toEqual({ from: 5, to: 5, insert: '``', cursor: 6 })
  })

  test('types over the closing half of a pair', () => {
    expect(autoEdit('`x`', 2, '`')).toEqual({ from: 2, to: 3, insert: '`', cursor: 3 })
  })

  test('turns a backtick pair into a fence on the second backtick', () => {
    expect(autoEdit('``', 1, '`')).toEqual({ from: 0, to: 2, insert: '``````', cursor: 3 })
    expect(autoEdit('see `` here', 5, '`')).toEqual({
      from: 4,
      to: 6,
      insert: '``````',
      cursor: 7,
    })
    expect(autoEdit('``', 2, '`')).toEqual({ from: 2, to: 2, insert: '`', cursor: 3 })
    expect(autoEdit('````', 2, '`')).toEqual({ from: 2, to: 3, insert: '`', cursor: 3 })
  })

  test('keeps an unchecked box on the next task item', () => {
    expect(next('- [ ] done task')).toBe('- [ ] done task\n- [ ] ')
    expect(next('  - [X] done task')).toBe('  - [X] done task\n  - [ ] ')
    expect(next('1. [ ] first task')).toBe('1. [ ] first task\n2. [ ] ')
    expect(next('- [y] not a box')).toBe('- [y] not a box\n- ')
  })

  test('ends the list on an empty task item', () => {
    expect(autoEdit('- [ ] ', 6, '\n')).toEqual({ from: 0, to: 6, insert: '', cursor: 0 })
    expect(autoEdit('  - [x] ', 8, '\n')).toEqual({ from: 2, to: 8, insert: '', cursor: 2 })
  })

  test('a typed marker replaces the auto-inserted marker', () => {
    expect(autoEdit('- ', 2, '- nested')).toEqual({
      from: 0,
      to: 2,
      insert: '- nested',
      cursor: 8,
    })
    expect(applyEdit('- [ ] ', autoEdit('- [ ] ', 6, '3. item'))).toBe('3. item')
    expect(autoEdit('- -', 3, ' ')).toEqual({ from: 0, to: 3, insert: '- ', cursor: 2 })
    expect(autoEdit('1. 1', 4, '.')).toEqual({ from: 0, to: 4, insert: '1.', cursor: 2 })
    expect(autoEdit('- b.', 4, ' ')).toEqual({ from: 0, to: 4, insert: 'b. ', cursor: 3 })
    expect(applyEdit('- ', autoEdit('- ', 2, 'aa. item'))).toBe('aa. item')
    expect(autoEdit('- aa', 4, '.')).toEqual({ from: 0, to: 4, insert: 'aa.', cursor: 3 })
    expect(applyEdit('- -', autoEdit('- -', 3, ' '))).toBe('- ')
  })

  test('plain typing after an auto-inserted marker is unchanged', () => {
    expect(autoEdit('- ', 2, 'hello')).toBeNull()
    expect(autoEdit('- ', 2, 'x')).toBeNull()
    expect(autoEdit('-   -', 5, ' ')).toBeNull()
    expect(autoEdit('- apple', 7, '.')).toBeNull()
    expect(autoEdit('- apple.', 8, ' ')).toBeNull()
  })

  test('continues alpha enums and increments the label', () => {
    expect(next('a. first')).toBe('a. first\nb. ')
    expect(next('  y. twenty-fifth')).toBe('  y. twenty-fifth\n  z. ')
    expect(next('z. last')).toBe('z. last\naa. ')
    expect(next('B. second')).toBe('B. second\nC. ')
    expect(next('aa. item')).toBe('aa. item\nab. ')
    expect(autoEdit('Mr. Smith went home', 19, '\n')).toBeNull()
    expect(autoEdit('Hello. World is big', 19, '\n')).toBeNull()
  })

  test('continues term lists and ends an empty term', () => {
    expect(next('/ Term: definition')).toBe('/ Term: definition\n/ ')
    expect(next('  / Term: definition')).toBe('  / Term: definition\n  / ')
    expect(autoEdit('/ ', 2, '\n')).toEqual({ from: 0, to: 2, insert: '', cursor: 0 })
    expect(autoEdit('a. ', 3, '\n')).toEqual({ from: 0, to: 3, insert: '', cursor: 0 })
    expect(autoEdit('/path/to/file', 13, '\n')).toBeNull()
    expect(autoEdit('/ just a slash', 14, '\n')).toBeNull()
  })

  test('pairs the new delimiters around the caret', () => {
    expect(autoEdit('ab', 2, '**')).toBeNull()
    expect(autoEdit('ab', 2, ')')).toBeNull()
  })

  test('types over the closing delimiter', () => {
    // Typing the closer itself steps over it instead of duplicating it.
    expect(autoEdit('(foo)', 4, ')')).toEqual({ from: 4, to: 5, insert: ')', cursor: 5 })
    expect(autoEdit('[foo]', 4, ']')).toEqual({ from: 4, to: 5, insert: ']', cursor: 5 })
    expect(applyEdit('(foo)', autoEdit('(foo)', 4, ')'))).toBe('(foo)')
  })
})
