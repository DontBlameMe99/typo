import { Edit, Language, type Node, Parser, Query, type Range, type Tree } from 'web-tree-sitter'
import { typstHighlights } from './highlights'

export type Highlight = { from: number; to: number; style: string }

function lineStarts(source: string) {
  const starts = [0]
  let index = source.indexOf('\n')
  while (index !== -1) {
    starts.push(index + 1)
    index = source.indexOf('\n', index + 1)
  }
  return starts
}

function firstAfter(starts: number[], index: number) {
  let low = 0
  let high = starts.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (starts[middle] <= index) low = middle + 1
    else high = middle
  }
  return low
}

function updateStarts(
  starts: number[],
  source: string,
  start: number,
  oldEnd: number,
  newEnd: number
) {
  const kept = firstAfter(starts, start)
  const tail = firstAfter(starts, oldEnd)
  const shifted = newEnd - oldEnd
  const added: number[] = []
  let index = source.indexOf('\n', start)
  while (index !== -1 && index < newEnd) {
    added.push(index + 1)
    index = source.indexOf('\n', index + 1)
  }
  const tailStart = kept + added.length
  const tailCount = starts.length - tail
  if (tailStart + tailCount > starts.length) starts.length = tailStart + tailCount
  if (tailStart >= tail) {
    for (let i = tailCount - 1; i >= 0; i--) starts[tailStart + i] = starts[tail + i] + shifted
  } else {
    for (let i = 0; i < tailCount; i++) starts[tailStart + i] = starts[tail + i] + shifted
  }
  starts.length = tailStart + tailCount
  for (let i = 0; i < added.length; i++) starts[kept + i] = added[i]
}

function pointAt(starts: number[], index: number) {
  const row = firstAfter(starts, index) - 1
  return { row, column: index - starts[row] }
}
const DIFF_CHUNK = 8192

function sharedStart(before: string, after: string) {
  const limit = Math.min(before.length, after.length)
  let index = 0
  while (
    index + DIFF_CHUNK <= limit &&
    before.slice(index, index + DIFF_CHUNK) === after.slice(index, index + DIFF_CHUNK)
  )
    index += DIFF_CHUNK
  while (index < limit && before.charCodeAt(index) === after.charCodeAt(index)) index++
  return index
}

function sharedEnd(before: string, after: string, start: number) {
  let oldEnd = before.length
  let newEnd = after.length
  while (
    oldEnd - DIFF_CHUNK >= start &&
    newEnd - DIFF_CHUNK >= start &&
    before.slice(oldEnd - DIFF_CHUNK, oldEnd) === after.slice(newEnd - DIFF_CHUNK, newEnd)
  ) {
    oldEnd -= DIFF_CHUNK
    newEnd -= DIFF_CHUNK
  }
  while (
    oldEnd > start &&
    newEnd > start &&
    before.charCodeAt(oldEnd - 1) === after.charCodeAt(newEnd - 1)
  ) {
    oldEnd--
    newEnd--
  }
  return { oldEnd, newEnd }
}

// An offset inside a surrogate pair makes tree-sitter points invalid.
// Widen the edit to cover the whole pair on both sides.
function splitsPair(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false
  const code = text.charCodeAt(at)
  const before = text.charCodeAt(at - 1)
  return code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff
}

function changedSpan(before: string, after: string) {
  let start = sharedStart(before, after)
  while (splitsPair(before, start) || splitsPair(after, start)) start--
  let { oldEnd, newEnd } = sharedEnd(before, after, start)
  while (
    (splitsPair(before, oldEnd) || splitsPair(after, newEnd)) &&
    oldEnd < before.length &&
    newEnd < after.length
  ) {
    oldEnd++
    newEnd++
  }
  return { startIndex: start, oldEndIndex: oldEnd, newEndIndex: newEnd }
}

export function replacementEdit(
  before: string,
  after: string,
  beforeStarts = lineStarts(before),
  afterStarts = lineStarts(after)
) {
  const span = changedSpan(before, after)
  return {
    ...span,
    startPosition: pointAt(beforeStarts, span.startIndex),
    oldEndPosition: pointAt(beforeStarts, span.oldEndIndex),
    newEndPosition: pointAt(afterStarts, span.newEndIndex),
  }
}

type Span = Highlight & { patternIndex: number }

const byPrecedence = (a: Span, b: Span) =>
  a.from - b.from || b.to - a.to || a.patternIndex - b.patternIndex

export class TypstSyntax {
  private tree: Tree | null = null
  private viewTree: Tree | null = null
  private viewRange = { from: 0, to: 0 }
  private dirtyFrom = Infinity
  private dirtyTo = Infinity
  private source = ''
  private starts = [0]
  private parser: Parser
  private query: Query
  // Every line start at or before this offset is recorded in starts. Recording
  // stops there so opening a huge note scans only the window being parsed.
  private startsScanned = 0
  // The first newline at or after startsScanned when a search already found
  // one past its boundary, or -1 when none is known. Resuming from it keeps
  // chunk requests on a long line from rescanning the same text.
  private nextNewline = -1
  constructor(language: Language) {
    this.parser = parserFor(language)
    this.query = queryFor(language)
  }
  private ensureStarts(index: number): void {
    if (index <= this.startsScanned) return
    const source = this.source
    const starts = this.starts
    let at = this.nextNewline
    if (at < this.startsScanned) at = source.indexOf('\n', this.startsScanned)
    while (at !== -1 && at < index) {
      starts.push(at + 1)
      at = source.indexOf('\n', at + 1)
    }
    this.nextNewline = at
    this.startsScanned = at === -1 ? source.length : index
  }

  private point(index: number) {
    this.ensureStarts(index)
    return pointAt(this.starts, index)
  }

  private updateSource(source: string): void {
    if (source === this.source) return
    if (this.tree || this.viewTree) {
      const span = changedSpan(this.source, source)
      // updateStarts shifts the whole tail, so the old starts must be complete first.
      this.ensureStarts(this.source.length)
      const oldEndPosition = pointAt(this.starts, span.oldEndIndex)
      updateStarts(this.starts, source, span.startIndex, span.oldEndIndex, span.newEndIndex)
      this.startsScanned = source.length
      this.nextNewline = -1
      if (this.tree) {
        this.tree.edit(
          new Edit({
            ...span,
            startPosition: pointAt(this.starts, span.startIndex),
            oldEndPosition,
            newEndPosition: pointAt(this.starts, span.newEndIndex),
          })
        )
        const shifted = span.newEndIndex - span.oldEndIndex
        const map = (at: number) =>
          at <= span.startIndex ? at : at >= span.oldEndIndex ? at + shifted : span.newEndIndex
        this.dirtyFrom = Math.min(map(this.dirtyFrom), span.startIndex)
        this.dirtyTo = Math.max(map(this.dirtyTo), span.newEndIndex)
      }
    } else {
      this.starts = [0]
      this.startsScanned = 0
      this.nextNewline = -1
    }
    this.viewTree?.delete()
    this.viewTree = null
    this.source = source
  }

  private parse(source: string, range?: { from: number; to: number }): Tree {
    const includedRanges: Range[] | undefined = range
      ? [
          {
            startIndex: range.from,
            endIndex: range.to,
            startPosition: this.point(range.from),
            endPosition: this.point(range.to),
          },
        ]
      : undefined
    const tree = this.parser.parse(
      (index) => {
        this.ensureStarts(index + MAX_CHUNK)
        return parseChunk(source, index, this.starts)
      },
      range ? null : this.tree,
      includedRanges ? { includedRanges } : undefined
    )
    if (!tree) throw new Error('Unable to parse this note.')
    return tree
  }

  private setFullTree(tree: Tree): Tree {
    this.viewTree?.delete()
    this.viewTree = null
    this.tree?.delete()
    this.tree = tree
    this.dirtyFrom = Infinity
    this.dirtyTo = Infinity
    return tree
  }

  private windowRange(
    tree: Tree,
    range: { from: number; to: number }
  ): { from: number; to: number } {
    const root = tree.rootNode
    const count = root.childCount
    if (count === 0) return { from: 0, to: this.source.length }
    const childAt = (index: number): Node => {
      const node = root.child(index)
      if (!node) throw new Error('Missing syntax node.')
      return node
    }
    const overlaps = (index: number): boolean => {
      const node = childAt(index)
      return node.startIndex < this.dirtyTo && node.endIndex > this.dirtyFrom
    }
    let low = 0
    let high = count
    while (low < high) {
      const middle = (low + high) >> 1
      if (childAt(middle).endIndex <= range.from) low = middle + 1
      else high = middle
    }
    let first = low
    while (first >= 0 && first < count && overlaps(first)) first--
    low = 0
    high = count
    while (low < high) {
      const middle = (low + high) >> 1
      if (childAt(middle).startIndex >= range.to) high = middle
      else low = middle + 1
    }
    let last = low - 1
    while (last >= 0 && last < count && overlaps(last)) last++
    const from = first < 0 ? 0 : childAt(Math.min(first, count - 1)).startIndex
    const to = last >= count ? this.source.length : childAt(Math.max(last, 0)).endIndex
    return { from, to }
  }
  private treeFor(source: string, range: { from: number; to: number }): Tree {
    this.updateSource(source)
    if (this.viewTree && range.from >= this.viewRange.from && range.to <= this.viewRange.to)
      return this.viewTree
    if (this.tree && this.dirtyFrom === Infinity) return this.tree
    if (!this.tree) {
      if (range.from === 0 || (this.viewTree && range.from < this.viewRange.to)) {
        const to = Math.min(source.length, range.to + 4096)
        const tree = this.parse(source, { from: 0, to })
        if (to === source.length) return this.setFullTree(tree)
        this.viewTree = tree
        this.viewRange = { from: 0, to }
        return tree
      }
      return this.setFullTree(this.parse(source))
    }
    const window = this.windowRange(this.tree, range)
    if (window.from === 0 && window.to === source.length)
      return this.setFullTree(this.parse(source))
    const tree = this.parse(source, window)
    this.viewTree?.delete()
    this.viewTree = tree
    this.viewRange = window
    return tree
  }

  highlights(source: string, range = { from: 0, to: source.length }): Highlight[] {
    // Clamp to the document and widen to character boundaries: tree-sitter
    // points must be valid, and spans must not split a surrogate pair.
    let from = Math.min(Math.max(0, Math.trunc(range.from) || 0), source.length)
    let to = Math.min(Math.max(from, Math.trunc(range.to) || 0), source.length)
    if (splitsPair(source, from)) from--
    if (splitsPair(source, to)) to++
    if (from >= to) return []
    const tree = this.treeFor(source, { from, to })
    const captures = this.query.captures(tree.rootNode, {
      startPosition: this.point(from),
      endPosition: this.point(to),
    })
    const spans: Span[] = new Array(captures.length)
    for (let i = 0; i < captures.length; i++) {
      const { name, node, patternIndex } = captures[i]
      spans[i] = { from: node.startIndex, to: node.endIndex, style: name, patternIndex }
    }
    spans.sort(byPrecedence)
    const result: Highlight[] = []
    const stack: Span[] = []
    let position = from
    const flush = (end: number) => {
      while (stack.length) {
        const active = stack[stack.length - 1]
        const to = Math.min(end, active.to)
        if (position < to) {
          const previous = result[result.length - 1]
          if (previous?.to === position && previous.style === active.style) previous.to = to
          else result.push({ from: position, to, style: active.style })
          position = to
        }
        if (active.to > end) break
        stack.pop()
      }
      position = end
    }
    for (const span of spans) {
      const spanFrom = Math.max(from, span.from)
      const spanTo = Math.min(to, span.to)
      if (spanFrom >= spanTo) continue
      flush(spanFrom)
      stack.push(span)
    }
    flush(to)
    return result
  }

  destroy() {
    this.viewTree?.delete()
    this.tree?.delete()
  }
}

const MAX_CHUNK = 4096

function parseChunk(source: string, index: number, starts: number[]) {
  const next = firstAfter(starts, index)
  let end = next < starts.length ? starts[next] : source.length
  if (end - index > MAX_CHUNK) end = index + MAX_CHUNK
  if (end < source.length) {
    const code = source.charCodeAt(end)
    if (code >= 0xdc00 && code <= 0xdfff) end++
  }
  return source.slice(index, end)
}

const parsers = new WeakMap<Language, Parser>()
const queries = new WeakMap<Language, Query>()

function parserFor(language: Language) {
  let parser = parsers.get(language)
  if (!parser) {
    parser = new Parser()
    parser.setLanguage(language)
    parsers.set(language, parser)
  }
  return parser
}

function queryFor(language: Language) {
  let query = queries.get(language)
  if (!query) {
    query = new Query(language, typstHighlights)
    queries.set(language, query)
  }
  return query
}

export async function typstLanguage(runtime: Uint8Array, grammar: Uint8Array) {
  // Blob workers cannot resolve the default relative WASM URL,
  // even with wasmBinary.
  await Parser.init({ wasmBinary: runtime, locateFile: (name: string) => name })
  return Language.load(grammar)
}
