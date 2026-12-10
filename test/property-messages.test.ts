import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { formatDiagnostic, parseDiagnostics } from '../src/compiler/diagnostics'
import { compilerMessage } from '../src/compiler/message'
import { packageKey, vaultPath } from '../src/compiler/protocol'
import {
  applyEditorChange,
  type EditorChange,
  editorMessage,
  normalizeSource,
} from '../src/editor/protocol'
import { searchMessage } from '../src/search/protocol'

// The worker boundary messages are validation code. These properties fuzz
// the field types around the examples in the message test files and pin the
// editor fast path to the slow JSON path for plain edits.

const run = { numRuns: 200, seed: 20261210 } as const

const jsonValue = fc.jsonValue()
const scalar = fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null))

describe('compilerMessage', () => {
  test('boot and crash never need an id and drop non-string messages', () => {
    fc.assert(
      fc.property(fc.oneof(fc.constant('boot'), fc.constant('crash')), scalar, (type, message) => {
        const got = compilerMessage(JSON.stringify({ type, id: 'x', message }))
        expect(got?.type).toBe(type)
        if (type === 'crash')
          expect(got).toEqual({
            type,
            message: typeof message === 'string' ? message : undefined,
          })
      }),
      run
    )
  })

  test('a string id nulls an error, a null id reads as absent', () => {
    fc.assert(
      fc.property(scalar, scalar, (id, message) => {
        const got = compilerMessage(JSON.stringify({ type: 'error', id, message }))
        if (typeof id === 'number') {
          expect(got).toEqual({
            type: 'error',
            id,
            message: typeof message === 'string' ? message : undefined,
          })
        } else if (id === null) {
          expect(got).toEqual({
            type: 'error',
            id: undefined,
            message: typeof message === 'string' ? message : undefined,
          })
        } else {
          expect(got).toBeNull()
        }
      }),
      run
    )
  })

  test('pdf messages require a numeric id, the PDF prefix, and string dependencies', () => {
    fc.assert(
      fc.property(
        fc.record({
          id: fc.oneof(fc.integer(), fc.string(), fc.constant(null)),
          prefix: fc.oneof(fc.constant('JVBERi0'), fc.string({ maxLength: 8 })),
          deps: fc.array(scalar, { maxLength: 4 }),
        }),
        ({ id, prefix, deps }) => {
          const got = compilerMessage(
            JSON.stringify({ type: 'pdf', id, base64: `${prefix}rest`, dependencies: deps })
          )
          const valid =
            typeof id === 'number' &&
            prefix === 'JVBERi0' &&
            deps.every((dep) => typeof dep === 'string')
          if (valid)
            expect(got).toEqual({ type: 'pdf', id, base64: `${prefix}rest`, dependencies: deps })
          else expect(got).toBeNull()
        }
      ),
      run
    )
  })

  test('diagnostics keep only well-formed issues, in order', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            path: scalar,
            line: fc.oneof(fc.integer({ min: -5, max: 10_000 }), fc.constant(1.5), fc.string()),
            column: fc.oneof(fc.integer({ min: 1, max: 500 }), fc.constant(null)),
            severity: fc.oneof(
              fc.constantFrom('error', 'warning', 'hint'),
              fc.string({ maxLength: 6 })
            ),
            message: scalar,
          }),
          { maxLength: 6 }
        ),
        (issues) => {
          const payload = JSON.stringify({ type: 'diagnostics', id: 7, issues })
          const got = compilerMessage(payload)
          expect(got?.type).toBe('diagnostics')
          if (got?.type !== 'diagnostics') return
          const expected = issues.filter(
            (issue) =>
              typeof issue.path === 'string' &&
              typeof issue.message === 'string' &&
              Number.isSafeInteger(issue.line) &&
              Number.isSafeInteger(issue.column) &&
              (issue.severity === 'error' ||
                issue.severity === 'warning' ||
                issue.severity === 'hint')
          )
          expect(got.issues as unknown[]).toEqual(expected)
          expect(
            compilerMessage(JSON.stringify({ type: 'diagnostics', id: '7', issues }))
          ).toBeNull()
        }
      ),
      run
    )
  })

  test('packages need only a numeric id and an array, unknown types are null', () => {
    fc.assert(
      fc.property(jsonValue, jsonValue, (packages, type) => {
        const got = compilerMessage(JSON.stringify({ type: 'packages', id: 3, packages }))
        if (Array.isArray(packages))
          expect(got as unknown).toEqual({ type: 'packages', id: 3, packages })
        else expect(got).toBeNull()
        const known = ['boot', 'crash', 'error', 'pdf', 'diagnostics', 'packages']
        if (!known.includes(type as string))
          expect(compilerMessage(JSON.stringify({ type }))).toBeNull()
        if (type === 'boot')
          expect(compilerMessage(JSON.stringify({ type }))).toEqual({ type: 'boot' })
        expect(() => compilerMessage('not json')).toThrow()
      }),
      run
    )
  })
})

describe('searchMessage', () => {
  test('results validate every hit or throw for the host to report', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ path: scalar, line: scalar, snippet: scalar }), { maxLength: 5 }),
        (hits) => {
          const text = JSON.stringify({ type: 'results', id: 2, results: hits })
          const allStrings = hits.every((hit) => typeof hit.path === 'string')
          if (allStrings) {
            const got = searchMessage(text)
            expect(got?.type).toBe('results')
            if (got?.type === 'results') {
              expect(got.results).toHaveLength(hits.length)
              hits.forEach((hit, index) => {
                expect(got.results[index].path).toBe(hit.path as string)
                if (typeof hit.line === 'number') expect(got.results[index].line).toBe(hit.line)
                if (typeof hit.snippet === 'string')
                  expect(got.results[index].snippet).toBe(hit.snippet)
              })
            }
          } else {
            expect(() => searchMessage(text)).toThrow('Invalid search results.')
          }
          expect(
            searchMessage(JSON.stringify({ type: 'results', id: '2', results: hits }))
          ).toBeNull()
          expect(searchMessage(JSON.stringify({ type: 'nope' }))).toBeNull()
        }
      ),
      run
    )
  })
})

describe('editorMessage and applyEditorChange', () => {
  const docId = 'note-1.typ'
  const plainInsert = fc
    .array(fc.constantFrom('a', 'b', ' ', 'é', '1', '.', ','), { maxLength: 12 })
    .map((chars) => chars.join(''))
  const edit = fc
    .record({
      from: fc.integer({ min: 0, max: 40 }),
      insert: plainInsert,
    })
    .chain(({ from, insert }) =>
      fc
        .record({ to: fc.integer({ min: from, max: from + 10 }) })
        .map((rest) => ({ from, ...rest, insert }))
    )

  test('a plain change message round trips through editorMessage', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), edit, (session, change) => {
        const text = JSON.stringify({ type: 'change', documentId: docId, session, change })
        expect(editorMessage(text, docId)).toEqual({
          type: 'change',
          documentId: docId,
          session,
          change,
        })
        expect(editorMessage(text, 'other.typ')).toBeNull()
      }),
      run
    )
  })

  test('escaped and reordered change messages reach the same value', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1000 }),
        edit,
        fc.string({ maxLength: 12 }),
        (session, change, insertSuffix) => {
          const withSuffix: EditorChange = { ...change, insert: change.insert + insertSuffix }
          const text = JSON.stringify({
            change: withSuffix,
            session,
            documentId: docId,
            type: 'change',
          })
          expect(editorMessage(text, docId)).toEqual({
            type: 'change',
            documentId: docId,
            session,
            change: withSuffix,
          })
        }
      ),
      run
    )
  })

  test('applyEditorChange is the slice splice and rejects impossible edits', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), edit, (source, change) => {
        if (change.to > source.length) {
          expect(() => applyEditorChange(source, change)).toThrow('invalid change')
          return
        }
        expect(applyEditorChange(source, change)).toBe(
          source.slice(0, change.from) + change.insert + source.slice(change.to)
        )
        const backwards: EditorChange = { from: change.to, to: change.from, insert: '' }
        if (backwards.from > backwards.to)
          expect(() => applyEditorChange(source, backwards)).toThrow('invalid change')
        expect(() => applyEditorChange(source, { from: -1, to: 0, insert: '' })).toThrow(
          'invalid change'
        )
      }),
      run
    )
  })

  test('normalizeSource folds CRLF and CR to LF and is idempotent', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', '\r\n', '\r', '\n', 'b'), { maxLength: 30 }),
        (parts) => {
          const source = parts.join('')
          const normalized = normalizeSource(source)
          expect(normalized).not.toContain('\r')
          expect(normalizeSource(normalized)).toBe(normalized)
          expect(normalized.replace(/\n/gu, '')).toBe(source.replace(/[\r\n]/gu, ''))
        }
      ),
      run
    )
  })

  test('session-scoped messages ignore other documents and reject bad sessions', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constantFrom('save', 'painted'), fc.constant('focus')),
        fc.integer({ min: -2, max: 1_000_000 }),
        fc.string({ maxLength: 12 }),
        (type, session, documentId) => {
          const base: Record<string, unknown> = { type, documentId, session }
          if (type === 'focus') base.focused = true
          const text = JSON.stringify(base)
          const valid = Number.isSafeInteger(session) && session >= 0
          if (!valid) {
            expect(() => editorMessage(text, documentId)).toThrow('Invalid editor message.')
          } else if (documentId !== docId) {
            expect(editorMessage(text, docId)).toBeNull()
          } else {
            const got = editorMessage(text, docId)
            expect(got?.type).toBe(type)
          }
        }
      ),
      run
    )
  })
})

describe('diagnostics formatting', () => {
  const located = fc.record({
    path: fc.array(fc.constantFrom('a', 'b', '/', ':', ' '), { minLength: 1, maxLength: 12 }),
    line: fc.integer({ min: 1, max: 9999 }),
    column: fc.integer({ min: 1, max: 999 }),
    severity: fc.constantFrom('error', 'warning', 'hint'),
    message: fc.array(fc.constantFrom('x', ':', ',', ' ', 'hints'), { maxLength: 20 }),
  })

  test('a located line formats and parses back to the same issue', () => {
    fc.assert(
      fc.property(located, ({ path, line, column, severity, message }) => {
        const joinedPath = path.join('')
        fc.pre(!joinedPath.startsWith('/') && !/\d/u.test(joinedPath.slice(-1)))
        const raw = `/vault/${joinedPath}:${line}:${column}: ${severity}: ${message.join('')}, hints: be kind`
        const formatted = formatDiagnostic(raw)
        expect(formatted.startsWith('/vault/')).toBe(false)
        expect(formatted).toContain(`line ${line}, column ${column}`)
        const parsed = parseDiagnostics([raw])
        expect(parsed).toHaveLength(1)
        if (parsed[0]) {
          expect(parsed[0].line).toBe(line)
          expect(parsed[0].column).toBe(column)
          expect(parsed[0].severity).toBe(severity)
          expect(parsed[0].path).toBe(joinedPath)
        }
        expect(parseDiagnostics(['no location here', ''])).toEqual([])
      }),
      run
    )
  })
  test('a second location pattern in the message does not steal the first location', () => {
    expect(
      parseDiagnostics(['/vault/a.typ:1:2: error: bad thing at b.typ:3:4: error: worse'])
    ).toEqual([
      {
        path: 'a.typ',
        line: 1,
        column: 2,
        severity: 'error',
        message: 'bad thing at b.typ:3:4: error: worse',
      },
    ])
    expect(parseDiagnostics([`/vault/a.typ:${'9'.repeat(400)}:2: error: huge`])).toEqual([])
  })

  test('unlocated lines pass through the formatter unchanged', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }).filter((value) => !value.includes('\n')),
        (text) => {
          fc.pre(!/^(.+):(\d+):(\d+): (error|warning|hint): /u.test(text))
          fc.pre(!text.startsWith('/vault/'))
          expect(formatDiagnostic(text)).toBe(text.replace(/, hints: /gu, '\nHint: '))
        }
      ),
      run
    )
  })
})

describe('compiler protocol helpers', () => {
  test('vaultPath accepts only clean relative paths', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('a', 'notes', '.', '..', '', 'b.typ', 'x y'), { maxLength: 5 }),
        fc.boolean(),
        (parts, absolute) => {
          const joined = parts.join('/')
          const path = absolute ? `/${joined}` : joined
          const clean =
            path.length > 0 &&
            !path.startsWith('/') &&
            path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
          if (clean) expect(vaultPath(path)).toBe(`/vault/${path}`)
          else expect(() => vaultPath(path)).toThrow('unsafe path')
        }
      ),
      run
    )
  })

  test('packageKey validates namespace, name, and version', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('preview', 'local', 'PREVIEW', 'other', ''),
        fc.string({ maxLength: 12 }),
        fc.string({ maxLength: 12 }),
        (namespace, name, version) => {
          const valid =
            (namespace === 'preview' || namespace === 'local') &&
            /^[a-z][a-z0-9-]*$/u.test(name) &&
            /^\d+\.\d+\.\d+$/u.test(version)
          if (valid)
            expect(packageKey({ namespace, name, version })).toBe(`${namespace}/${name}/${version}`)
          else expect(() => packageKey({ namespace, name, version })).toThrow('unsupported package')
        }
      ),
      run
    )
  })
})
