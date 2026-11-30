import { useCallback, useEffect, useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import Reanimated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { Icon } from '../icons'
import { useTheme } from '../theme'
import { timing } from './motion'
import type { LibraryNotice as NoticeData } from './shared'
import { useStyles } from './styles'

function useNoticeMotion(onDone: () => void, duration = 3200) {
  const opacity = useSharedValue(0)
  const done = useRef(onDone)
  done.current = onDone
  const alive = useRef(true)
  const notify = useCallback(() => {
    if (alive.current) done.current()
  }, [])
  useEffect(() => {
    alive.current = true
    opacity.value = timing(1, { duration: 180 })
    const timer = setTimeout(() => {
      opacity.value = timing(0, { duration: 180 }, (finished) => {
        'worklet'
        if (finished) runOnJS(notify)()
      })
    }, duration)
    return () => {
      alive.current = false
      clearTimeout(timer)
      opacity.value = 0
    }
  }, [duration, notify, opacity])
  return useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: (1 - opacity.value) * 10 }],
  }))
}

export function LibraryNotice({ notice, onDone }: { notice: NoticeData; onDone: () => void }) {
  const s = useStyles()
  const { colors } = useTheme()
  const motion = useNoticeMotion(onDone)
  return (
    <Reanimated.View
      accessibilityLiveRegion="polite"
      pointerEvents="none"
      style={[s.notice, motion]}
    >
      <View style={s.noticeIcon}>
        <Icon name={notice.icon} size={18} color={colors.accent} />
      </View>
      <View style={s.flex}>
        <Text style={s.noticeTitle}>{notice.title}</Text>
        {notice.body ? (
          <Text numberOfLines={1} style={s.noticeBody}>
            {notice.body}
          </Text>
        ) : null}
      </View>
    </Reanimated.View>
  )
}

export function TrashNotice({
  title,
  onUndo,
  onDone,
}: {
  title: string
  onUndo?: () => void
  onDone: () => void
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const motion = useNoticeMotion(onDone, onUndo ? 5000 : 3200)
  return (
    <Reanimated.View accessibilityLiveRegion="polite" style={[s.notice, s.noticeShell, motion]}>
      <View style={[s.noticeIcon, { backgroundColor: colors.accent }]}>
        <Icon name="trash" size={20} color={colors.onAccent} />
      </View>
      <View style={s.flex}>
        <Text style={s.noticeTitle}>Moved to trash</Text>
        <Text numberOfLines={1} style={s.noticeBody}>
          {title}
        </Text>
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
