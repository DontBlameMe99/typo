import type { Note, SearchResult } from '../model/types'
import { type NoteSort, sortNotes } from './core'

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
// Must sum with cardRow in styles.ts. 10dp padding twice, the 24dp
// head, and two 20dp lines, less the 1dp borders.
export const CARD_HEIGHT = 86
export const COMPACT_CARD_HEIGHT = 56
export const ROW_GAP = 8

function rowLength(row: LibraryRow): number {
  if (row.kind === 'space') return Number.isFinite(row.height) ? Math.max(0, row.height) : 0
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

export function rowLayout(layout: RowLayout[], index: number): RowLayout & { index: number } {
  const frame = layout[index]
  return { length: frame?.length ?? 0, offset: frame?.offset ?? 0, index }
}

const noteResults = new WeakMap<Note, SearchResult>()
const noteRows = new WeakMap<SearchResult, NoteRowItem>()

export function noteRow(result: SearchResult): NoteRowItem {
  let row = noteRows.get(result)
  if (!row) {
    row = { kind: 'note', result }
    noteRows.set(result, row)
  }
  return row
}

type NoteFields = {
  titles: string[]
  paths: string[]
  modifiedAts: (number | null)[]
}

type FolderRows = { notes: Note[]; fields: NoteFields; sort: NoteSort; rows: NoteRowItem[] }

export type FolderRowsCache = Map<string, FolderRows>

function snapshotFields(notes: readonly Note[]): NoteFields {
  const titles = new Array<string>(notes.length)
  const paths = new Array<string>(notes.length)
  const modifiedAts = new Array<number | null>(notes.length)
  for (let index = 0; index < notes.length; index++) {
    titles[index] = notes[index].title
    paths[index] = notes[index].path
    modifiedAts[index] = notes[index].modifiedAt
  }
  return { titles, paths, modifiedAts }
}

// Reuses the previous rows while a folder's notes are unchanged, so toggling a
// star or running a search does not re-sort the folder. The cached notes are
// a copy: the caller's array may gain notes in place, and a snapshot of the
// sort fields catches a note edited in place.
export function sortedNoteRows(
  cache: FolderRowsCache,
  key: string,
  notes: Note[],
  sort: NoteSort
): NoteRowItem[] {
  const cached = cache.get(key)
  if (cached && cached.sort === sort && sameNotes(cached, notes)) {
    cached.notes = [...notes]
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
  cache.set(key, { notes: [...notes], fields: snapshotFields(notes), sort, rows })
  return rows
}

function sameNotes(cached: FolderRows, next: readonly Note[]): boolean {
  if (cached.notes.length !== next.length) return false
  for (let index = 0; index < next.length; index++) {
    if (cached.notes[index] !== next[index]) return false
    const note = next[index]
    if (
      cached.fields.titles[index] !== note.title ||
      cached.fields.paths[index] !== note.path ||
      cached.fields.modifiedAts[index] !== note.modifiedAt
    )
      return false
  }
  return true
}
