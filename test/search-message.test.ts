import { expect, test } from 'bun:test'
import { type SearchMessage, searchMessage } from '../src/search/protocol'

test('boot and error messages are read without a query id', () => {
  expect(searchMessage('{"type":"boot"}')).toEqual({ type: 'boot' })
  expect(searchMessage('{"type":"boot","id":1}')).toEqual({ type: 'boot' })
  expect(searchMessage('{"type":"error","message":"Broken"}')).toEqual({
    type: 'error',
    id: undefined,
    message: 'Broken',
  })
  expect(searchMessage('{"type":"error","id":null}')).toEqual({
    type: 'error',
    id: undefined,
    message: undefined,
  })
  expect(searchMessage('{"type":"error","id":3,"message":"Stopped"}')).toEqual({
    type: 'error',
    id: 3,
    message: 'Stopped',
  })
  expect(searchMessage('{"type":"error","id":"3"}')).toBeNull()
})

test('results need a numeric id and a hit with a path for each result', () => {
  const message: SearchMessage = {
    type: 'results',
    id: 2,
    results: [{ path: 'a.typ', line: 3, snippet: 'hi' }],
  }
  expect(searchMessage(JSON.stringify(message))).toEqual(message)
  expect(searchMessage('{"type":"results","id":2,"results":[]}')).toEqual({
    type: 'results',
    id: 2,
    results: [],
  })
  expect(searchMessage('{"type":"results","id":2,"results":[{"path":"a.typ"}]}')).toEqual({
    type: 'results',
    id: 2,
    results: [{ path: 'a.typ' }],
  })
})

test('a malformed results payload throws so the host reports it', () => {
  for (const invalid of [
    { type: 'results', id: 2, results: 'a.typ' },
    { type: 'results', id: 2, results: [{ line: 1 }] },
    { type: 'results', id: 2, results: [{ path: 2 }] },
    { type: 'results', id: 2, results: [null] },
    { type: 'results', id: 2, results: ['a.typ'] },
  ])
    expect(() => searchMessage(JSON.stringify(invalid))).toThrow()
})

test('a results payload without a usable id is ignored', () => {
  for (const ignored of [
    { type: 'results', id: '2', results: [] },
    { type: 'results', results: [] },
  ])
    expect(searchMessage(JSON.stringify(ignored))).toBeNull()
})

test('unrecognized messages are ignored', () => {
  for (const value of [1, 'boot', [], {}, { type: 'other' }])
    expect(searchMessage(JSON.stringify(value))).toBeNull()
})

test('a payload that is not JSON still throws for the host to report', () => {
  expect(() => searchMessage('{')).toThrow()
  expect(() => searchMessage('null')).toThrow()
})
