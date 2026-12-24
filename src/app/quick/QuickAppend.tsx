import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SyntaxTextInput } from '../../editor/SyntaxTextInput'
import type { Vault } from '../../model/types'
import { errorMessage } from '../../text/text'
import { listHeadings } from '../../vault/append'
import {
  type QuickAppendTarget,
  quickAppendLabel,
  readQuickAppendTarget,
} from '../../vault/quick-append-config'
import { appendToNoteAtPath, readNoteAtPath } from '../../vault/vault'
import { useAlive } from '../shared'
import {
  QuickScreen,
  QuickSheetRoot,
  quickStatusOf,
  savedVaultOrMessage,
  useQuickCapture,
  useQuickClose,
  useQuickFormStyles,
  useQuickSheet,
  useQuickStyles,
  useQuickSubmit,
  useQuickVaultReady,
} from './quick-sheet'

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
  const alive = useAlive()

  useEffect(() => {
    const saved = savedVaultOrMessage('Could not append to the note.')
    if (!alive.current) return
    if (saved.kind !== 'ready') {
      setState(saved)
      return
    }
    let ready: { vault: Vault; target: QuickAppendTarget }
    try {
      const target = readQuickAppendTarget()
      if (!target) {
        setState({
          kind: 'missing',
          message: 'Choose a quick append target in Typo settings first.',
        })
        return
      }
      if (target.vaultUri !== saved.vault.uri) {
        setState({
          kind: 'missing',
          message: 'The quick append target belongs to another folder. Choose it again in Typo.',
        })
        return
      }
      ready = { vault: saved.vault, target }
    } catch (cause) {
      if (alive.current)
        setState({
          kind: 'error',
          message: errorMessage(cause, 'Could not append to the note.'),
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
            message: errorMessage(cause, 'Could not append to the note.'),
          })
      }
    })()
  }, [alive])

  useQuickVaultReady(state.kind === 'ready')
  const close = useQuickClose()
  const submit = useQuickSubmit(close)
  useQuickSheet(close)

  function append() {
    if (state.kind !== 'ready' || !text.trim()) return
    submit(
      () => appendToNoteAtPath(state.vault, state.target.notePath, state.target.section, text),
      'Could not append to the note.'
    )
  }

  const canAppend = state.kind === 'ready' && !!text.trim()

  return (
    <QuickScreen
      title="Append note"
      actionLabel="Append"
      canSubmit={canAppend}
      closeLabel="Close quick append"
      actionAccessibilityLabel="Append to note"
      onClose={close}
      onSubmit={append}
      status={quickStatusOf(state)}
    >
      {state.kind === 'ready' ? (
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
      ) : null}
    </QuickScreen>
  )
}
