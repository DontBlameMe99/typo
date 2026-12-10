import { Fzf } from 'fzf'
import { foldSearchText, isAsciiText } from '../text'
import type { Note, SearchMode, SearchResult } from '../types'

type NameEntry = {
  note: Note
  text: string
  folded: string
  // Lowercasing is folding for ASCII, so a plain entry can only match a query
  // whose characters appear in it in order.
  plain: boolean
  letters?: number
  digits?: number
}
type NameMatch = { item: NameEntry; score: number }

type ContentEntry = {
  note: Note
  text: string
  // Folding is cleared by an edit and paid for by the next query, so a burst of
  // keystrokes on one note folds it once instead of once per keystroke.
  folded: string | undefined
  // Line starts of the folded text, indexed once and dropped with the fold.
  starts: Int32Array | undefined
  // ASCII code units proven absent from the folded text. A run of queries
  // starting with a missing character (typing z, zz, zzq) would otherwise
  // rescan the whole note on every keystroke just to prove absence again.
  // Cleared with the fold on edit.
  absent?: Set<number>
  sourceStarts: Int32Array | undefined
  // Bumped on every source change, so cache validation never has to compare
  // full source strings to tell an edit apart.
  rev: number
  // ASCII folds one-to-one, so folded bounds address the source directly and
  // no source line scan is needed to build a hit.
  plain: boolean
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

// Cooperative yielding: hand the frame back once a slide has run for 6ms.
function uiBudget() {
  let started = performance.now()
  return {
    over: () => performance.now() - started >= 6,
    yieldFrame: () =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          // Reset once the timer has fired, so its delay is not counted against
          // the next slice and every entry after it yields again.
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

// A line can only match when every query character occurs somewhere in the note.
// This is one native scan per character instead of walking every line.
function containsAll(text: string, pattern: string): boolean {
  for (let index = 0; index < pattern.length; index++)
    if (text.indexOf(pattern[index]) < 0) return false
  return true
}

// The fuzzy score of `pattern` inside [start, end), or NaN when the pattern is
// not a subsequence of that range. Scoring against the source keeps long notes
// allocation free: only the winning line is ever sliced.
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

// Same whitespace set as String.prototype.trim.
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

// A note's line starts are indexed once and kept, so a query reads a line's
// bounds instead of scanning for them on every hit.
function lineOffsets(entry: ContentEntry, text: string): Int32Array {
  entry.starts ??= lineStarts(text)
  return entry.starts
}

// The line holding `at`, walked forward from `line` because occurrences arrive
// in order.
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
  const end = line + 1 < starts.length ? starts[line + 1] - 1 : entry.text.length
  let left = starts[line]
  while (left < end && isSpace(entry.text.charCodeAt(left))) left++
  let right = end
  while (right > left && isSpace(entry.text.charCodeAt(right - 1))) right--
  return { left, right }
}

// Folding changes per-character lengths (a Hangul syllable becomes two jamo,
// a combining mark vanishes), so a folded offset addresses the source only
// after mapping it through the characters before it.
function foldedOffset(source: string, offset: number): number {
  // ASCII folds one-to-one, so offsets already address the source.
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

type ContentHit = { text: string; line: number; offset: number; score: number }

function contentHit(
  entry: ContentEntry,
  lower: string,
  info: LineInfo,
  offset: number,
  score: number
): ContentHit {
  if (entry.plain) {
    return { text: entry.text.slice(info.left, info.right), line: info.line + 1, offset, score }
  }
  const { left, right } = sourceLine(entry, info.line)
  const text = entry.text.slice(left, right)
  const aligned = foldSearchText(text).length === info.right - info.left
  const at = aligned ? foldedOffset(text, offset) : Math.max(0, text.toLowerCase().indexOf(lower))
  return { text, line: info.line + 1, offset: at, score }
}

function snippetText(text: string, offset: number): string {
  const from = Math.max(0, offset - 50)
  return `${from ? '…' : ''}${text.slice(from, from + 180)}${text.length > from + 180 ? '…' : ''}`
}

// The best line containing `term`: short lines and matches at a word start rank
// first. Every matching line is scored, so the reported line and the score that
// orders results do not depend on how many times the term occurs. Bounds are
// kept in locals because this loop runs once per occurrence in the vault.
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
  while (at >= 0) {
    while (line + 1 < starts.length && starts[line + 1] <= at) line++
    const end = line + 1 < starts.length ? starts[line + 1] - 1 : text.length
    let left = starts[line]
    while (left < end && isSpace(text.charCodeAt(left))) left++
    let right = end
    while (right > left && isSpace(text.charCodeAt(right - 1))) right--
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
    at = text.indexOf(term, end + 1)
  }
  if (best === -Infinity) return null
  return contentHit(
    entry,
    lower,
    { line: bestLine, left: bestLeft, right: bestRight },
    bestAt,
    best
  )
}

// The best line whose characters hold `pattern` in order. Every line is scored,
// so the result does not depend on where in the note the best line sits.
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
    best
  )
}

function lineHit(entry: ContentEntry, folded: string, term: string): ContentHit | null {
  const at = folded.indexOf(term)
  if (at < 0) return null
  const starts = lineOffsets(entry, folded)
  const info = lineAt(folded, starts, lineOf(starts, at, 0))
  return contentHit(entry, term, info, at - info.left, 0)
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
  // Snapshot by value, not by the previous array: an in-place title or path
  // edit mutates the previous objects too, so comparing arrays misses it.
  let indexedNames = notes.map((note) => [note.title, note.path] as const)
  let all: { note: Note }[] | null = null
  let entries: ContentEntry[] | null = null
  let content: Promise<ContentEntry[]> | undefined
  let version = 0
  let request = 0
  // Search-as-you-type repeats the same query across keystrokes. One map per
  // query keeps reuse cheap without allocating state for every note on the first
  // search after launch.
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

  const foldedOf = (entry: ContentEntry): string => (entry.folded ??= foldSearchText(entry.text))

  // Notes keep their object identity across scans, so an edit updates the entry in
  // place instead of copying the whole index.
  const refresh = (entry: ContentEntry, note: Note): ContentEntry => {
    if (entry.text !== note.source) {
      entry.text = note.source
      entry.plain = isAsciiText(note.source)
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
        // Handing the frame back costs a timer round trip, so only take it when
        // the rest of the index would hold the frame longer than that.
        const left = snapshot.length - built.length
        if (left > 0 && ((performance.now() - started) / built.length) * left > 2) {
          yielded = true
          await budget.yieldFrame()
        }
      }
    } // A large note can fold inside one budget slice, so let timers run once.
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
      all ??= notes.map((note) => ({ note }))
      return all.slice()
    }
    const folded = foldSearchText(value)
    // A query made only of combining marks folds to nothing, and an empty pattern
    // would match every position. Treat it as no query rather than matching all.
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
          else {
            score += 100
            if (!snippetTerm) snippetTerm = term
          }
        }
        if (matched === 0) continue
        score += matched * 5000 + (titleHits === terms.length ? 3000 : 0)
        score += Math.max(0, 100 - Math.min(title.length, 100))
        const result: SearchResult = { note }
        if (snippetTerm) {
          const hit = lineHit(entry, foldedText, snippetTerm)
          if (hit) {
            result.line = hit.line
            result.snippet = snippetText(hit.text, hit.offset)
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
    if (terms.length > 1) return searchTerms(terms)
    const found = new Map<string, RankedResult>()
    const add = (
      note: Note,
      text: string,
      line: number | undefined,
      rank: number,
      score: number,
      offset: number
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
        result.snippet = snippetText(text, offset)
      }
      found.set(note.path, { result, rank, score, length })
    }

    const first = folded[0]
    const firstCode = folded.charCodeAt(0)
    const literalKey = JSON.stringify(['literal', folded, lower])
    const fuzzyKey = JSON.stringify(['fuzzy', folded, lower])
    if (mode !== 'content') {
      for (const { item, score } of names.find(value))
        add(item.note, item.text, undefined, item.folded.includes(folded) ? 0 : 2, score, 0)
    }
    if (mode !== 'names') {
      if (!content) content = indexContent(notes, version)
      const currentEntries = await content
      let scanned = 0
      for (const entry of currentEntries) {
        if (current !== request || cancelled()) return []
        // Nothing in the content can outrank a name hit for the same note.
        if (found.get(entry.note.path)?.rank !== 0) {
          const foldedText = foldedOf(entry)
          // A note without the query's first character can match neither way.
          const absent = firstCode < 128 && entry.absent?.has(firstCode)
          if (!absent && foldedText.indexOf(first) >= 0) {
            const literal = cachedHit(literalKey, entry, foldedText, folded, lower, 'literal')
            if (literal)
              add(entry.note, literal.text, literal.line, 1, literal.score, literal.offset)
            else if (containsAll(foldedText, folded)) {
              const fuzzy = cachedHit(fuzzyKey, entry, foldedText, folded, lower, 'fuzzy')
              if (fuzzy) add(entry.note, fuzzy.text, fuzzy.line, 3, fuzzy.score, fuzzy.offset)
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
    if (!renamed) {
      for (let index = 0; index < next.length; index++) {
        const note = next[index]
        if (note.path !== indexedNames[index][1] || note.title !== indexedNames[index][0]) {
          renamed = true
          break
        }
      }
    }
    notes = next
    if (renamed) {
      names = nameIndex(next)
      indexedNames = next.map((note) => [note.title, note.path] as const)
    }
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

// A name can only match when the query's characters appear in it in order, and
// deciding that is much cheaper than the scoring pass FZF runs per entry. Only
// candidates reach it, so a query with few candidates never needs the index over
// every name at all.
function nameIndex(notes: readonly Note[]) {
  const entries: NameEntry[] = []
  for (const note of notes) {
    entries.push(nameEntry(note, note.title), nameEntry(note, note.path))
  }
  let index: Fzf<NameEntry[]> | undefined
  let digitIndex: Map<number, NameEntry[]> | undefined
  let digitIndexReady = false
  const cache = new Map<string, NameMatch[]>()
  const remember = (value: string, matches: NameMatch[]) => {
    if (cache.size === 8) dropOldest(cache)
    cache.set(value, matches)
    return matches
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
      // Normalization can map characters this prefilter does not, so leave those
      // queries to FZF alone.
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
