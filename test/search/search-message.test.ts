import { expect, test } from 'bun:test'
import { searchMessage } from '../../src/search/protocol'

test('a malformed results payload throws so the host reports it', () => {
  for (const invalid of [
    { type: 'results', id: 2, results: 'a.typ' },
    { type: 'results', id: 2, results: [{ line: 1 }] },
  ])
    expect(() => searchMessage(JSON.stringify(invalid))).toThrow()
})

test('message ids must be safe integers', () => {
  expect(searchMessage('{"type":"results","id":1e999,"results":[]}')).toBeNull()
  expect(searchMessage('{"type":"error","id":1e999,"message":"x"}')).toBeNull()
  expect(searchMessage('{"type":"results","id":1.5,"results":[]}')).toBeNull()
})

test('hits keep string paths and drop wrongly typed line and snippet fields', () => {
  expect(
    searchMessage(
      JSON.stringify({
        type: 'results',
        id: 2,
        results: [
          { path: 'a.typ', line: 3, snippet: 'hit' },
          { path: 'b.typ', line: '3', snippet: 9 },
        ],
      })
    )
  ).toEqual({
    type: 'results',
    id: 2,
    results: [{ path: 'a.typ', line: 3, snippet: 'hit' }, { path: 'b.typ' }],
  })
})
