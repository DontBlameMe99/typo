import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Reanimated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { contrastRatio, hexToHsl, hslToHex, parseHex } from '../color'
import { Icon } from '../icons'
import { onColor, useTheme } from '../theme'
import { SLIDER_KNOB_SIZE } from './shared'
import { useStyles } from './styles'
import { BottomSheet } from './ui'

// The knob stays inside the track instead of overhanging it, where the sheet's
// scroll view clips it flat at the ends.
function knobPosition(x: number, width: number) {
  'worklet'
  return Math.min(
    1,
    Math.max(0, (x - SLIDER_KNOB_SIZE / 2) / Math.max(width - SLIDER_KNOB_SIZE, 1))
  )
}

function ColorSlider({
  value,
  onChange,
  renderTrack,
  label,
  valueLabel,
  knobColor,
}: {
  value: number
  onChange: (value: number) => void
  renderTrack: () => React.ReactNode
  label: string
  valueLabel: string
  knobColor: string
}) {
  const s = useStyles()
  const width = useRef(0)
  const widthValue = useSharedValue(0)
  const position = useSharedValue(value)
  const dragging = useSharedValue(false)
  const last = useRef(0)
  const change = useRef(onChange)
  change.current = onChange
  const commitFraction = useCallback((fraction: number) => {
    change.current(Math.min(1, Math.max(0, fraction)))
  }, [])
  const commit = useCallback(
    (x: number) => {
      if (width.current <= 0) return
      commitFraction(knobPosition(x, width.current))
    },
    [commitFraction]
  )
  // The knob follows the finger on the UI thread. Rebuilding the gradient and
  // the hex field on every move re-renders the sheet, so those wait for the
  // throttle and the release.
  const commitThrottled = useCallback(
    (x: number) => {
      const now = Date.now()
      if (now - last.current < 40) return
      last.current = now
      commit(x)
    },
    [commit]
  )
  useEffect(() => {
    if (!dragging.value) position.value = value
  }, [dragging, position, value])
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .hitSlop({ top: 14, bottom: 14, left: 8, right: 8 })
        .onBegin((event) => {
          'worklet'
          dragging.value = true
          position.value = knobPosition(event.x, widthValue.value)
          runOnJS(commit)(event.x)
        })
        .onUpdate((event) => {
          'worklet'
          position.value = knobPosition(event.x, widthValue.value)
          runOnJS(commitThrottled)(event.x)
        })
        .onEnd((event) => {
          'worklet'
          runOnJS(commit)(event.x)
        })
        .onFinalize((_event, success) => {
          'worklet'
          dragging.value = false
          // A cancelled drag leaves the knob where the finger stopped. Commit
          // that position so the hex field matches what is on screen.
          if (!success) runOnJS(commitFraction)(position.value)
        }),
    [commit, commitFraction, commitThrottled, dragging, position, widthValue]
  )
  const knob = useAnimatedStyle(() => ({
    left: position.value * Math.max(widthValue.value - SLIDER_KNOB_SIZE, 0),
  }))
  return (
    <View style={s.sliderSection}>
      <View style={s.sliderLabelRow}>
        <Text style={s.sliderLabel}>{label}</Text>
        <Text style={s.sliderValue}>{valueLabel}</Text>
      </View>
      <GestureDetector gesture={pan}>
        <View
          style={s.sliderTrack}
          onLayout={(event) => {
            width.current = event.nativeEvent.layout.width
            widthValue.value = event.nativeEvent.layout.width
          }}
        >
          <View style={s.sliderRamp}>{renderTrack()}</View>
          <Reanimated.View
            pointerEvents="none"
            style={[s.sliderKnob, knob, { backgroundColor: knobColor }]}
          />
        </View>
      </GestureDetector>
    </View>
  )
}
export function CustomColorSheet({
  initial,
  onClose,
  onPick,
}: {
  initial: string
  onClose: () => void
  onPick: (hex: string) => void
}) {
  const s = useStyles()
  const { colors, palette } = useTheme()
  const start = parseHex(initial) ?? '#CBA6F7'
  const startHsl = hexToHsl(start)
  const [hue, setHue] = useState(startHsl.h)
  const [lightness, setLightness] = useState(startHsl.l)
  const [saturation, setSaturation] = useState(startHsl.s)
  const [hex, setHex] = useState(start)
  const [text, setText] = useState(start.slice(1))
  const applyHex = (value: string) => {
    const parsed = parseHex(`#${value}`)
    if (!parsed) return
    const hsl = hexToHsl(parsed)
    setHue(hsl.h)
    setLightness(hsl.l)
    setSaturation(hsl.s)
    setHex(parsed)
  }
  const applyHsl = (nextHue: number, nextLightness: number) => {
    const parsed = hslToHex({ h: nextHue, s: saturation, l: nextLightness })
    setHex(parsed)
    setText(parsed.slice(1))
  }
  const contrast = contrastRatio(hex, colors.paper)
  const readable = contrast >= 4.5
  return (
    <BottomSheet title="Custom color" onClose={onClose} cardHeight={620}>
      <ScrollView
        style={s.flex}
        contentContainerStyle={s.colorSheetBody}
        keyboardShouldPersistTaps="handled"
      >
        <View style={s.colorSection}>
          <Text style={s.colorLabel}>HEX</Text>
          <View style={[s.hexField, { borderColor: hex }]}>
            <View style={[s.hexSwatch, { backgroundColor: hex }]} />
            <Text style={s.hexHash}>#</Text>
            <TextInput
              accessibilityLabel="Custom hex color"
              value={text}
              onChangeText={(value) => {
                const next = value
                  .replace(/[^0-9a-fA-F]/gu, '')
                  .slice(0, 6)
                  .toUpperCase()
                setText(next)
                if (next.length === 6) applyHex(next)
              }}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={6}
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
              cursorColor={hex}
              style={s.hexInput}
            />
          </View>
        </View>
        <ColorSlider
          label="HUE"
          value={hue / 360}
          valueLabel={`${Math.round(hue)}°`}
          knobColor={hex}
          onChange={(value) => {
            const nextHue = value * 360
            setHue(nextHue)
            applyHsl(nextHue, lightness)
          }}
          renderTrack={() => (
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id="hue-track" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0" stopColor="#ff0000" />
                  <Stop offset="0.17" stopColor="#ffff00" />
                  <Stop offset="0.33" stopColor="#00ff00" />
                  <Stop offset="0.5" stopColor="#00ffff" />
                  <Stop offset="0.67" stopColor="#0000ff" />
                  <Stop offset="0.83" stopColor="#ff00ff" />
                  <Stop offset="1" stopColor="#ff0000" />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" rx={7} fill="url(#hue-track)" />
            </Svg>
          )}
        />
        <ColorSlider
          label="LIGHTNESS"
          value={lightness}
          valueLabel={`${Math.round(lightness * 100)}%`}
          knobColor={hex}
          onChange={(value) => {
            setLightness(value)
            applyHsl(hue, value)
          }}
          renderTrack={() => (
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id="lightness-track" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0" stopColor="#000000" />
                  <Stop offset={lightness} stopColor={hex} />
                  <Stop offset="1" stopColor="#ffffff" />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" rx={7} fill="url(#lightness-track)" />
            </Svg>
          )}
        />
        <View style={s.contrastRow}>
          <Icon
            name={readable ? 'checkCircle' : 'alert'}
            size={18}
            color={readable ? palette.green : colors.coral}
          />
          <Text style={s.contrastText}>
            {readable
              ? `Readable with a contrast of ${contrast.toFixed(1)}:1`
              : `Low contrast (${contrast.toFixed(1)}:1)`}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Use this color"
          onPress={() => onPick(hex)}
          style={({ pressed }) => [
            s.useColorButton,
            { backgroundColor: hex },
            pressed && s.pressed,
          ]}
        >
          <Text style={[s.useColorText, { color: onColor(hex) }]}>Use this color</Text>
        </Pressable>
      </ScrollView>
    </BottomSheet>
  )
}
