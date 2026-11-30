import { useCallback, useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { WebView } from 'react-native-webview'
import { searchMessage } from './search/protocol'
import { SearchTransport } from './search/transport'
import type { Note, SearchMode, SearchResult } from './types'
import { inlineJson } from './web-page'
import { runtimeSourceProps, useWebRuntime } from './web-runtime'
import { useWebViewForegroundReload } from './webview-resume'

// The runtime lives in its own WebView process, which the OS can kill without
// telling anyone, and a killed runtime looks exactly like a slow one. A query
// that stays unanswered this long is lost, not slow.
const SEARCH_DEADLINE = 30_000

type Props = {
  notes: Note[]
  query: string
  mode: SearchMode
  onResults(results: SearchResult[]): void
  onError(message: string): void
  onPending?(pending: boolean): void
}

export function NoteSearch(props: Props) {
  const latest = useRef(props)
  latest.current = props
  const web = useRef<WebView<object>>(null)
  const transport = useRef(new SearchTransport())
  const sequence = useRef(0)
  const requested = useRef<{ at: number; mode: SearchMode } | null>(null)
  const deadline = useRef<ReturnType<typeof setTimeout> | null>(null)
  // One restart per query, then fail. The restarted query is remembered here so
  // a note edit cannot hand out a second one.
  const armed = useRef<string | null>(null)
  const restarted = useRef<string | null>(null)
  const [started, setStarted] = useState(false)
  const [session, setSession] = useState(0)
  // Each boot is a fresh, empty runtime, and a new object makes every boot
  // resend the query the previous page never answered.
  const [booted, setBooted] = useState<{ session: number } | null>(null)
  const disarm = useCallback(() => {
    armed.current = null
    if (deadline.current !== null) {
      clearTimeout(deadline.current)
      deadline.current = null
    }
  }, [])
  const restart = useCallback(() => setSession((value) => value + 1), [])
  const fail = useCallback(
    (message: string) => {
      disarm()
      sequence.current++
      requested.current = null
      latest.current.onPending?.(false)
      latest.current.onError(message)
    },
    [disarm]
  )
  const [uri] = useWebRuntime(started ? 'search' : null, (cause: unknown) => {
    setStarted(false)
    fail(String(cause))
  })
  useWebViewForegroundReload(() => {
    if (booted) {
      disarm()
      restart()
    }
  }, !!uri)
  const arm = useCallback(
    (query: string) => {
      // A note change sends another request for the same wait, which must not
      // push the deadline back.
      if (armed.current === query) return
      disarm()
      armed.current = query
      deadline.current = setTimeout(() => {
        deadline.current = null
        const failed = latest.current.query
        armed.current = null
        // A runtime that keeps dying would reload the whole vault every deadline,
        // so each query only gets one fresh runtime to try.
        if (restarted.current === failed) {
          fail('The note search is not responding. Clear the search and try again.')
          return
        }
        restarted.current = failed
        fail('The note search stopped responding and is restarting.')
        restart()
      }, SEARCH_DEADLINE)
    },
    [disarm, fail, restart]
  )

  useEffect(() => disarm, [disarm])
  useEffect(() => {
    // A query waiting on a page that has not booted is the state that can hang
    // silently, because no request exists to answer it.
    if (!started || booted?.session === session) return
    if (props.query.trim()) arm(props.query)
    else {
      disarm()
      restarted.current = null
    }
  }, [started, booted, session, props.query, arm, disarm])
  useEffect(() => {
    props.onPending?.(!!props.query.trim())
    if (props.notes.length || props.query.trim()) setStarted(true)
  }, [props.notes.length, props.query, props.onPending])
  useEffect(() => {
    if (booted?.session !== session) return
    const searching = !!props.query.trim()
    if (!searching) {
      disarm()
      restarted.current = null
    }
    const request = transport.current.request(props.notes, props.query, props.mode)
    const view = web.current
    if (!request || !view) return
    requested.current = { at: performance.now(), mode: props.mode }
    latest.current.onPending?.(searching)
    view.injectJavaScript(
      `window.typoSearch(${inlineJson({ ...request, id: ++sequence.current })});true;`
    )
    if (searching) arm(props.query)
  }, [props.notes, props.query, props.mode, booted, session, arm, disarm])

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
    >
      {started && uri && (
        <WebView<object>
          key={session}
          ref={web}
          {...runtimeSourceProps(uri, false)}
          onError={() => {
            setBooted(null)
            setStarted(false)
            fail('The note search could not load.')
          }}
          onRenderProcessGone={() => {
            fail('The note search stopped and is restarting.')
            restart()
          }}
          onMessage={(event) => {
            try {
              const message = searchMessage(event.nativeEvent.data)
              if (!message) return
              if (message.type === 'boot') {
                disarm()
                transport.current = new SearchTransport()
                setBooted({ session })
              } else if (message.type === 'error') {
                if (message.id == null || message.id === sequence.current)
                  fail(String(message.message))
              } else if (message.type === 'results' && message.id === sequence.current) {
                disarm()
                restarted.current = null
                const notes = new Map(latest.current.notes.map((note) => [note.path, note]))
                const results: SearchResult[] = []
                for (const hit of message.results) {
                  const note = notes.get(hit.path)
                  if (note) results.push({ note, line: hit.line, snippet: hit.snippet })
                }
                if (__DEV__ && requested.current && latest.current.query.trim())
                  console.info(
                    `[performance] ${requested.current.mode === 'names' ? 'Names' : 'Everywhere'} search round trip: ${(performance.now() - requested.current.at).toFixed(1)} ms`
                  )
                latest.current.onPending?.(false)
                latest.current.onResults(results)
              }
            } catch {
              restarted.current = null
              fail('The note search sent an invalid response.')
            }
          }}
        />
      )}
    </View>
  )
}
