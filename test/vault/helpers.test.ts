import { beforeEach, expect, test } from 'bun:test'
import {
  addFile,
  appendToNoteAtPath,
  boundedMap,
  documentName,
  files,
  listingStamp,
  loadStarsSync,
  newFolderName,
  readQuickAppendTarget,
  resetFixture,
  retryOnce,
  root,
  sharedTypName,
  sharedTypSource,
  storeQuickAppendTarget,
  storeStars,
  vault,
} from '../helpers/vault'

beforeEach(resetFixture)

test('a malformed percent escape reports the unsupported-name error', () => {
  expect(() => documentName('file:///x/document/100%.typ')).toThrow('unsupported document name')
})

test('listing stamps require a finite size', () => {
  expect(listingStamp({ modificationTime: 5, size: Number.NaN } as never)).toBeUndefined()
  expect(
    listingStamp({ modificationTime: 5, size: Number.POSITIVE_INFINITY } as never)
  ).toBeUndefined()
  expect(listingStamp({ modificationTime: 5, size: 10 } as never)).toBe('5:10')
})

test('boundedMap still runs every item at zero or NaN concurrency', async () => {
  const seen: number[] = []
  const work = async (value: number) => {
    seen.push(value)
    return value * 2
  }
  expect(await boundedMap([1, 2], work, 0)).toEqual([2, 4])
  expect(await boundedMap([3], work, Number.NaN)).toEqual([6])
  expect(seen).toEqual([1, 2, 3])
})

test('a throwing retry checker keeps the original read error', async () => {
  await expect(
    retryOnce(
      async () => {
        throw new Error('orig boom')
      },
      () => {
        throw new Error('checker boom')
      }
    )
  ).rejects.toThrow('orig boom')
})

test('storing stars deletes the legacy favorites file', async () => {
  await storeStars(vault, ['old.typ'])
  const main = [...files.keys()].find((path) => path.includes('typo-stars/')) ?? ''
  const legacyUri = main.replace('typo-stars/', 'typo-favorites/')
  files.set(legacyUri, {
    source: JSON.stringify({ version: 1, vault: root, favorites: ['legacy.typ'] }),
  })
  await storeStars(vault, [])
  expect(files.has(legacyUri)).toBe(false)
  expect(loadStarsSync(vault)).toEqual([])
})

test('appending into a reserved directory is refused', async () => {
  addFile('style/lib.typ', '= Inbox\n')
  await expect(appendToNoteAtPath(vault, 'style/lib.typ', 'Inbox', 'x')).rejects.toThrow('reserved')
})

test('quick append targets must pass the vault and path checks', async () => {
  await expect(
    storeQuickAppendTarget({
      vaultUri: 'content://com.evil/tree/x',
      notePath: 'a.typ',
      section: 'S',
    })
  ).rejects.toThrow('invalid')
  await expect(
    storeQuickAppendTarget({ vaultUri: root, notePath: 'style/lib.typ', section: 'S' })
  ).rejects.toThrow('invalid')
  await expect(
    storeQuickAppendTarget({ vaultUri: root, notePath: '.hidden/a.typ', section: 'S' })
  ).rejects.toThrow('invalid')
  await storeQuickAppendTarget({ vaultUri: root, notePath: 'notes/a.typ', section: ' Inbox ' })
  expect(readQuickAppendTarget()).toEqual({
    vaultUri: root,
    notePath: 'notes/a.typ',
    section: 'Inbox',
  })
})

test('lone surrogates get the friendly name errors', () => {
  expect(() => newFolderName('\uD800')).toThrow('folder name')
  expect(() => sharedTypName('\uD800.typ')).toThrow('safe name')
})

test('shared sources reject C1 control characters', () => {
  expect(() => sharedTypSource(new TextEncoder().encode('a\u0085b'))).toThrow('plain text')
})
