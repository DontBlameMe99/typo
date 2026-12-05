import { useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native'
import { Circle, Path, Svg } from 'react-native-svg'
import { ReportIssue } from './ReportIssue'
import type { Palette, ThemeColors } from './theme'

// The headline squashes to a line and grows back one letter at a time. Each
// letter of the new line uses MORPH_SPAN of the morph, and the last one starts
// MORPH_LAG after the first, so the two add up to the whole value.
const MORPH_OUT_MS = 150
const MORPH_IN_MS = 320
const MORPH_SPAN = 0.6
const MORPH_LAG = 0.4
const LOADING_MESSAGES = [
  'Getting ready…',
  'Removing a Typo…',
  'Warming up…',
  'Setting the type…',
  'Compiling…',
  'Laying out pages…',
  'Measuring margins…',
  'Checking lines…',
  'Adding some polish…',
  'Almost there…',
]
// The messages run out exactly when the report appears: the last line gets a
// full turn, and the next one never comes.
export const REPORT_DELAY = 30_000
const MESSAGE_DELAY = REPORT_DELAY / LOADING_MESSAGES.length
const SLOW_MESSAGE = 'Still compiling…'

type Char = { slot: number; char: string; from: number; span: number }

// The headline swaps every few seconds while compiling: the old line squashes
// flat, the text swaps, and the new line grows back letter by letter.
export function useLoadingHeadline(loading: boolean, trouble: boolean) {
  const [message, setMessage] = useState(0)
  const [shown, setShown] = useState(LOADING_MESSAGES[0])
  const morph = useRef(new Animated.Value(1)).current
  const growing = useRef(false)
  // Animated.timing has no reduce-motion switch of its own.
  const reducedMotion = useRef(false)
  const headline = trouble ? SLOW_MESSAGE : LOADING_MESSAGES[message]

  useEffect(() => {
    if (!loading) return
    morph.stopAnimation()
    morph.setValue(1)
    growing.current = false
    setShown(LOADING_MESSAGES[0])
    setMessage(0)
  }, [loading, morph])

  useEffect(() => {
    if (!loading || trouble) return
    // The last turn and the report can expire in one task, and the rotation runs
    // first, so clamp instead of wrapping to keep the first line from flashing.
    const rotation = setInterval(
      () => setMessage((index) => Math.min(index + 1, LOADING_MESSAGES.length - 1)),
      MESSAGE_DELAY
    )
    return () => clearInterval(rotation)
  }, [loading, trouble])

  useEffect(() => {
    let alive = true
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (alive) reducedMotion.current = on
    })
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => {
      reducedMotion.current = on
    })
    return () => {
      alive = false
      subscription.remove()
    }
  }, [])

  useEffect(() => {
    if (shown !== headline) {
      if (reducedMotion.current) {
        growing.current = false
        morph.stopAnimation()
        morph.setValue(1)
        setShown(headline)
        return
      }
      growing.current = true
      Animated.timing(morph, {
        toValue: 0,
        duration: MORPH_OUT_MS,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setShown(headline)
      })
      return
    }
    // The grow waits for the new letters, so it never animates the old line.
    if (!growing.current) return
    growing.current = false
    if (reducedMotion.current) {
      morph.setValue(1)
      return
    }
    Animated.timing(morph, {
      toValue: 1,
      duration: MORPH_IN_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start()
  }, [headline, morph, shown])

  const squashing = shown !== headline
  const wave = shown.length > 1 ? MORPH_LAG / (shown.length - 1) : 0
  const chars: Char[] = Array.from(shown, (char, index) => ({
    slot: index,
    char,
    from: squashing ? 0 : index * wave,
    span: squashing ? 1 : MORPH_SPAN,
  }))

  return { chars, morph, reducedMotion }
}

type Props = {
  colors: ThemeColors
  palette: Palette
  loading: boolean
  trouble: boolean
  elapsed: number
  spin: Animated.Value
  fade: Animated.Value
  shade: Animated.Value
  morph: Animated.Value
  chars: Char[]
}

export function LoadingOverlay({
  colors,
  palette,
  loading,
  trouble,
  elapsed,
  spin,
  fade,
  shade,
  morph,
  chars,
}: Props) {
  return (
    <>
      <Animated.View
        pointerEvents="none"
        style={[s.loading, { backgroundColor: palette.crust, opacity: shade }]}
      />
      {loading && (
        <View style={[s.loading, { backgroundColor: palette.crust }]}>
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Compiling the PDF"
            style={s.status}
          >
            <Animated.View
              style={{
                transform: [
                  {
                    rotate: spin.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['0deg', '360deg'],
                    }),
                  },
                ],
              }}
            >
              <Svg width={56} height={56} viewBox="0 0 30 30">
                <Circle cx={15} cy={15} r={11} fill="none" stroke={colors.line} strokeWidth={3} />
                <Path
                  d="M15 4a11 11 0 0 1 11 11"
                  fill="none"
                  stroke={colors.accent}
                  strokeWidth={3}
                  strokeLinecap="round"
                />
              </Svg>
            </Animated.View>
            <View style={s.headlineRow}>
              {chars.map(({ slot, char, from, span }) => {
                const range = [from, from + span]
                return (
                  <Animated.Text
                    key={slot}
                    style={[
                      s.headline,
                      { color: colors.ink },
                      {
                        opacity: morph.interpolate({
                          inputRange: range,
                          outputRange: [0, 1],
                          extrapolate: 'clamp',
                        }),
                        transform: [
                          {
                            scaleY: morph.interpolate({
                              inputRange: range,
                              outputRange: [0.08, 1],
                              extrapolate: 'clamp',
                            }),
                          },
                          {
                            scaleX: morph.interpolate({
                              inputRange: range,
                              outputRange: [1.35, 1],
                              extrapolate: 'clamp',
                            }),
                          },
                        ],
                      },
                    ]}
                  >
                    {char}
                  </Animated.Text>
                )
              })}
            </View>
            {elapsed > 0 && (
              <Text style={[s.seconds, { color: colors.muted }]}>
                {`${elapsed} ${elapsed === 1 ? 'second' : 'seconds'} so far`}
              </Text>
            )}
          </View>
          {trouble && (
            <Animated.View style={[s.reportShell, { opacity: fade }]}>
              <View style={[s.report, { backgroundColor: palette.mantle }]}>
                <View style={[s.reportLine, { backgroundColor: colors.line }]} />
                <ReportIssue />
              </View>
            </Animated.View>
          )}
        </View>
      )}
    </>
  )
}

const s = StyleSheet.create({
  loading: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  status: {
    alignItems: 'center',
    paddingHorizontal: 36,
  },
  headlineRow: {
    marginTop: 22,
    flexDirection: 'row',
    // Large system text wraps the line instead of running past the screen.
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  headline: {
    fontFamily: 'DMSans_600SemiBold',
    fontSize: 24,
    letterSpacing: -0.5,
  },
  seconds: {
    marginTop: 4,
    fontFamily: 'DMSans_400Regular',
    fontSize: 14,
  },
  reportShell: {
    position: 'absolute',
    left: 20,
    right: 20,
    // Clears the content fade above the dock, which is painted over this area.
    bottom: 48,
  },
  report: {
    borderRadius: 24,
    overflow: 'hidden',
  },
  reportLine: {
    height: 1,
    marginHorizontal: 16,
  },
})
