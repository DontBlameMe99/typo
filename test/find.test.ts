import { expect, test } from 'bun:test'
import { initialFindSelection } from '../src/app/find'

test('selects a match on the requested line and counts earlier matches', () => {
  const source = 'Three one\ntwo THREE'
  expect(initialFindSelection(source, 2, 'three')).toEqual({
    selection: { start: 14, end: 19 },
    matchIndex: 1,
  })
  expect(initialFindSelection('first\nsecond', 2, 'none')).toEqual({
    selection: { start: 6, end: 12 },
    matchIndex: undefined,
  })
})
