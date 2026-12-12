import { type ComponentRef, forwardRef, useMemo } from 'react'
import { type StyleProp, StyleSheet, Text, TextInput, type TextStyle, View } from 'react-native'
import { highlightTypst } from './syntax-highlight'
import { syntaxColors, useTheme } from './theme'

type Props = {
  value: string
  onChangeText: (value: string) => void
  placeholder?: string
  editable: boolean
  autoFocus?: boolean
  onFocus?: () => void
  accessibilityLabel: string
  style: StyleProp<TextStyle>
}

// The native input keeps the caret, selection, and keyboard. The overlay draws
// the same text with colors. The input grows with its content so the sheet
// scrolls as one piece and the two layers cannot drift apart.
export const SyntaxTextInput = forwardRef<ComponentRef<typeof TextInput>, Props>(
  function SyntaxTextInput(props, ref) {
    const { colors, palette } = useTheme()
    const tokens = useMemo(() => highlightTypst(props.value), [props.value])
    const syntax = useMemo(() => syntaxColors(palette), [palette])
    const textStyle = useMemo(() => {
      const style = { ...(StyleSheet.flatten(props.style) ?? {}) }
      delete style.flex
      delete style.flexGrow
      return style
    }, [props.style])
    const spans = useMemo(() => {
      let offset = 0
      return tokens.map((token) => {
        const key = offset
        offset += token.text.length
        return token.style ? (
          <Text key={key} style={{ color: syntax[token.style as keyof typeof syntax] }}>
            {token.text}
          </Text>
        ) : (
          token.text
        )
      })
    }, [tokens, syntax])
    return (
      <View style={styles.frame}>
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.overlay}
        >
          <Text style={[textStyle, styles.text]}>{spans}</Text>
        </View>
        <TextInput
          ref={ref}
          accessibilityLabel={props.accessibilityLabel}
          placeholder={props.placeholder}
          placeholderTextColor={colors.muted}
          value={props.value}
          onChangeText={props.onChangeText}
          editable={props.editable}
          autoFocus={props.autoFocus}
          onFocus={props.onFocus}
          multiline
          autoCorrect={false}
          autoCapitalize="none"
          textAlignVertical="top"
          cursorColor={colors.accent}
          selectionColor={colors.accent}
          style={[textStyle, styles.input, styles.text, styles.hidden]}
        />
      </View>
    )
  }
)

const styles = StyleSheet.create({
  frame: { flexGrow: 1, overflow: 'hidden' },
  overlay: { position: 'absolute', top: 0, left: 0, right: 0 },
  input: { flexGrow: 1 },
  text: { includeFontPadding: false },
  // Android treats a zero-alpha text color as unset and paints the default
  // color, so the native text behind the overlay uses the smallest alpha.
  hidden: { color: 'rgba(0,0,0,0.004)' },
})
