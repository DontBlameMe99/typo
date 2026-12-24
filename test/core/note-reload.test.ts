import { expect, test } from 'bun:test'
import { noteReload } from '../../src/app/note/note-reload'

test('a clean editor adopts the disk version', () => {
  expect(noteReload('base\nappended', 'base', 'base')).toBe('adopt')
  expect(noteReload('written elsewhere', 'base', 'written elsewhere')).toBe('adopt')
})

test('a diverged editor is a conflict, never an adopt', () => {
  expect(noteReload('same', 'same', 'same')).toBe('none')
  expect(noteReload('base', 'base', 'typed since')).toBe('none')
  expect(noteReload('base\nexternal', 'base', 'base local edit')).toBe('conflict')
})
