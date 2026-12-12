import { foldSearchText } from './text'
import type { Note } from './types'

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

export function noteFilename(title: string): string {
  const value = title.normalize('NFC').trim()
  if (!value) throw new Error('Give your note a title.')
  if (/[/\\:*?"<>|\p{Cc}]/u.test(value) || value.startsWith('.')) {
    throw new Error('Use a title without slashes, control characters, or filename punctuation.')
  }
  const stem = value
    .toLowerCase()
    .replace(/\s+/gu, '_')
    .replace(/\.typ$/u, '')
  // encodeURIComponent throws a raw URIError on a lone surrogate. Count it as
  // over the limit so the caller gets the same friendly error as other titles.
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

const DERIVED_TITLE_WORDS = 6
const DERIVED_TITLE_LENGTH = 60
// Typst (=) and markdown (#) headings, list and checkbox markers, and blockquotes.
const LEADING_MARKUP = /^(?:=+|#{1,6}|[-+*•]|\d{1,9}[.)]|\[[ xX]\]|>)(?:\s+|$)/u
const FILENAME_FORBIDDEN = /[/\\:*?"<>|\p{Cc}]/gu
const WORD_CHARACTER = /[\p{L}\p{N}]/u

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function clockStamp(now: Date): string {
  return `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
}

function timestampTitle(now: Date): string {
  const day = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
  return `Quick note ${day} ${clockStamp(now)}`
}

export function timestampedDerivedTitle(title: string, now = new Date()): string {
  const suffix = clockStamp(now)
  let base = title.trim()
  // The suffix must fit within the same encoded-byte limit noteFilename
  // enforces, so trim the base at word boundaries (then code points) until
  // the suffixed title passes.
  while (base) {
    const candidate = `${base} ${suffix}`
    try {
      noteFilename(candidate)
      return candidate
    } catch {
      const space = base.lastIndexOf(' ')
      base = space > 0 ? base.slice(0, space) : Array.from(base).slice(0, -1).join('')
    }
  }
  return suffix
}

function derivedFromLine(line: string): string {
  let text = line.trim()
  for (;;) {
    const stripped = text.replace(LEADING_MARKUP, '').trim()
    if (stripped === text) break
    text = stripped
  }
  text = text
    .replace(FILENAME_FORBIDDEN, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+/u, '')
    .replace(/\.+$/u, '')
    .trim()
  const words = text.split(' ').filter((word) => WORD_CHARACTER.test(word))
  let candidate = words.slice(0, DERIVED_TITLE_WORDS).join(' ')
  if (candidate.length > DERIVED_TITLE_LENGTH) {
    let cut = candidate.slice(0, DERIVED_TITLE_LENGTH)
    const lastSpace = cut.lastIndexOf(' ')
    if (lastSpace > 0) cut = cut.slice(0, lastSpace)
    else if (
      cut.length > 0 &&
      cut.charCodeAt(cut.length - 1) >= 0xd800 &&
      cut.charCodeAt(cut.length - 1) <= 0xdbff
    )
      cut = cut.slice(0, -1)
    candidate = cut
  }
  return candidate.replace(/\.+$/u, '').trim()
}

// A title for a note whose author typed a body but no title. Uses the first
// line that yields usable words, capped at six words and 60 characters, and
// falls back to a timestamp when nothing usable remains. The result always
// passes noteFilename and is never the reserved template name.
export function deriveNoteTitle(body: string, now = new Date()): string {
  for (const line of body.split(/\r\n|\r|\n/gu)) {
    const candidate = derivedFromLine(line)
    if (!candidate) continue
    try {
      if (!isRootTemplate(noteFilename(candidate))) return candidate
    } catch {}
  }
  return timestampTitle(now)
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

// Card previews keep the note's prose and drop the Typst scaffolding: the
// title call, set/show/import rules, comments, and markup punctuation.
const DIRECTIVE = /^\s*#(?:set|show|import|include|let|title)\b/u
const COMMENT = /^\s*\/\//u
const HEADING = /^\s*=+\s*/u
const BULLET = /^\s*[-+]\s+/u
const PREVIEW_MARKUP = /#[A-Za-z][\w-]*(?:\([^)]*\))?\[|\\|[*_`#$[\]]/gu
const PLAIN_PREVIEW = /^[A-Za-z0-9]+(?: [A-Za-z0-9.,:;!?()'/-]+)*$/u
const previews = new WeakMap<Note, { source: string; limit: number; text: string }>()

export function notePreview(note: Note, limit = 220): string {
  const cached = previews.get(note)
  if (cached?.source === note.source && cached.limit === limit) return cached.text
  let preview = ''
  let directiveDepth = 0
  let fenced = false
  let blockComment = false
  let lineStart = 0
  let lineEnd = note.source.indexOf('\n')
  while (lineStart <= note.source.length) {
    const raw = note.source.slice(lineStart, lineEnd < 0 ? note.source.length : lineEnd)
    lineStart = lineEnd < 0 ? note.source.length + 1 : lineEnd + 1
    lineEnd = note.source.indexOf('\n', lineStart)
    if (directiveDepth > 0) {
      directiveDepth += (raw.match(/[[{(]/gu)?.length ?? 0) - (raw.match(/[\])}]/gu)?.length ?? 0)
      continue
    }
    if (!fenced && !blockComment && DIRECTIVE.test(raw)) {
      directiveDepth = Math.max(
        0,
        (raw.match(/[[{(]/gu)?.length ?? 0) - (raw.match(/[\])}]/gu)?.length ?? 0)
      )
      continue
    }
    if (!fenced && !blockComment && PLAIN_PREVIEW.test(raw)) {
      preview += `${preview ? ' ' : ''}${raw}`
      if (preview.length > limit) break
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
    if (text) {
      preview += `${preview ? ' ' : ''}${text}`
      if (preview.length > limit) break
    }
  }
  const joined = preview
  const cut = joined.lastIndexOf(' ', limit)
  let end = cut > 0 ? cut : limit
  // Do not split a surrogate pair at the cut.
  if (end > 0 && end < joined.length) {
    const code = joined.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end--
  }
  const text = joined.length > limit ? `${joined.slice(0, end).trimEnd()}…` : joined
  previews.set(note, { source: note.source, limit, text })
  return text
}

const WEEKDAY = { weekday: 'short' } as const
const MONTH_DAY = { month: 'short', day: 'numeric' } as const
const MONTH_DAY_YEAR = { month: 'short', day: 'numeric', year: 'numeric' } as const

let weekdayFormatter = new Intl.DateTimeFormat(undefined, WEEKDAY)
let monthDayFormatter = new Intl.DateTimeFormat(undefined, MONTH_DAY)
let monthDayYearFormatter = new Intl.DateTimeFormat(undefined, MONTH_DAY_YEAR)

// Every rendered card formats its date again on each render, and the formatted
// strings depend only on the timestamp, so they are cached per timestamp and
// filled in only for the branch a card actually shows. The cache resets with
// the formatters, since locale and timezone changes alter the strings.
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

// Local midnight boundaries for the day containing `now`, so a render batch
// sharing one calendar day pays for one Date instead of one per card.
function today(now: number): { dayStart: number; year: number } {
  if (todayInfo && now >= todayInfo.from && now < todayInfo.to) return todayInfo
  const dayStart = startOfDay(now)
  const next = new Date(dayStart)
  next.setDate(next.getDate() + 1)
  next.setHours(0, 0, 0, 0)
  todayInfo = { from: dayStart, to: next.getTime(), dayStart, year: new Date(now).getFullYear() }
  return todayInfo
}

// Library cards answer "when did I last touch this" at a glance instead of
// spelling out a timestamp.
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
  const start = /#title\s*\[/u.exec(source)
  if (!start) return fallback.replace(/\.typ$/iu, '').replace(/_/gu, ' ')
  let depth = 1
  let title = ''
  for (let i = start.index + start[0].length; i < source.length; i++) {
    const character = source[i]
    if (character === '\\' && i + 1 < source.length) {
      title += source[++i]
      continue
    }
    if (character === '[') depth++
    if (character === ']') depth--
    if (depth === 0) return title.replace(/\s+/gu, ' ').trim() || fallback
    title += character
  }
  return fallback.replace(/\.typ$/iu, '').replace(/_/gu, ' ')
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
  // The sort key with the note's position appended, for the mode and position it
  // was built for.
  tagged: string
  taggedFor: number
}

const sortEntries = new WeakMap<Note, SortEntry>()
const DIGIT_RUN = /[0-9]+/gu
const MAX_MODIFIED = 99999999999999

// Every locale-aware compare is a native call on Hermes, so a few thousand notes
// block the UI for over a hundred milliseconds. Fold the text and encode number
// runs instead, letting a plain string sort order notes naturally.
function sortText(text: string): string {
  return foldSearchText(text).replace(DIGIT_RUN, (run) => {
    let start = 0
    while (start < run.length && run.charCodeAt(start) === 0x30) start++
    const digits = start === run.length ? '' : run.slice(start)
    // The length prefix puts "2" before "10"; long runs keep their digits after it.
    const length = Math.min(digits.length, 99)
    return String.fromCharCode(0x30 + Math.floor(length / 10), 0x30 + (length % 10)) + digits
  })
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

function nameKey(entry: SortEntry): string {
  entry.nameKey ??= `${sortText(entry.title)}\u0000${pathKey(entry)}`
  return entry.nameKey
}

// Unknown dates stay last in both directions.
function modifiedDate(entry: SortEntry, desc: boolean): string {
  if (desc) {
    entry.modifiedDescDate ??=
      entry.modifiedAt === null || !Number.isFinite(entry.modifiedAt)
        ? // Past the epoch key too, so a note dated at 0 still precedes the
          // undated ones.
          `${MAX_MODIFIED}`
        : String(MAX_MODIFIED - entry.modifiedAt).padStart(14, '0')
    return entry.modifiedDescDate
  }
  entry.modifiedAscDate ??=
    entry.modifiedAt === null || !Number.isFinite(entry.modifiedAt)
      ? `${String(MAX_MODIFIED)}~`
      : String(entry.modifiedAt).padStart(14, '0')
  return entry.modifiedAscDate
}

// Keys are built for the requested sort only, so an import that never shows
// modification order does not pay for it. Each key carries the note's position as
// a trailing tag, which lets the native sort carry it through and removes the
// key to note map from every call.
//
// Sorting keys in a native string sort avoids a JavaScript comparator, which
// Hermes calls once per comparison.
export function sortNotes(notes: Note[], sort: NoteSort): Note[] {
  const name = sort.startsWith('name')
  const desc = sort.endsWith('-desc')
  const count = notes.length
  // Notes touched on the same days share most of their date key, and comparing
  // characters every key shares is what makes date sorts slow. Drop them.
  let shared = 0
  if (!name && count > 0) {
    let low = Infinity
    let high = -Infinity
    for (let index = 0; index < count; index++) {
      const at = notes[index].modifiedAt
      const value =
        at === null || !Number.isFinite(at) ? MAX_MODIFIED : desc ? MAX_MODIFIED - at : at
      if (value < low) low = value
      if (value > high) high = value
    }
    const from = String(low).padStart(14, '0')
    const to = String(high).padStart(14, '0')
    while (shared < 14 && from[shared] === to[shared]) shared++
  }
  const base = ((name ? 0 : desc ? 2 : 1) * 16 + (name ? 0 : shared)) * 0x1000000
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
        : `${modifiedDate(entry, desc).slice(shared)}\u0000${pathKey(entry)}`
      // Three single byte characters, so the key stays a one byte string: a wider
      // tag turns every comparison into a two byte one.
      key = `${body}\u0000${String.fromCharCode(
        index & 0xff,
        (index >>> 8) & 0xff,
        (index >>> 16) & 0xff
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
    sorted[index] =
      notes[key.charCodeAt(at) | (key.charCodeAt(at + 1) << 8) | (key.charCodeAt(at + 2) << 16)]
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
