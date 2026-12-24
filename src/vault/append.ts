type Heading = {
  level: number
  text: string
  line: number
}

import { escapeTypstText } from '../text/typst-escape'

const HEADING = /^\s*(={1,6})\s+(.+?)\s*$/u
const EMPTY_BULLET = /^([ \t]*)([-+*])\s*$/u
const BULLET = /^([ \t]*)([-+*])\s+\S/u
const NUMBERED_EMPTY = /^([ \t]*)(\d+)([.)])\s*$/u
const NUMBERED = /^([ \t]*)(\d+)([.)])\s+\S/u

function headingsFromLines(lines: string[]): Heading[] {
  const headings: Heading[] = []
  // Length of the opening fence run while inside raw text, 0 outside. A
  // closing fence must be at least as long as the opening one.
  let fence = 0
  lines.forEach((line, index) => {
    const trimmed = line.trimStart()
    const run = /^`{3,}/u.exec(trimmed)?.[0].length ?? 0
    if (run) {
      if (fence === 0) {
        // Paired raw spans on one line open and close in turn. Keep
        // scanning after each close: a later opener still hides headings.
        let rest = trimmed
        while (true) {
          const nextRun = /^`{3,}/u.exec(rest)?.[0].length ?? 0
          if (!nextRun) break
          const after = rest.slice(nextRun)
          const close = after.indexOf('`'.repeat(nextRun))
          if (close < 0) {
            fence = nextRun
            break
          }
          rest = after.slice(close + nextRun).trimStart()
        }
      } else if (run >= fence) fence = 0
      return
    }
    if (fence) return
    const match = HEADING.exec(line)
    if (!match) return
    const text = headingText(match[2])
    if (!text) return
    headings.push({ level: match[1].length, text, line: index })
  })
  return headings
}

function sourceLines(source: string): string[] {
  return source.split(/\r?\n/u)
}

function sourceNewline(source: string): string {
  return source.includes('\r\n') ? '\r\n' : '\n'
}

export function listHeadings(source: string): Heading[] {
  return headingsFromLines(sourceLines(source))
}

function headingText(value: string): string {
  return value
    .trim()
    .replace(/\s+=+$/u, '')
    .trim()
}

function sectionLines(lines: string[], section: string): { start: number; end: number } {
  const headings = headingsFromLines(lines)
  const matches = headings.filter((heading) => heading.text === section.trim())
  if (matches.length === 0) {
    throw new Error(`The section "${section}" was not found. The note was left unchanged.`)
  }
  if (matches.length > 1) {
    throw new Error(`More than one "${section}" section exists. The note was left unchanged.`)
  }
  const target = matches[0]
  const next = headings.find(
    (heading) => heading.line > target.line && heading.level <= target.level
  )
  return { start: target.line + 1, end: next?.line ?? lines.length }
}
function entryText(text: string): string {
  const entry = text.replace(/\r?\n$/u, '').trim()
  if (!entry) throw new Error('Write something to append first.')
  if (/[\p{Cc}]/u.test(entry.replace(/[\t\n\r]/gu, '')))
    throw new Error('The text to append contains control characters.')
  return entry
}

function insertEntry(lines: string[], start: number, end: number, entry: string): void {
  const content = lines.slice(start, end)
  let lastContent = -1
  for (let index = content.length - 1; index >= 0; index--) {
    if (content[index].trim()) {
      lastContent = index
      break
    }
  }

  const placeholder = lastContent >= 0 ? EMPTY_BULLET.exec(content[lastContent]) : null
  const existing = lastContent >= 0 ? BULLET.exec(content[lastContent]) : null
  const numberedEmpty =
    !placeholder && lastContent >= 0 ? NUMBERED_EMPTY.exec(content[lastContent]) : null
  const numbered =
    !placeholder && !numberedEmpty && lastContent >= 0 ? NUMBERED.exec(content[lastContent]) : null
  const indent = placeholder?.[1] ?? numberedEmpty?.[1] ?? numbered?.[1] ?? existing?.[1] ?? ''
  let marker = '-'
  let replaceLine = false
  if (placeholder) {
    marker = placeholder[2]
    replaceLine = true
  } else if (numberedEmpty) {
    marker = `${numberedEmpty[2]}${numberedEmpty[3]}`
    replaceLine = true
  } else if (numbered) {
    const next = (BigInt(numbered[2]) + 1n).toString().padStart(numbered[2].length, '0')
    marker = `${next}${numbered[3]}`
  } else if (existing) marker = existing[2]
  const [first, ...rest] = entry.split(/\r?\n/u)
  const added = [
    `${indent}${marker} ${first}`,
    ...rest.map((line) =>
      line
        ? `${indent}  ${line.replace(/^([ \t]*)(=+)/u, '$1\\$2').replace(/^([ \t]*)(`{3,})/u, '$1\\$2')}`
        : ''
    ),
  ]

  if (replaceLine) lines.splice(start + lastContent, 1, ...added)
  else lines.splice(start + (lastContent < 0 ? 0 : lastContent + 1), 0, ...added)
}

export function appendToSection(source: string, section: string, text: string): string {
  const lines = sourceLines(source)
  const newline = sourceNewline(source)
  const { start, end } = sectionLines(lines, section)
  insertEntry(lines, start, end, entryText(text))
  return lines.join(newline)
}

export function appendToEnd(source: string, text: string): string {
  const lines = sourceLines(source)
  const newline = sourceNewline(source)
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop()
  const entry = escapeTypstText(entryText(text)).split(/\r?\n/u)
  const last = lines.length - 1
  if (last >= 0 && EMPTY_BULLET.test(lines[last])) {
    const previous = lines[last - 1]
    const gap = previous?.trim() && !BULLET.test(previous) ? [''] : []
    lines.splice(last, 1, ...gap, ...entry)
  } else {
    if (lines.length > 0) lines.push('')
    lines.push(...entry)
  }
  lines.push('')
  return lines.join(newline)
}
