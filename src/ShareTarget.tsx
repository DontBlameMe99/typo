import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { isRootTemplate } from './core'
import { ErrorBanner } from './ErrorBanner'
import { Icon } from './icons'
import { invalidateVaultIndex, loadVaultIndexSync } from './library-cache'
import { finishQuickNote } from './quick-note-native'
import {
  QuickSheetRoot,
  QuickToolbar,
  quickErrorText,
  useQuickFormStyles,
  useQuickSheet,
  useQuickStyles,
} from './quick-sheet'
import { useTheme } from './theme'
import type { Note, Vault } from './types'
import { escapeTypstText } from './typst-escape'
import {
  appendTextToNoteAtPath,
  createNote,
  readSavedVaultSync,
  readTemplate,
  scanVault,
} from './vault'

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; vault: Vault; notes: Note[] }
  | { kind: 'missing'; message: string }
  | { kind: 'error'; message: string }

type TemplateResult = { source: string } | { error: unknown }

export default function ShareTarget({ text }: { text?: string }) {
  return (
    <QuickSheetRoot>
      <ShareSheet text={typeof text === 'string' ? text : ''} />
    </QuickSheetRoot>
  )
}

function ShareSheet({ text }: { text: string }) {
  const shared = text.trim()
  const { colors, ready } = useTheme()
  const s = useQuickStyles()
  const f = useQuickFormStyles(220)
  const local = useShareStyles()
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [mode, setMode] = useState<'notes' | 'new'>('notes')
  const [query, setQuery] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState(shared)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const template = useRef<Promise<TemplateResult> | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    if (!shared) {
      setState({ kind: 'missing', message: 'There is no text to add.' })
      return
    }
    void (async () => {
      try {
        const vault = readSavedVaultSync()
        if (!alive.current) return
        if (!vault) {
          setState({ kind: 'missing', message: 'Choose a notes folder in Typo first.' })
          return
        }
        const cached = loadVaultIndexSync(vault)?.notes
        const notes = cached ?? (await scanVault(vault))
        if (!alive.current) return
        setState({ kind: 'ready', vault, notes })
      } catch (cause) {
        if (alive.current)
          setState({ kind: 'error', message: quickErrorText(cause, 'Could not load your notes.') })
      }
    })()
    return () => {
      alive.current = false
    }
  }, [shared])

  const close = useCallback(() => {
    Keyboard.dismiss()
    finishQuickNote()
  }, [])
  useQuickSheet(close, saving)
  useEffect(() => {
    if (mode !== 'new' || saving) return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setMode('notes')
      return true
    })
    return () => subscription.remove()
  }, [mode, saving])

  const loadTemplate = useCallback((vault: Vault): Promise<TemplateResult> => {
    const pending: Promise<TemplateResult> = readTemplate(vault).then(
      (source) => ({ source }),
      (cause) => {
        if (template.current === pending) template.current = null
        return { error: cause }
      }
    )
    template.current = pending
    return pending
  }, [])

  useEffect(() => {
    if (mode !== 'new' || state.kind !== 'ready' || template.current) return
    // Start the template read when the create form opens, not on every share.
    void loadTemplate(state.vault)
  }, [mode, state, loadTemplate])

  const choices = useMemo(() => {
    if (state.kind !== 'ready') return []
    const needle = query.trim().toLocaleLowerCase()
    return [...state.notes]
      .filter((note) => !isRootTemplate(note.path))
      .filter(
        (note) =>
          !needle ||
          note.title.toLocaleLowerCase().includes(needle) ||
          note.path.toLocaleLowerCase().includes(needle)
      )
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, 60)
  }, [state, query])

  function failed(cause: unknown, fallback: string) {
    if (!alive.current) return
    if (AppState.currentState !== 'active') {
      finishQuickNote()
      return
    }
    setError(quickErrorText(cause, fallback))
    setSaving(false)
  }

  async function append(note: Note) {
    if (state.kind !== 'ready' || saving) return
    Keyboard.dismiss()
    setSaving(true)
    setError(null)
    try {
      await appendTextToNoteAtPath(state.vault, note.path, shared)
      if (alive.current) close()
    } catch (cause) {
      failed(cause, 'Could not add the text to that note.')
    }
  }

  async function create() {
    if (state.kind !== 'ready' || !title.trim() || saving) return
    Keyboard.dismiss()
    setSaving(true)
    setError(null)
    try {
      const pending = template.current ?? loadTemplate(state.vault)
      const result = await pending
      if ('error' in result) throw result.error
      await invalidateVaultIndex(state.vault)
      await createNote(state.vault, title.trim(), escapeTypstText(body), '', result.source)
      if (alive.current) close()
    } catch (cause) {
      failed(cause, 'Could not create the note.')
    }
  }

  const canAdd = state.kind === 'ready' && !saving
  const canCreate = state.kind === 'ready' && !!title.trim() && !saving

  if (!ready) return null

  return (
    <KeyboardAvoidingView style={s.root} behavior="padding">
      <Pressable
        accessibilityLabel="Close share sheet"
        disabled={saving}
        importantForAccessibility="no"
        onPress={close}
        style={[StyleSheet.absoluteFill, local.backdrop]}
      />
      <View style={s.card}>
        <QuickToolbar
          title={mode === 'new' ? 'New note' : 'Add to note'}
          actionLabel={mode === 'new' ? 'Create' : 'New'}
          busyLabel={mode === 'new' ? 'Creating…' : 'Saving…'}
          actionIcon={
            mode === 'notes' ? (
              <Icon name="plus" size={18} color={canAdd ? colors.onAccent : colors.muted} />
            ) : undefined
          }
          canSubmit={mode === 'new' ? canCreate : canAdd}
          saving={saving}
          closeLabel="Close share sheet"
          actionAccessibilityLabel={mode === 'new' ? 'Create note' : 'Create a new note'}
          onClose={close}
          onSubmit={() => {
            if (mode === 'new') void create()
            else {
              setTitle('')
              setBody(shared)
              setError(null)
              setMode('new')
            }
          }}
        />
        {state.kind === 'loading' ? (
          <View style={s.center}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : state.kind === 'missing' || state.kind === 'error' ? (
          <View style={s.center}>
            <Text style={s.notice}>{state.message}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={close}
              style={({ pressed }) => [s.noticeButton, pressed && s.pressed]}
            >
              <Text style={s.noticeButtonText}>Close</Text>
            </Pressable>
          </View>
        ) : mode === 'new' ? (
          <ScrollView
            style={s.flex}
            contentContainerStyle={f.form}
            keyboardShouldPersistTaps="handled"
          >
            {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
            <TextInput
              accessibilityLabel="Note title"
              placeholder="Give it a title"
              placeholderTextColor={colors.muted}
              value={title}
              onChangeText={(value) => {
                setTitle(value)
                setError(null)
              }}
              editable={!saving}
              autoFocus
              maxLength={180}
              cursorColor={colors.accent}
              style={f.title}
            />
            <View style={f.divider} />
            <TextInput
              accessibilityLabel="Note body"
              value={body}
              onChangeText={setBody}
              editable={!saving}
              multiline
              textAlignVertical="top"
              cursorColor={colors.accent}
              style={f.body}
            />
          </ScrollView>
        ) : (
          <ScrollView
            style={s.flex}
            contentContainerStyle={local.list}
            keyboardShouldPersistTaps="handled"
          >
            {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
            <View style={f.target}>
              <Text numberOfLines={3} style={f.targetText}>
                {shared}
              </Text>
            </View>
            <View style={local.search}>
              <Icon name="search" size={18} color={colors.muted} />
              <TextInput
                accessibilityLabel="Search notes"
                placeholder="Search notes"
                placeholderTextColor={colors.muted}
                value={query}
                onChangeText={setQuery}
                style={local.searchInput}
              />
            </View>
            {choices.length === 0 ? (
              <Text style={local.empty}>
                {query.trim()
                  ? 'No notes match that search.'
                  : 'No notes yet. Use + to create one.'}
              </Text>
            ) : (
              choices.map((note) => (
                <Pressable
                  key={note.uri}
                  accessibilityRole="button"
                  accessibilityLabel={`Add to ${note.title}, ${note.path}`}
                  disabled={saving}
                  onPress={() => void append(note)}
                  style={({ pressed }) => [local.row, pressed && local.rowPressed]}
                >
                  <Icon name="file" size={20} color={colors.muted} />
                  <View style={local.rowText}>
                    <Text style={local.rowTitle} numberOfLines={1}>
                      {note.title}
                    </Text>
                    <Text style={local.rowPath} numberOfLines={1}>
                      {note.path}
                    </Text>
                  </View>
                  <Icon name="chevronRight" size={16} color={colors.muted} />
                </Pressable>
              ))
            )}
          </ScrollView>
        )}
        {saving && (
          <View style={local.busy}>
            <ActivityIndicator color={colors.accent} />
          </View>
        )}
      </View>
    </KeyboardAvoidingView>
  )
}

function useShareStyles() {
  const { colors } = useTheme()
  return useMemo(() => StyleSheet.create(shareStyles(colors)), [colors])
}

function shareStyles(colors: ReturnType<typeof useTheme>['colors']) {
  return {
    backdrop: { backgroundColor: 'rgba(0, 0, 0, 0.45)' },
    list: { paddingTop: 16, paddingHorizontal: 20, paddingBottom: 28, gap: 8 },
    search: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      height: 48,
      paddingHorizontal: 14,
      borderRadius: 24,
      backgroundColor: colors.soft,
      marginBottom: 6,
    },
    searchInput: {
      flex: 1,
      padding: 0,
      fontFamily: 'DMSans_400Regular',
      fontSize: 16,
      color: colors.ink,
    },
    empty: {
      padding: 24,
      textAlign: 'center',
      fontFamily: 'DMSans_400Regular',
      fontSize: 15,
      color: colors.muted,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
      minHeight: 64,
      paddingHorizontal: 4,
      borderRadius: 14,
    },
    rowPressed: { backgroundColor: colors.soft },
    rowText: { flex: 1, gap: 2 },
    rowTitle: {
      fontFamily: 'DMSans_600SemiBold',
      fontSize: 16,
      color: colors.ink,
    },
    rowPath: {
      fontFamily: 'DMSans_400Regular',
      fontSize: 13,
      color: colors.muted,
    },
    busy: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(0, 0, 0, 0.18)',
    },
  } as const
}
