import { describe, expect, test } from 'bun:test'
import type { Note, Vault } from '../../src/model/types'
import {
  CARD_HEIGHT,
  CHIP_HEIGHT,
  type LibraryRow,
  layoutRows,
  ROW_GAP,
  rowLayout,
  sortedNoteRows,
} from '../../src/vault/library-rows'

const vault: Vault = { uri: 'content://vault', name: 'Vault' }

function note(path: string, title: string, modifiedAt = 0): Note {
  return { path, uri: `${vault.uri}/document/${path}`, title, source: '', modifiedAt }
}

describe('sortedNoteRows', () => {
  test('re-sorts when a note changed and keeps the other rows', () => {
    const rows = new Map()
    const stable = note('a.typ', 'Alpha')
    const first = sortedNoteRows(rows, '', [stable, note('b.typ', 'Beta')], 'name-asc')
    const second = sortedNoteRows(rows, '', [stable, note('b.typ', 'Aardvark')], 'name-asc')
    expect(second).not.toBe(first)
    expect(second.map((row) => row.result.note.title)).toEqual(['Aardvark', 'Alpha'])
    expect(second[1]).toBe(first[0])
  })
})

describe('layoutRows', () => {
  const chip: LibraryRow = { kind: 'folders', key: 'folders:', items: [] }
  const card: LibraryRow = { kind: 'note', key: 'note:a', result: { note: note('a.typ', 'A') } }

  test('keeps the length of each row kind in getItemLayout', () => {
    const space: LibraryRow = { kind: 'space', key: 'space:', height: 12 }
    const layout = layoutRows([space, chip, card])
    expect(rowLayout(layout, 0)).toEqual({ length: 12, offset: 0, index: 0 })
    expect(rowLayout(layout, 1).length).toBe(CHIP_HEIGHT + ROW_GAP)
    expect(rowLayout(layout, 1).offset).toBe(12)
    expect(rowLayout(layout, 2).length).toBe(CARD_HEIGHT + ROW_GAP)
    expect(rowLayout(layout, 2).offset).toBe(12 + CHIP_HEIGHT + ROW_GAP)
  })
})
