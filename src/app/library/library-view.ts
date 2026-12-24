import type { Note } from '../../model/types'
import type { NoteSort } from '../../vault/core'
import {
  type FolderRowItem,
  type FolderRowsCache,
  type LibraryRow,
  layoutRows,
  ROW_GAP,
  type RowLayout,
  rowLayout,
  sortedNoteRows,
} from '../../vault/library-rows'
import {
  EMPTY_FOLDERS,
  EMPTY_NOTES,
  LIBRARY_LIST_TOP,
  LIBRARY_PARENT_HEIGHT,
  parentFolder,
} from '../shared'

type LibraryView = {
  path: string
  current: boolean
  rows: LibraryRow[]
  getItemLayout: (_: unknown, index: number) => RowLayout & { index: number }
  empty: boolean
}

// Notes and folders both group by their parent path for the library views.
// Insertion order of the map and of each group follows the input order.
export function groupByParent<T>(
  items: readonly T[],
  pathOf: (item: T) => string
): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const parent = parentFolder(pathOf(item))
    const list = map.get(parent)
    if (list) list.push(item)
    else map.set(parent, [item])
  }
  return map
}

export function buildLibraryViews(
  folderStack: string[],
  folder: string,
  foldersByParent: Map<string, FolderRowItem[]>,
  notesByFolder: Map<string, Note[]>,
  starPaths: Set<string>,
  folderRows: FolderRowsCache,
  sort: NoteSort
): LibraryView[] {
  const currentIndex = folderStack.lastIndexOf(folder)
  return folderStack.map((path, index) => {
    const current = index === currentIndex
    const childFolders = foldersByParent.get(path) ?? EMPTY_FOLDERS
    const starFolders = childFolders.filter((entry) => starPaths.has(entry.path))
    const restFolders = childFolders.filter((entry) => !starPaths.has(entry.path))
    const sorted = sortedNoteRows(folderRows, path, notesByFolder.get(path) ?? EMPTY_NOTES, sort)
    const starred = sorted.filter((row) => starPaths.has(row.result.note.path))
    const notes = sorted.filter((row) => !starPaths.has(row.result.note.path))
    const rows: LibraryRow[] = []
    const orderedFolders = [...starFolders, ...restFolders]
    if (orderedFolders.length > 0 || sorted.length > 0) {
      rows.push({ kind: 'space', key: 'space:top', height: 6 })
    }
    let separated = false
    if (orderedFolders.length > 0) {
      for (let index = 0; index < orderedFolders.length; index += 2) {
        rows.push({
          kind: 'folders',
          key: `folders:${path}:${index}`,
          items: orderedFolders.slice(index, index + 2),
        })
      }
      separated = true
    }
    if (starred.length > 0) {
      if (separated) rows.push({ kind: 'space', key: 'space:starred', height: 14 })
      for (const row of starred) {
        rows.push({
          kind: 'note',
          key: `starred:${row.result.note.path}:${row.result.note.uri}`,
          result: row.result,
        })
      }
      separated = true
    }
    if (notes.length > 0) {
      if (separated) rows.push({ kind: 'space', key: 'space:notes', height: 14 })
      for (const row of notes) {
        rows.push({
          kind: 'note',
          key: `note:${row.result.note.path}:${row.result.note.uri}`,
          result: row.result,
        })
      }
    }
    const layout = layoutRows(rows)
    const above = LIBRARY_LIST_TOP + (path ? LIBRARY_PARENT_HEIGHT + ROW_GAP : 0)
    return {
      path,
      current,
      rows,
      getItemLayout: (_: unknown, index: number) => {
        const frame = rowLayout(layout, index)
        return { ...frame, offset: frame.offset + above }
      },
      empty: orderedFolders.length === 0 && sorted.length === 0,
    }
  })
}
