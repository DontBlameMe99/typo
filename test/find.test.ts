import { expect, test } from 'bun:test'
import { findFirst, findMatches, findSelections, initialFindSelection } from '../src/app/find'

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

test('clamps an out-of-range requested line into the source', () => {
  expect(initialFindSelection('a\nb', 5, '')).toEqual({
    selection: { start: 2, end: 3 },
    matchIndex: undefined,
  })
  expect(initialFindSelection('a\nb', -1, '')?.selection).toEqual({ start: 0, end: 1 })
})

test('returns source offsets when lowercasing changes length', () => {
  expect(findFirst('İxABC', 'abc')).toEqual({ start: 2, end: 5 })
  expect(findMatches('İxABCabc', 'abc')).toEqual([2, 5])
  expect(findMatches('aaaa', 'aa')).toEqual([0, 2])
})

test('selection spans cover the matched source characters', () => {
  expect(findSelections('i̇x', 'İ')).toEqual([{ start: 0, end: 2 }])
  expect(findSelections('İx', 'i̇')).toEqual([{ start: 0, end: 1 }])
})

test('returns source offsets for length-preserving non-ASCII text', () => {
  expect(findSelections('😀 Café ABC', 'abc')).toEqual([{ start: 8, end: 11 }])
  expect(findFirst('ΟΣ abc', 'ABC')).toEqual({ start: 3, end: 6 })
})
