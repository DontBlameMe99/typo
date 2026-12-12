import { useEffect, useRef, useState } from 'react'
import { KeyboardAvoidingView, ScrollView, TextInput, View } from 'react-native'
import { deriveNoteTitle, timestampedDerivedTitle } from './core'
import {
  QuickSheetRoot,
  QuickStatus,
  QuickToolbar,
  quickErrorText,
  toastQuickError,
  useQuickClose,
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
  const submitted = useRef(false)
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
  useQuickSheet(close)
  function create() {
    if (state.kind !== 'ready' || !(title.trim() || body.trim()) || submitted.current) return
    submitted.current = true
    const vault = state.vault
    const derived = !title.trim()
    const baseName = derived ? deriveNoteTitle(body) : title.trim()
    const text = body
    // Close first. The template read and the file write finish behind the
    // sheet, and a failure reports through a toast.
    close()
    void (async () => {
      const pending = template.current
      if (!pending) throw new Error('The note template is unavailable.')
      const result = await pending
      if ('error' in result) {
        // Do not cache the failure: the next attempt re-reads the template.
        template.current = loadTemplate(vault)
        throw result.error
      }
      try {
        await createNote(vault, baseName, text, '', result.source)
      } catch (cause) {
        // A derived title can collide with a note the user already captured.
        // The sheet is already closed, so retry once behind a timestamp
        // suffix instead of surfacing a duplicate-name toast. An explicit
        // title keeps the error, so the user chooses a different one.
        const duplicate = cause instanceof Error && cause.message.includes('already exists')
        if (!derived || !duplicate) throw cause
        await createNote(vault, timestampedDerivedTitle(baseName), text, '', result.source)
      }
    })().catch((cause) => toastQuickError(cause, 'Could not create the note.'))
  }

  const canCreate = state.kind === 'ready' && !!(title.trim() || body.trim())

  return (
    <KeyboardAvoidingView style={s.root} behavior="padding">
      <View style={s.backdrop}>
        <View style={s.card}>
          <QuickToolbar
            title="New note"
            actionLabel="Create"
            canSubmit={canCreate}
            closeLabel="Close quick note"
            actionAccessibilityLabel="Create note"
            onClose={close}
            onSubmit={create}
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
              <SyntaxTextInput
                accessibilityLabel="Note body"
                editable
                autoFocus
                placeholder="Start anywhere. A sentence, a thought, a possibility…"
                value={body}
                onChangeText={setBody}
                style={f.body}
              />
              <View style={f.divider} />
              <TextInput
                accessibilityLabel="Note title"
                placeholder="Title (optional)"
                placeholderTextColor={colors.muted}
                value={title}
                onChangeText={setTitle}
                maxLength={180}
                cursorColor={colors.accent}
                returnKeyType="done"
                submitBehavior="submit"
                onSubmitEditing={create}
                style={f.title}
              />
            </ScrollView>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}
