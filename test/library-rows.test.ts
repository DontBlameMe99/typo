import { describe, expect, test } from 'bun:test'
import {
  CARD_HEIGHT,
  CHIP_HEIGHT,
  type FolderRowsCache,
  type LibraryRow,
  layoutRows,
  ROW_GAP,
  rowLayout,
  sortedNoteRows,
} from '../src/library-rows'
import type { Note, Vault } from '../src/types'

const vault: Vault = { uri: 'content://vault', name: 'Vault' }

function note(path: string, title: string, modifiedAt = 0): Note {
  return { path, uri: `${vault.uri}/document/${path}`, title, source: '', modifiedAt }
}

function cache(): FolderRowsCache {
  return new Map()
}

describe('sortedNoteRows', () => {
  test('re-sorts when a note changed and keeps the other rows', () => {
    const rows = cache()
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
    const layout = layoutRows([chip, card, card])
    expect(rowLayout(layout, 0).length).toBe(CHIP_HEIGHT + ROW_GAP)
    expect(rowLayout(layout, 1).length).toBe(CARD_HEIGHT + ROW_GAP)
    expect(rowLayout(layout, 2).length).toBe(CARD_HEIGHT + ROW_GAP)
    expect(rowLayout(layout, 2).offset).toBe(CHIP_HEIGHT + ROW_GAP + CARD_HEIGHT + ROW_GAP)
    expect(rowLayout(layout, 2).index).toBe(2)
  })
})
