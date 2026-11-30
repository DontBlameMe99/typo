const encoder = new TextEncoder()
let asciiScratch = new Uint8Array(0)

// UTF-8 encoding is a native pass, unlike a per-character scan over the source.
// A string is ASCII exactly when every character encodes to a single byte.
export function isAsciiText(text: string): boolean {
  if (asciiScratch.length < text.length) asciiScratch = new Uint8Array(text.length)
  const { read, written } = encoder.encodeInto(text, asciiScratch)
  return read === text.length && written === read
}

const UPPERCASE = /[A-Z]/u

export function foldSearchText(text: string, plain = isAsciiText(text)): string {
  if (plain) return UPPERCASE.test(text) ? text.toLowerCase() : text
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}
