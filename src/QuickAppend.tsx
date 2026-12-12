import { useEffect, useRef, useState } from 'react'
import { KeyboardAvoidingView, ScrollView, Text, View } from 'react-native'
import { listHeadings } from './append'
import {
  type QuickAppendTarget,
  quickAppendLabel,
  readQuickAppendTarget,
} from './quick-append-config'
import {
  QuickSheetRoot,
  QuickStatus,
  QuickToolbar,
  quickErrorText,
  toastQuickError,
  useQuickCapture,
  useQuickClose,
  useQuickFormStyles,
  useQuickSheet,
  useQuickStyles,
  useQuickVaultReady,
} from './quick-sheet'
import { SyntaxTextInput } from './SyntaxTextInput'
import type { Vault } from './types'
import { appendToNoteAtPath, readNoteAtPath, readSavedVaultSync } from './vault'

export default function QuickAppendRoot() {
  return (
    <QuickSheetRoot>
      <QuickAppend />
    </QuickSheetRoot>
  )
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; vault: Vault; target: QuickAppendTarget }
  | { kind: 'missing'; message: string }
  | { kind: 'error'; message: string }

function QuickAppend() {
  const s = useQuickStyles()
  const f = useQuickFormStyles(220)
  const capture = useQuickCapture()
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [text, setText] = useState('')
  const alive = useRef(true)
  const submitted = useRef(false)

  useEffect(() => {
    alive.current = true
    // The vault and target are local reads, so the form can open on them.
    // The heading check runs behind it: a bad target still fails loudly, and
    // a submit that beats the check is revalidated by the write itself.
    let ready: { vault: Vault; target: QuickAppendTarget }
    try {
      const vault = readSavedVaultSync()
      if (!alive.current) return
      if (!vault) {
        setState({ kind: 'missing', message: 'Choose a notes folder in Typo first.' })
        return
      }
      const target = readQuickAppendTarget()
      if (!target) {
        setState({
          kind: 'missing',
          message: 'Choose a quick append target in Typo settings first.',
        })
        return
      }
      if (target.vaultUri !== vault.uri) {
        setState({
          kind: 'missing',
          message: 'The quick append target belongs to another folder. Choose it again in Typo.',
        })
        return
      }
      ready = { vault, target }
    } catch (cause) {
      if (alive.current)
        setState({
          kind: 'error',
          message: quickErrorText(cause, 'Could not append to the note.'),
        })
      return
    }
    setState({ kind: 'ready', ...ready })
    void (async () => {
      try {
        const note = await readNoteAtPath(ready.vault, ready.target.notePath)
        if (!alive.current) return
        const matches = listHeadings(note.source).filter(
          (heading) => heading.text === ready.target.section
        )
        if (matches.length !== 1) {
          setState({
            kind: 'error',
            message:
              matches.length === 0
                ? `The section "${ready.target.section}" was not found. Choose the target again in Typo.`
                : `More than one "${ready.target.section}" section exists. Choose a clear target in Typo.`,
          })
        }
      } catch (cause) {
        if (alive.current)
          setState({
            kind: 'error',
            message: quickErrorText(cause, 'Could not append to the note.'),
          })
      }
    })()
    return () => {
      alive.current = false
    }
  }, [])

  useQuickVaultReady(state.kind === 'ready')
  const close = useQuickClose()
  useQuickSheet(close)

  function append() {
    if (state.kind !== 'ready' || !text.trim() || submitted.current) return
    submitted.current = true
    // Start the write, then close. The sheet must feel instant, so the write
    // finishes behind it and reports through a toast if it fails.
    const pending = appendToNoteAtPath(
      state.vault,
      state.target.notePath,
      state.target.section,
      text
    )
    close()
    void pending.catch((cause) => toastQuickError(cause, 'Could not append to the note.'))
  }

  const canAppend = state.kind === 'ready' && !!text.trim()

  return (
    <KeyboardAvoidingView style={s.root} behavior="padding">
      <View style={s.backdrop}>
        <View style={s.card}>
          <QuickToolbar
            title="Append note"
            actionLabel="Append"
            canSubmit={canAppend}
            closeLabel="Close quick append"
            actionAccessibilityLabel="Append to note"
            onClose={close}
            onSubmit={append}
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
              <View style={f.target}>
                <Text numberOfLines={1} style={f.targetText}>
                  {quickAppendLabel(state.target)}
                </Text>
              </View>
              <SyntaxTextInput
                accessibilityLabel="Quick append text"
                editable
                placeholder="Write a quick note…"
                value={text}
                onChangeText={(text) => {
                  capture.firstKeystroke()
                  setText(text)
                }}
                onFocus={capture.firstFocus}
                autoFocus
                style={f.body}
              />
            </ScrollView>
          )}
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}
