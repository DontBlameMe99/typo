// Tree-sitter highlighting runs in a WebView a quick sheet cannot
// wait for. This scanner styles short notes and never changes text.
type HighlightToken = { text: string; style: string | null }

const keywords = new Set([
  'auto',
  'break',
  'continue',
  'context',
  'else',
  'false',
  'for',
  'if',
  'import',
  'in',
  'include',
  'let',
  'none',
  'return',
  'set',
  'show',
  'true',
  'while',
  'as',
])

const wordOperators = new Set(['and', 'or', 'not'])

const punctuation = new Set(['(', ')', '[', ']', '{', '}', ':', ';', ',', '.'])
const operators = new Set([
  '+',
  '-',
  '*',
  '/',
  '=',
  '<',
  '>',
  '!',
  '&',
  '|',
  '^',
  '_',
  '~',
  '%',
  '?',
])

const identifierCharacter = /[\p{L}\p{N}_-]/u
const letter = /[\p{L}_]/u
const digit = /[0-9]/u
const space = /\s/u
export const maxHighlightedLength = 10_000
export const maxHighlightedTokens = 2_048

class HighlightBudgetExceeded extends Error {}

export function highlightTypst(source: string): HighlightToken[] {
  const plain = (): HighlightToken[] => (source ? [{ text: source, style: null }] : [])
  if (source.length > maxHighlightedLength) return plain()
  try {
    return new Scanner(source).run()
  } catch (cause) {
    if (cause instanceof RangeError || cause instanceof HighlightBudgetExceeded) return plain()
    throw cause
  }
}

class Scanner {
  private tokens: HighlightToken[] = []
  private readonly noClose = new Map<string, { from: number; limit: number }>()
  private readonly paragraphLimits = new Map<number, { from: number; limit: number }>()

  constructor(private readonly source: string) {}

  // Astral characters span two code units. Single-unit tests and steps
  // would split a pair across tokens or misclassify astral letters.
  private widthAt(index: number, end: number): number {
    const code = this.source.charCodeAt(index)
    if (code < 0xd800 || code > 0xdbff || index + 1 >= end) return 1
    const next = this.source.charCodeAt(index + 1)
    return next >= 0xdc00 && next <= 0xdfff ? 2 : 1
  }

  private testAt(pattern: RegExp, index: number, end: number): boolean {
    const width = this.widthAt(index, end)
    return width === 1
      ? pattern.test(this.source[index])
      : pattern.test(this.source.slice(index, index + width))
  }

  private testBefore(pattern: RegExp, index: number): boolean {
    if (index <= 0) return false
    const code = this.source.charCodeAt(index - 1)
    if (code >= 0xdc00 && code <= 0xdfff && index >= 2) {
      const before = this.source.charCodeAt(index - 2)
      if (before >= 0xd800 && before <= 0xdbff)
        return pattern.test(this.source.slice(index - 2, index))
    }
    return pattern.test(this.source[index - 1])
  }

  run(): HighlightToken[] {
    this.markup(0, this.source.length, null, true)
    return this.tokens
  }

  private push(text: string, style: string | null): void {
    if (!text) return
    const previous = this.tokens[this.tokens.length - 1]
    if (previous && previous.style === style) previous.text += text
    else this.tokens.push({ text, style })
    if (this.tokens.length > maxHighlightedTokens) throw new HighlightBudgetExceeded()
  }
  private markup(start: number, end: number, base: string | null, headings: boolean): void {
    let chunk = start
    let index = start
    const flush = (to: number) => {
      if (to > chunk) this.push(this.source.slice(chunk, to), base)
      chunk = to
    }
    while (index < end) {
      const character = this.source[index]
      if (headings && character === '=' && (index === 0 || this.source[index - 1] === '\n')) {
        let count = 0
        while (count < 7 && this.source[index + count] === '=') count++
        const after = this.source[index + count]
        if (count <= 6 && (index + count === end || after === '\n' || after === ' ')) {
          flush(index)
          let lineEnd = this.source.indexOf('\n', index)
          if (lineEnd === -1 || lineEnd > end) lineEnd = end
          this.markup(index, lineEnd, 'heading', false)
          index = lineEnd
          chunk = index
          continue
        }
      }
      if (character === '\\') {
        flush(index)
        index = this.escape(index, end)
        chunk = index
        continue
      }
      if (character === '/' && this.source[index + 1] === '/') {
        flush(index)
        index = this.lineComment(index, end)
        chunk = index
        continue
      }
      if (character === '/' && this.source[index + 1] === '*') {
        flush(index)
        index = this.blockComment(index, end)
        chunk = index
        continue
      }
      if (character === '`') {
        flush(index)
        index = this.raw(index, end)
        chunk = index
        continue
      }
      if (character === '$') {
        flush(index)
        index = this.math(index, end)
        chunk = index
        continue
      }
      if (character === '#') {
        flush(index)
        this.push('#', 'keyword')
        index = this.codeExpression(index + 1, end, base)
        chunk = index
        continue
      }
      if (character === '*' && this.opensMarkup(index, '*')) {
        flush(index)
        index = this.markupDelimiter(index, end, '*', 'strong')
        chunk = index
        continue
      }
      if (character === '_' && this.opensMarkup(index, '_')) {
        flush(index)
        index = this.markupDelimiter(index, end, '_', 'italic')
        chunk = index
        continue
      }
      if (
        character === 'h' &&
        (this.source.startsWith('http://', index) || this.source.startsWith('https://', index)) &&
        (index === 0 || !this.testBefore(identifierCharacter, index))
      ) {
        flush(index)
        let to = index
        while (to < end && !/[\s<>[\]]/u.test(this.source[to])) to++
        this.push(this.source.slice(index, to), 'link')
        index = to
        chunk = index
        continue
      }
      if (character === '<') {
        const label = /^<[\p{L}\p{N}_:.-]+>/u.exec(
          this.source.slice(index, Math.min(end, index + 200))
        )
        if (label) {
          flush(index)
          this.push(label[0], 'link')
          index += label[0].length
          chunk = index
          continue
        }
      }
      if (character === '@' && (index === 0 || !this.testBefore(identifierCharacter, index))) {
        const ref = /^@[\p{L}\p{N}_:.-]+/u.exec(
          this.source.slice(index, Math.min(end, index + 200))
        )
        if (ref) {
          flush(index)
          this.push(ref[0], 'link')
          index += ref[0].length
          chunk = index
          continue
        }
      }
      if (character === '~') {
        flush(index)
        this.push('~', 'operator')
        index++
        chunk = index
        continue
      }
      index++
    }
    flush(end)
  }

  private escape(start: number, end: number): number {
    let to = start + 1
    if (this.source[to] === 'u' && this.source[to + 1] === '{') {
      const close = this.source.indexOf('}', to + 2)
      if (close !== -1 && close < end) to = close + 1
    } else if (to < end) {
      to++
      const code = this.source.charCodeAt(start + 1)
      if (code >= 0xd800 && code <= 0xdbff && to < end) to++
    }
    this.push(this.source.slice(start, to), 'operator')
    return to
  }

  private lineComment(start: number, end: number): number {
    const to = this.lineCommentEnd(start, end)
    this.push(this.source.slice(start, to), 'comment')
    return to
  }

  private lineCommentEnd(start: number, end: number): number {
    const to = this.source.indexOf('\n', start)
    return to === -1 || to > end ? end : to
  }

  private blockComment(start: number, end: number): number {
    const to = this.blockCommentEnd(start, end)
    this.push(this.source.slice(start, to), 'comment')
    return to
  }

  private blockCommentEnd(start: number, end: number): number {
    let depth = 0
    let index = start
    while (index < end) {
      if (this.source[index] === '/' && this.source[index + 1] === '*') {
        depth++
        index += 2
        continue
      }
      if (this.source[index] === '*' && this.source[index + 1] === '/') {
        depth--
        index += 2
        if (depth === 0) break
        continue
      }
      index++
    }
    return Math.min(index, end)
  }

  private raw(start: number, end: number): number {
    const to = this.rawEnd(start, end)
    this.push(this.source.slice(start, to), 'raw')
    return to
  }

  private rawEnd(start: number, end: number): number {
    let count = 1
    while (this.source[start + count] === '`') count++
    const fence = '`'.repeat(count)
    const close = this.source.indexOf(fence, start + count)
    if (close === -1 || close + count > end) {
      const line = this.source.indexOf('\n', start)
      return line === -1 || line > end ? end : line
    }
    return close + count
  }

  private math(start: number, end: number): number {
    const close = this.findUnescaped(start + 1, '$', end)
    this.push('$', 'operator')
    if (close === -1) return start + 1
    this.mathBody(start + 1, close)
    this.push('$', 'operator')
    return close + 1
  }

  private mathBody(start: number, end: number): void {
    let chunk = start
    let index = start
    const flush = (to: number) => {
      if (to > chunk) this.push(this.source.slice(chunk, to), 'math')
      chunk = to
    }
    while (index < end) {
      const character = this.source[index]
      if (character === '\\') {
        flush(index)
        index = this.escape(index, end)
        chunk = index
        continue
      }
      if (character === '#') {
        flush(index)
        this.push('#', 'keyword')
        index = this.codeExpression(index + 1, end, 'math')
        chunk = index
        continue
      }
      if (character === '"') {
        flush(index)
        index = this.string(index, end)
        chunk = index
        continue
      }
      if (digit.test(character)) {
        flush(index)
        const to = this.number(index, end)
        this.push(this.source.slice(index, to), 'number')
        index = to
        chunk = index
        continue
      }
      if (this.testAt(/[\p{L}]/u, index, end)) {
        flush(index)
        let to = index + this.widthAt(index, end)
        while (to < end && this.testAt(/[\p{L}]/u, to, end)) to += this.widthAt(to, end)
        const word = this.source.slice(index, to)
        this.push(word, this.source[to] === '(' ? 'function' : 'variable')
        index = to
        chunk = index
        continue
      }
      if (punctuation.has(character)) {
        flush(index)
        this.push(character, 'punctuation')
        index++
        chunk = index
        continue
      }
      if (operators.has(character)) {
        flush(index)
        this.push(this.source.slice(index, this.operatorEnd(index)), 'operator')
        index = this.operatorEnd(index)
        chunk = index
        continue
      }
      index++
    }
    flush(end)
  }

  private markupDelimiter(start: number, end: number, delimiter: string, style: string): number {
    const close = this.findMarkupClose(start + 1, delimiter, end)
    this.push(delimiter, 'operator')
    if (close === -1) return start + 1
    this.markup(start + 1, close, style, false)
    this.push(delimiter, 'operator')
    return close + 1
  }

  private opensMarkup(index: number, delimiter: string): boolean {
    const next = this.source[index + 1]
    if (!next || space.test(next) || next === delimiter) return false
    if (this.testBefore(identifierCharacter, index)) return false
    return true
  }

  private findMarkupClose(start: number, delimiter: string, end: number): number {
    const limit = this.paragraphLimit(start, end)
    const dead = this.noClose.get(delimiter)
    if (dead && start >= dead.from && dead.limit === limit) return -1
    let index = start
    while (index < limit) {
      const character = this.source[index]
      if (character === '\\') {
        index += 2
        continue
      }
      if (character === delimiter && !space.test(this.source[index - 1] ?? '')) {
        const after = this.source[index + 1] ?? ''
        if (!after || !this.testAt(identifierCharacter, index + 1, end)) return index
      }
      index++
    }
    this.noClose.set(delimiter, { from: start, limit })
    return -1
  }

  private paragraphLimit(start: number, end: number): number {
    const cached = this.paragraphLimits.get(end)
    if (cached && start >= cached.from && start <= cached.limit) return cached.limit
    let limit = end
    let at = start
    while (at < end) {
      const newline = this.source.indexOf('\n', at)
      if (newline === -1 || newline >= end) break
      let next = newline + 1
      while (next < end && (this.source[next] === ' ' || this.source[next] === '\t')) next++
      if (next < end && this.source[next] === '\n') {
        limit = newline
        break
      }
      at = newline + 1
    }
    this.paragraphLimits.set(end, { from: start, limit })
    return limit
  }

  private findUnescaped(start: number, character: string, end: number): number {
    let index = start
    while (index < end) {
      if (this.source[index] === '\\') {
        index += 2
        continue
      }
      if (this.source[index] === character) return index
      index++
    }
    return -1
  }

  private codeExpression(start: number, end: number, base: string | null): number {
    let index = start
    if (index >= end || this.source[index] === '\n') return index
    const character = this.source[index]
    if (character === '(' || character === '{') {
      const close = character === '(' ? ')' : '}'
      this.push(character, 'punctuation')
      const stop = this.codeUntil(index + 1, end, close, false, base)
      if (stop < end) {
        this.push(close, 'punctuation')
        return stop + 1
      }
      return stop
    }
    if (character === '[') {
      const stop = this.closingBracket(index + 1, end)
      this.push('[', 'punctuation')
      if (stop === -1) {
        this.markup(index + 1, end, base, false)
        return end
      }
      this.markup(index + 1, stop, base, false)
      this.push(']', 'punctuation')
      return stop + 1
    }
    if (character === '"') return this.string(index, end)
    if (digit.test(character)) {
      const stop = this.number(index, end)
      this.push(this.source.slice(index, stop), 'number')
      return stop
    }
    if (character === '#') {
      this.push('#', 'keyword')
      return this.codeExpression(index + 1, end, base)
    }
    const width = this.widthAt(index, end)
    if (!this.testAt(letter, index, end)) {
      this.push(this.source.slice(index, index + width), null)
      return index + width
    }
    let stop = index + width
    while (stop < end && this.testAt(identifierCharacter, stop, end))
      stop += this.widthAt(stop, end)
    const word = this.source.slice(index, stop)
    if (keywords.has(word)) {
      this.push(word, 'keyword')
      return this.codeUntil(stop, end, '\n', word === 'show', base)
    }
    const after = this.source[stop]
    this.push(word, after === '(' || after === '[' ? 'function' : 'variable')
    index = stop
    while (index < end) {
      const next = this.source[index]
      if (next === '.') {
        this.push('.', 'punctuation')
        const fieldEnd = this.wordEnd(index + 1, end)
        if (fieldEnd === index + 1) return index + 1
        const fieldAfter = this.source[fieldEnd]
        this.push(
          this.source.slice(index + 1, fieldEnd),
          fieldAfter === '(' || fieldAfter === '[' ? 'function' : 'property'
        )
        index = fieldEnd
        continue
      }
      if (next === '(') {
        this.push('(', 'punctuation')
        const close = this.codeUntil(index + 1, end, ')', false, base)
        if (close < end) {
          this.push(')', 'punctuation')
          index = close + 1
        } else index = close
        continue
      }
      if (next === '[') {
        const close = this.closingBracket(index + 1, end)
        this.push('[', 'punctuation')
        if (close === -1) {
          this.markup(index + 1, end, base, false)
          return end
        }
        this.markup(index + 1, close, base, false)
        this.push(']', 'punctuation')
        index = close + 1
        if (this.source[index] === '[') continue
        break
      }
      break
    }
    return index
  }

  private codeUntil(
    start: number,
    end: number,
    close: string,
    showContext: boolean,
    base: string | null
  ): number {
    let chunk = start
    let index = start
    const flush = (to: number) => {
      if (to > chunk) this.push(this.source.slice(chunk, to), null)
      chunk = to
    }
    while (index < end) {
      const character = this.source[index]
      if (character === close) {
        flush(index)
        return index
      }
      if (character === '/' && this.source[index + 1] === '/') {
        flush(index)
        index = this.lineComment(index, end)
        chunk = index
        continue
      }
      if (character === '/' && this.source[index + 1] === '*') {
        flush(index)
        index = this.blockComment(index, end)
        chunk = index
        continue
      }
      if (character === '"') {
        flush(index)
        index = this.string(index, end)
        chunk = index
        continue
      }
      if (character === '(' || character === '{') {
        const innerClose = character === '(' ? ')' : '}'
        flush(index)
        this.push(character, 'punctuation')
        const stop = this.codeUntil(index + 1, end, innerClose, showContext, base)
        if (stop < end) {
          this.push(innerClose, 'punctuation')
          index = stop + 1
        } else index = stop
        chunk = index
        continue
      }
      if (character === '[') {
        const stop = this.closingBracket(index + 1, end)
        flush(index)
        this.push('[', 'punctuation')
        if (stop === -1) {
          this.markup(index + 1, end, base, false)
          index = end
          chunk = index
          continue
        }
        this.markup(index + 1, stop, base, false)
        this.push(']', 'punctuation')
        index = stop + 1
        chunk = index
        continue
      }
      if (character === '\n') {
        flush(index)
        this.push('\n', null)
        index++
        chunk = index
        continue
      }
      if (this.testAt(letter, index, end)) {
        flush(index)
        const wordStart = index
        const wordStop = this.wordEnd(index, end)
        const word = this.source.slice(wordStart, wordStop)
        const after = this.source[wordStop]
        let style: string
        if (keywords.has(word)) style = 'keyword'
        else if (wordOperators.has(word)) style = 'operator'
        else if (after === '(' || after === '[') style = 'function'
        else if (showContext) style = 'function'
        else if (after === ':') style = 'property'
        else if (this.previousSignificant(wordStart) === '.') style = 'property'
        else style = 'variable'
        this.push(word, style)
        index = wordStop
        chunk = index
        continue
      }
      if (digit.test(character)) {
        flush(index)
        const stop = this.number(index, end)
        this.push(this.source.slice(index, stop), 'number')
        index = stop
        chunk = index
        continue
      }
      if (punctuation.has(character) || operators.has(character)) {
        flush(index)
        if (operators.has(character)) {
          const endIndex = this.operatorEnd(index)
          this.push(this.source.slice(index, endIndex), 'operator')
          index = endIndex
        } else {
          this.push(character, 'punctuation')
          index++
        }
        chunk = index
        continue
      }
      index++
    }
    flush(end)
    return end
  }

  private string(start: number, end: number): number {
    const to = this.stringEnd(start, end)
    this.push(this.source.slice(start, to), 'string')
    return to
  }

  private stringEnd(start: number, end: number): number {
    let index = start + 1
    while (index < end) {
      if (this.source[index] === '\\') {
        index += 2
        continue
      }
      if (this.source[index] === '"') {
        index++
        break
      }
      if (this.source[index] === '\n') break
      index++
    }
    return Math.min(index, end)
  }

  private number(start: number, end: number): number {
    let index = start
    while (index < end && digit.test(this.source[index])) index++
    if (this.source[index] === '.' && digit.test(this.source[index + 1] ?? '')) {
      index++
      while (index < end && digit.test(this.source[index])) index++
    }
    while (index < end && this.testAt(/[%\p{L}]/u, index, end)) index += this.widthAt(index, end)
    return index
  }

  private wordEnd(start: number, end: number): number {
    let index = start
    while (index < end && this.testAt(identifierCharacter, index, end))
      index += this.widthAt(index, end)
    return index
  }

  private previousSignificant(index: number): string {
    let at = index - 1
    while (at >= 0 && (this.source[at] === ' ' || this.source[at] === '\t')) at--
    return at >= 0 ? this.source[at] : ''
  }

  private operatorEnd(start: number): number {
    const pair = this.source.slice(start, start + 2)
    return pair === '=>' ||
      pair === '..' ||
      pair === '==' ||
      pair === '!=' ||
      pair === '<=' ||
      pair === '>=' ||
      pair === '+=' ||
      pair === '-=' ||
      pair === '*=' ||
      pair === '/='
      ? start + 2
      : start + 1
  }

  private closingBracket(start: number, end: number): number {
    let depth = 0
    let index = start
    while (index < end) {
      const character = this.source[index]
      if (character === '\\') {
        index += 2
        continue
      }
      if (character === '`') {
        index = this.rawEnd(index, end)
        continue
      }
      if (character === '/' && this.source[index + 1] === '/') {
        index = this.lineCommentEnd(index, end)
        continue
      }
      if (character === '/' && this.source[index + 1] === '*') {
        index = this.blockCommentEnd(index, end)
        continue
      }
      if (character === '"') {
        index = this.stringEnd(index, end)
        continue
      }
      if (character === '[') depth++
      else if (character === ']') {
        if (depth === 0) return index
        depth--
      }
      index++
    }
    return -1
  }
}
