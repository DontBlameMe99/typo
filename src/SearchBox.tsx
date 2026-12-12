import type { ReactNode, Ref } from 'react'
import { useCallback, useMemo, useRef } from 'react'
import {
  Pressable,
  type StyleProp,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  type TextInputProps,
  View,
  type ViewStyle,
} from 'react-native'
import { MARK_SIZE } from './app/shared'
import { FLOATING_SHADOW } from './app/styles'
import { Icon } from './icons'
import { useQuickFonts } from './quick-sheet'
import { useTheme } from './theme'

export function SearchBox({
  label,
  action,
  active = false,
  style,
  inputRef,
  ...inputProps
}: Omit<TextInputProps, 'style'> & {
  label: string
  action?: ReactNode
  active?: boolean
  style?: StyleProp<ViewStyle>
  inputRef?: Ref<TextInputInstance>
}) {
  const { colors } = useTheme()
  const s = useSearchBoxStyles(colors)
  const input = useRef<TextInputInstance>(null)
  const setInput = useCallback(
    (instance: TextInputInstance | null) => {
      input.current = instance
      if (typeof inputRef === 'function') inputRef(instance)
      else if (inputRef) inputRef.current = instance
    },
    [inputRef]
  )
  // The input is only as tall as its text, so taps on the rest of the pill
  // have to land somewhere. The clear layer sits under the input, which keeps
  // its own taps and cursor handling.
  return (
    <View style={[s.box, active && s.boxActive, style]}>
      <Pressable
        accessible={false}
        onPress={() => input.current?.focus()}
        style={StyleSheet.absoluteFill}
      />
      <View pointerEvents="none">
        <Icon name="search" size={22} color={colors.accent} />
      </View>
      <TextInput
        ref={setInput}
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        {...inputProps}
        style={s.input}
      />
      {action}
    </View>
  )
}

function useSearchBoxStyles(colors: ReturnType<typeof useTheme>['colors']) {
  const fonts = useQuickFonts()
  return useMemo(
    () =>
      StyleSheet.create({
        box: {
          height: MARK_SIZE,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingLeft: 18,
          paddingRight: 14,
          borderRadius: MARK_SIZE / 2,
          backgroundColor: colors.surface,
          borderWidth: 1.5,
          borderColor: colors.accent,
          ...FLOATING_SHADOW,
        },
        boxActive: { borderWidth: 2 },
        input: {
          flex: 1,
          minWidth: 0,
          color: colors.ink,
          fontFamily: fonts.regular,
          fontSize: 17,
          paddingVertical: 0,
          paddingHorizontal: 0,
        },
      }),
    [colors, fonts]
  )
}
