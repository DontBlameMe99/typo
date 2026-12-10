import { expect, test } from 'bun:test'
import { searchMessage } from '../src/search/protocol'

test('a malformed results payload throws so the host reports it', () => {
  for (const invalid of [
    { type: 'results', id: 2, results: 'a.typ' },
    { type: 'results', id: 2, results: [{ line: 1 }] },
  ])
    expect(() => searchMessage(JSON.stringify(invalid))).toThrow()
})
