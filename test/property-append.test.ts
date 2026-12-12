import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { appendToEnd, appendToSection, listHeadings } from '../src/append'
import { autoEdit } from '../src/editor/typing'
import { escapeTypstText } from '../src/typst-escape'

// Quick-append insertion and editor auto-edit properties. The document
// generator builds sections with known bullets, placeholders, and following
// headings, so the insertion point and marker can be asserted exactly
// instead of sampled from examples.

const run = { numRuns: 200, seed: 20261210 } as const

const word = fc
  .array(fc.constantFrom('alpha', 'beta', '55', 'café', 'x'), {
    minLength: 1,
    maxLength: 3,
  })
  .map((parts) => parts.join(' '))

const sectionDoc = fc
  .record({
    level: fc.integer({ min: 1, max: 3 }),
    section: fc.constantFrom('Inbox', 'Notes', 'Log 2'),
    indent: fc.constantFrom('', ' ', '  ', '\t'),
    marker: fc.constantFrom('-', '+', '*'),
    lastKind: fc.constantFrom('bullet', 'empty', 'prose', 'none'),
    deeper: fc.boolean(),
    entryLines: fc.array(word, { minLength: 1, maxLength: 3 }),
    crlf: fc.boolean(),
  })
  .map(({ level, section, indent, marker, lastKind, deeper, entryLines, crlf }) => {
    const lines = ['#title[Doc]', 'intro prose', `${'='.repeat(level)} ${section}`]
    if (deeper) lines.push(`${'='.repeat(level + 1)} Subsection`)
    if (lastKind === 'bullet') lines.push(`${indent}${marker} existing item`)
    else if (lastKind === 'empty') lines.push(`${indent}${marker}`)
    else if (lastKind === 'prose') lines.push('plain prose line')
    const nextLevel = Math.max(1, level - 1)
    lines.push(`${'='.repeat(nextLevel)} Next`)
    lines.push('after prose')
    const expectedMarker = lastKind === 'bullet' || lastKind === 'empty' ? marker : '-'
    const expectedIndent = lastKind === 'bullet' || lastKind === 'empty' ? indent : ''
    return {
      source: lines.join(crlf ? '\r\n' : '\n'),
      lines,
      section,
      entry: entryLines.join('\n'),
      entryLines,
      lastKind,
      lastLine: lastKind === 'none' ? '' : (lines.at(-3) ?? ''),
      expectedFirst: `${expectedIndent}${expectedMarker} ${entryLines[0]}`,
      expectedIndent,
      nextHeading: `${'='.repeat(nextLevel)} Next`,
      crlf,
    }
  })

describe('listHeadings', () => {
  test('headings inside raw fences are invisible and line numbers are exact', () => {
    fc.assert(
      fc.property(word, word, (outside, inside) => {
        const lines = [
          `#title[Doc]`,
          `= ${outside}`,
          '```',
          `= ${inside}`,
          'body',
          '```',
          `== ${inside}`,
        ]
        const headings = listHeadings(lines.join('\n'))
        expect(headings).toEqual([
          { level: 1, text: outside.replace(/\s*=+\s*$/u, '').trim(), line: 1 },
          { level: 2, text: inside.replace(/\s*=+\s*$/u, '').trim(), line: 6 },
        ])
      }),
      run
    )
  })
  expect(listHeadings('=== Heading ===\nbody')).toEqual([{ level: 3, text: 'Heading', line: 0 }])
})

describe('appendToSection', () => {
  test('inserts one marked entry after the last content of the section', () => {
    fc.assert(
      fc.property(sectionDoc, (doc) => {
        const result = appendToSection(doc.source, doc.section, doc.entry)
        const newline = doc.crlf ? '\r\n' : '\n'
        if (doc.crlf) {
          expect(result).toContain('\r\n')
          expect(result.replace(/\r\n/gu, '')).not.toContain('\n')
        }
        const out = result.split(newline)
        const at = out.indexOf(doc.expectedFirst)
        expect(at).toBeGreaterThan(-1)
        // Continuation lines indent under the entry text.
        const indent = doc.expectedIndent
        for (const line of doc.entryLines.slice(1)) expect(out).toContain(`${indent}  ${line}`)
        // Everything before the section and after it survives in order.
        const headAt = out.indexOf(doc.lines[2])
        expect(out.slice(0, headAt + 1)).toEqual(doc.lines.slice(0, 3))
        expect(out.indexOf(doc.nextHeading)).toBeGreaterThan(at)
        expect(out.indexOf('after prose')).toBeGreaterThan(out.indexOf(doc.nextHeading))
        if (doc.lastKind === 'empty') {
          // The placeholder bullet is replaced, not kept above the entry.
          const placeholder = doc.lastLine
          expect(out.filter((line) => line === placeholder)).toHaveLength(0)
        } else if (doc.lastKind === 'bullet') {
          expect(out.indexOf(doc.lastLine)).toBeLessThan(at)
        }
        // The section heading appears exactly once in the result.
        expect(out.filter((line) => line === doc.lines[2])).toHaveLength(1)
      }),
      run
    )
  })
})

describe('appendToEnd', () => {
  test('escapes Typst markup, preserves the note, and ends after the entry', () => {
    fc.assert(
      fc.property(
        fc.array(word, { minLength: 1, maxLength: 4 }),
        fc.array(fc.constantFrom('a', '#', '*', '[x]', '1.', '\\', '$'), { maxLength: 10 }),
        fc.boolean(),
        (lines, entryChars, crlf) => {
          const source = `${lines.join('\n')}${crlf ? '\r\n' : '\n'}`
          const entry = entryChars.join('').trim() || 'fallback'
          const result = appendToEnd(source, entry)
          const newline = crlf || source.includes('\r\n') ? '\r\n' : '\n'
          expect(result.endsWith(newline)).toBe(true)
          for (const line of lines) expect(result).toContain(line)
          const expected = escapeTypstText(entry)
          expect(result).toContain(expected)
          expect(result.endsWith(`${expected}${newline}`)).toBe(true)
        }
      ),
      run
    )
  })
})

describe('autoEdit', () => {
  const listLineShape = {
    indent: fc.constantFrom('', ' ', '  ', '\t'),
    marker: fc.constantFrom('-', '+', '9.', '10.', '99.'),
    body: fc.array(fc.constantFrom('a', 'b', ' '), { maxLength: 8 }),
  }

  test('Enter on a list item starts the next item or ends an empty one', () => {
    fc.assert(
      fc.property(
        fc.record({
          indent: listLineShape.indent,
          marker: listLineShape.marker,
          body: listLineShape.body,
          at: fc.integer({ min: 0, max: 30 }),
        }),
        ({ indent, marker, body, at }) => {
          const line = `${indent}${marker} ${body.join('')}`
          // The separator run can grow into a body that starts with spaces, so
          // the marker prefix is whatever the list pattern matches.
          const prefixLength =
            /^([ \t]*)(?:([-+])|(\d+)\.)[ \t]+/u.exec(line)?.[0].length ?? line.length
          const caret = Math.min(at, line.length)
          const got = autoEdit(line, caret, '\n')
          if (caret < prefixLength) {
            expect(got).toBeNull()
            return
          }
          expect(got).not.toBeNull()
          if (!got) return
          if (line.length === prefixLength) {
            expect(got).toEqual({
              from: indent.length,
              to: line.length,
              insert: '',
              cursor: indent.length,
            })
            return
          }
          const nextMarker = marker.endsWith('.') ? `${Number(marker.slice(0, -1)) + 1}.` : marker
          const insert = `\n${indent}${nextMarker} `
          expect(got).toEqual({ from: caret, to: caret, insert, cursor: caret + insert.length })
        }
      ),
      run
    )
  })

  test('task, alpha, and term items continue with the right marker', () => {
    const nextMarkerFor = (marker: string) =>
      marker === 'a.'
        ? 'b.'
        : marker === 'y.'
          ? 'z.'
          : marker === 'A.'
            ? 'B.'
            : marker === '9.'
              ? '10.'
              : marker === '/ Term:'
                ? '/'
                : marker
    fc.assert(
      fc.property(
        fc.record({
          indent: listLineShape.indent,
          marker: fc.constantFrom('-', '+', '9.', 'a.', 'y.', 'A.', '/ Term:'),
          box: fc.constantFrom('', ' [ ]', ' [x]'),
          body: fc.constantFrom('task', 'a b', 'done ', 'x'),
        }),
        ({ indent, marker, box, body }) => {
          // A box after a term marker is body text, not a task box.
          const taskBox = marker === '/ Term:' ? '' : box ? ' [ ]' : ''
          const line = `${indent}${marker === '/ Term:' ? '/ Term:' : marker}${marker === '/ Term:' ? '' : box} ${body}`
          const got = autoEdit(line, line.length, '\n')
          expect(got).not.toBeNull()
          if (!got) return
          const insert = `\n${indent}${nextMarkerFor(marker)}${taskBox} `
          expect(got).toEqual({
            from: line.length,
            to: line.length,
            insert,
            cursor: line.length + insert.length,
          })
        }
      ),
      run
    )
  })

  test('every pair opener pairs at the caret and types over its closer', () => {
    const closers = { '"': '"', '*': '*', _: '_', $: '$', '(': ')', '[': ']' } as const
    fc.assert(
      fc.property(
        word,
        fc.constantFrom(...(Object.keys(closers) as (keyof typeof closers)[])),
        (prefix, opener) => {
          const closer = closers[opener]
          const paired = autoEdit(prefix, prefix.length, opener)
          expect(paired).toEqual({
            from: prefix.length,
            to: prefix.length,
            insert: opener + closer,
            cursor: prefix.length + 1,
          })
          const line = prefix + opener + closer
          const over = autoEdit(line, prefix.length + 1, opener)
          expect(over).toEqual({
            from: prefix.length + 1,
            to: prefix.length + 2,
            insert: closer,
            cursor: prefix.length + 2,
          })
        }
      ),
      run
    )
  })
})
