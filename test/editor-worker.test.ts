import { expect, test } from 'bun:test'
import { EditorState, Text } from '@codemirror/state'
import {
  HighlightQueue,
  type HighlightRequest,
  type HighlightResponse,
} from '../src/editor/highlight-queue'
import type { Highlight } from '../src/editor/syntax'

const range = { from: 0, to: 10 }

test('highlighting waits for worker startup and keeps only the latest document', () => {
  const sent: HighlightRequest[] = []
  const queue = new HighlightQueue((request) => sent.push(request))
  queue.request(Text.of(['old']), range, () => {})
  queue.request(Text.of(['new 📝']), range, () => {})
  expect(sent).toHaveLength(0)
  queue.ready()
  expect(sent).toEqual([{ type: 'highlight', id: 2, source: 'new 📝', range }])
})

test('highlighting allows one active request, coalesces edits, and ignores stale results', () => {
  const sent: HighlightRequest[] = []
  const applied: Highlight[][] = []
  const queue = new HighlightQueue((request) => sent.push(request))
  queue.ready()
  queue.request(Text.of(['first']), range, (ranges) => applied.push(ranges))
  queue.request(Text.of(['skipped']), range, (ranges) => applied.push(ranges))
  queue.request(Text.of(['latest']), range, (ranges) => applied.push(ranges))
  expect(sent).toHaveLength(1)
  queue.complete(1, [{ from: 0, to: 2, style: 'number' }])
  expect(applied).toEqual([])
  expect(sent.map((request) => request.source)).toEqual(['first', 'latest'])
  queue.complete(1, [])
  expect(sent).toHaveLength(2)
  queue.complete(3, [])
  expect(applied).toEqual([[]])
})

test('highlighting applies a superseded result mapped through pending edits', () => {
  const sent: HighlightRequest[] = []
  const applied: Highlight[][] = []
  const queue = new HighlightQueue((request) => sent.push(request))
  queue.ready()
  const first = EditorState.create({ doc: 'first' })
  queue.request(first.doc, range, (ranges) => applied.push(ranges))
  const edited = first.update({ changes: { from: 0, to: 0, insert: '>> ' } })
  queue.request(edited.state.doc, range, (ranges) => applied.push(ranges), edited.changes)
  expect(sent).toHaveLength(1)
  // The first result is superseded, but its ranges map cleanly onto the
  // pending document, so applying them keeps completions alive while typing.
  queue.complete(1, [{ from: 0, to: 5, style: 'number' }])
  expect(applied).toEqual([[{ from: 3, to: 8, style: 'number' }]])
  expect(sent.map((request) => request.id)).toEqual([1, 2])
  queue.complete(2, [])
  expect(applied).toEqual([[{ from: 3, to: 8, style: 'number' }], []])
})

test('the real editor worker parses edits and reuses source for viewport-only requests', async () => {
  const worker = new Worker(new URL('../src/editor/worker.ts', import.meta.url).href)
  const ask = (request: object) => {
    const response = new Promise<HighlightResponse>((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data)
      worker.onerror = (event) => reject(new Error(event.message))
    })
    worker.postMessage(request)
    return response
  }
  try {
    expect(
      await ask({
        type: 'init',
        runtime: new Uint8Array(
          await Bun.file('node_modules/web-tree-sitter/web-tree-sitter.wasm').arrayBuffer()
        ),
        grammar: new Uint8Array(
          await Bun.file('node_modules/@lumis-sh/wasm-typst/tree-sitter-typst.wasm').arrayBuffer()
        ),
      })
    ).toEqual({ type: 'ready' })
    const source = '#let emoji = "📝"\n// A comment\n#let x = 42'
    const first = await ask({
      type: 'highlight',
      id: 1,
      source,
      range: { from: 0, to: source.length },
    })
    if (first.type !== 'highlights') throw new Error(`Unexpected response: ${first.type}`)
    expect(first.ranges.some((item) => item.style === 'keyword')).toBe(true)
    const viewport = { from: 20, to: source.length }
    const scrolled = await ask({ type: 'highlight', id: 2, range: viewport })
    if (scrolled.type !== 'highlights') throw new Error(`Unexpected response: ${scrolled.type}`)
    expect(scrolled.ranges).toEqual(
      first.ranges
        .map((item) => ({ ...item, from: Math.max(item.from, viewport.from) }))
        .filter((item) => item.from < item.to)
    )
    const edited = `${source.slice(0, -2)}// Changed`
    const editedRange = { from: 0, to: edited.length }
    const viaChange = await ask({
      type: 'highlight',
      id: 3,
      changes: [{ from: source.length - 2, to: source.length, insert: '// Changed' }],
      range: editedRange,
    })
    if (viaChange.type !== 'highlights') throw new Error(`Unexpected response: ${viaChange.type}`)
    const fresh = await ask({ type: 'highlight', id: 4, source: edited, range: editedRange })
    if (fresh.type !== 'highlights') throw new Error(`Unexpected response: ${fresh.type}`)
    expect(viaChange.ranges).toEqual(fresh.ranges)
    const changed = await ask({
      type: 'highlight',
      id: 5,
      source: '// New note 📝',
      range: { from: 0, to: 14 },
    })
    if (changed.type !== 'highlights') throw new Error(`Unexpected response: ${changed.type}`)
    expect(changed.ranges).toEqual([{ from: 0, to: 14, style: 'comment' }])
  } finally {
    worker.terminate()
  }
}, 10000)
