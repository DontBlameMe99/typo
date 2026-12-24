const encoder = new TextEncoder()
let asciiScratch = new Uint8Array(0)

export function isAsciiText(text: string): boolean {
  if (asciiScratch.length < text.length) asciiScratch = new Uint8Array(text.length)
  const { read, written } = encoder.encodeInto(text, asciiScratch)
  return read === text.length && written === read
}

const UPPERCASE = /[A-Z]/u
// The `plain` argument must come from isAsciiText(text): it selects the
// ASCII fast path, which would leave non-ASCII letters unfolded.

export function foldSearchText(text: string, plain = isAsciiText(text)): string {
  if (plain) return UPPERCASE.test(text) ? text.toLowerCase() : text
  // Lowercasing picks the final sigma at a word end, so a query ending in
  // sigma would never match the same letters mid-word in a note. One form
  // everywhere keeps folded substrings comparable across boundaries.
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\u03c2/gu, '\u03c3')
}

export function hasLoneSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index++
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

export function errorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) return error.message
  return fallback ?? String(error)
}
