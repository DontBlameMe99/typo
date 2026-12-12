import { type NoteSort, sortNotes } from './core'
import type { Note, SearchResult } from './types'

type NoteRowItem = { kind: 'note'; result: SearchResult }
export type FolderRowItem = { kind: 'folder'; path: string; name: string }

export type LibraryRow =
  | { kind: 'space'; key: string; height: number }
  | { kind: 'folders'; key: string; items: FolderRowItem[] }
  | { kind: 'note'; key: string; result: SearchResult }
export type RowLayout = { length: number; offset: number }

export const SWIPE_CHIP_REVEAL = 96
export const SWIPE_CARD_REVEAL = 120
export const CHIP_HEIGHT = 54
// Two preview lines fill the card: 10dp top and bottom padding, the 24dp
// head, and two 20dp lines in cardRow (styles.ts), less the 1dp borders
// taken out of the bottom padding. One preview line leaves 20dp spare.
export const CARD_HEIGHT = 86
// Title-only search rows: 16dp padding around the 24dp head, same border note.
export const COMPACT_CARD_HEIGHT = 56
export const ROW_GAP = 8

function rowLength(row: LibraryRow): number {
  if (row.kind === 'space') return row.height
  if (row.kind === 'folders') return CHIP_HEIGHT + ROW_GAP
  return CARD_HEIGHT + ROW_GAP
}

export function layoutRows(rows: LibraryRow[]): RowLayout[] {
  const layout = new Array<RowLayout>(rows.length)
  let offset = 0
  for (let index = 0; index < rows.length; index++) {
    const length = rowLength(rows[index])
    layout[index] = { length, offset }
    offset += length
  }
  return layout
}

// The shape FlatList asks getItemLayout for: the row's layout plus its index.
export function rowLayout(layout: RowLayout[], index: number): RowLayout & { index: number } {
  return { ...layout[index], index }
}

const noteResults = new WeakMap<Note, SearchResult>()
const noteRows = new WeakMap<SearchResult, NoteRowItem>()

// Rows keep their identity while their note does, so an edited source does not
// recreate every row and FlatList can skip cells that did not change.
export function noteRow(result: SearchResult): NoteRowItem {
  let row = noteRows.get(result)
  if (!row) {
    row = { kind: 'note', result }
    noteRows.set(result, row)
  }
  return row
}

type FolderRows = { notes: Note[]; sort: NoteSort; rows: NoteRowItem[] }

export type FolderRowsCache = Map<string, FolderRows>

// Reuses the previous rows while a folder's notes are unchanged, so toggling a
// star or running a search does not re-sort the folder.
export function sortedNoteRows(
  cache: FolderRowsCache,
  key: string,
  notes: Note[],
  sort: NoteSort
): NoteRowItem[] {
  const cached = cache.get(key)
  if (cached && cached.sort === sort && sameNotes(cached.notes, notes)) {
    cached.notes = notes
    return cached.rows
  }
  const sorted = sortNotes(notes, sort)
  const rows = new Array<NoteRowItem>(sorted.length)
  for (let index = 0; index < sorted.length; index++) {
    const note = sorted[index]
    let result = noteResults.get(note)
    if (!result) {
      result = { note }
      noteResults.set(note, result)
    }
    rows[index] = noteRow(result)
  }
  cache.set(key, { notes, sort, rows })
  return rows
}

function sameNotes(previous: Note[], next: Note[]): boolean {
  if (previous.length !== next.length) return false
  for (let index = 0; index < next.length; index++)
    if (previous[index] !== next[index]) return false
  return true
}
