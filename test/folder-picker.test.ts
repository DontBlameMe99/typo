import { expect, test } from 'bun:test'
import { allowedFolders } from '../src/app/folder-picker'

test('allowedFolders removes the excluded tree and its descendants only', () => {
  const folders = ['', 'notes', 'notes/archived', 'notes-archive', 'archive/notes']
  expect(allowedFolders(folders, 'notes')).toEqual(['', 'notes-archive', 'archive/notes'])
})
