import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { ErrorBanner } from '../ErrorBanner'
import { Icon } from '../icons'
import { useTheme } from '../theme'
import type { Vault } from '../types'
import { listTrashedItems, type TrashedItem } from '../vault'
import { errorText } from './shared'
import { useStyles } from './styles'
import { BottomSheet } from './ui'

export function TrashSheet({
  vault,
  onRestore,
  onClose,
}: {
  vault: Vault
  onRestore: (item: TrashedItem) => Promise<void>
  onClose: () => void
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const [items, setItems] = useState<TrashedItem[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const reload = useCallback(async () => {
    try {
      const next = await listTrashedItems(vault)
      if (alive.current) setItems(next)
    } catch (cause) {
      if (alive.current) setError(errorText(cause))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [vault])
  useEffect(() => {
    void reload()
  }, [reload])

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle) return items
    return items.filter((item) =>
      `${item.name} ${item.originalPath}`.toLocaleLowerCase().includes(needle)
    )
  }, [items, query])

  const restore = async (item: TrashedItem) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await onRestore(item)
      await reload()
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet title="Trash" onClose={onClose} busy={busy}>
      {error ? (
        <View style={s.sheetError}>
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        </View>
      ) : null}
      {items.length > 1 || query.length > 0 ? (
        <View style={s.trashSearch}>
          <Icon name="search" size={18} color={colors.muted} />
          <TextInput
            accessibilityLabel="Search trash"
            placeholder="Search trash"
            placeholderTextColor={colors.muted}
            value={query}
            onChangeText={setQuery}
            style={s.trashSearchInput}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      ) : null}
      <ScrollView
        style={s.moveScroll}
        contentContainerStyle={s.settingsBody}
        keyboardShouldPersistTaps="handled"
      >
        {loading ? <Text style={s.moveEmpty}>Looking through the trash…</Text> : null}
        {!loading && items.length === 0 ? (
          <Text style={s.moveEmpty}>The trash is empty.</Text>
        ) : null}
        {!loading && items.length > 0 && visible.length === 0 ? (
          <Text style={s.moveEmpty}>Nothing matches that search.</Text>
        ) : null}
        {visible.map((item) => (
          <Pressable
            key={item.path}
            accessibilityRole="button"
            accessibilityLabel={`Restore ${item.name} to ${item.originalPath}`}
            disabled={busy}
            onPress={() => void restore(item)}
            style={({ pressed }) => [s.sheetRow, pressed && s.pressed, busy && s.disabled]}
          >
            <View style={s.moveRowIcon}>
              <Icon name={item.directory ? 'folder' : 'file'} size={20} color={colors.accent} />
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
      </ScrollView>
    </BottomSheet>
  )
}
