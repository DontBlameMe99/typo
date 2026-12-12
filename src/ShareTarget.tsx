import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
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
import { Icon } from './icons'
import { invalidateVaultIndex, loadVaultIndexSync } from './library-cache'
import {
  QuickSheetRoot,
  QuickStatus,
  QuickToolbar,
  quickErrorText,
  toastQuickError,
  useQuickCapture,
  useQuickClose,
  useQuickFonts,
  useQuickFormStyles,
  useQuickSheet,
  useQuickStyles,
  useQuickVaultReady,
} from './quick-sheet'
import { SearchBox } from './SearchBox'
import { SyntaxTextInput } from './SyntaxTextInput'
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
  const { colors } = useTheme()
  const s = useQuickStyles()
  const f = useQuickFormStyles(220)
  const capture = useQuickCapture()
  const local = useShareStyles()
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [mode, setMode] = useState<'notes' | 'new'>('notes')
  const [query, setQuery] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState(shared)
  const submitted = useRef(false)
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
        setState({ kind: 'ready', vault, notes: cached ?? [] })
        if (!cached) {
          const notes = await scanVault(vault)
          if (alive.current) setState({ kind: 'ready', vault, notes })
        }
      } catch (cause) {
        if (alive.current)
          setState({ kind: 'error', message: quickErrorText(cause, 'Could not load your notes.') })
      }
    })()
    return () => {
      alive.current = false
    }
  }, [shared])

  useQuickVaultReady(state.kind === 'ready')
  const close = useQuickClose()
  useQuickSheet(close)
  useEffect(() => {
    if (mode !== 'new') return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setMode('notes')
      return true
    })
    return () => subscription.remove()
  }, [mode])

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

  function append(note: Note) {
    if (state.kind !== 'ready' || submitted.current) return
    submitted.current = true
    Keyboard.dismiss()
    // Close first. The write finishes behind the sheet and a failure
    // reports through a toast.
    const pending = appendTextToNoteAtPath(state.vault, note.path, shared)
    close()
    void pending.catch((cause) => toastQuickError(cause, 'Could not add the text to that note.'))
  }

  function create() {
    if (state.kind !== 'ready' || !title.trim() || submitted.current) return
    submitted.current = true
    Keyboard.dismiss()
    const vault = state.vault
    const name = title.trim()
    const text = body
    close()
    void (async () => {
      const pending = template.current ?? loadTemplate(vault)
      const result = await pending
      if ('error' in result) throw result.error
      await invalidateVaultIndex(vault)
      await createNote(vault, name, escapeTypstText(text), '', result.source)
    })().catch((cause) => toastQuickError(cause, 'Could not create the note.'))
  }

  const canAdd = state.kind === 'ready'
  const canCreate = state.kind === 'ready' && !!title.trim()

  return (
    <KeyboardAvoidingView style={s.root} behavior="padding">
      <Pressable
        accessibilityLabel="Close share sheet"
        importantForAccessibility="no"
        onPress={close}
        style={[StyleSheet.absoluteFill, local.backdrop]}
      />
      <View style={s.card}>
        <QuickToolbar
          title={mode === 'new' ? 'New note' : 'Add to note'}
          actionLabel={mode === 'new' ? 'Create' : 'New'}
          actionIcon={
            mode === 'notes' ? (
              <Icon name="plus" size={18} color={canAdd ? colors.onAccent : colors.muted} />
            ) : undefined
          }
          canSubmit={mode === 'new' ? canCreate : canAdd}
          closeLabel="Close share sheet"
          actionAccessibilityLabel={mode === 'new' ? 'Create note' : 'Create a new note'}
          onClose={close}
          onSubmit={() => {
            if (mode === 'new') create()
            else {
              setTitle('')
              setBody(shared)
              setMode('new')
            }
          }}
        />
        {state.kind !== 'ready' ? (
          <QuickStatus
            status={state.kind === 'loading' ? 'loading' : { message: state.message }}
            onClose={close}
          />
        ) : mode === 'new' ? (
          <ScrollView
            style={s.flex}
            contentContainerStyle={f.form}
            keyboardShouldPersistTaps="handled"
          >
            <TextInput
              accessibilityLabel="Note title"
              placeholder="Give it a title"
              placeholderTextColor={colors.muted}
              value={title}
              onChangeText={(text) => {
                capture.firstKeystroke()
                setTitle(text)
              }}
              onFocus={capture.firstFocus}
              autoFocus
              maxLength={180}
              cursorColor={colors.accent}
              style={f.title}
            />
            <View style={f.divider} />
            <SyntaxTextInput
              accessibilityLabel="Note body"
              editable
              value={body}
              onChangeText={(text) => {
                capture.firstKeystroke()
                setBody(text)
              }}
              onFocus={capture.firstFocus}
              style={f.body}
            />
          </ScrollView>
        ) : (
          <ScrollView
            style={s.flex}
            contentContainerStyle={local.list}
            keyboardShouldPersistTaps="handled"
          >
            <View style={f.target}>
              <Text numberOfLines={3} style={f.targetText}>
                {shared}
              </Text>
            </View>
            <SearchBox
              label="Search notes"
              placeholder="Search notes"
              value={query}
              onChangeText={(text) => {
                capture.firstKeystroke()
                setQuery(text)
              }}
              onFocus={capture.firstFocus}
            />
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
                  onPress={() => append(note)}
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
      </View>
    </KeyboardAvoidingView>
  )
}

function useShareStyles() {
  const { colors } = useTheme()
  const fonts = useQuickFonts()
  return useMemo(() => StyleSheet.create(shareStyles(colors, fonts)), [colors, fonts])
}

function shareStyles(
  colors: ReturnType<typeof useTheme>['colors'],
  fonts: ReturnType<typeof useQuickFonts>
) {
  return {
    backdrop: { backgroundColor: 'rgba(0, 0, 0, 0.45)' },
    list: { paddingTop: 16, paddingHorizontal: 20, paddingBottom: 28, gap: 8 },
    empty: {
      padding: 24,
      textAlign: 'center',
      fontFamily: fonts.regular,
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
      fontFamily: fonts.semiBold,
      fontSize: 16,
      color: colors.ink,
    },
    rowPath: {
      fontFamily: fonts.regular,
      fontSize: 13,
      color: colors.muted,
    },
  } as const
}
