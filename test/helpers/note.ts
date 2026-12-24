import type { Note } from '../../src/model/types'

export function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    uri: 'content://one',
    path: 'one.typ',
    title: 'One',
    source: '= One',
    modifiedAt: null,
    ...overrides,
  }
}
