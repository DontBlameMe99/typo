import { hasLoneSurrogate } from '../text/text'

export type EditorIssue = {
  line: number | null
  column: number | null
  severity: 'error' | 'warning' | 'hint'
  message: string
  path?: string
}

export type EditorTheme = {
  background: string
  foreground: string
  muted: string
  accent: string
  selection: string
  surface: string
  line: string
  error: string
  gutter?: string
  activeLine?: string
  syntax: Record<string, string>
}
export type EditorConfig = {
  documentId: string
  source: string
  session: number
  theme: EditorTheme
  editable: boolean
  issues: EditorIssue[]
  template?: boolean
  selection?: { start: number; end: number }
  scrollTop?: number
  focused?: boolean
}

export type EditorPlace = {
  selection: { from: number; to: number }
  scrollTop: number
  focused: boolean
}

export type EditorChange = {
  from: number
  to: number
  insert: string
}

type EditorMessage =
  | { type: 'boot' | 'ready' }
  | { type: 'back'; editing: boolean }
  | { type: 'change'; documentId: string; session: number; change: EditorChange }
  | { type: 'save'; documentId: string; session: number }
  | { type: 'painted'; documentId: string; session: number }
  | { type: 'focus'; documentId: string; session: number; focused: boolean }
  | { type: 'place'; documentId: string; session: number; place: EditorPlace }
  | { type: 'issue'; documentId: string; session: number; index: number }
  | { type: 'error' | 'warning'; message: string }

function session(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

function change(value: unknown): value is EditorChange {
  if (!value || typeof value !== 'object') return false
  const { from, to, insert } = value as Record<string, unknown>
  return (
    typeof insert === 'string' &&
    !insert.includes('\r') &&
    !hasLoneSurrogate(insert) &&
    Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    (from as number) >= 0 &&
    (to as number) >= (from as number)
  )
}

function place(value: unknown): value is EditorPlace {
  if (!value || typeof value !== 'object') return false
  const { selection, scrollTop, focused } = value as Record<string, unknown>
  if (!selection || typeof selection !== 'object') return false
  const { from, to } = selection as Record<string, unknown>
  return (
    Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    (from as number) >= 0 &&
    (to as number) >= (from as number) &&
    typeof scrollTop === 'number' &&
    Number.isFinite(scrollTop) &&
    scrollTop >= 0 &&
    typeof focused === 'boolean'
  )
}

export function normalizeSource(source: string): string {
  return source.includes('\r') ? source.replace(/\r\n?/gu, '\n') : source
}

export function applyEditorChange(source: string, edit: EditorChange): string {
  if (!change(edit) || edit.to > source.length)
    throw new Error('The editor sent an invalid change.')
  const splits = (at: number) => {
    if (at <= 0 || at >= source.length) return false
    const after = source.charCodeAt(at)
    if (!(after >= 0xdc00 && after <= 0xdfff)) return false
    const before = source.charCodeAt(at - 1)
    return before >= 0xd800 && before <= 0xdbff
  }
  if (splits(edit.from) || splits(edit.to)) throw new Error('The editor sent an invalid change.')
  if (edit.from === edit.to) {
    if (edit.from === source.length) return source + edit.insert
    if (edit.from === 0) return edit.insert + source
  }
  return source.slice(0, edit.from) + edit.insert + source.slice(edit.to)
}

const fastHead = '{"type":"change","documentId":"'
const fastSession = '","session":'
const fastFrom = ',"change":{"from":'
const fastTo = ',"to":'
const fastInsert = ',"insert":"'

let digits = 0

function readNumber(json: string, at: number): number {
  const start = at
  let code = json.charCodeAt(at)
  if (code < 48 || code > 57) return -1
  digits = 0
  do {
    digits = digits * 10 + (code - 48)
    code = json.charCodeAt(++at)
  } while (code > 47 && code < 58)
  if (at - start > 1 && json.charCodeAt(start) === 48) return -1
  return at
}

function fastChange(json: string, documentId: string): EditorMessage | null | undefined {
  if (!json.startsWith(fastHead)) return undefined
  // A documentId with characters JSON escapes would let the raw match
  // below realign onto a forged field. Those ids take the slow path.
  if (/["\\\p{Cc}]/u.test(documentId)) return undefined
  let at = fastHead.length
  if (!json.startsWith(documentId, at)) return undefined
  at += documentId.length
  if (!json.startsWith(fastSession, at)) return undefined
  at = readNumber(json, at + fastSession.length)
  if (at < 0) return undefined
  const current = digits
  if (!json.startsWith(fastFrom, at)) return undefined
  at = readNumber(json, at + fastFrom.length)
  if (at < 0) return undefined
  const from = digits
  if (!json.startsWith(fastTo, at)) return undefined
  at = readNumber(json, at + fastTo.length)
  if (at < 0) return undefined
  const to = digits
  if (!json.startsWith(fastInsert, at)) return undefined
  const start = at + fastInsert.length
  at = start
  for (;;) {
    const code = json.charCodeAt(at)
    if (code === 34) break
    if (code < 32 || code === 92 || at >= json.length) return undefined
    at++
  }
  if (at + 3 !== json.length || json.charCodeAt(at + 1) !== 125 || json.charCodeAt(at + 2) !== 125)
    return undefined
  if (!session(current)) throw new Error('Invalid editor message.')
  const edit = { from, to, insert: json.slice(start, at) }
  if (!change(edit)) throw new Error('Invalid editor message.')
  return { type: 'change', documentId, session: current, change: edit }
}

export function editorMessage(json: string, documentId: string): EditorMessage | null {
  const fast = fastChange(json, documentId)
  if (fast !== undefined) return fast
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    throw new Error('Invalid editor message.')
  }
  if (!value || typeof value !== 'object' || !('type' in value))
    throw new Error('Invalid editor message.')
  if (value.type === 'boot' || value.type === 'ready') return { type: value.type }
  if (value.type === 'back') {
    if (!('editing' in value) || typeof value.editing !== 'boolean')
      throw new Error('Invalid editor message.')
    return { type: 'back', editing: value.editing }
  }
  if (
    (value.type === 'error' || value.type === 'warning') &&
    'message' in value &&
    typeof value.message === 'string'
  )
    return { type: value.type, message: value.message }
  if (value.type === 'issue') {
    if (!('documentId' in value) || typeof value.documentId !== 'string')
      throw new Error('Invalid editor message.')
    if (value.documentId !== documentId) return null
    if (
      !('session' in value) ||
      !session(value.session) ||
      !('index' in value) ||
      !Number.isSafeInteger(value.index) ||
      (value.index as number) < -1
    )
      throw new Error('Invalid editor message.')
    return {
      type: 'issue',
      documentId,
      session: value.session,
      index: value.index as number,
    }
  }
  if (
    value.type === 'change' ||
    value.type === 'save' ||
    value.type === 'painted' ||
    value.type === 'focus' ||
    value.type === 'place'
  ) {
    if (!('documentId' in value) || typeof value.documentId !== 'string')
      throw new Error('Invalid editor message.')
    if (value.documentId !== documentId) return null
    if (!('session' in value) || !session(value.session)) throw new Error('Invalid editor message.')
    if (value.type === 'change') {
      if (!('change' in value) || !change(value.change)) throw new Error('Invalid editor message.')
      return { type: 'change', documentId, session: value.session, change: value.change }
    }
    if (value.type === 'focus') {
      if (!('focused' in value) || typeof value.focused !== 'boolean')
        throw new Error('Invalid editor message.')
      return {
        type: 'focus',
        documentId,
        session: value.session,
        focused: value.focused,
      }
    }
    if (value.type === 'place') {
      if (!('place' in value) || !place(value.place)) throw new Error('Invalid editor message.')
      return {
        type: 'place',
        documentId,
        session: value.session,
        place: value.place,
      }
    }
    return { type: value.type, documentId, session: value.session }
  }
  throw new Error('Invalid editor message.')
}
