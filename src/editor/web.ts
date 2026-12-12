import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { type ChangeSet, Compartment, EditorState, StateEffect } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view'
import { localBytes, send } from '../web-page'
import { type EditorTheme, syntaxStyles } from './document'
import { dismissGhost, ghostText, mapSyntaxRanges, recheckGhost, setSyntaxRanges } from './ghost'
import { HighlightQueue, type HighlightResponse } from './highlight-queue'
import {
  applyIssues,
  type EditorIssue,
  hideIssuePopup,
  issueMarks,
  restyleIssuePopup,
  revealIssue as revealEditorIssue,
  seedIssues,
} from './issues'
import type { EditorConfig } from './protocol'
import type { Highlight } from './syntax'
import { trackTouchGestures } from './touch'
import { autoEdit } from './typing'

declare global {
  interface Window {
    typoStart: (config: EditorConfig) => Promise<void>
    typoEditor?: {
      setTheme: (theme: EditorTheme) => void
      setDocument: (documentId: string, source: string, session: number) => void
      setEditable: (editable: boolean) => void
      measure: () => void
      select: (start: number, end: number) => void
      setIssues: (issues: EditorIssue[]) => void
      revealIssue: (index: number) => void
      insert: (text: string) => void
      focus: () => void
      blur: () => void
    }
  }
}

const font = document.fonts.load('14px "JetBrains Mono"')
const syntaxAssets = Promise.all([
  localBytes('editor-worker.bundle.js'),
  localBytes('tree-sitter.wasm'),
  localBytes('typst-grammar.wasm'),
])
void font.catch(() => {})
void syntaxAssets.catch(() => {})

function editorTheme(theme: EditorTheme) {
  return EditorView.theme({
    '&': {
      height: '100%',
      backgroundColor: theme.background,
      color: theme.foreground,
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: '"JetBrains Mono", monospace',
      fontSize: '14px',
      lineHeight: '26px',
      fontVariantLigatures: 'none',
    },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      border: 'none',
      color: theme.gutter ?? theme.muted,
    },
    '.cm-lineNumbers': { minWidth: '44px', width: '44px' },
    '.cm-gutterElement': {
      fontSize: '12px',
      lineHeight: '26px',
      minWidth: '44px',
      padding: '0 14px 0 0',
      textAlign: 'right',
    },
    '.cm-content': { padding: '16px 0 64px', caretColor: theme.accent },
    '.cm-line': { padding: '0 20px 0 0' },
    '.cm-activeLine, .cm-activeLineGutter': {
      backgroundColor: theme.activeLine ?? 'transparent',
    },
    '.cm-template .cm-scroller': { fontSize: '13px', lineHeight: '28px' },
    '.cm-template .cm-gutterElement': { lineHeight: '28px', fontSize: '12px' },
    '.cm-template .cm-activeLine': { backgroundColor: 'transparent' },
    '.cm-template .cm-activeLineGutter': {
      backgroundColor: 'transparent',
      boxShadow: `inset 3px 0 0 ${theme.accent}`,
    },
    '.cm-template-placeholder': {
      color: theme.accent,
      backgroundColor: `color-mix(in srgb, ${theme.accent} 16%, transparent)`,
      borderRadius: '4px',
      padding: '0 2px',
    },
    '.cm-template-bad': {
      color: theme.error,
      backgroundColor: `color-mix(in srgb, ${theme.error} 14%, transparent)`,
      borderRadius: '4px',
      padding: '0 2px',
      textDecoration: 'underline wavy',
      textDecorationColor: theme.error,
      textUnderlineOffset: '3px',
    },
    '.cm-ghost-text': {
      color: theme.muted,
      opacity: '0.55',
      textDecoration: 'underline dotted',
      textDecorationColor: theme.muted,
      textUnderlineOffset: '3px',
      userSelect: 'none',
      cursor: 'pointer',
    },
    '&:not(.cm-focused) .cm-ghost-text': { display: 'none' },
    '.cm-issue': {
      textDecorationLine: 'underline',
      textDecorationStyle: 'wavy',
      textDecorationColor: theme.error,
      textDecorationThickness: '1.5px',
      textUnderlineOffset: '3px',
      cursor: 'pointer',
    },
    '.cm-cursor': { borderLeftColor: theme.accent, borderLeftWidth: '2px' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: theme.selection,
    },
    ...syntaxStyles(theme),
    // After the syntax rules so the pill's text color wins.
    '.cm-issue-flash': {
      borderRadius: '6px',
      animation: 'typo-issue-flash 1.6s ease-out forwards',
    },
  })
}

const templatePlaceholders = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = this.build(update.view)
    }
    build(view: EditorView) {
      const ranges: ReturnType<Decoration['range']>[] = []
      const text = view.state.doc.toString()
      for (const match of text.matchAll(/\{\{([^{}]*)\}\}/gu)) {
        const name = match[1].trim()
        const from = match.index ?? 0
        ranges.push(
          Decoration.mark({
            class:
              name === 'title' || name === 'body' ? 'cm-template-placeholder' : 'cm-template-bad',
          }).range(from, from + match[0].length)
        )
      }
      return Decoration.set(ranges, true)
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

// List markers, backticks, and quotes act on the caret line. Enter arrives
// through the keymap, other typed text through the input handler.
function typing(view: EditorView, from: number, to: number, text: string) {
  if (view.state.readOnly || from !== to) return false
  const line = view.state.doc.lineAt(from)
  const edit = autoEdit(line.text, from - line.from, text)
  if (!edit) return false
  view.dispatch({
    changes: { from: line.from + edit.from, to: line.from + edit.to, insert: edit.insert },
    selection: { anchor: line.from + edit.cursor },
    userEvent: text === '\n' ? 'input' : 'input.type',
    scrollIntoView: true,
  })
  return true
}

async function main(config: EditorConfig) {
  await font
  seedIssues(config.issues)
  let worker: Worker | null = null
  let workerUrl: string | null = null
  let closed = false
  const syntax = new HighlightQueue((request) => worker?.postMessage(request))
  const releaseWorkerUrl = () => {
    if (workerUrl) URL.revokeObjectURL(workerUrl)
    workerUrl = null
  }
  const syntaxFailed = (message: string) => {
    releaseWorkerUrl()
    syntax.dispose()
    worker?.terminate()
    if (!closed) send({ type: 'warning', message: `Syntax highlighting failed.\n${message}` })
  }
  void syntaxAssets
    .then(([code, runtime, grammar]) => {
      if (closed) return
      workerUrl = URL.createObjectURL(
        new Blob([code as Uint8Array<ArrayBuffer>], { type: 'text/javascript' })
      )
      worker = new Worker(workerUrl)
      worker.onmessage = (event: MessageEvent<HighlightResponse>) => {
        if (event.data.type === 'ready') {
          releaseWorkerUrl()
          syntax.ready()
        } else if (event.data.type === 'highlights')
          syntax.complete(event.data.id, event.data.ranges)
        else if (event.data.type === 'error') syntaxFailed(event.data.message)
      }
      worker.onerror = (event) => syntaxFailed(event.message || 'The editor worker stopped.')
      worker.onmessageerror = () => syntaxFailed('The editor worker sent an invalid response.')
      worker.postMessage({ type: 'init', runtime, grammar }, [runtime.buffer, grammar.buffer])
    })
    .catch((cause: unknown) => syntaxFailed(String(cause)))
  window.addEventListener(
    'pagehide',
    () => {
      closed = true
      syntax.dispose()
      worker?.terminate()
      releaseWorkerUrl()
    },
    { once: true }
  )
  let documentId = config.documentId
  let session = config.session
  let theme = config.theme
  let enabled = config.editable
  const appearance = new Compartment()
  const editable = new Compartment()
  const highlighted = StateEffect.define<Highlight[]>()
  const highlighting = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none
      private alive = true
      constructor(view: EditorView) {
        this.highlight(view)
      }
      highlight(view: EditorView, changes?: ChangeSet) {
        syntax.request(
          view.state.doc,
          view.viewport,
          (ranges) => {
            if (this.alive) view.dispatch({ effects: highlighted.of(ranges) })
          },
          changes
        )
      }
      update(update: ViewUpdate) {
        if (update.docChanged) {
          this.decorations = this.decorations.map(update.changes)
          mapSyntaxRanges(update.view, update.startState.doc, update.state.doc, update.changes)
        }
        for (const effect of update.transactions.flatMap((transaction) => transaction.effects)) {
          if (effect.is(highlighted)) {
            this.decorations = Decoration.set(
              effect.value.map(({ from, to, style }) =>
                Decoration.mark({ class: `ts-${style}` }).range(from, to)
              ),
              true
            )
            setSyntaxRanges(update.view, update.state.doc, effect.value)
            recheckGhost(update.view)
          }
        }
        if (update.docChanged || update.viewportChanged)
          this.highlight(update.view, update.docChanged ? update.changes : undefined)
      }
      destroy() {
        this.alive = false
      }
    },
    { decorations: (plugin) => plugin.decorations }
  )
  let settingSource = false
  const placeOf = (target: EditorView) => {
    const main = target.state.selection.main
    return {
      selection: { from: main.from, to: main.to },
      scrollTop: Math.round(target.scrollDOM.scrollTop),
      focused: target.hasFocus,
    }
  }
  const editing = () => [EditorState.readOnly.of(!enabled), EditorView.editable.of(enabled)]
  const state = (source: string, selection?: EditorConfig['selection']) =>
    EditorState.create({
      doc: source,
      ...(selection
        ? {
            selection: {
              anchor: Math.max(0, Math.min(selection.start, source.length)),
              head: Math.max(0, Math.min(selection.end, source.length)),
            },
          }
        : {}),
      extensions: [
        appearance.of(editorTheme(theme)),
        highlighting,
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        ...(config.template
          ? [templatePlaceholders, EditorView.editorAttributes.of({ class: 'cm-template' })]
          : []),
        issueMarks(
          () => theme,
          config.template
            ? {
                popup: false,
                onIssue: (index) => send({ type: 'issue', documentId, session, index }),
              }
            : undefined
        ),
        ...(config.template ? [] : [ghostText()]),
        history(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          'aria-label': 'Note source',
          autocapitalize: 'off',
          autocorrect: 'off',
          spellcheck: 'false',
        }),
        editable.of(editing()),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              send({ type: 'save', documentId, session })
              return true
            },
          },
          {
            key: 'Enter',
            run: (view) => {
              const { ranges, main } = view.state.selection
              return ranges.length === 1 && typing(view, main.from, main.to, '\n')
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.inputHandler.of(
          (view, from, to, text) => !view.composing && typing(view, from, to, text)
        ),
        EditorView.updateListener.of((update) => {
          if (update.focusChanged)
            send({ type: 'focus', documentId, session, focused: update.view.hasFocus })
          if (settingSource) return
          if (update.docChanged || update.selectionSet || update.focusChanged)
            send({ type: 'place', documentId, session, place: placeOf(update.view) })
          if (!update.docChanged) return
          // Send one contiguous replacement. Multi-cursor edits keep their
          // unchanged middle, but the common single edit stays a few bytes.
          let from = -1
          let to = -1
          let newFrom = -1
          let newTo = -1
          update.changes.iterChanges((fromA, toA, fromB, toB) => {
            if (from < 0) {
              from = fromA
              newFrom = fromB
            }
            to = toA
            newTo = toB
          })
          if (from < 0) return
          send({
            type: 'change',
            documentId,
            session,
            change: { from, to, insert: update.state.doc.sliceString(newFrom, newTo) },
          })
        }),
      ],
    })
  const view = new EditorView({
    parent: document.getElementById('editor') ?? undefined,
    state: state(config.source, config.selection),
  })
  // Applied in the first painted measure below, not here: before the first
  // measure the spacer is too short, the value clamps, and scroll anchoring
  // then walks it further on every boot.
  let restoreScrollTop = config.scrollTop
  if (config.focused && config.editable) view.focus()
  // The app shrinks this view when the software keyboard opens. Keep the
  // cursor in view when that hides the line it was on.
  let visibleHeight = view.scrollDOM.clientHeight
  // A restored scrollTop wins over the first keyboard shrink: the user had
  // scrolled away from the caret, and jumping back to it on boot would lose
  // the very place being restored.
  let bootScroll = config.scrollTop !== undefined && !!config.focused
  const resized = new ResizeObserver(() => {
    const height = view.scrollDOM.clientHeight
    if (height >= visibleHeight) {
      visibleHeight = height
      return
    }
    visibleHeight = height
    if (bootScroll) {
      bootScroll = false
      // Opening the keyboard for the restored focus resizes the viewport,
      // and the resize moves the scroll. Put the restored place back.
      if (config.scrollTop !== undefined) view.scrollDOM.scrollTop = config.scrollTop
      return
    }
    if (view.hasFocus)
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) })
  })
  resized.observe(view.scrollDOM)
  window.addEventListener('pagehide', () => resized.disconnect(), { once: true })
  // Scrolling alone moves no caret, so report the settled scroll position
  // instead of streaming every scroll frame across the bridge.
  let placeTimer: ReturnType<typeof setTimeout> | undefined
  view.scrollDOM.addEventListener(
    'scroll',
    () => {
      clearTimeout(placeTimer)
      placeTimer = setTimeout(
        () => send({ type: 'place', documentId, session, place: placeOf(view) }),
        120
      )
    },
    { passive: true }
  )
  window.addEventListener(
    'pagehide',
    () => {
      send({ type: 'place', documentId, session, place: placeOf(view) })
      clearTimeout(placeTimer)
    },
    { once: true }
  )

  trackTouchGestures(view, {
    enabled: () => enabled,
    send(report) {
      if (report.type === 'focus')
        send({ type: 'focus', documentId, session, focused: report.focused })
      else send(report)
    },
  })

  const painted = () => {
    const id = documentId
    const paintSession = session
    view.requestMeasure({
      read: () => view.contentDOM.getBoundingClientRect(),
      write: () => {
        if (restoreScrollTop !== undefined) {
          view.scrollDOM.scrollTop = restoreScrollTop
          restoreScrollTop = undefined
        }
        requestAnimationFrame(() => {
          if (id === documentId && paintSession === session)
            send({ type: 'painted', documentId: id, session })
        })
      },
    })
  }
  window.typoEditor = {
    setTheme(next) {
      theme = next
      view.dispatch({ effects: appearance.reconfigure(editorTheme(theme)) })
      restyleIssuePopup(theme)
    },
    setDocument(nextId, source, nextSession) {
      session = nextSession
      if (nextId !== documentId) {
        documentId = nextId
        restoreScrollTop = undefined
        bootScroll = false
        hideIssuePopup()
        view.setState(state(source))
        view.scrollDOM.scrollTop = 0
        view.scrollDOM.scrollLeft = 0
        painted()
        return
      }
      if (view.state.doc.toString() === source) {
        painted()
        return
      }
      settingSource = true
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } })
      } finally {
        settingSource = false
      }
      painted()
    },
    setEditable(next) {
      enabled = next
      view.dispatch({ effects: editable.reconfigure(editing()) })
      if (!next) {
        dismissGhost(view)
        hideIssuePopup()
      }
    },
    measure: painted,
    select(start, end) {
      const clamp = (index: number) => Math.max(0, Math.min(index, view.state.doc.length))
      view.dispatch({ selection: { anchor: clamp(start), head: clamp(end) }, scrollIntoView: true })
    },
    setIssues(issues) {
      applyIssues(view, issues)
    },
    revealIssue(index) {
      revealEditorIssue(view, index, theme)
    },
    insert(text) {
      if (!enabled) return
      view.dispatch(view.state.replaceSelection(text))
      view.focus()
    },
    focus() {
      view.focus()
    },
    blur() {
      view.contentDOM.blur()
    },
  }
  send({ type: 'ready' })
  painted()
}

let started: Promise<void> | null = null
window.typoStart = (config) => {
  started ??= main(config).catch((cause: unknown) => {
    send({
      type: 'error',
      message: cause instanceof Error ? cause.message : 'Unable to start the editor.',
    })
  })
  return started
}
send({ type: 'boot' })
