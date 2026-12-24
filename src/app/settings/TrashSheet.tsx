import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import Reanimated, { Easing, useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import type { Vault } from '../../model/types'
import { Icon } from '../../theme/icons'
import { useTheme } from '../../theme/theme'
import { cachedTrashedItems, listTrashedItems, type TrashedItem } from '../../vault/vault-trash'
import { ErrorSlot } from '../components/ErrorBanner'
import { SearchBox } from '../components/SearchBox'
import { timing } from '../motion'
import { errorText, useAlive } from '../shared'
import { useStyles } from '../styles'
import { BottomSheet, ConfirmDialog, type Dismiss } from '../ui'

const ROWS_IN = { duration: 340, easing: Easing.bezier(0.22, 1, 0.36, 1) }

function sameItems(a: readonly TrashedItem[], b: readonly TrashedItem[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, at) => item.path === b[at].path && item.directory === b[at].directory)
  )
}

export function TrashSheet({
  vault,
  onRestore,
  onEmpty,
  onClose,
}: {
  vault: Vault
  onRestore: (item: TrashedItem) => Promise<void>
  onEmpty: () => Promise<void>
  onClose: () => void
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const [items, setItems] = useState<TrashedItem[] | null>(() => cachedTrashedItems(vault))
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useAlive()
  const dismiss = useRef<Dismiss>(() => {})
  const leaving = useRef(false)

  const reads = useRef(0)
  const reload = useCallback(async (): Promise<boolean> => {
    const read = ++reads.current
    try {
      const next = await listTrashedItems(vault)
      if (!alive.current || read !== reads.current) return false
      if (leaving.current) return true
      setItems((current) => (current && sameItems(current, next) ? current : next))
      return true
    } catch (cause) {
      if (!alive.current || read !== reads.current) return false
      if (leaving.current) return false
      setError(errorText(cause))
      setItems((current) => current ?? [])
      return false
    }
  }, [alive, vault])
  useEffect(() => {
    void reload()
  }, [reload])

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle) return items ?? []
    return (items ?? []).filter((item) =>
      `${item.name} ${item.originalPath}`.toLocaleLowerCase().includes(needle)
    )
  }, [items, query])

  const rowsShown = visible.length > 0
  const reveal = useSharedValue(0)
  useEffect(() => {
    reveal.value = rowsShown ? timing(1, ROWS_IN) : 0
  }, [reveal, rowsShown])
  const rowsMotion = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{ translateY: (1 - reveal.value) * 18 }],
  }))

  const restore = (item: TrashedItem) => {
    if (leaving.current) return
    reads.current++
    setError(null)
    setItems((current) => (current ? current.filter((entry) => entry.path !== item.path) : current))
    void onRestore(item)
      .then(() => reload())
      .catch((cause: unknown) => {
        setError(errorText(cause))
        void reload()
      })
  }

  const empty = () => {
    leaving.current = true
    reads.current++
    dismiss.current()
    setBusy(true)
    void onEmpty()
      .then(() => reload())
      .catch(async () => {
        await reload()
      })
  }

  return (
    <>
      <BottomSheet
        title="Trash"
        onClose={onClose}
        busy={busy}
        dismissRef={dismiss}
        trailing={
          items && items.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Empty the trash"
              disabled={busy}
              onPress={() => setConfirming(true)}
              style={({ pressed }) => [s.sheetAction, pressed && s.pressed, busy && s.disabled]}
            >
              <Text style={s.sheetActionText}>Empty</Text>
            </Pressable>
          ) : undefined
        }
      >
        <ErrorSlot message={error} onDismiss={() => setError(null)} style={s.sheetError} />
        {items && (items.length > 1 || query.length > 0) ? (
          <SearchBox
            label="Search trash"
            placeholder="Search trash"
            value={query}
            onChangeText={setQuery}
          />
        ) : null}
        <ScrollView
          style={s.moveScroll}
          contentContainerStyle={s.settingsBody}
          keyboardShouldPersistTaps="handled"
        >
          {!items && !error ? <Text style={s.moveEmpty}>Looking through the trash…</Text> : null}
          {items && items.length === 0 ? (
            <Text style={s.moveEmpty}>The trash is empty.</Text>
          ) : null}
          {items && items.length > 0 && visible.length === 0 ? (
            <Text style={s.moveEmpty}>Nothing matches that search.</Text>
          ) : null}
          {visible.length > 0 ? (
            <Reanimated.View style={rowsMotion}>
              {visible.map((item) => (
                <Pressable
                  key={item.path}
                  accessibilityRole="button"
                  accessibilityLabel={`Restore ${item.name} to ${item.originalPath}`}
                  onPress={() => restore(item)}
                  style={({ pressed }) => [s.sheetRow, pressed && s.pressed, busy && s.disabled]}
                >
                  <View style={s.moveRowIcon}>
                    <Icon
                      name={item.directory ? 'folder' : 'file'}
                      size={20}
                      color={colors.accent}
                    />
                  </View>
                  <View style={s.sheetRowText}>
                    <Text numberOfLines={1} style={s.sheetRowTitle}>
                      {item.name}
                    </Text>
                    <Text numberOfLines={1} style={s.sheetRowPath}>
                      {item.originalPath}
                    </Text>
                  </View>
                  <View style={s.iconButton}>
                    <Icon name="restore" size={20} color={colors.accent} />
                  </View>
                </Pressable>
              ))}
            </Reanimated.View>
          ) : null}
        </ScrollView>
      </BottomSheet>
      <ConfirmDialog
        visible={confirming}
        title="Empty the trash?"
        message="Everything in the trash is deleted for good."
        confirmLabel="Empty trash"
        cancelLabel="Cancel"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          empty()
        }}
      />
    </>
  )
}
