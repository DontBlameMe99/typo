import { Fzf } from 'fzf'
import type { Note, SearchMode, SearchResult } from '../model/types'
import { foldSearchText, isAsciiText } from '../text/text'

type NameEntry = {
  note: Note
  text: string
  folded: string
  plain: boolean
  letters?: number
  digits?: number
}
type NameMatch = { item: NameEntry; score: number }

type ContentEntry = {
  note: Note
  text: string
  folded: string | undefined
  starts: Int32Array | undefined
  absent?: Set<number>
  sourceStarts: Int32Array | undefined
  rev: number
  plain: boolean | undefined
}

type RankedResult = {
  result: SearchResult
  rank: number
  score: number
  length: number
}

function nameEntry(note: Note, text: string): NameEntry {
  const plain = isAsciiText(text)
  return { note, text, folded: foldSearchText(text, plain), plain }
}

function uiBudget() {
  let started = performance.now()
  return {
    over: () => performance.now() - started >= 6,
    yieldFrame: () =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          started = performance.now()
          resolve()
        }, 0)
      ),
  }
}

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true
  const code = text.charCodeAt(index - 1)
  return !((code >= 48 && code <= 57) || (code >= 97 && code <= 122))
}

function literalScore(length: number, exact: boolean, at: number, boundary: boolean): number {
  return 10000 - length + (exact ? 5000 : 0) + (boundary ? 100 : 0) - Math.min(at, 100)
}

function containsAll(text: string, pattern: string): boolean {
  for (let index = 0; index < pattern.length; index++)
    if (text.indexOf(pattern[index]) < 0) return false
  return true
}

function fuzzyScoreInRange(text: string, pattern: string, start: number, end: number): number {
  let position = start - 1
  let first = 0
  let score = 0
  let run = 0
  for (let index = 0; index < pattern.length; index++) {
    const at = text.indexOf(pattern[index], position + 1)
    if (at < 0 || at >= end) return Number.NaN
    if (index === 0) first = at - start
    const gap = at - position - 1
    if (gap === 0) run++
    else {
      run = 0
      score -= Math.min(gap, 8)
    }
    score += 2 + Math.min(run, 3)
    position = at
  }
  score -= (end - start) * 0.02 + Math.min(first, 40) * 0.1
  return score
}

function isSpace(code: number): boolean {
  if (code > 32 && code < 0x7f) return false
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  )
}

type LineInfo = { line: number; left: number; right: number }

let offsetScratch = new Int32Array(256)

function lineStarts(text: string): Int32Array {
  offsetScratch[0] = 0
  let count = 1
  let index = text.indexOf('\n')
  while (index !== -1) {
    if (count === offsetScratch.length) {
      const grown = new Int32Array(offsetScratch.length * 2)
      grown.set(offsetScratch)
      offsetScratch = grown
    }
    offsetScratch[count++] = index + 1
    index = text.indexOf('\n', index + 1)
  }
  return offsetScratch.slice(0, count)
}

function lineOffsets(entry: ContentEntry, text: string): Int32Array {
  entry.starts ??= lineStarts(text)
  return entry.starts
}

function lineOf(starts: Int32Array, at: number, line: number): number {
  while (line + 1 < starts.length && starts[line + 1] <= at) line++
  return line
}

function lineAt(text: string, starts: Int32Array, line: number): LineInfo {
  const start = starts[line]
  const end = line + 1 < starts.length ? starts[line + 1] - 1 : text.length
  let left = start
  while (left < end && isSpace(text.charCodeAt(left))) left++
  let right = end
  while (right > left && isSpace(text.charCodeAt(right - 1))) right--
  return { line, left, right }
}

function sourceLine(entry: ContentEntry, line: number): { left: number; right: number } {
  entry.sourceStarts ??= lineStarts(entry.text)
  const starts = entry.sourceStarts
  if (line >= starts.length) return { left: 0, right: 0 }
  const { left, right } = lineAt(entry.text, starts, line)
  return { left, right }
}

// Folding changes character lengths, so map folded offsets back
// before addressing the source.
function foldedOffset(source: string, offset: number): number {
  if (isAsciiText(source)) return offset
  let foldedAt = 0
  let sourceAt = 0
  for (const character of source) {
    const folded = character.charCodeAt(0) < 128 ? 1 : foldSearchText(character).length
    if (folded && foldedAt + folded > offset) return sourceAt
    foldedAt += folded
    sourceAt += character.length
  }
  return source.length
}

type ContentHit = { text: string; line: number; offset: number; length: number; score: number }

function contentHit(
  entry: ContentEntry,
  _lower: string,
  info: LineInfo,
  offset: number,
  score: number,
  foldedLength = 0
): ContentHit {
  entry.plain ??= isAsciiText(entry.text)
  if (entry.plain) {
    return {
      text: entry.text.slice(info.left, info.right),
      line: info.line + 1,
      offset,
      length: foldedLength,
      score,
    }
  }
  const { left, right } = sourceLine(entry, info.line)
  const text = entry.text.slice(left, right)
  // Map from the untrimmed line origin: folding trims different amounts
  // than the source trim (a leading mark folds away, then spaces trim),
  // so a trimmed-origin offset lands on the wrong character. Both match
  // endpoints map through per-character fold lengths.
  const sourceStarts = entry.sourceStarts ?? lineStarts(entry.text)
  const lineStart = sourceStarts[info.line]
  const lineEnd =
    info.line + 1 < sourceStarts.length ? sourceStarts[info.line + 1] - 1 : entry.text.length
  const lineText = entry.text.slice(lineStart, lineEnd)
  const foldedStart = (entry.starts ?? lineOffsets(entry, entry.folded ?? entry.text))[info.line]
  const foldedAt = info.left + offset - foldedStart
  const at = Math.max(0, foldedOffset(lineText, foldedAt) - (left - lineStart))
  const endAt = Math.max(at, foldedOffset(lineText, foldedAt + foldedLength) - (left - lineStart))
  return { text, line: info.line + 1, offset: at, length: endAt - at, score }
}

function snippetText(text: string, offset: number, length = 0): string {
  let from = Math.max(0, offset - 50)
  // Keep both edges on character boundaries: a sliced pair renders broken.
  if (from > 0 && from < text.length) {
    const code = text.charCodeAt(from)
    const before = text.charCodeAt(from - 1)
    if (code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff) from--
  }
  let to = Math.min(text.length, Math.max(from + 180, offset + length))
  if (to > from && to < text.length) {
    const code = text.charCodeAt(to)
    const before = text.charCodeAt(to - 1)
    if (code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff) to--
  }
  return `${from ? '…' : ''}${text.slice(from, to)}${text.length > to ? '…' : ''}`
}

function literalHit(
  entry: ContentEntry,
  text: string,
  term: string,
  lower: string
): ContentHit | null {
  const length = term.length
  let at = text.indexOf(term)
  if (at < 0) return null
  const starts = lineOffsets(entry, text)
  let line = 0
  let best = -Infinity
  let bestAt = 0
  let bestLine = 0
  let bestLeft = 0
  let bestRight = 0
  let trimmedLine = -1
  let left = 0
  let right = 0
  let lineEnd = 0
  let onLine = 0
  while (at >= 0) {
    while (line + 1 < starts.length && starts[line + 1] <= at) line++
    if (line !== trimmedLine) {
      lineEnd = line + 1 < starts.length ? starts[line + 1] - 1 : text.length
      left = starts[line]
      while (left < lineEnd && isSpace(text.charCodeAt(left))) left++
      right = lineEnd
      while (right > left && isSpace(text.charCodeAt(right - 1))) right--
      trimmedLine = line
      onLine = 0
    }
    onLine++
    if (at >= left && at + length <= right) {
      const score = literalScore(
        right - left,
        right - left === length,
        at - left,
        at === left || isBoundary(text, at)
      )
      if (score > best) {
        best = score
        bestAt = at - left
        bestLine = line
        bestLeft = left
        bestRight = right
      }
    }
    // Every occurrence scores, not only the first on its line: a later one
    // on the same line can beat the first. Past a few dozen on one line the
    // remaining overlaps cannot change the winner enough to matter, and
    // rescanning a long repetitive run of them is quadratic in term length.
    at = onLine >= 32 ? text.indexOf(term, lineEnd + 1) : text.indexOf(term, at + 1)
  }
  if (best === -Infinity) return null
  return contentHit(
    entry,
    lower,
    { line: bestLine, left: bestLeft, right: bestRight },
    bestAt,
    best,
    length
  )
}

function fuzzyHit(
  entry: ContentEntry,
  text: string,
  pattern: string,
  lower: string
): ContentHit | null {
  const starts = lineOffsets(entry, text)
  let best = -Infinity
  let bestLength = 0
  let bestLine = 0
  let bestLeft = 0
  let bestRight = 0
  for (let line = 0; line < starts.length; line++) {
    const end = line + 1 < starts.length ? starts[line + 1] - 1 : text.length
    let left = starts[line]
    while (left < end && isSpace(text.charCodeAt(left))) left++
    let right = end
    while (right > left && isSpace(text.charCodeAt(right - 1))) right--
    if (right > left) {
      const score = fuzzyScoreInRange(text, pattern, left, right)
      const length = right - left
      if (score > best || (score === best && length < bestLength)) {
        best = score
        bestLength = length
        bestLine = line
        bestLeft = left
        bestRight = right
      }
    }
  }
  if (best === -Infinity) return null
  return contentHit(
    entry,
    lower,
    { line: bestLine, left: bestLeft, right: bestRight },
    text.indexOf(pattern[0], bestLeft) - bestLeft,
    best,
    pattern.length
  )
}

function lineHit(entry: ContentEntry, folded: string, term: string): ContentHit | null {
  const at = folded.indexOf(term)
  if (at < 0) return null
  const starts = lineOffsets(entry, folded)
  const info = lineAt(folded, starts, lineOf(starts, at, 0))
  return contentHit(entry, term, info, at - info.left, 0, term.length)
}

const HIT_CACHE_LIMIT = 8

function dropOldest<K, V>(map: Map<K, V>): void {
  const oldest = map.keys().next()
  if (!oldest.done) map.delete(oldest.value)
}

type NoteSearch = ((
  query: string,
  mode: SearchMode,
  cancelled?: () => boolean
) => Promise<SearchResult[]>) & {
  update(notes: readonly Note[]): void
  warm(): Promise<void>
}

export function createNoteSearch(initial: readonly Note[]): NoteSearch {
  let notes = initial
  let names = nameIndex(notes)
  let all: { note: Note }[] | null = null
  let entries: ContentEntry[] | null = null
  let content: Promise<ContentEntry[]> | undefined
  let version = 0
  let request = 0
  const hitCache = new Map<
    string,
    Map<string, { text: string; entry: ContentEntry; rev: number; hit: ContentHit | null }>
  >()
  const cachedHit = (
    key: string,
    entry: ContentEntry,
    text: string,
    term: string,
    lower: string,
    kind: 'literal' | 'fuzzy'
  ): ContentHit | null => {
    let byNote = hitCache.get(key)
    if (!byNote) {
      if (hitCache.size === HIT_CACHE_LIMIT) dropOldest(hitCache)
      byNote = new Map()
      hitCache.set(key, byNote)
    }
    const path = entry.note.path
    const cached = byNote.get(path)
    if (cached && cached.entry === entry && cached.rev === entry.rev && cached.text === text)
      return cached.hit
    const hit =
      kind === 'literal' ? literalHit(entry, text, term, lower) : fuzzyHit(entry, text, term, lower)
    byNote.set(path, { text, entry, rev: entry.rev, hit })
    return hit
  }

  const entryFor = (note: Note): ContentEntry => {
    const text = note.source
    const plain = isAsciiText(text)
    return {
      note,
      text,
      folded: foldSearchText(text, plain),
      starts: undefined,
      sourceStarts: undefined,
      plain,
      rev: 0,
    }
  }

  const foldedOf = (entry: ContentEntry): string => {
    entry.plain ??= isAsciiText(entry.text)
    entry.folded ??= foldSearchText(entry.text, entry.plain)
    return entry.folded
  }

  const refresh = (entry: ContentEntry, note: Note): ContentEntry => {
    if (entry.text !== note.source) {
      entry.text = note.source
      entry.plain = undefined
      entry.rev++
      entry.folded = undefined
      entry.starts = undefined
      entry.absent = undefined
      entry.sourceStarts = undefined
    }
    entry.note = note
    return entry
  }

  const patch = (current: ContentEntry[], next: readonly Note[]): ContentEntry[] => {
    let sameOrder = next.length === current.length
    if (sameOrder) {
      for (let index = 0; index < next.length; index++) {
        const note = next[index]
        if (note !== current[index].note && note.path !== current[index].note.path) {
          sameOrder = false
          break
        }
      }
    }
    if (sameOrder) {
      for (let index = 0; index < next.length; index++) refresh(current[index], next[index])
      return current
    }
    const byPath = new Map(current.map((entry) => [entry.note.path, entry]))
    return next.map((note) => {
      const existing = byPath.get(note.path)
      return existing ? refresh(existing, note) : entryFor(note)
    })
  }

  const indexContent = async (snapshot: readonly Note[], builtVersion: number) => {
    const built: ContentEntry[] = []
    const budget = uiBudget()
    const started = performance.now()
    let yielded = false
    let size = 0
    for (const note of snapshot) {
      const entry = entryFor(note)
      built.push(entry)
      size += entry.text.length
      if ((built.length & 63) === 0 && budget.over()) {
        const left = snapshot.length - built.length
        if (left > 0 && ((performance.now() - started) / built.length) * left > 2) {
          yielded = true
          await budget.yieldFrame()
        }
      }
    }
    if (!yielded && size >= 262144) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    entries = builtVersion === version ? built : patch(built, notes)
    content = Promise.resolve(entries)
    return entries
  }

  const search = async (
    query: string,
    mode: SearchMode,
    cancelled = () => false
  ): Promise<SearchResult[]> => {
    const current = ++request
    const budget = uiBudget()
    const value = query.trim()
    if (!value) {
      if (cancelled()) return []
      all ??= notes.map((note) => ({ note }))
      return all.slice()
    }
    const folded = foldSearchText(value)
    if (!folded) return []

    const searchTerms = async (terms: string[]): Promise<SearchResult[]> => {
      if (!content) content = indexContent(notes, version)
      const currentEntries = await content
      const namesOnly = mode === 'names'
      const contentOnly = mode === 'content'
      const hits: { result: SearchResult; matched: number; titleHits: number; score: number }[] = []
      let scanned = 0
      for (const entry of currentEntries) {
        if (current !== request || cancelled()) return []
        if ((++scanned & 63) === 0 && budget.over()) await budget.yieldFrame()
        const note = entry.note
        const name = foldedName(note)
        const title = name.foldedTitle
        const path = name.foldedPath
        const foldedText = namesOnly ? '' : foldedOf(entry)
        let matched = 0
        let titleHits = 0
        let score = 0
        let snippetTerm = ''
        for (const term of terms) {
          const inTitle = !contentOnly && title.includes(term)
          const inPath = !contentOnly && path.includes(term)
          const inContent = !namesOnly && foldedText.includes(term)
          if (!inTitle && !inPath && !inContent) continue
          matched++
          if (inTitle) {
            titleHits++
            score += 1000 + (title.startsWith(term) ? 200 : 0)
          } else if (inPath) score += 400
          else score += 100
          if (inContent && !snippetTerm) snippetTerm = term
        }
        if (matched === 0) continue
        score += matched * 5000 + (titleHits === terms.length ? 3000 : 0)
        score += Math.max(0, 100 - Math.min(title.length, 100))
        const result: SearchResult = { note }
        if (snippetTerm) {
          const hit = lineHit(entry, foldedText, snippetTerm)
          if (hit) {
            result.line = hit.line
            result.snippet = snippetText(hit.text, hit.offset, hit.length)
          }
        }
        hits.push({ result, matched, titleHits, score })
      }
      return hits
        .sort((a, b) => b.matched - a.matched || b.titleHits - a.titleHits || b.score - a.score)
        .map(({ result }) => result)
    }

    const lower = value.toLowerCase()
    const terms = folded.split(/\s+/u).filter(Boolean)
    if (terms.length === 0) return []
    if (terms.length > 1) return searchTerms(terms)
    // Folding can leave a boundary space (a leading combining mark folds
    // away), so the single term is the split result, not the folded string.
    const termText = terms[0]
    const found = new Map<string, RankedResult>()
    const add = (
      note: Note,
      text: string,
      line: number | undefined,
      rank: number,
      score: number,
      offset: number,
      spanLength = 0
    ) => {
      const length = text.length
      const previous = found.get(note.path)
      if (
        previous &&
        (previous.rank < rank ||
          (previous.rank === rank &&
            (previous.score > score || (previous.score === score && previous.length <= length))))
      )
        return
      const result: SearchResult = { note }
      if (line !== undefined) {
        result.line = line
        result.snippet = snippetText(text, offset, spanLength)
      }
      found.set(note.path, { result, rank, score, length })
    }

    const first = termText[0]
    const firstCode = termText.charCodeAt(0)
    const literalKey = JSON.stringify(['literal', termText, lower])
    const fuzzyKey = JSON.stringify(['fuzzy', termText, lower])
    if (mode !== 'content') {
      for (const { item, score } of names.find(value))
        add(item.note, item.text, undefined, item.folded.includes(termText) ? 0 : 2, score, 0)
    }
    if (mode !== 'names') {
      if (!content) content = indexContent(notes, version)
      const currentEntries = await content
      let scanned = 0
      for (const entry of currentEntries) {
        if (current !== request || cancelled()) return []
        if (found.get(entry.note.path)?.rank !== 0) {
          const foldedText = foldedOf(entry)
          const absent = firstCode < 128 && entry.absent?.has(firstCode)
          if (!absent && foldedText.indexOf(first) >= 0) {
            const literal = cachedHit(literalKey, entry, foldedText, termText, lower, 'literal')
            if (literal)
              add(
                entry.note,
                literal.text,
                literal.line,
                1,
                literal.score,
                literal.offset,
                literal.length
              )
            else if (containsAll(foldedText, termText)) {
              const fuzzy = cachedHit(fuzzyKey, entry, foldedText, termText, lower, 'fuzzy')
              if (fuzzy)
                add(entry.note, fuzzy.text, fuzzy.line, 3, fuzzy.score, fuzzy.offset, fuzzy.length)
            }
          } else if (!absent && firstCode < 128) {
            if (!entry.absent) entry.absent = new Set()
            entry.absent.add(firstCode)
          }
        }
        if ((++scanned & 63) === 0 && budget.over()) await budget.yieldFrame()
      }
    }
    return [...found.values()]
      .sort((a, b) => a.rank - b.rank || b.score - a.score || a.length - b.length)
      .map(({ result }) => result)
  }

  search.warm = async () => {
    if (!content) content = indexContent(notes, version)
    await content
  }

  search.update = (next: readonly Note[]) => {
    let renamed = next.length !== notes.length
    const replaced: Note[] = []
    if (!renamed) {
      for (let index = 0; index < next.length; index++) {
        const note = next[index]
        const previous = notes[index]
        if (note !== previous) replaced.push(note)
        if (note !== previous && (note.path !== previous.path || note.title !== previous.title)) {
          renamed = true
          break
        }
      }
    }
    notes = next
    if (renamed) names = nameIndex(next)
    else if (replaced.length) names.refresh(replaced)
    all = null
    version++
    request++
    if (renamed) hitCache.clear()
    if (entries) {
      entries = patch(entries, next)
      content = Promise.resolve(entries)
    }
  }

  return search
}

type FoldedName = { title: string; path: string; foldedTitle: string; foldedPath: string }

const foldedNames = new WeakMap<Note, FoldedName>()

function foldedName(note: Note): FoldedName {
  const cached = foldedNames.get(note)
  if (cached && cached.title === note.title && cached.path === note.path) return cached
  const entry = {
    title: note.title,
    path: note.path,
    foldedTitle: foldSearchText(note.title),
    foldedPath: foldSearchText(note.path),
  }
  foldedNames.set(note, entry)
  return entry
}

const NAME_OPTIONS = {
  selector: (entry: NameEntry) => entry.text,
  casing: 'case-insensitive' as const,
  sort: false,
}

function cacheNameMasks(entry: NameEntry): void {
  if (entry.letters !== undefined && entry.digits !== undefined) return
  let letters = 0
  let digits = 0
  for (let index = 0; index < entry.folded.length; index++) {
    const code = entry.folded.charCodeAt(index)
    if (code >= 97 && code <= 122) letters |= 1 << (code - 97)
    else if (code >= 48 && code <= 57) digits |= 1 << (code - 48)
  }
  entry.letters = letters
  entry.digits = digits
}

function queryMasks(value: string): [number, number] | null {
  let letters = 0
  let digits = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 97 && code <= 122) letters |= 1 << (code - 97)
    else if (code >= 48 && code <= 57) digits |= 1 << (code - 48)
    else return null
  }
  return [letters, digits]
}

function nameIndex(notes: readonly Note[]) {
  const entries: NameEntry[] = []
  const byPath = new Map<string, NameEntry[]>()
  for (const note of notes) {
    const titleEntry = nameEntry(note, note.title)
    const pathEntry = nameEntry(note, note.path)
    entries.push(titleEntry, pathEntry)
    const existing = byPath.get(note.path)
    if (existing) existing.push(titleEntry, pathEntry)
    else byPath.set(note.path, [titleEntry, pathEntry])
  }
  let index: Fzf<NameEntry[]> | undefined
  let digitIndex: Map<number, NameEntry[]> | undefined
  let digitIndexReady = false
  const cache = new Map<string, NameMatch[]>()
  const remember = (value: string, matches: NameMatch[]) => {
    if (cache.size === 8) dropOldest(cache)
    // FZF matches on its own normalization, which misses some folded
    // substrings (İ folds to i here). Union those in so a literal folded
    // substring of a title or path is always found.
    let result = matches
    if (!isAsciiText(value)) {
      const foldedQuery = foldSearchText(value)
      if (foldedQuery) {
        const seen = new Set(matches.map((match) => match.item))
        const extra: NameMatch[] = []
        for (const entry of entries)
          if (!seen.has(entry) && entry.folded.includes(foldedQuery))
            extra.push({ item: entry, score: 0 })
        if (extra.length) result = [...matches, ...extra]
      }
    }
    cache.set(value, result)
    return result
  }
  const allPlain = entries.every((entry) => entry.plain)
  const entriesForDigits = (mask: number): NameEntry[] | null => {
    if (!mask) return entries
    digitIndex ??= new Map()
    if (!digitIndexReady) {
      for (const entry of entries) {
        cacheNameMasks(entry)
        for (let digit = 0; digit < 10; digit++) {
          const bit = 1 << digit
          if (!((entry.digits ?? 0) & bit)) continue
          const bucket = digitIndex.get(bit)
          if (bucket) bucket.push(entry)
          else digitIndex.set(bit, [entry])
        }
      }
      digitIndexReady = true
    }
    let selected: NameEntry[] | null = null
    for (let digit = 0; digit < 10; digit++) {
      const bit = 1 << digit
      if (!(mask & bit)) continue
      const bucket = digitIndex.get(bit)
      if (!bucket) return null
      if (!selected || bucket.length < selected.length) selected = bucket
    }
    return selected
  }
  const everything = () => (index ??= new Fzf(entries, NAME_OPTIONS))
  return {
    find(value: string) {
      const cached = cache.get(value)
      if (cached) return cached
      if (entries.length === 0) return remember(value, [])
      if (!isAsciiText(value)) return remember(value, everything().find(value))
      const needle = value.toLowerCase()
      const masks = queryMasks(needle)
      const pool = allPlain && masks?.[1] ? entriesForDigits(masks[1]) : entries
      if (!pool) return remember(value, [])
      const candidates: NameEntry[] = []
      for (const entry of pool) {
        if (!entry.plain) {
          candidates.push(entry)
          continue
        }
        if (masks) {
          cacheNameMasks(entry)
          if (
            ((entry.letters ?? 0) & masks[0]) !== masks[0] ||
            ((entry.digits ?? 0) & masks[1]) !== masks[1]
          )
            continue
        }
        if (isSubsequence(entry.folded, needle)) candidates.push(entry)
      }
      if (candidates.length === 0) return remember(value, [])
      if (candidates.length * 2 > entries.length) return remember(value, everything().find(value))
      return remember(value, new Fzf(candidates, NAME_OPTIONS).find(value))
    },
    refresh(changed: readonly Note[]) {
      // Titles and paths are unchanged on this path, but the note objects
      // are new: point just their entries at them so results carry the
      // current notes.
      for (const note of changed) {
        const list = byPath.get(note.path)
        if (list) for (const entry of list) entry.note = note
      }
    },
  }
}

function isSubsequence(text: string, needle: string): boolean {
  let position = -1
  for (let index = 0; index < needle.length; index++) {
    position = text.indexOf(needle[index], position + 1)
    if (position < 0) return false
  }
  return true
}
