import * as FileSystem from 'expo-file-system/legacy'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Animated,
  Easing,
  Linking,
  type StyleProp,
  View,
  type ViewStyle,
} from 'react-native'
import { WebView } from 'react-native-webview'
import { hexToHsl, hslToHex, rgba } from './color'
import { LoadingOverlay, REPORT_DELAY, useLoadingHeadline } from './pdf-loading-overlay'
import { useTheme } from './theme'
import { inlineJson } from './web-page'
import { afterPaint, runtimeSourceProps, webRuntime } from './web-runtime'
import { useWebViewForegroundReload } from './webview-resume'

const SPINNER_DELAY = 120
const SPIN_MS = 900
const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:'])

function selectionColor(accent: string, dark: boolean): string {
  const hsl = hexToHsl(accent)
  const color = hslToHex({ h: hsl.h, s: hsl.s, l: Math.min(0.6, Math.max(0.4, hsl.l)) })
  return rgba(color, dark ? 0.5 : 0.34)
}

function openLink(url: string) {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]
  if (!scheme || !LINK_PROTOCOLS.has(`${scheme.toLowerCase()}:`)) return
  void Linking.openURL(url).catch(() => Alert.alert('Cannot open link', url))
}

type Props = {
  source: { uri: string } | null
  // The document the place belongs to. A recompile rotates the pdf uri, so
  // the uri cannot key the saved place.
  placeKey: string
  style?: StyleProp<ViewStyle>
  // The loading overlay may animate and show. A viewer that is still behind the
  // source must not, since every frame it asks for redraws the whole screen.
  active: boolean
  onError: (cause: Error) => void
}

function PdfViewer(props: Props) {
  const { colors, isDark, palette } = useTheme()
  const web = useRef<WebView<object>>(null)
  const latest = useRef(props)
  latest.current = props
  const [uri, setUri] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [displayed, setDisplayed] = useState<string | null>(null)
  const [session, setSession] = useState(0)
  const [waiting, setWaiting] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [trouble, setTrouble] = useState(false)
  const spin = useRef(new Animated.Value(0)).current
  const fade = useRef(new Animated.Value(0)).current
  // The reader's place last reported by the page, kept so a recreated viewer
  // (a tile session reloads it) resumes on the same page.
  const place = useRef<{ key: string; scrollTop: number; scrollLeft: number; zoom: number } | null>(
    null
  )
  const placeFor = (key: string) => {
    const saved = place.current
    return saved && saved.key === key
      ? { scrollTop: saved.scrollTop, scrollLeft: saved.scrollLeft, zoom: saved.zoom }
      : null
  }
  const shade = useRef(new Animated.Value(1)).current
  const requested = useRef<string | null>(null)
  const reloads = useRef(0)
  // The viewer sits behind the source pane while typing, so the theme JSON
  // and its color math are memoized: a keystroke must not re-render it.
  const theme = useMemo(
    () =>
      inlineJson({
        background: palette.crust,
        foreground: colors.ink,
        accent: colors.accent,
        surface: `${palette.surface0}E6`,
        selection: selectionColor(colors.accent, isDark),
      }),
    [palette, colors, isDark]
  )
  const source = props.source?.uri ?? null
  const showing = !!source && displayed === source
  const loading = props.active && !showing && waiting
  const { chars, morph, reducedMotion } = useLoadingHeadline(loading, trouble)

  useEffect(() => {
    let canceled = false
    const cancel = afterPaint(() => {
      void webRuntime('pdf')
        .then((path) => {
          if (!canceled) setUri(path)
        })
        .catch((cause: unknown) => {
          if (!canceled)
            latest.current.onError(
              cause instanceof Error ? cause : new Error('Cannot load the offline PDF viewer.')
            )
        })
    })
    return () => {
      cancel()
      canceled = true
    }
  }, [])
  useWebViewForegroundReload(() => {
    requested.current = null
    setReady(false)
    setDisplayed(null)
    setSession((value) => value + 1)
  }, !!uri)

  useEffect(() => {
    if (ready) return
    const timer = setTimeout(
      () => latest.current.onError(new Error('The offline PDF viewer took too long to start.')),
      30_000
    )
    return () => clearTimeout(timer)
  }, [ready])

  useEffect(() => {
    if (showing) {
      setWaiting(false)
      return
    }
    const timer = setTimeout(() => setWaiting(true), SPINNER_DELAY)
    return () => clearTimeout(timer)
  }, [showing])

  useEffect(() => {
    // The wait is measured while the pane is watched, so a pane that comes back
    // must not paint the report or the counter of a wait the user already left.
    setElapsed(0)
    setTrouble(false)
    if (!loading) return
    const tick = setInterval(() => setElapsed((seconds) => seconds + 1), 1000)
    const report = setTimeout(() => setTrouble(true), REPORT_DELAY)
    return () => {
      clearInterval(tick)
      clearTimeout(report)
    }
  }, [loading])

  useEffect(() => {
    if (!loading) return
    spin.setValue(0)
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: SPIN_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    )
    loop.start()
    return () => loop.stop()
  }, [loading, spin])

  useEffect(() => {
    if (!trouble) {
      fade.setValue(0)
      return
    }
    Animated.timing(fade, { toValue: 1, duration: 200, useNativeDriver: true }).start()
  }, [trouble, fade])

  // The finished page dissolves out of the crust under the spinner, so a short
  // compile lands as softly as a long one. The shade covers instantly, and only
  // a page that has rendered fades in. Off screen it jumps, so the fade neither
  // runs unseen nor lands half done on the frame the pane arrives.
  useEffect(() => {
    Animated.timing(shade, {
      toValue: showing ? 0 : 1,
      duration: showing && props.active && !reducedMotion.current ? 180 : 0,
      useNativeDriver: true,
    }).start()
  }, [shade, showing, props.active, reducedMotion])

  useEffect(() => {
    if (!ready || !source || showing) return
    const timer = setTimeout(
      () =>
        latest.current.onError(
          new Error('The PDF viewer did not display any pages. Try reopening the PDF.')
        ),
      60_000
    )
    return () => clearTimeout(timer)
  }, [ready, source, showing])

  useEffect(() => {
    if (ready) web.current?.injectJavaScript(`window.typoPdf?.theme(${theme});true;`)
  }, [ready, theme])

  useEffect(() => {
    if (!ready || !source || requested.current === source) return
    requested.current = source
    setDisplayed(null)
    // A recompile rotates the uri (its cache key includes the source hash),
    // so the place is keyed by document, not uri. Another note never
    // inherits this place.
    const saved = place.current
    const restore =
      saved && saved.key === props.placeKey
        ? { scrollTop: saved.scrollTop, scrollLeft: saved.scrollLeft, zoom: saved.zoom }
        : null
    web.current?.injectJavaScript(
      `window.typoPdf?.load(${inlineJson(source)},${inlineJson(restore)});true;`
    )
  }, [ready, source, props.placeKey])

  // A WebView is recycled now and then, and the load after that works. One
  // remount covers a failed viewer before it becomes a message, the same way
  // the compiler runtime recovers from a load failure.
  function recover(cause: Error) {
    if (reloads.current++ < 1) {
      setReady(false)
      setDisplayed(null)
      setSession((value) => value + 1)
      return
    }
    latest.current.onError(cause)
  }

  return (
    <View style={[{ flex: 1 }, props.style, { backgroundColor: palette.crust }]}>
      {uri && (
        <WebView<object>
          key={session}
          ref={web}
          {...runtimeSourceProps(uri)}
          style={{ flex: 1, backgroundColor: palette.crust, opacity: source && !showing ? 0 : 1 }}
          allowingReadAccessToURL={FileSystem.cacheDirectory ?? undefined}
          setBuiltInZoomControls={false}
          setDisplayZoomControls={false}
          onLoadStart={() => {
            setReady(false)
          }}
          onError={() => recover(new Error('The offline PDF viewer could not load.'))}
          onRenderProcessGone={() =>
            recover(new Error('The PDF viewer stopped. Try reopening the PDF.'))
          }
          onContentProcessDidTerminate={() =>
            recover(new Error('The PDF viewer stopped. Try reopening the PDF.'))
          }
          onMessage={(event) => {
            try {
              const message = JSON.parse(event.nativeEvent.data)
              if (message.type === 'boot') {
                const target = latest.current.source?.uri ?? null
                requested.current = target
                reloads.current = 0
                setDisplayed(null)
                if (target)
                  web.current?.injectJavaScript(
                    `window.typoPdf.theme(${theme});window.typoPdf.load(${inlineJson(target)},${inlineJson(placeFor(latest.current.placeKey))});true;`
                  )
                setReady(true)
              } else if (
                message.type === 'rendered' &&
                message.uri === (latest.current.source?.uri ?? requested.current)
              )
                setDisplayed(message.uri)
              else if (
                message.type === 'place' &&
                message.uri === (latest.current.source?.uri ?? requested.current) &&
                typeof message.uri === 'string' &&
                typeof message.scrollTop === 'number' &&
                Number.isFinite(message.scrollTop) &&
                message.scrollTop >= 0 &&
                typeof message.scrollLeft === 'number' &&
                Number.isFinite(message.scrollLeft) &&
                message.scrollLeft >= 0 &&
                typeof message.zoom === 'number' &&
                Number.isFinite(message.zoom) &&
                message.zoom > 0
              )
                place.current = {
                  key: latest.current.placeKey,
                  scrollTop: message.scrollTop,
                  scrollLeft: message.scrollLeft,
                  zoom: message.zoom,
                }
              else if (message.type === 'link' && typeof message.url === 'string')
                openLink(message.url)
              else if (message.type === 'error' && typeof message.message === 'string')
                latest.current.onError(new Error(message.message))
            } catch {
              latest.current.onError(new Error('The PDF viewer sent an invalid response.'))
            }
          }}
        />
      )}
      <LoadingOverlay
        colors={colors}
        palette={palette}
        loading={loading}
        trouble={trouble}
        elapsed={elapsed}
        spin={spin}
        fade={fade}
        shade={shade}
        morph={morph}
        chars={chars}
      />
    </View>
  )
}

export default memo(PdfViewer)
