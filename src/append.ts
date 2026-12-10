export type Heading = {
  level: number
  text: string
  line: number
}

import { escapeTypstText } from './typst-escape'

const HEADING = /^\s*(={1,6})\s+(.+?)\s*$/u
const EMPTY_BULLET = /^([ \t]*)([-+*])\s*$/u
const BULLET = /^([ \t]*)([-+*])\s+\S/u

function headingsFromLines(lines: string[]): Heading[] {
  const headings: Heading[] = []
  let raw = false
  lines.forEach((line, index) => {
    if (line.trimStart().startsWith('```')) {
      raw = !raw
      return
    }
    if (raw) return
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
    .replace(/\s*=+\s*$/u, '')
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
  const indent = placeholder?.[1] ?? existing?.[1] ?? ''
  const marker = placeholder?.[2] ?? existing?.[2] ?? '-'
  const [first, ...rest] = entry.split(/\r?\n/u)
  const added = [
    `${indent}${marker} ${first}`,
    ...rest.map((line) => (line ? `${indent}  ${line.replace(/^([ \t]*)(=+)/u, '$1\\$2')}` : '')),
  ]

  if (placeholder) lines.splice(start + lastContent, 1, ...added)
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
