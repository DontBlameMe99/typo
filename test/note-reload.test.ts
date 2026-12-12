import { expect, test } from 'bun:test'
import { noteReload } from '../src/note-reload'

test('an unchanged file needs no reload', () => {
  expect(noteReload('same', 'same', 'same')).toBe('none')
  expect(noteReload('base', 'base', 'typed since')).toBe('none')
})

test('a clean editor adopts the disk version', () => {
  // A tile append lands behind an editor with no unsaved edits: take it.
  expect(noteReload('base\nappended', 'base', 'base')).toBe('adopt')
})

test('an editor already matching disk adopts it as the saved copy', () => {
  expect(noteReload('written elsewhere', 'base', 'written elsewhere')).toBe('adopt')
})

test('a diverged editor is a conflict, never an adopt', () => {
  // Both sides moved from the saved base. Adopting either way would drop
  // one side silently, so the save guard must keep refusing.
  expect(noteReload('base\nexternal', 'base', 'base local edit')).toBe('conflict')
})
