import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Keyboard, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { WebView } from 'react-native-webview'
import { rgba } from './color'
import type { EditorIssue } from './editor/issues'
import {
  applyEditorChange,
  type EditorConfig,
  type EditorPlace,
  editorMessage,
  normalizeSource,
} from './editor/protocol'
import { syntaxColors, useTheme } from './theme'
import { inlineJson } from './web-page'
import { runtimeSourceProps, useWebRuntime } from './web-runtime'
import { useWebViewForegroundReload } from './webview-resume'

export type SourceEditorHandle = {
  // Reports whether the page could be asked to focus, since an editor that is
  // not running would silently ignore it.
  focus: () => boolean
  blur: () => void
  insert: (text: string) => void
  revealIssue: (index: number) => void
}
type Props = {
  documentId: string
  value: string
  issues: EditorIssue[]
  onChangeText: (source: string) => void
  selection?: { start: number; end: number }
  editable: boolean
  waitForKeyboardHide: boolean
  onError: (message: string, fatal?: boolean) => void
  onPainted: () => void
  onFocusChange: (focused: boolean) => void
  onSave: (source: string) => void
  onBack: (editing: boolean) => void
  onIssuePress?: (index: number) => void
  template?: boolean
}

export const SourceEditor = forwardRef<SourceEditorHandle, Props>(
  function SourceEditor(props, ref) {
    const { colors, palette } = useTheme()
    const web = useRef<WebView<object>>(null)
    const latest = useRef(props)
    latest.current = props
    const mirror = useRef(normalizeSource(props.value))
    const bootValue = useRef<string | null>(null)
    const bootDocument = useRef<string | null>(null)
    const session = useRef(0)
    const synced = useRef(false)
    const documentId = useRef(props.documentId)
    const failure = useRef<string | null>(null)
    // The caret, scroll, and focus last reported by the page, kept so a
    // recreated WebView (a tile session reloads it) boots where the user was.
    const place = useRef<{ documentId: string; place: EditorPlace } | null>(null)
    const warning = useRef<string | null>(null)
    const fail = useCallback((message: string) => {
      failure.current = message
      latest.current.onError(message)
    }, [])
    const [ready, setReady] = useState(false)
    const [nativeSession, setNativeSession] = useState(0)
    const theme = useMemo(
      () => ({
        background: colors.paper,
        foreground: colors.ink,
        muted: colors.muted,
        accent: colors.accent,
        gutter: palette.overlay0,
        activeLine: rgba(palette.surface0, 0.55),
        selection: palette.surface1,
        surface: colors.soft,
        line: colors.line,
        error: colors.coral,
        syntax: syntaxColors(palette),
      }),
      [colors, palette]
    )
    const themeJson = useMemo(() => inlineJson(theme), [theme])
    const issuesJson = useMemo(() => inlineJson(props.issues), [props.issues])
    const inject = (script: string) => web.current?.injectJavaScript(`${script};true;`)
    // The gesture root view swallows the touches of an Android back gesture in
    // a way that makes the WebView select text or focus again. Declaring the
    // WebView as a native gesture keeps those touches out of the page.
    const native = useMemo(() => Gesture.Native(), [])
    useImperativeHandle(ref, () => ({
      focus: () => {
        if (!ready) return false
        inject('window.typoEditor?.focus()')
        return true
      },
      blur: () => inject('window.typoEditor?.blur()'),
      insert: (text) => inject(`window.typoEditor?.insert(${inlineJson(text)})`),
      revealIssue: (index) => inject(`window.typoEditor?.revealIssue(${index})`),
    }))

    const [uri] = useWebRuntime('editor', (cause: unknown) =>
      fail(cause instanceof Error ? cause.message : 'Cannot load the editor.')
    )
    useWebViewForegroundReload(() => {
      ++session.current
      setReady(false)
      setNativeSession((value) => value + 1)
    }, !!uri)

    useLayoutEffect(() => {
      const switched = documentId.current !== props.documentId
      if (switched) {
        documentId.current = props.documentId
        if (warning.current) latest.current.onError(warning.current, false)
        place.current = null
      }
      if (failure.current) {
        latest.current.onError(failure.current)
        return
      }
      // CodeMirror normalizes line endings, so the mirror tracks the
      // normalized text and change offsets stay aligned with it.
      const normalized = normalizeSource(props.value)
      if (!ready) {
        synced.current = false
        mirror.current = normalized
        return
      }
      if (!synced.current) {
        synced.current = true
        mirror.current = normalized
        // The boot payload already carries this source.
        if (normalized === bootValue.current && props.documentId === bootDocument.current) return
      } else if (!switched && normalized === mirror.current) return
      mirror.current = normalized
      web.current?.injectJavaScript(
        `window.typoEditor?.setDocument(${inlineJson(props.documentId)},${inlineJson(normalized)},${++session.current});true;`
      )
    }, [props.documentId, props.value, ready])
    useLayoutEffect(() => {
      if (ready) web.current?.injectJavaScript(`window.typoEditor?.setTheme(${themeJson});true;`)
    }, [themeJson, ready])
    useLayoutEffect(() => {
      if (ready)
        web.current?.injectJavaScript(`window.typoEditor?.setEditable(${props.editable});true;`)
    }, [props.editable, ready])
    useLayoutEffect(() => {
      if (ready) web.current?.injectJavaScript(`window.typoEditor?.setIssues(${issuesJson});true;`)
    }, [issuesJson, ready])
    useLayoutEffect(() => {
      if (ready && props.selection) {
        // Selections are computed on the raw value, while the editor holds
        // the normalized text: drop one unit per CRLF before each offset.
        const value = latest.current.value
        const shift = (at: number) => value.slice(0, at).split('\r\n').length - 1
        const start = props.selection.start - shift(props.selection.start)
        const end = props.selection.end - shift(props.selection.end)
        web.current?.injectJavaScript(`window.typoEditor?.select(${start},${end});true;`)
      }
    }, [props.selection, ready])
    useLayoutEffect(() => {
      if (!ready) return
      const subscription = Keyboard.addListener('keyboardDidHide', () => {
        // Android hides the keyboard for the back gesture without blurring the
        // page, so the editor would stay focused and keep hiding compile errors.
        // Blurring also keeps the keyboard down until the text is tapped again.
        web.current?.injectJavaScript(
          'window.typoEditor?.blur();window.typoEditor?.measure?.();true;'
        )
      })
      return () => subscription.remove()
    }, [ready])

    return (
      <View
        style={{ flex: 1, backgroundColor: colors.paper }}
        onLayout={() => {
          if (ready) inject('window.typoEditor?.measure?.()')
        }}
      >
        {uri && (
          <GestureDetector gesture={native}>
            <WebView<object>
              key={nativeSession}
              ref={web}
              {...runtimeSourceProps(uri)}
              style={{ flex: 1, backgroundColor: colors.paper }}
              onLoadStart={() => {
                setReady(false)
              }}
              onError={() => {
                setReady(false)
                fail('The editor could not load. Your file has not been changed.')
              }}
              onRenderProcessGone={() => {
                setReady(false)
                ++session.current
                latest.current.onFocusChange(false)
                setNativeSession((value) => value + 1)
                fail('The editor stopped and is restarting. Your file has not been changed.')
              }}
              onMessage={(event) => {
                const fromCurrentSession = (message: { session: number }) =>
                  message.session === session.current
                try {
                  const message = editorMessage(event.nativeEvent.data, latest.current.documentId)
                  if (!message) return
                  if (message.type === 'boot') {
                    bootValue.current = normalizeSource(latest.current.value)
                    bootDocument.current = latest.current.documentId
                    const saved =
                      place.current?.documentId === latest.current.documentId
                        ? place.current.place
                        : null
                    const config: EditorConfig = {
                      documentId: latest.current.documentId,
                      source: normalizeSource(latest.current.value),
                      session: session.current,
                      editable: latest.current.editable,
                      template: latest.current.template,
                      theme,
                      issues: latest.current.issues,
                      selection: saved
                        ? { start: saved.selection.from, end: saved.selection.to }
                        : latest.current.selection,
                      scrollTop: saved?.scrollTop,
                      focused: saved?.focused,
                    }
                    inject(`window.typoStart(${inlineJson(config)})`)
                  } else if (message.type === 'ready') {
                    failure.current = null
                    warning.current = null
                    setReady(true)
                  } else if (message.type === 'painted') {
                    if (
                      fromCurrentSession(message) &&
                      (!latest.current.waitForKeyboardHide || !Keyboard.isVisible())
                    )
                      latest.current.onPainted()
                  } else if (message.type === 'change') {
                    if (!fromCurrentSession(message)) return
                    try {
                      mirror.current = applyEditorChange(mirror.current, message.change)
                    } catch (cause) {
                      fail(
                        cause instanceof Error
                          ? cause.message
                          : 'The editor sent an invalid change.'
                      )
                      return
                    }
                    latest.current.onChangeText(mirror.current)
                  } else if (message.type === 'save') {
                    if (fromCurrentSession(message)) latest.current.onSave(mirror.current)
                  } else if (message.type === 'back') {
                    latest.current.onBack(message.editing)
                  } else if (message.type === 'focus') {
                    if (fromCurrentSession(message)) latest.current.onFocusChange(message.focused)
                  } else if (message.type === 'place') {
                    if (fromCurrentSession(message))
                      place.current = { documentId: message.documentId, place: message.place }
                  } else if (message.type === 'issue') {
                    if (fromCurrentSession(message)) latest.current.onIssuePress?.(message.index)
                  } else if (message.type === 'warning') {
                    warning.current = message.message
                    latest.current.onError(message.message, false)
                  } else if (message.type === 'error') fail(message.message)
                } catch {
                  fail('The editor sent an invalid response.')
                }
              }}
            />
          </GestureDetector>
        )}
      </View>
    )
  }
)
