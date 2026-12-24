import { useCallback, useEffect, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import Reanimated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { Icon, type IconName } from '../theme/icons'
import { useTheme } from '../theme/theme'
import { timing } from './motion'
import { useAlive } from './shared'
import { useStyles } from './styles'

function useNoticeMotion(onDone: () => void, duration = 3200) {
  const opacity = useSharedValue(0)
  const done = useRef(onDone)
  done.current = onDone
  const alive = useAlive()
  const notify = useCallback(() => {
    if (alive.current) done.current()
  }, [alive])
  useEffect(() => {
    opacity.value = timing(1, { duration: 180 })
    const timer = setTimeout(() => {
      opacity.value = timing(0, { duration: 180 }, (finished) => {
        'worklet'
        if (finished) runOnJS(notify)()
      })
    }, duration)
    return () => {
      clearTimeout(timer)
      opacity.value = 0
    }
  }, [duration, notify, opacity])
  return useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: (1 - opacity.value) * 10 }],
  }))
}
export function Notice({
  icon,
  title,
  body,
  onUndo,
  onDone,
  trash = false,
}: {
  icon: IconName
  title: string
  body?: string
  onUndo?: () => void
  onDone: () => void
  trash?: boolean
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const motion = useNoticeMotion(onDone, onUndo ? 5000 : 3200)
  return (
    <Reanimated.View
      accessibilityLiveRegion="polite"
      pointerEvents={trash ? undefined : 'none'}
      style={trash ? [s.notice, s.noticeShell, motion] : [s.notice, motion]}
    >
      <View style={trash ? [s.noticeIcon, { backgroundColor: colors.accent }] : s.noticeIcon}>
        <Icon name={icon} size={trash ? 20 : 18} color={trash ? colors.onAccent : colors.accent} />
      </View>
      <View style={s.flex}>
        <Text style={s.noticeTitle}>{title}</Text>
        {body ? (
          <Text numberOfLines={1} style={s.noticeBody}>
            {body}
          </Text>
        ) : null}
      </View>
      {onUndo ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Undo move to trash"
          onPress={onUndo}
          style={({ pressed }) => [s.trashUndo, pressed && s.pressed]}
        >
          <Text style={s.trashUndoText}>Undo</Text>
        </Pressable>
      ) : null}
    </Reanimated.View>
  )
}
