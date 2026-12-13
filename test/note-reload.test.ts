import { expect, test } from 'bun:test'
import { noteReload } from '../src/note-reload'

test('an unchanged file needs no reload', () => {
  expect(noteReload('same', 'same', 'same')).toBe('none')
  expect(noteReload('base', 'base', 'typed since')).toBe('none')
})

test('a clean editor adopts the disk version', () => {
  expect(noteReload('base\nappended', 'base', 'base')).toBe('adopt')
})

test('an editor already matching disk adopts it as the saved copy', () => {
  expect(noteReload('written elsewhere', 'base', 'written elsewhere')).toBe('adopt')
})

test('a diverged editor is a conflict, never an adopt', () => {
  expect(noteReload('base\nexternal', 'base', 'base local edit')).toBe('conflict')
})
