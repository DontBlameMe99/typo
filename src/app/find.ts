type FindSelection = { start: number; end: number }

const FINAL_SIGMA = /\u03c2/gu

// One sigma form everywhere: lowercasing a query that ends in sigma picks
// the final form, which never occurs mid-word in the lowered source.
export function loweredQuery(query: string): string {
  return query.toLocaleLowerCase().replace(FINAL_SIGMA, '\u03c3')
}
export function loweredText(source: string): {
  text: string
  map(at: number, end: number): FindSelection
} {
  const text = source.toLocaleLowerCase().replace(FINAL_SIGMA, '\u03c3')
  // A match can still land inside a surrogate pair when the needle itself
  // is a lone surrogate half. Selections always cover whole characters.
  const snapPair = (start: number, end: number): FindSelection => {
    let from = start
    let to = end
    if (from > 0 && from < source.length) {
      const code = source.charCodeAt(from)
      const before = source.charCodeAt(from - 1)
      if (code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff) from--
    }
    if (to > 0 && to < source.length) {
      const code = source.charCodeAt(to)
      const before = source.charCodeAt(to - 1)
      if (code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff) to++
    }
    return { start: from, end: to }
  }
  if (text.length === source.length) {
    return { text, map: snapPair }
  }
  const sourceBounds = [0]
  const loweredBounds = [0]
  let sourceOffset = 0
  let loweredOffset = 0
  for (const character of source) {
    sourceOffset += character.length
    loweredOffset += character.toLocaleLowerCase().length
    sourceBounds.push(sourceOffset)
    loweredBounds.push(loweredOffset)
  }
  if (loweredOffset !== text.length) {
    return { text, map: snapPair }
  }
  return {
    text,
    map(at, end) {
      let low = 0
      let high = loweredBounds.length - 1
      while (low < high) {
        const mid = (low + high + 1) >> 1
        if (loweredBounds[mid] <= at) low = mid
        else high = mid - 1
      }
      const startBoundary = low
      if (end <= at) return { start: sourceBounds[startBoundary], end: sourceBounds[startBoundary] }
      let endLow = startBoundary + 1
      let endHigh = loweredBounds.length - 1
      while (endLow < endHigh) {
        const mid = (endLow + endHigh) >> 1
        if (loweredBounds[mid] < end) endLow = mid + 1
        else endHigh = mid
      }
      return { start: sourceBounds[startBoundary], end: sourceBounds[endLow] }
    },
  }
}

export function findSelections(source: string, query: string): FindSelection[] {
  if (!query) return []
  const haystack = loweredText(source)
  const needle = loweredQuery(query)
  const found: FindSelection[] = []
  let offset = 0
  while (offset <= haystack.text.length) {
    const at = haystack.text.indexOf(needle, offset)
    if (at < 0) break
    found.push(haystack.map(at, at + needle.length))
    offset = at + Math.max(1, needle.length)
  }
  return found
}

export function findMatches(source: string, query: string): number[] {
  return findSelections(source, query).map((selection) => selection.start)
}

export function findFirst(source: string, query: string): FindSelection | undefined {
  if (!query) return undefined
  const haystack = loweredText(source)
  const needle = loweredQuery(query)
  const at = haystack.text.indexOf(needle)
  return at >= 0 ? haystack.map(at, at + needle.length) : undefined
}

export function initialFindSelection(
  source: string,
  initialLine: number | undefined,
  initialQuery: string
): { selection: FindSelection; matchIndex?: number } | undefined {
  if (initialLine) {
    const lines = source.split('\n')
    const lineIndex = Math.min(Math.max(Math.trunc(initialLine) - 1, 0), lines.length - 1)
    const line = lines[lineIndex]
    const offset = lines.slice(0, lineIndex).join('\n').length + (lineIndex > 0 ? 1 : 0)
    const lineLowered = initialQuery ? loweredText(line) : null
    const needle = loweredQuery(initialQuery)
    const at = lineLowered ? lineLowered.text.indexOf(needle) : -1
    const match = lineLowered && at >= 0 ? lineLowered.map(at, at + needle.length) : null
    const selection = match
      ? { start: offset + match.start, end: offset + match.end }
      : { start: offset, end: offset + line.length }
    const matchIndex = match ? findMatches(source, initialQuery).indexOf(selection.start) : -1
    return { selection, matchIndex: matchIndex >= 0 ? matchIndex : undefined }
  }
  if (initialQuery) {
    const selection = findFirst(source, initialQuery)
    return selection ? { selection } : undefined
  }
  return undefined
}
