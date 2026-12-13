import { sha256 } from '../hash'

const SLICE = 1 << 16

const encoder = new TextEncoder()
const scratch = new Uint8Array(SLICE)
const words = new Uint32Array(scratch.buffer)

class Hasher {
  private first = 0x811c9dc5
  private second = 0x9e3779b9
  private third = 0x85ebca6b
  private fourth = 0xc2b2ae35
  private length = 0

  add(value: string) {
    this.length += value.length
    let rest = value
    let first = this.first
    let second = this.second
    let third = this.third
    let fourth = this.fourth
    while (rest.length > 0) {
      const { read, written } = encoder.encodeInto(rest, scratch)
      const count = written >>> 2
      let word = 0
      for (; word + 4 <= count; word += 4) {
        first = Math.imul(first ^ words[word], 0x01000193)
        second = Math.imul(second ^ words[word + 1], 0x5bd1e995)
        third = Math.imul(third ^ words[word + 2], 0x85ebca6b)
        fourth = Math.imul(fourth ^ words[word + 3], 0xc2b2ae35)
        first ^= first >>> 15
        second ^= second >>> 13
        third ^= third >>> 17
        fourth ^= fourth >>> 15
      }
      for (; word < count; word++) first = Math.imul(first ^ words[word], 0x01000193)
      for (let byte = count << 2; byte < written; byte++)
        first = Math.imul(first ^ scratch[byte], 0x01000193)
      rest = read === rest.length ? '' : rest.slice(read)
    }
    this.first = first
    this.second = second
    this.third = third
    this.fourth = fourth
  }

  value() {
    let first = this.first ^ Math.imul(this.third, 0x9e3779b1)
    let second = this.second ^ Math.imul(this.fourth, 0x85ebca77)
    first = Math.imul(first ^ (first >>> 15), 0x2c1b3c6d)
    second = Math.imul(second ^ (second >>> 13), 0x297a2d39)
    second = Math.imul(second ^ (first >>> 16), 0x85ebca6b)
    first = Math.imul(first ^ (second >>> 15), 0xc2b2ae35)
    return `${this.length.toString(36)}-${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`
  }
}

function slice(value: string, start: number, end: number) {
  return start === 0 && end === value.length ? value : value.slice(start, end)
}

// A cut inside a surrogate pair encodes both halves as U+FFFD.
// Two different astral characters would then hash alike.
function chunkEnd(value: string, start: number) {
  let end = Math.min(start + SLICE, value.length)
  if (end < value.length) {
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end++
  }
  return end
}

function* chunks(value: string) {
  let start = 0
  while (start < value.length) {
    const end = chunkEnd(value, start)
    yield slice(value, start, end)
    start = end
  }
}

export function fingerprint(value: string): string {
  const hash = new Hasher()
  for (const chunk of chunks(value)) hash.add(chunk)
  return hash.value()
}

export async function fingerprintAsync(value: string): Promise<string> {
  const hash = new Hasher()
  let lastYield = performance.now()
  let hashed = 0
  for (const chunk of chunks(value)) {
    hash.add(chunk)
    hashed += chunk.length
    if (hashed < value.length && performance.now() - lastYield >= 8) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      lastYield = performance.now()
    }
  }
  return hash.value()
}

// Mirrors the notes vault's sharedHash: every .typ file under style and the
// root bibliography are part of every note's rendered result.
export function sharedFingerprint(hashes: Map<string, string>): string {
  const shared = [...hashes]
    .filter(
      ([path]) =>
        path === 'bibliography.yml' || (path.startsWith('style/') && path.endsWith('.typ'))
    )
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, hash]) => JSON.stringify([path, hash]))
    .join('\n')
  return sha256(shared)
}
