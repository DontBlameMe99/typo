import type * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { KeyboardAvoidingView, ScrollView, TextInput, View } from 'react-native'
import { ErrorSlot } from './ErrorBanner'
import {
  QuickSheetRoot,
  QuickStatus,
  QuickToolbar,
  quickErrorText,
  useQuickClose,
  useQuickFailure,
  useQuickFormStyles,
  useQuickSheet,
  useQuickStyles,
} from './quick-sheet'
import { SyntaxTextInput } from './SyntaxTextInput'
import { useTheme } from './theme'
import type { Vault } from './types'
import { createNote, readSavedVaultSync, readTemplate } from './vault'
export default function QuickNoteRoot() {
  return (
    <QuickSheetRoot>
      <QuickNote />
    </QuickSheetRoot>
  )
}

type VaultState =
  | { kind: 'loading' }
  | { kind: 'ready'; vault: Vault }
  | { kind: 'missing' | 'error'; message: string }

type TemplateResult = { source: string } | { error: unknown }

function loadTemplate(vault: Vault): Promise<TemplateResult> {
  return readTemplate(vault).then(
    (source) => ({ source }),
    (cause) => ({ error: cause })
  )
}

function QuickNote() {
  const { colors } = useTheme()
  const s = useQuickStyles()
  const f = useQuickFormStyles(180)
  const [state, setState] = useState<VaultState>({ kind: 'loading' })
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const bodyRef = useRef<React.ComponentRef<typeof TextInput>>(null)
  const template = useRef<Promise<TemplateResult> | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    void (async () => {
      try {
        const vault = readSavedVaultSync()
        if (!alive.current) return
        if (!vault) {
          setState({ kind: 'missing', message: 'Choose a notes folder in Typo first.' })
          return
        }
        // Start the template read now. The form does not wait for it, so the
        // first frame never sits on a SAF round trip.
        template.current = loadTemplate(vault)
        setState({ kind: 'ready', vault })
      } catch (cause) {
        if (alive.current)
          setState({ kind: 'error', message: quickErrorText(cause, 'Could not create the note.') })
      }
    })()
    return () => {
      alive.current = false
    }
  }, [])

  const close = useQuickClose()
  const failed = useQuickFailure({ alive, setError, setSaving })

  useQuickSheet(close, saving)
  async function create() {
    if (state.kind !== 'ready' || !title.trim() || saving) return
    setSaving(true)
    setError(null)
    try {
      const pending = template.current
      if (!pending) throw new Error('The note template is unavailable.')
      const result = await pending
      if ('error' in result) {
        // Do not cache the failure: the next attempt re-reads the template.
        template.current = loadTemplate(state.vault)
        throw result.error
      }
      await createNote(state.vault, title.trim(), body, '', result.source)
      if (alive.current) close()
    } catch (cause) {
      failed(cause, 'Could not create the note.')
    }
  }

  const canCreate = state.kind === 'ready' && !!title.trim() && !saving

  return (
    <KeyboardAvoidingView style={s.root} behavior="padding">
      <View style={s.backdrop}>
        <View style={s.card}>
          <QuickToolbar
            title="New note"
            actionLabel="Create"
            busyLabel="Creating…"
            canSubmit={canCreate}
            saving={saving}
            closeLabel="Close quick note"
            actionAccessibilityLabel="Create note"
            onClose={close}
            onSubmit={() => void create()}
          />

          {state.kind !== 'ready' ? (
            <QuickStatus
              status={state.kind === 'loading' ? 'loading' : { message: state.message }}
              onClose={close}
            />
          ) : (
            <ScrollView
              style={s.flex}
              contentContainerStyle={f.form}
              keyboardShouldPersistTaps="handled"
            >
              <ErrorSlot message={error} onDismiss={() => setError(null)} style={s.errorInset} />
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
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => bodyRef.current?.focus()}
                style={f.title}
              />
              <View style={f.divider} />
              <SyntaxTextInput
                ref={bodyRef}
                accessibilityLabel="Note body"
                placeholder="Start anywhere. A sentence, a thought, a possibility…"
                value={body}
                onChangeText={(value) => {
                  setBody(value)
                  setError(null)
                }}
                editable={!saving}
                style={f.body}
              />
            </ScrollView>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}
