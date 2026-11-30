import { useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { NoteSort } from '../core'
import { Icon } from '../icons'
import { useTheme } from '../theme'
import { SwapIcon } from './motion'
import { noteSorts } from './shared'
import { useStyles } from './styles'
import { BottomSheet, type Dismiss } from './ui'

export function SortSheet({
  sort,
  onChange,
  onClose,
}: {
  sort: NoteSort
  onChange: (sort: NoteSort) => void
  onClose: () => void
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const dismiss = useRef<Dismiss>(() => {})
  return (
    <BottomSheet title="Sort notes" onClose={onClose} dismissRef={dismiss} cardHeight={300}>
      <View accessibilityRole="radiogroup" style={s.sortCards}>
        {noteSorts.map((option) => {
          const active = sort === option.ascValue || sort === option.descValue
          const ascending = active
            ? sort === option.ascValue
            : option.defaultValue === option.ascValue
          const direction = ascending ? option.ascending : option.descending
          return (
            <Pressable
              key={option.key}
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
              accessibilityLabel={`${option.label}, ${direction}`}
              onPress={() => {
                if (!active) onChange(option.defaultValue)
                else onChange(ascending ? option.descValue : option.ascValue)
              }}
              style={({ pressed }) => [
                s.sortCard,
                active && s.sortCardActive,
                pressed && s.pressed,
              ]}
            >
              <View style={s.sortCardTitleRow}>
                <Text style={[s.sortCardTitle, active && s.sortCardTitleActive]}>
                  {option.label}
                </Text>
                {active ? (
                  <SwapIcon
                    from="arrowDown"
                    to="arrowUp"
                    active={sort !== option.defaultValue}
                    size={20}
                    color={colors.onAccent}
                  />
                ) : null}
              </View>
              <Text style={[s.sortCardDirection, active && s.sortCardDirectionActive]}>
                {direction}
              </Text>
            </Pressable>
          )
        })}
      </View>
      <View style={s.sortHint}>
        <Icon name="arrowUpDown" size={18} color={colors.muted} />
        <Text style={s.sortHintText}>Tap the selected one again to reverse the order.</Text>
      </View>
    </BottomSheet>
  )
}
