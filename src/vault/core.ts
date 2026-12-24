import type { Note } from '../model/types'
import { foldSearchText } from '../text/text'

export const DEFAULT_TEMPLATE = `#set page(margin: 2.5cm)
#set text(font: "Libertinus Serif")

#let title(body) = align(center,
    text(size: 22pt, weight: "bold", body))
#title[{{title}}]

{{body}}
`

const PLACEHOLDER = /\{\{([^{}]*)\}\}/gu

export function isRootTemplate(path: string): boolean {
  return path.toLowerCase() === 'template.typ'
}

export function parentFolder(path: string): string {
  const end = path.lastIndexOf('/')
  return end === -1 ? '' : path.slice(0, end)
}

export function folderName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export function noteFilename(title: string): string {
  const value = title.normalize('NFC').trim()
  if (!value) throw new Error('Give your note a title.')
  if (/[/\\:*?"<>|\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value) || value.startsWith('.')) {
    throw new Error('Use a title without slashes, control characters, or filename punctuation.')
  }
  const stem = value
    .toLowerCase()
    .replace(/\s+/gu, '_')
    .replace(/\.typ$/u, '')
  let encodedLength = 0
  try {
    encodedLength = encodeURIComponent(stem).replace(/%[A-F\d]{2}/gu, '_').length
  } catch {
    encodedLength = 181
  }
  if (!stem || stem.endsWith('.') || encodedLength > 180) {
    throw new Error('Use a shorter title without a trailing period.')
  }
  return `${stem}.typ`
}

export function buildNoteSource(title: string, body: string, template = DEFAULT_TEMPLATE): string {
  noteFilename(title)
  const escaped = title.trim().replace(/[\\#[\]*_$@<>`~]/gu, '\\$&')
  return fillTemplate(template, escaped, body.trimEnd())
}

export function validateNoteTemplate(template: string): void {
  fillTemplate(template, '', '')
}

function fillTemplate(template: string, escapedTitle: string, body: string): string {
  let foundTitle = false
  const result = template.replace(PLACEHOLDER, (placeholder, field: string) => {
    if (field === 'title') {
      foundTitle = true
      return escapedTitle
    }
    if (field === 'body') return body
    throw new Error(
      `The note template uses an unknown placeholder ${placeholder}. Use only {{title}} and {{body}}.`
    )
  })
  if (!foundTitle) throw new Error('The note template must include {{title}}.')
  return result
}

const DIRECTIVE = /^\s*#(?:set|show|import|include|let|title)\b/u
const COMMENT = /^\s*\/\//u
const HEADING = /^\s*=+\s*/u
const BULLET = /^\s*[-+]\s+/u
const PREVIEW_MARKUP = /#[A-Za-z][\w-]*(?:\([^)]*\))?\[|\\|[*_`#$[\]]/gu
const PLAIN_PREVIEW = /^[A-Za-z0-9]+(?: [A-Za-z0-9.,:;!?()'/-]+)*$/u
const previews = new WeakMap<Note, { source: string; limit: number; text: string }>()

export function notePreview(note: Note, limit = 220): string {
  const lim = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 220
  const cached = previews.get(note)
  if (cached?.source === note.source && cached.limit === lim) return cached.text
  let preview = ''
  let directiveDepth = 0
  let fenced = false
  let blockComment = false
  let lineStart = 0
  let lineEnd = note.source.indexOf('\n')
  const bracketDelta = (line: string) =>
    (line.match(/[[{(]/gu)?.length ?? 0) - (line.match(/[\])}]/gu)?.length ?? 0)
  const append = (text: string) => {
    preview += `${preview ? ' ' : ''}${text}`
    return preview.length > lim
  }
  while (lineStart <= note.source.length) {
    const raw = note.source.slice(lineStart, lineEnd < 0 ? note.source.length : lineEnd)
    lineStart = lineEnd < 0 ? note.source.length + 1 : lineEnd + 1
    lineEnd = note.source.indexOf('\n', lineStart)
    if (directiveDepth > 0) {
      directiveDepth += bracketDelta(raw)
      continue
    }
    if (!fenced && !blockComment && DIRECTIVE.test(raw)) {
      directiveDepth = Math.max(0, bracketDelta(raw))
      continue
    }
    if (!fenced && !blockComment && PLAIN_PREVIEW.test(raw)) {
      if (append(raw)) break
      continue
    }
    const trimmed = raw.trim()
    if (fenced) {
      if (trimmed.startsWith('```')) fenced = false
      continue
    }
    if (blockComment) {
      if (trimmed.includes('*/')) blockComment = false
      continue
    }
    if (trimmed.startsWith('```')) {
      fenced = true
      continue
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) blockComment = true
      continue
    }
    if (!trimmed || COMMENT.test(trimmed)) continue
    const text = trimmed
      .replace(HEADING, '')
      .replace(BULLET, '')
      .replace(PREVIEW_MARKUP, '')
      .replace(/\s+/gu, ' ')
      .trim()
    if (text && append(text)) break
  }
  const joined = preview
  const cut = joined.lastIndexOf(' ', lim)
  let end = cut > 0 ? cut : lim
  if (end > 0 && end < joined.length) {
    const code = joined.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end--
  }
  const text = joined.length > lim ? `${joined.slice(0, end).trimEnd()}…` : joined
  previews.set(note, { source: note.source, limit: lim, text })
  return text
}

const WEEKDAY = { weekday: 'short' } as const
const MONTH_DAY = { month: 'short', day: 'numeric' } as const
const MONTH_DAY_YEAR = { month: 'short', day: 'numeric', year: 'numeric' } as const

let weekdayFormatter = new Intl.DateTimeFormat(undefined, WEEKDAY)
let monthDayFormatter = new Intl.DateTimeFormat(undefined, MONTH_DAY)
let monthDayYearFormatter = new Intl.DateTimeFormat(undefined, MONTH_DAY_YEAR)

type DateInfo = {
  dayStart: number
  year: number
  weekday?: string
  monthDay?: string
  monthDayYear?: string
}
const dateInfos = new Map<number, DateInfo>()
const DATE_INFO_LIMIT = 8192
let todayInfo: { from: number; to: number; dayStart: number; year: number } | null = null

export function resetDateFormatters(): void {
  weekdayFormatter = new Intl.DateTimeFormat(undefined, WEEKDAY)
  monthDayFormatter = new Intl.DateTimeFormat(undefined, MONTH_DAY)
  monthDayYearFormatter = new Intl.DateTimeFormat(undefined, MONTH_DAY_YEAR)
  dateInfos.clear()
  todayInfo = null
}

function startOfDay(time: number): number {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function dateInfo(time: number): DateInfo {
  const cached = dateInfos.get(time)
  if (cached) return cached
  if (dateInfos.size >= DATE_INFO_LIMIT) dateInfos.clear()
  const date = new Date(time)
  const entry: DateInfo = { dayStart: startOfDay(time), year: date.getFullYear() }
  dateInfos.set(time, entry)
  return entry
}

function today(now: number): { dayStart: number; year: number } {
  if (todayInfo && now >= todayInfo.from && now < todayInfo.to) return todayInfo
  const dayStart = startOfDay(now)
  const next = new Date(dayStart)
  next.setDate(next.getDate() + 1)
  next.setHours(0, 0, 0, 0)
  todayInfo = { from: dayStart, to: next.getTime(), dayStart, year: new Date(now).getFullYear() }
  return todayInfo
}

export function noteTime(modifiedAt: number | null, now = Date.now()): string {
  if (modifiedAt === null || !Number.isFinite(modifiedAt)) return ''
  const elapsed = now - modifiedAt
  if (elapsed < 60_000) return 'Just now'
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`
  const info = dateInfo(modifiedAt)
  const current = today(now)
  const days = Math.round((current.dayStart - info.dayStart) / 86_400_000)
  if (days === 1) return 'Yesterday'
  if (days < 6) {
    info.weekday ??= weekdayFormatter.format(new Date(modifiedAt))
    return info.weekday
  }
  if (info.year === current.year) {
    info.monthDay ??= monthDayFormatter.format(new Date(modifiedAt))
    return info.monthDay
  }
  info.monthDayYear ??= monthDayYearFormatter.format(new Date(modifiedAt))
  return info.monthDayYear
}
export function extractTitle(source: string, fallback: string): string {
  if (isRootTemplate(fallback)) return 'Template'
  const cleaned = fallback.replace(/\.typ$/iu, '').replace(/_/gu, ' ')
  const start = titleContentStart(source)
  if (start < 0) return cleaned
  let depth = 1
  let title = ''
  for (let i = start; i < source.length; i++) {
    const character = source[i]
    if (character === '\\' && i + 1 < source.length) {
      title += source[++i]
      continue
    }
    if (character === '[') depth++
    if (character === ']') depth--
    if (depth === 0) return title.replace(/\s+/gu, ' ').trim() || cleaned
    title += character
  }
  return cleaned
}

const TITLE_START = /#title\s*\[/uy

// The metadata call counts only outside comments, strings, raw text, and
// fences, where a literal `#title[` is prose, not the note's title. One pass
// over each line keeps the scan linear in the note size.
function titleContentStart(source: string): number {
  let fence = 0
  let depth = 0
  let rawRun = 0
  // The offset just past `#title[` on this line, or -1. Block comments nest.
  const scanFrom = (line: string, startAt: number): number => {
    let at = startAt
    while (at < line.length) {
      if (rawRun > 0) {
        if (line[at] === '`') {
          let run = 0
          while (line[at + run] === '`') run++
          if (run >= rawRun) rawRun = 0
          at += run
        } else at++
        continue
      }
      if (depth > 0) {
        if (line.startsWith('/*', at)) {
          depth++
          at += 2
        } else if (line.startsWith('*/', at)) {
          depth--
          at += 2
        } else at++
        continue
      }
      if (line.startsWith('//', at) && line[at - 1] !== ':') return -1
      if (line.startsWith('/*', at)) {
        depth = 1
        at += 2
        continue
      }
      const character = line[at]
      if (character === '"') {
        at++
        while (at < line.length && line[at] !== '"') {
          if (line[at] === '\\') at++
          at++
        }
        at++
        continue
      }
      if (character === '`') {
        let run = 0
        while (line[at + run] === '`') run++
        rawRun = run
        at += run
        continue
      }
      if (character === '#') {
        TITLE_START.lastIndex = at
        const match = TITLE_START.exec(line)
        if (match) {
          let slashes = 0
          for (let index = at - 1; index >= 0 && line[index] === '\\'; index--) slashes++
          if (slashes % 2 === 0) return at + match[0].length
        }
      }
      at++
    }
    return -1
  }
  let lineStart = 0
  while (lineStart <= source.length) {
    let lineEnd = source.indexOf('\n', lineStart)
    if (lineEnd < 0) lineEnd = source.length
    const line = source.slice(lineStart, lineEnd)
    const trimmed = line.trimStart()
    const indent = line.length - trimmed.length
    const run = /^`{3,}/u.exec(trimmed)?.[0].length ?? 0
    if (fence > 0) {
      if (run >= fence) {
        fence = 0
        const found = scanFrom(line, indent + run)
        if (found >= 0) return lineStart + found
      }
    } else if (depth === 0 && rawRun === 0 && run > 0) {
      const closeAt = trimmed.indexOf('`'.repeat(run), run)
      if (closeAt < 0) fence = run
      else {
        const found = scanFrom(line, indent + closeAt + run)
        if (found >= 0) return lineStart + found
      }
    } else {
      const found = scanFrom(line, 0)
      if (found >= 0) return lineStart + found
    }
    if (lineEnd === source.length) break
    lineStart = lineEnd + 1
  }
  return -1
}

export const noteSortValues = ['name-asc', 'name-desc', 'modified-desc', 'modified-asc'] as const
export type NoteSort = (typeof noteSortValues)[number]

type SortEntry = {
  title: string
  path: string
  modifiedAt: number | null
  pathKey?: string
  nameKey?: string
  modifiedAscDate?: string
  modifiedDescDate?: string
  tagged: string
  taggedFor: number
}

const sortEntries = new WeakMap<Note, SortEntry>()
const DIGIT_RUN = /[0-9]+/gu
const MAX_MODIFIED = 99999999999999

// Hermes localeCompare is a native call per comparison and blocks
// the UI on large vaults. This key sorts as a plain string.
function encodeDigitRun(run: string): string {
  let start = 0
  while (start < run.length && run.charCodeAt(start) === 0x30) start++
  const digits = start === run.length ? '' : run.slice(start)
  // Digit count first, then the length itself: longer runs have more
  // length digits, so runs of any length order naturally.
  const length = String(digits.length)
  return String.fromCharCode(0x30 + length.length) + length + digits
}

function sortText(text: string): string {
  let result = ''
  let segment = 0
  let i = 0
  while (i < text.length) {
    const code = text.charCodeAt(i)
    if (code >= 0x80)
      return foldSearchText(text).replaceAll('\u0000', '\uFFFD').replace(DIGIT_RUN, encodeDigitRun)
    if (code >= 0x30 && code <= 0x39) {
      const runStart = i
      let end = i + 1
      while (end < text.length) {
        const digit = text.charCodeAt(end)
        if (digit < 0x30 || digit > 0x39) break
        end++
      }
      let start = runStart
      while (start < end && text.charCodeAt(start) === 0x30) start++
      const length = String(end - start)
      result +=
        text.slice(segment, runStart) +
        String.fromCharCode(0x30 + length.length) +
        length +
        text.slice(start, end)
      segment = end
      i = end
      continue
    }
    if (code === 0) {
      result += text.slice(segment, i) + '\uFFFD'
      segment = i + 1
    } else if (code >= 0x41 && code <= 0x5a) {
      result += text.slice(segment, i) + String.fromCharCode(code + 0x20)
      segment = i + 1
    }
    i++
  }
  return segment === 0 ? text : result + text.slice(segment)
}

function sortEntry(note: Note): SortEntry {
  const entry: SortEntry = {
    title: note.title,
    path: note.path,
    modifiedAt: note.modifiedAt,
    tagged: '',
    taggedFor: -1,
  }
  sortEntries.set(note, entry)
  return entry
}

function pathKey(entry: SortEntry): string {
  entry.pathKey ??= sortText(entry.path)
  return entry.pathKey
}

function rawKey(text: string): string {
  return text.replaceAll('\u0000', '\uFFFD')
}

function nameKey(entry: SortEntry): string {
  // Raw title and path after the folded keys: notes whose names fold alike
  // (case, accents, zero padding) still order by their own text, so the
  // result depends on the set of notes alone.
  entry.nameKey ??= `${sortText(entry.title)}\u0000${pathKey(entry)}\u0000${rawKey(entry.title)}\u0000${rawKey(entry.path)}`
  return entry.nameKey
}

function clampedModified(modifiedAt: number | null): number | null {
  if (modifiedAt === null || !Number.isFinite(modifiedAt)) return null
  return Math.min(MAX_MODIFIED, Math.max(0, Math.trunc(modifiedAt)))
}

// Unknown dates stay last in both directions.
function modifiedDate(entry: SortEntry, desc: boolean): string {
  const value = clampedModified(entry.modifiedAt)
  if (desc) {
    entry.modifiedDescDate ??=
      value === null ? `${MAX_MODIFIED}\u0001` : String(MAX_MODIFIED - value).padStart(14, '0')
    return entry.modifiedDescDate
  }
  entry.modifiedAscDate ??=
    value === null ? `${String(MAX_MODIFIED)}~` : String(value).padStart(14, '0')
  return entry.modifiedAscDate
}

export function sortNotes(notes: Note[], sort: NoteSort): Note[] {
  if (!(noteSortValues as readonly string[]).includes(sort))
    throw new Error(`Unknown note sort "${String(sort)}".`)
  const name = sort.startsWith('name')
  const desc = sort.endsWith('-desc')
  const count = notes.length
  let shared = 0
  if (!name && count > 0) {
    let low = Infinity
    let high = -Infinity
    for (let index = 0; index < count; index++) {
      const at = notes[index].modifiedAt
      const clamped = clampedModified(at)
      const value = clamped === null ? MAX_MODIFIED : desc ? MAX_MODIFIED - clamped : clamped
      if (value < low) low = value
      if (value > high) high = value
    }
    const from = String(low).padStart(14, '0')
    const to = String(high).padStart(14, '0')
    while (shared < 14 && from[shared] === to[shared]) shared++
  }
  const base = ((name ? (desc ? 4 : 0) : desc ? 2 : 1) * 16 + (name ? 0 : shared)) * 0x1000000
  const keys = new Array<string>(count)
  for (let index = 0; index < count; index++) {
    const note = notes[index]
    const cached = sortEntries.get(note)
    const entry =
      cached &&
      cached.title === note.title &&
      cached.path === note.path &&
      cached.modifiedAt === note.modifiedAt
        ? cached
        : sortEntry(note)
    const state = base + index
    let key = entry.tagged
    if (entry.taggedFor !== state) {
      const body = name
        ? nameKey(entry)
        : `${modifiedDate(entry, desc).slice(shared)}\u0000${pathKey(entry)}\u0000${rawKey(entry.path)}`
      const tag = name && desc ? 0xffffff - index : index
      key = `${body}\u0000${String.fromCharCode(
        (tag >>> 16) & 0xff,
        (tag >>> 8) & 0xff,
        tag & 0xff
      )}`
      entry.tagged = key
      entry.taggedFor = state
    }
    keys[index] = key
  }
  keys.sort()
  if (name && desc) keys.reverse()
  const sorted = new Array<Note>(count)
  for (let index = 0; index < count; index++) {
    const key = keys[index]
    const at = key.length - 3
    const tag = (key.charCodeAt(at) << 16) | (key.charCodeAt(at + 1) << 8) | key.charCodeAt(at + 2)
    sorted[index] = notes[name && desc ? 0xffffff - tag : tag]
  }
  return sorted
}

export function reconcileNotes(previous: Note[], next: Note[]): Note[] {
  const byUri = new Map(previous.map((note) => [note.uri, note]))
  const result = next.map((note) => {
    const old = byUri.get(note.uri)
    return old &&
      old.path === note.path &&
      old.source === note.source &&
      old.title === note.title &&
      old.pdfUri === note.pdfUri &&
      old.pdfHash === note.pdfHash &&
      old.sharedHash === note.sharedHash &&
      old.modifiedAt === note.modifiedAt
      ? old
      : note
  })
  return result.length === previous.length && result.every((note, i) => note === previous[i])
    ? previous
    : result
}
