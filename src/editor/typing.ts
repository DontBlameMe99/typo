import { hasLoneSurrogate } from '../text/text'

type LineEdit = {
  from: number
  to: number
  insert: string
  cursor: number
}

const listItem =
  /^([ \t]*)(?:([-+])|(\d+)\.|([a-zA-Z]|[a-z]{2}|[A-Z]{2})\.|(\/))[ \t]+(?:\[([ xX])\](?:[ \t]+|$))?/u

const pairClosers = new Map([
  ['`', '`'],
  ['"', '"'],
  ['*', '*'],
  ['_', '_'],
  ['$', '$'],
  ['(', ')'],
  ['[', ']'],
])

export function autoEdit(line: string, at: number, text: string): LineEdit | null {
  if (!Number.isSafeInteger(at) || at < 0 || at > line.length || hasLoneSurrogate(text)) return null
  const before = line.charCodeAt(at - 1)
  const after = line.charCodeAt(at)
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) return null
  if (text === '\n') return listBreak(line, at)
  const marker = markerEdit(line, at, text)
  if (marker) return marker
  if ((text === ')' || text === ']') && line[at] === text)
    return { from: at, to: at + 1, insert: text, cursor: at + 1 }
  const closing = pairClosers.get(text)
  if (!closing) return null
  if (text === '`' && isPair(line, at))
    return { from: at - 1, to: at + 1, insert: '``````', cursor: at + 2 }
  if (line[at] === closing) return { from: at, to: at + 1, insert: closing, cursor: at + 1 }
  if (text === '`' && line.slice(at - 2, at) === '``')
    return { from: at, to: at, insert: text, cursor: at + 1 }
  return { from: at, to: at, insert: text + closing, cursor: at + 1 }
}

const isPair = (line: string, at: number) =>
  line[at - 1] === '`' && line[at] === '`' && line[at - 2] !== '`' && line[at + 1] !== '`'

const autoMarker =
  /^([ \t]*)((?:[-+]|\d+\.|(?:[a-zA-Z]|[a-z]{2}|[A-Z]{2})\.|\/))((?: \[[ xX]\])?) /u
const typedMarker = /^((?:[-+])|(?:\d+\.)|(?:[a-zA-Z]|[a-z]{2}|[A-Z]{2})\.|\/)[ \t]+/u

function markerEdit(line: string, at: number, text: string): LineEdit | null {
  if (line.slice(at) !== '') return null
  const auto = autoMarker.exec(line)
  if (!auto || auto[0].length > at) return null
  const indentLength = auto[1].length
  if (at === auto[0].length && text.length > 1 && typedMarker.test(text))
    return { from: indentLength, to: at, insert: text, cursor: indentLength + text.length }
  if (text.length !== 1) return null
  const typed = line.slice(auto[0].length, at)
  if (
    (text === ' ' && /^([-+]|\d+\.|(?:[a-zA-Z]|[a-z]{2}|[A-Z]{2})\.|\/)$/u.test(typed)) ||
    (text === '.' && /^(\d+|[a-zA-Z]|[a-z]{2}|[A-Z]{2})$/u.test(typed))
  )
    return {
      from: indentLength,
      to: at,
      insert: typed + text,
      cursor: indentLength + typed.length + 1,
    }
  return null
}

function listBreak(line: string, at: number): LineEdit | null {
  const match = listItem.exec(line)
  if (!match || at < match[0].length) return null
  const [, indent, bullet, number, alpha, term, box] = match
  if (line.length === match[0].length)
    return { from: indent.length, to: line.length, insert: '', cursor: indent.length }
  if (term && !line.slice(match[0].length).includes(':')) return null
  const task = box ? ' [ ]' : ''
  let marker: string
  if (term) marker = '/'
  else if (bullet) marker = `${bullet}${task}`
  else if (number) marker = `${BigInt(number) + 1n}.${task}`
  else marker = `${nextAlpha(alpha ?? '')}.${task}`
  const insert = `\n${indent}${marker} `
  return { from: at, to: at, insert, cursor: at + insert.length }
}

function nextAlpha(label: string): string {
  const chars = [...label]
  for (let i = chars.length - 1; i >= 0; i--) {
    const code = chars[i].charCodeAt(0)
    const lower = code >= 97 && code <= 122
    if (code === (lower ? 122 : 90)) {
      chars[i] = String.fromCharCode(lower ? 97 : 65)
      if (i === 0) chars.unshift(String.fromCharCode(lower ? 97 : 65))
    } else {
      chars[i] = String.fromCharCode(code + 1)
      break
    }
  }
  return chars.join('')
}
