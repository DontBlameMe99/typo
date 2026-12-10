import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fc from 'fast-check'
import { findFirst, findMatches, initialFindSelection } from '../src/app/find'
import { fingerprint, fingerprintAsync } from '../src/compiler/fingerprint'
import { sha256 } from '../src/hash'
import { foldSearchText, isAsciiText } from '../src/text'
import { escapeTypstText } from '../src/typst-escape'
import { inlineJson } from '../src/web-page'

// Generalizations of the example tests for the text primitives every other
// module builds on: hashing must match the standard at any length, folding
// must be stable, escaped text must decode back to the input, and find must
// agree with a naive scan. Fixed seeds keep failures reproducible.

const run = { numRuns: 200, seed: 20261210 } as const
const reference = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

describe('sha256', () => {
  test('matches Node crypto for arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        expect(sha256(value)).toBe(reference(value))
        expect(sha256(value)).toMatch(/^[0-9a-f]{64}$/)
      }),
      run
    )
  })

  test('matches Node crypto at the padding and block boundaries', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 65_536),
        fc.string({ minLength: 1, maxLength: 4 }),
        (length, unit) => {
          const value = unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
          expect(value.length).toBe(length)
          expect(sha256(value)).toBe(reference(value))
        }
      ),
      run
    )
  })
})

describe('compiler fingerprint', () => {
  test('async and sync agree, including across the 64K chunk boundary', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.string(),
          fc
            .record({
              head: fc.string({ maxLength: 20 }),
              fill: fc.constantFrom('a', 'é', '📝', '\uD83D', 'x'),
              tail: fc.string({ maxLength: 20 }),
              pad: fc.integer({ min: 65_520, max: 65_560 }),
            })
            .map(({ head, fill, tail, pad }) => head + fill.repeat(pad) + tail)
        ),
        async (value) => {
          expect(await fingerprintAsync(value)).toBe(fingerprint(value))
          // Interleaved calls share no state.
          expect(fingerprint(value)).toBe(fingerprint(value))
        }
      ),
      run
    )
  })

  test('changing any sampled position changes the fingerprint', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 300 }),
        fc.integer({ min: 0, max: 299 }),
        (value, at) => {
          fc.pre(at < [...value].length)
          const chars = [...value]
          const flipped = chars.map((char, index) => (index === at ? `${char}‡` : char)).join('')
          expect(fingerprint(flipped)).not.toBe(fingerprint(value))
        }
      ),
      run
    )
  })
})

describe('ascii detection and search folding', () => {
  const alphabet = 'abcXYZ019 àâéîôüñçßæøåĀāĂăÁÉ́̂'

  test('isAsciiText agrees with a code point oracle across lengths', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(fc.string({ maxLength: 40 }), fc.string({ minLength: 100, maxLength: 300 })),
          {
            minLength: 1,
            maxLength: 6,
          }
        ),
        (values) => {
          // In sequence, so a reused scratch buffer sized by an earlier long
          // string cannot leak into a later short one.
          for (const value of values)
            expect(isAsciiText(value)).toBe(
              [...value].every((char) => (char.codePointAt(0) ?? 0x110000) <= 0x7f)
            )
        }
      ),
      run
    )
  })

  test('folding is idempotent, lowercase, and mark free for Latin text', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...alphabet), { maxLength: 60 }), (chars) => {
        const value = chars.join('')
        const folded = foldSearchText(value)
        expect(foldSearchText(folded)).toBe(folded)
        expect(folded).toBe(folded.toLowerCase())
        expect(/\p{M}/u.test(folded)).toBe(false)
        if (isAsciiText(value)) expect(folded).toBe(value.toLowerCase())
        if (isAsciiText(value)) expect(foldSearchText(value, true)).toBe(value.toLowerCase())
      }),
      run
    )
  })

  test('a string of only combining marks folds to empty', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('́', '̂', '̃', '̧'), { minLength: 1, maxLength: 20 }),
        (marks) => {
          expect(foldSearchText(marks.join(''))).toBe('')
        }
      ),
      run
    )
  })
})

describe('escapeTypstText', () => {
  const specials = '\\/[]{}#*_+=~`@<>$-t1. \n'

  test('decoding the escaped output reproduces the input', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...specials), { maxLength: 80 }), (chars) => {
        const value = chars.join('')
        const escaped = escapeTypstText(value)
        expect(escaped.replace(/\\(.)/gsu, '$1')).toBe(value)
        // No numbered list survives unescaped at a line start.
        expect(/^[ \t]*\d+[.)](\s|$)/mu.test(escaped)).toBe(false)
      }),
      run
    )
  })

  test('every special character in the output is escaped', () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        const escaped = escapeTypstText(value)
        expect(escaped.replace(/\\(.)/gsu, '$1')).toBe(value)
      }),
      run
    )
  })
})

describe('find', () => {
  const word = fc.array(fc.constantFrom('a', 'A', 'b', 'B', ' '), { maxLength: 24 })
  const query = fc.array(fc.constantFrom('a', 'A', 'b', ' '), { maxLength: 5 })

  test('matches are the greedy non-overlapping scan of the folded text', () => {
    fc.assert(
      fc.property(word, query, (sourceChars, queryChars) => {
        const source = sourceChars.join('')
        const needle = queryChars.join('')
        const matches = findMatches(source, needle)
        if (!needle) {
          expect(matches).toEqual([])
          expect(findFirst(source, needle)).toBeUndefined()
          return
        }
        const foldedSource = source.toLowerCase()
        const foldedNeedle = needle.toLowerCase()
        const oracle: number[] = []
        for (let at = foldedSource.indexOf(foldedNeedle); at >= 0; ) {
          oracle.push(at)
          at = foldedSource.indexOf(foldedNeedle, at + foldedNeedle.length)
        }
        expect(matches).toEqual(oracle)
        for (let index = 0; index < matches.length; index++) {
          const at = matches[index]
          expect(source.slice(at, at + needle.length).toLowerCase()).toBe(foldedNeedle)
          if (index > 0) expect(at).toBeGreaterThanOrEqual(matches[index - 1] + needle.length)
        }
        expect(findFirst(source, needle)).toEqual(
          matches.length ? { start: matches[0], end: matches[0] + needle.length } : undefined
        )
      }),
      run
    )
  })

  test('initialFindSelection picks the match on the line or the whole line', () => {
    fc.assert(
      fc.property(
        fc.array(fc.array(fc.constantFrom('a', 'A', 'b', ' '), { maxLength: 10 }), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.integer({ min: 1, max: 5 }),
        query,
        (linesChars, lineNumber, queryChars) => {
          fc.pre(lineNumber <= linesChars.length)
          const source = linesChars.map((line) => line.join('')).join('\n')
          const needle = queryChars.join('')
          const result = initialFindSelection(source, lineNumber, needle)
          expect(result).toBeDefined()
          if (!result) return
          const lines = source.split('\n')
          const lineStart =
            lines.slice(0, lineNumber - 1).join('\n').length + (lineNumber > 1 ? 1 : 0)
          const line = lines[lineNumber - 1]
          const at = needle ? line.toLowerCase().indexOf(needle.toLowerCase()) : -1
          if (at >= 0) {
            expect(result.selection).toEqual({
              start: lineStart + at,
              end: lineStart + at + needle.length,
            })
            const before =
              source.slice(0, result.selection.start).toLowerCase().split(needle.toLowerCase())
                .length - 1
            expect(result.matchIndex).toBe(before)
          } else {
            expect(result.selection).toEqual({ start: lineStart, end: lineStart + line.length })
            expect(result.matchIndex).toBeUndefined()
          }
        }
      ),
      run
    )
  })
})

function hasNegZero(value: unknown): boolean {
  if (Object.is(value, -0)) return true
  if (Array.isArray(value)) return value.some(hasNegZero)
  if (value && typeof value === 'object') return Object.values(value).some(hasNegZero)
  return false
}
describe('inlineJson', () => {
  test('round trips through JSON.parse with no raw markup or line separators', () => {
    fc.assert(
      fc.property(
        fc.jsonValue().filter((value) => !hasNegZero(value)),
        (value) => {
          const text = inlineJson(value)
          expect(JSON.parse(text)).toEqual(value)
          expect(text.includes('<')).toBe(false)
          expect(text.includes('\u2028')).toBe(false)
          expect(text.includes('\u2029')).toBe(false)
        }
      ),
      run
    )
  })
})
