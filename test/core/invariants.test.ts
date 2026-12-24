import { beforeAll, describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { type DecorationSet, EditorView } from '@codemirror/view'
import type { Language } from 'web-tree-sitter'
import { logcatTime, median } from '../../scripts/startup'
import { allowedFolders, folderChildren } from '../../src/app/library/folder-picker'
import { buildLibraryViews } from '../../src/app/library/library-view'
import { parseSetupRoute } from '../../src/app/library/setup-route'
import { findSelections, initialFindSelection } from '../../src/app/note/find'
import { parseDiagnostics } from '../../src/compiler/diagnostics'
import { compilerMessage } from '../../src/compiler/protocol'
import { CompilationQueue } from '../../src/compiler/queue'
import { commandCompletion } from '../../src/editor/completion'
import { issueMarks, seedIssues } from '../../src/editor/issues'
import type { EditorTheme } from '../../src/editor/protocol'
import { applyEditorChange, editorMessage } from '../../src/editor/protocol'
import { replacementEdit, TypstSyntax, typstLanguage } from '../../src/editor/syntax'
import { highlightTypst } from '../../src/editor/syntax-highlight'
import { autoEdit } from '../../src/editor/typing'
import { fingerprint, sharedFingerprint } from '../../src/model/fingerprint'
import type { Note, Vault } from '../../src/model/types'
import { clampZoom, contentHeight, pageLayout, viewportPages } from '../../src/pdf/layout'
import { selectionBands } from '../../src/pdf/selection'
import { runtimeErrorScript } from '../../src/runtime/runtime-errors'
import { createNoteSearch } from '../../src/search/engine'
import { searchMessage } from '../../src/search/protocol'
import { foldSearchText } from '../../src/text/text'
import { hexToHsl, parseHex, rgba } from '../../src/theme/color'
import { mergeThemeSettings, resolveTheme } from '../../src/theme/theme-data'
import { appendToSection, listHeadings } from '../../src/vault/append'
import { extractTitle, noteFilename, notePreview, sortNotes } from '../../src/vault/core'
import { parseVaultIndex, serializeVaultIndex } from '../../src/vault/library-index'
import {
  type FolderRowsCache,
  layoutRows,
  rowLayout,
  sortedNoteRows,
} from '../../src/vault/library-rows'
import { pruneRuntimeCache } from '../../src/webview/runtime-cache'

const vault: Vault = {
  uri: 'content://com.android.externalstorage.documents/tree/primary%3AVault',
  name: 'Vault',
}

const note = (path: string, title: string, modifiedAt: number | null = 0, source = ''): Note => ({
  path,
  uri: `content://v/${path}`,
  title,
  source,
  modifiedAt,
})

describe('sorting invariants', () => {
  test('name-desc is idempotent, including exact ties', () => {
    const a = note('a.typ', 'Same', 1)
    const b = note('a.typ', 'Same', 2)
    // Distinct objects, identical sort keys apart from the input tag.
    const first = sortNotes([a, b], 'name-desc')
    const second = sortNotes(first, 'name-desc')
    expect(second).toEqual(first)
    const third = sortNotes(second, 'name-desc')
    expect(third).toEqual(first)
  })

  test('exact ties keep input order past one tag byte', () => {
    const notes = Array.from({ length: 257 }, (_, index) => note('a.typ', 'Same', index))
    const sorted = sortNotes(notes, 'name-asc')
    expect(sorted.map((entry) => entry.modifiedAt)).toEqual(
      Array.from({ length: 257 }, (_, index) => index)
    )
  })

  test('fold-equal names order by their own text, not by input order', () => {
    const upper = note('É.typ', 'Same')
    const lower = note('é.typ', 'Same')
    const forward = sortNotes([upper, lower], 'name-asc').map((entry) => entry.path)
    const reversed = sortNotes([lower, upper], 'name-asc').map((entry) => entry.path)
    expect(reversed).toEqual(forward)
    expect(forward).toEqual(['É.typ', 'é.typ'])
  })

  test('digit runs order naturally past 99 digits', () => {
    const n99 = note('a.typ', `x${'9'.repeat(99)}`)
    const n100 = note('b.typ', `x1${'0'.repeat(99)}`)
    expect(sortNotes([n100, n99], 'name-asc')[0]).toBe(n99)
    expect(sortNotes([n99, n100], 'name-desc')[0]).toBe(n100)
  })

  test('modified sorts stay monotonic outside the representable date range', () => {
    const max = 99999999999999
    const values = [0, max, max + 1, 1e15, -5, 1.5, 2]
    const notes = values.map((value, index) => note(`${index}.typ`, `n${index}`, value))
    const clamp = (value: number) => Math.min(max, Math.max(0, Math.trunc(value)))
    const asc = sortNotes(notes, 'modified-asc').map((entry) => clamp(entry.modifiedAt as number))
    expect(asc).toEqual([...asc].sort((a, b) => a - b))
    const desc = sortNotes(notes, 'modified-desc').map((entry) => clamp(entry.modifiedAt as number))
    expect(desc).toEqual([...desc].sort((a, b) => b - a))
  })

  test('a NUL in a title cannot forge the key separator', () => {
    const withNul = note('a.typ', 'a\u0000b')
    const plain = note('c.typ', 'a')
    // Title decides before path: 'a' sorts before 'a\u0000b' whatever the paths.
    expect(sortNotes([withNul, plain], 'name-asc')[0]).toBe(plain)
  })

  test('an unknown sort value throws instead of silently picking a mode', () => {
    expect(() => sortNotes([], 'bogus' as never)).toThrow('Unknown note sort')
  })
})

describe('titles, filenames, and previews', () => {
  test('an empty title call falls back to the cleaned filename', () => {
    expect(extractTitle('#title[]', 'my_note.typ')).toBe('my note')
    expect(extractTitle('#title[Unclosed', 'my_note.typ')).toBe('my note')
  })

  test('title calls inside comments, fences, and escapes are prose', () => {
    expect(extractTitle('// #title[Fake]\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('```\n#title[Fake]\n```\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('````\n```\n#title[Fake]\n````\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('```code```\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('/*\n#title[Fake]\n*/\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('text // #title[Fake]\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('/* outer /* inner */ #title[Fake] */\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('```code``` #title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('```\ncode\n``` #title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('\\#title[Fake]\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('#let x = 1//#title[Fake]\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('/* outer /* inner\n*/\n#title[Fake]\n*/\n#title[Real]', 'x.typ')).toBe(
      'Real'
    )
    expect(extractTitle('#let s = "/*"\n#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle('\\\\#title[Real]', 'x.typ')).toBe('Real')
    expect(extractTitle(`${'/*x*/'.repeat(20000)}\n#title[Real]`, 'x.typ')).toBe('Real')
  })

  test('bidi controls are rejected in titles, ZWJ emoji are not', () => {
    expect(() => noteFilename('a\u202eb')).toThrow()
    expect(noteFilename('👨‍👩‍👧 family')).toMatch(/\.typ$/u)
  })

  test('preview limits clamp to the sane domain', () => {
    const entry = note('a.typ', 'A', 0, 'hello world this is prose')
    expect(notePreview(entry, Number.NaN)).toBe('hello world this is prose')
    expect(notePreview(entry, -5)).toBe('…')
  })
})

describe('text folding and find', () => {
  test('final sigma folds to the medial form everywhere', () => {
    expect(foldSearchText('ΟΣ')).toBe('οσ')
    expect(foldSearchText('ΟΣΑ')).toContain('οσα')
    expect(findSelections('ΟΣΑ', 'ΟΣ')).toEqual([{ start: 0, end: 2 }])
  })

  test('a lone-surrogate needle selects the whole character', () => {
    expect(findSelections('😀', '\uDE00')).toEqual([{ start: 0, end: 2 }])
  })

  test('a fractional initial line clamps instead of throwing', () => {
    expect(() => initialFindSelection('a\nb', 1.5, '')).not.toThrow()
    expect(initialFindSelection('a\nb', 1.5, '')?.selection).toEqual({ start: 0, end: 1 })
  })
})

describe('search engine invariants', () => {
  test('a query ending in sigma finds the same letters mid-word', async () => {
    const search = createNoteSearch([note('a.typ', 'X', 0, 'ΟΣΑ body')])
    expect(await search('ΟΣ', 'content')).toHaveLength(1)
  })

  test('names mode finds exact folded substrings the fuzzy matcher misses', async () => {
    const search = createNoteSearch([note('a.typ', 'İx', 0, 'nothing')])
    expect(await search('İ', 'names')).toHaveLength(1)
  })

  test('a snippet window contains the match when folding trims differently', async () => {
    const line = `${'é'.repeat(250)} Café ${'y'.repeat(20)} \u0301`
    const search = createNoteSearch([note('a.typ', 'X', 0, line)])
    const results = await search('cafe', 'content')
    expect(results[0]?.snippet).toContain('Café')
  })

  test('the best occurrence on a line determines the hit', async () => {
    const search = createNoteSearch([
      note('a.typ', 'Ta', 0, 'xneedle needle'),
      note('b.typ', 'Tb', 0, 'zzzzneedle'),
    ])
    const results = await search('needle', 'content')
    expect(results.map((result) => result.note.path)).toEqual(['a.typ', 'b.typ'])
  })

  test('folding a leading mark away still searches the collapsed term', async () => {
    const search = createNoteSearch([note('a.typ', 'X', 0, 'abc xyz')])
    expect(await search('\u0301 abc', 'content')).toHaveLength(1)
  })

  test('results after update carry the new note objects', async () => {
    const search = createNoteSearch([note('a.typ', 'Garden', 0, 'one')])
    await search('garden', 'names')
    const fresh = note('a.typ', 'Garden', 0, 'two')
    search.update([fresh])
    const results = await search('garden', 'names')
    expect(results[0]?.note).toBe(fresh)
  })

  test('snippet edges never split a surrogate pair and long matches fit', async () => {
    const line = `${'😀'.repeat(60)} needle ${'😀'.repeat(60)}`
    const search = createNoteSearch([note('a.typ', 'X', 0, line)])
    const [hit] = await search('needle', 'content')
    expect(hit?.snippet).not.toMatch(/^…[\uDC00-\uDFFF]/u)
    expect(hit?.snippet).not.toMatch(/[\uD800-\uDBFF]…$/u)

    const long = 'q'.repeat(200)
    const longSearch = createNoteSearch([note('a.typ', 'X', 0, `${long} tail`)])
    const [longHit] = await longSearch(long, 'content')
    expect(longHit?.snippet).toContain(long)
  })

  test('an empty query respects cancellation', async () => {
    const search = createNoteSearch([note('a.typ', 'X', 0, 'x')])
    expect(await search('', 'content', () => true)).toEqual([])
  })

  test('a leading mark and spaces still point the snippet at the match', async () => {
    const search = createNoteSearch([note('a.typ', 'X', 0, `\u0301${' '.repeat(200)}needle tail`)])
    const results = await search('needle', 'content')
    expect(results[0]?.snippet).toContain('needle')
  })

  test('a decomposed long match fits the snippet window', async () => {
    const query = 'é'.repeat(200)
    const source = `${'e\u0301'.repeat(200)} tail`
    const search = createNoteSearch([note('a.typ', 'X', 0, source)])
    const results = await search(query, 'content')
    expect(results[0]?.snippet).toContain('e\u0301'.repeat(200))
  })

  test('a query of only marks and spaces returns nothing instead of throwing', async () => {
    const search = createNoteSearch([note('a.typ', 'X', 0, 'abc')])
    expect(await search('\u0301 \u0301', 'content')).toEqual([])
  })

  test('long overlapping matches stay bounded', async () => {
    const search = createNoteSearch([note('a.typ', 'X', 0, 'a'.repeat(200000))])
    expect(await search('a'.repeat(100000), 'content')).toHaveLength(1)
  })
})

describe('protocol invariants', () => {
  test('a JSON null message is ignored, not a crash', () => {
    expect(searchMessage('null')).toBeNull()
    expect(compilerMessage('null')).toBeNull()
  })

  test('hit lines must be positive safe integers and paths unique', () => {
    const message = searchMessage(
      '{"type":"results","id":1,"results":[{"path":"a.typ","line":1e999},{"path":"a.typ","line":2}]}'
    )
    expect(message).toEqual({ type: 'results', id: 1, results: [{ path: 'a.typ' }] })
  })

  test('diagnostics below line or column 1 never cross the boundary', () => {
    const message = compilerMessage(
      JSON.stringify({
        type: 'diagnostics',
        id: 1,
        issues: [
          { path: 'a.typ', line: 0, column: 1, severity: 'error', message: 'bad line' },
          { path: 'a.typ', line: 1, column: -1, severity: 'error', message: 'bad column' },
          { path: 'a.typ', line: 1, column: 1, severity: 'error', message: 'good' },
        ],
      })
    )
    expect(message?.type).toBe('diagnostics')
    if (message?.type === 'diagnostics')
      expect(message.issues.map((issue) => issue.message)).toEqual(['good'])
  })

  test('malformed package specs are filtered out', () => {
    const message = compilerMessage(
      JSON.stringify({
        type: 'packages',
        id: 1,
        packages: [
          null,
          3,
          { namespace: 'preview', name: 'ok-name', version: '1.0.0' },
          { namespace: 'evil', name: 'x', version: '1.0.0' },
          {},
        ],
      })
    )
    if (message?.type !== 'packages') throw new Error('expected packages message')
    expect(message.packages).toEqual([{ namespace: 'preview', name: 'ok-name', version: '1.0.0' }])
  })

  test('messages from another document are ignored whatever their payload', () => {
    const change = JSON.stringify({
      type: 'change',
      documentId: 'other',
      session: -1,
      change: { from: 0, to: 0, insert: 'x' },
    })
    expect(editorMessage(change, 'mine')).toBeNull()
    const issue = JSON.stringify({ type: 'issue', documentId: 'other', session: 0, index: -2 })
    expect(editorMessage(issue, 'mine')).toBeNull()
  })

  test('malformed editor JSON reports the invalid-message error', () => {
    expect(() => editorMessage('{', 'mine')).toThrow('Invalid editor message.')
  })

  test('a quoted documentId cannot forge fast-path fields', () => {
    const forgedId = 'x","session":0,"change":{"from":0,"to":0,"insert":"pwn'
    const json = `{"type":"change","documentId":"${forgedId}","session":7,"change":{"from":0,"to":0,"insert":"pwn"}}`
    expect(() => editorMessage(json, forgedId)).toThrow('Invalid editor message.')
  })

  test('editor changes reject lone surrogates and carriage returns in the insert', () => {
    expect(() => applyEditorChange('ab', { from: 1, to: 1, insert: '\uD83D' })).toThrow(
      'invalid change'
    )
    expect(() => applyEditorChange('ab', { from: 1, to: 1, insert: 'x\r\ny' })).toThrow(
      'invalid change'
    )
  })
})

describe('compiler invariants', () => {
  test('a throwing error callback cannot strand compilation waiters', async () => {
    const queue = new CompilationQueue({
      run: async () => {
        throw new Error('run boom')
      },
      success: async () => {},
      error: () => {
        throw new Error('error callback boom')
      },
    })
    queue.request('x', 1)
    await expect(queue.current()).rejects.toThrow('run boom')
  })

  test('a failing success callback discards the value and fails the request', async () => {
    const discarded: string[] = []
    const queue = new CompilationQueue({
      run: async (source) => `pdf:${source}`,
      success: async () => {
        throw new Error('persist boom')
      },
      error: () => {},
      discard: (value) => discarded.push(value),
    })
    queue.request('x', 1)
    await expect(queue.current()).rejects.toThrow('persist boom')
    expect(discarded).toEqual(['pdf:x'])
    await expect(queue.current()).rejects.toThrow('persist boom')
  })

  test('lone surrogates fingerprint distinctly from the replacement character', () => {
    expect(fingerprint('\uD800')).not.toBe(fingerprint('\uFFFD'))
    expect(fingerprint('\uD800')).not.toBe(fingerprint('\uDC00'))
    expect(fingerprint('a\uD800b')).not.toBe(fingerprint('a\uFFFDb'))
    expect(fingerprint('\uFFFD\uD800')).not.toBe(fingerprint('\uD800\uFFFD'))
    expect(fingerprint('plain text')).toBe(fingerprint('plain text'))
  })

  test('CRLF diagnostics parse and duplicates collapse', () => {
    const raw = 'a.typ:1:2: error: m\r\na.typ:1:2: error: m\r\na.typ:3:4: error: n'
    expect(parseDiagnostics([raw]).map((issue) => issue.line)).toEqual([1, 3])
  })

  test('every hint marker becomes its own hint line', () => {
    const [issue] = parseDiagnostics(['a.typ:1:2: error: m, hints: h1, hints: h2'])
    expect(issue?.message).toBe('m\nHint: h1\nHint: h2')
  })

  test('the shared stamp does not depend on insertion order', () => {
    const forward = new Map([
      ['style/é.typ', 'A'],
      ['style/e\u0301.typ', 'B'],
      ['style/z.typ', 'C'],
    ])
    const reversed = new Map([...forward].reverse())
    expect(sharedFingerprint(forward)).toBe(sharedFingerprint(reversed))
  })
})

describe('pdf layout invariants', () => {
  test('zoom clamps infinities to the ends and NaN to 1', () => {
    expect(clampZoom(Infinity)).toBe(4)
    expect(clampZoom(-Infinity)).toBe(0.5)
    expect(clampZoom(Number.NaN)).toBe(1)
  })

  test('viewport pages stay in range for hostile inputs', () => {
    expect(viewportPages(0, 0, 0).order).toEqual([])
    const inverted = viewportPages(5, 3, 10)
    expect(new Set(inverted.order).size).toBe(inverted.order.length)
    expect(inverted.order.every((page) => page >= 0 && page < 10)).toBe(true)
  })

  test('empty geometry height is top plus bottom padding', () => {
    expect(contentHeight({ tops: [], bottoms: [] })).toBe(48)
  })

  test('page layout rejects a CSS size that underflows to zero', () => {
    expect(() => pageLayout(1e300, 1e-300, 1e-300, 1)).toThrow('invalid dimensions')
  })

  test('selection bands skip non-finite rects', () => {
    const range = {
      getClientRects: () => [
        { left: 0, top: 0, right: Number.NaN, bottom: 10, width: 10, height: 10 },
        { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      ],
    }
    const bounds = { left: 0, top: 0 }
    expect(selectionBands(range as never, bounds as never)).toHaveLength(1)
  })
})

describe('color and theme invariants', () => {
  test('saturation stays in range and alpha clamps', () => {
    expect(hexToHsl('#F4FF09').s).toBeLessThanOrEqual(1)
    expect(rgba('#CBA6F7', 2)).toBe('rgba(203, 166, 247, 1)')
    expect(rgba('#CBA6F7', Number.NaN)).toBe('rgba(203, 166, 247, 0)')
  })

  test('an unknown accent resolves instead of throwing', () => {
    const theme = resolveTheme(
      {
        mode: 'light',
        lightFlavor: 'latte',
        darkFlavor: 'mocha',
        accent: 'orange',
        customAccent: null,
        amoled: false,
      } as never,
      false
    )
    expect(parseHex(theme.colors.accent)).not.toBeNull()
  })

  test('a corrupt previous settings value normalizes on merge', () => {
    const merged = mergeThemeSettings(
      {
        mode: 'sepia',
        lightFlavor: 'mocha',
        darkFlavor: 'latte',
        accent: 'orange',
        customAccent: 'red',
        amoled: 'yes',
      } as never,
      {}
    )
    expect(merged).toEqual({
      mode: 'system',
      lightFlavor: 'latte',
      darkFlavor: 'mocha',
      accent: 'mauve',
      customAccent: null,
      amoled: false,
    })
  })

  test('resolveTheme tolerates missing settings', () => {
    expect(() => resolveTheme(null as never, false)).not.toThrow()
  })
})

let language: Language
beforeAll(async () => {
  language = await typstLanguage(
    new Uint8Array(
      await Bun.file('node_modules/web-tree-sitter/web-tree-sitter.wasm').arrayBuffer()
    ),
    new Uint8Array(
      await Bun.file('node_modules/@lumis-sh/wasm-typst/tree-sitter-typst.wasm').arrayBuffer()
    )
  )
})

const splitsPairAt = (text: string, at: number) =>
  at > 0 &&
  at < text.length &&
  text.charCodeAt(at) >= 0xdc00 &&
  text.charCodeAt(at) <= 0xdfff &&
  text.charCodeAt(at - 1) >= 0xd800 &&
  text.charCodeAt(at - 1) <= 0xdbff

describe('highlighting invariants', () => {
  test('the fallback scanner never splits a surrogate pair across tokens', () => {
    for (const source of ['*#😀*', '_#😀_', '= #😀\n', '$#😀$']) {
      const tokens = highlightTypst(source)
      expect(tokens.map((token) => token.text).join('')).toBe(source)
      let at = 0
      for (const token of tokens) {
        expect(splitsPairAt(source, at)).toBe(false)
        at += token.text.length
      }
      expect(splitsPairAt(source, at)).toBe(false)
    }
  })

  test('astral letters classify as identifiers in code position', () => {
    const tokens = highlightTypst('#𐀀')
    expect(tokens.find((token) => token.text === '𐀀')?.style).toBe('variable')
  })

  test('an astral letter before a URL keeps it out of link style', () => {
    const tokens = highlightTypst('𐀀https://example.com')
    expect(tokens.some((token) => token.style === 'link')).toBe(false)
  })
  test('tree-sitter highlights sanitize hostile ranges', () => {
    const syntax = new TypstSyntax(language)
    try {
      const source = '#let emoji = "😀"\n// hi'
      expect(syntax.highlights(source, { from: 10, to: 5 })).toEqual([])
      const clipped = syntax.highlights(source, { from: 15, to: 23 })
      for (const span of clipped) {
        expect(splitsPairAt(source, span.from)).toBe(false)
        expect(splitsPairAt(source, span.to)).toBe(false)
      }
    } finally {
      syntax.destroy()
    }
  })

  test('replacement edits keep lone-surrogate boundaries valid', () => {
    const first = replacementEdit('\uD83Da', '😀')
    expect(splitsPairAt('😀', first.startIndex)).toBe(false)
    const second = replacementEdit('😀', '😀\uDE00')
    expect(splitsPairAt('😀', second.startIndex)).toBe(false)
    expect(splitsPairAt('😀\uDE00', second.newEndIndex)).toBe(false)
  })

  test('issue ranges cover whole characters at code point columns', () => {
    const theme = {
      background: '#000000',
      foreground: '#ffffff',
      muted: '#888888',
      accent: '#ff0000',
      selection: '#0000ff',
      surface: '#111111',
      line: '#222222',
      error: '#ff0000',
      syntax: {},
    } as EditorTheme
    const rangesFor = (doc: string, column: number) => {
      seedIssues([{ line: 1, column, severity: 'error', message: 'x' }])
      const state = EditorState.create({ doc, extensions: [issueMarks(() => theme)] })
      const ranges: { from: number; to: number }[] = []
      for (const set of state.facet(EditorView.decorations) as readonly DecorationSet[]) {
        const cursor = set.iter()
        while (cursor.value) {
          ranges.push({ from: cursor.from, to: cursor.to })
          cursor.next()
        }
      }
      return ranges
    }
    expect(rangesFor('a😀b', 2)).toEqual([{ from: 1, to: 3 }])
    expect(rangesFor('ab😀', 4)).toEqual([{ from: 2, to: 4 }])
  })
})

describe('editor input invariants', () => {
  test('typing a lone surrogate never produces an edit', () => {
    expect(autoEdit('ab', 1, '\uD83D')).toBeNull()
    expect(autoEdit('- ', 2, '- \uD83D')).toBeNull()
  })

  test('a backslash inside raw text does not hide the closing fence from completion', () => {
    expect(commandCompletion({ lineBefore: '`a\\` #tit', context: '' })).toBe('le')
  })

  test('symbols after a URL still complete, symbols in comments do not', () => {
    const afterUrl = '#let violet=1 https://e.com #let verdant=2'
    expect(commandCompletion({ lineBefore: '#ver', context: afterUrl })).toBe('dant')
    const inComment = '#let shown=1\n/* open #let hidden=1'
    expect(commandCompletion({ lineBefore: '#hid', context: inComment })).toBeNull()
  })

  test('a block opener inside a line comment does not swallow later symbols', () => {
    const context = '// see /* here\n#let uniquename(x) = x'
    expect(commandCompletion({ lineBefore: '#uni', context })).toBe('quename')
  })
})

describe('append invariants', () => {
  test('fence length decides what is raw', () => {
    expect(listHeadings('````\n```\n= Hidden\n````\n= Visible').map((h) => h.text)).toEqual([
      'Visible',
    ])
    expect(listHeadings('```code```\n= Visible').map((h) => h.text)).toEqual(['Visible'])
    expect(listHeadings('= Inbox\n```a``` ```b\n= Fake\n```\n= Next\n').map((h) => h.text)).toEqual(
      ['Inbox', 'Next']
    )
  })

  test('a trailing equals without a space is part of the heading text', () => {
    expect(listHeadings('= Hello=\n')[0]?.text).toBe('Hello=')
    expect(listHeadings('= Hello =\n')[0]?.text).toBe('Hello')
  })

  test('numbered lists continue their numbering', () => {
    const result = appendToSection('= S\n\n2. two\n', 'S', 'three')
    expect(result).toContain('3. three')
    expect(result).not.toContain('- three')
  })

  test('a fence line inside an entry cannot swallow the next heading', () => {
    const result = appendToSection('= S\n\n- one\n\n= Next\n', 'S', 'one\n```\n= Sneaky')
    expect(listHeadings(result).map((h) => h.text)).toContain('Next')
  })

  test('paired inline raw text in an entry stays paired', () => {
    const result = appendToSection('= S\n', 'S', 'first\n`code`')
    expect(result).toContain('`code`')
    expect(result).not.toContain('\\`code`')
  })

  test('control characters in an entry are refused', () => {
    expect(() => appendToSection('= S\n', 'S', 'a\u0000b')).toThrow('control characters')
  })
})

describe('library invariants', () => {
  test('the folder rows cache does not alias the caller array', () => {
    const cache: FolderRowsCache = new Map()
    const notes = [note('b.typ', 'Beta'), note('a.typ', 'Alpha')]
    expect(sortedNoteRows(cache, '', notes, 'name-asc')).toHaveLength(2)
    notes.push(note('c.typ', 'Gamma'))
    expect(sortedNoteRows(cache, '', notes, 'name-asc')).toHaveLength(3)
  })

  test('an in-place title edit re-sorts through the rows cache', () => {
    const cache: FolderRowsCache = new Map()
    const beta = note('b.typ', 'Beta')
    const notes = [note('a.typ', 'Alpha'), beta]
    sortedNoteRows(cache, '', notes, 'name-asc')
    beta.title = '0-Zero'
    const rows = sortedNoteRows(cache, '', notes, 'name-asc')
    expect(rows[0]?.result.note.title).toBe('0-Zero')
  })

  test('row layout falls back to a zero frame out of range', () => {
    expect(rowLayout([], 0)).toEqual({ length: 0, offset: 0, index: 0 })
    expect(layoutRows([{ kind: 'space', key: 's', height: -5 }])).toEqual([
      { length: 0, offset: 0 },
    ])
  })

  test('exactly one view is current even with duplicate stack entries', () => {
    const views = buildLibraryViews(
      ['', 'a', ''],
      '',
      new Map(),
      new Map(),
      new Set(),
      new Map(),
      'name-asc'
    )
    expect(views.filter((view) => view.current)).toHaveLength(1)
  })

  test('note row keys stay unique when notes share a uri', () => {
    const first = { ...note('a.typ', 'A'), uri: 'content://v/same' }
    const second = { ...note('b.typ', 'B'), uri: 'content://v/same' }
    const views = buildLibraryViews(
      [''],
      '',
      new Map(),
      new Map([['', [first, second]]]),
      new Set(),
      new Map(),
      'name-asc'
    )
    const keys = views[0]?.rows.map((row) => row.key) ?? []
    expect(new Set(keys).size).toBe(keys.length)
  })

  test('the index parser rejects duplicates and unnormalized folders', () => {
    const dupFolder = serializeVaultIndex(vault, { notes: [], folders: ['x', 'x'] })
    expect(parseVaultIndex(dupFolder, vault)).toBeNull()
    const garbage = serializeVaultIndex(vault, { notes: [], folders: ['a//b'] })
    expect(parseVaultIndex(garbage, vault)).toBeNull()
    const dupNote = note('a.typ', 'A')
    const dupPath = serializeVaultIndex(vault, { notes: [dupNote, dupNote], folders: [''] })
    expect(parseVaultIndex(dupPath, vault)).toBeNull()
    const emptyPath = serializeVaultIndex(vault, {
      notes: [{ ...note('a.typ', 'A'), path: '', uri: `${vault.uri}/document/x` }],
      folders: [''],
    })
    expect(parseVaultIndex(emptyPath, vault)).toBeNull()
    const traversal = serializeVaultIndex(vault, {
      notes: [{ ...note('a.typ', 'A'), path: '../evil.typ' }],
      folders: [''],
    })
    expect(parseVaultIndex(traversal, vault)).toBeNull()
  })

  test('allowedFolders ignores a trailing slash on the excluded tree', () => {
    expect(allowedFolders(['', 'n', 'n/a', 'n2'], 'n/')).toEqual(['', 'n2'])
  })

  test('folderChildren deduplicates and drops empty names', () => {
    expect(folderChildren(['a/b', 'a/b', 'a/c'], 'a').map((child) => child.path)).toEqual([
      'a/b',
      'a/c',
    ])
  })
})

describe('misc pure invariants', () => {
  test('setup routes ignore prototype property names', () => {
    expect(parseSetupRoute('toString')).toBeNull()
    expect(parseSetupRoute('constructor')).toBeNull()
    expect(parseSetupRoute('__proto__')).toBeNull()
    expect(parseSetupRoute('typo://setup/vault')).toBe('vault-setup')
  })

  test('the runtime error script cannot break out of its script element', () => {
    const script = runtimeErrorScript('</script><script>alert(1)</script>')
    expect(script).not.toContain('</script>')
    expect(script).toContain('\\u003c')
  })

  test('pruning protects the current directory in either spelling and skips hostile names', async () => {
    const deleted: string[] = []
    const files = {
      readDirectoryAsync: async () => ['pdf-old', 'pdf-current', 'pdf-../../victim', 'search-old'],
      getInfoAsync: async () => ({ exists: true, isDirectory: true }),
      deleteAsync: async (uri: string) => {
        deleted.push(uri)
      },
    }
    await pruneRuntimeCache(
      'file:///cache/',
      'pdf',
      'file:///cache/typo-runtime/pdf-current/',
      files as never
    )
    expect(deleted).toEqual(['file:///cache/typo-runtime/pdf-old'])
  })

  test('startup helpers accept integer epochs and a true median', () => {
    expect(logcatTime('1762680729 123 456 x')).toBe(1762680729000)
    expect(median([1, 10])).toBe(5.5)
    expect(median([3, 1, 2])).toBe(2)
  })

  test('an astral letter suffix stays inside the number token', () => {
    const tokens = highlightTypst('#let n = 1𐀀')
    expect(tokens.some((token) => token.text === '1𐀀' && token.style === 'number')).toBe(true)
  })
})
