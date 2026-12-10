import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { sha256 } from '../src/hash'

const reference = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

test('sha256 hashes UTF-8 source bytes like sha256sum', () => {
  for (const source of [
    '#title[Garden plans]\n\nWater the tomatoes on Tuesday.\n',
    '\uFEFF#title[📝 Café]\r\nÜber das Lernen.\r\n',
    '#set text(font: "Libertinus Serif")\n$ sum_(n=0)^infinity x^n $\n',
  ])
    expect(sha256(source)).toBe(reference(source))
  expect(sha256('x'.repeat(200_000))).toBe(reference('x'.repeat(200_000)))
})
