import type * as React from 'react'
import { useEffect, useRef, useState } from 'react'
import { ScrollView, type TextInput } from 'react-native'
import type { Vault } from '../../model/types'
import { createNote, readTemplate } from '../../vault/vault'
import { useAlive } from '../shared'
import {
  QuickCreateForm,
  QuickScreen,
  QuickSheetRoot,
  quickStatusOf,
  savedVaultOrMessage,
  useQuickClose,
  useQuickFormStyles,
  useQuickSheet,
  useQuickStyles,
  useQuickSubmit,
  useQuickVaultReady,
} from './quick-sheet'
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
  const s = useQuickStyles()
  const f = useQuickFormStyles(180)
  const [state, setState] = useState<VaultState>({ kind: 'loading' })
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const bodyRef = useRef<React.ComponentRef<typeof TextInput>>(null)
  const template = useRef<Promise<TemplateResult> | null>(null)
  const alive = useAlive()

  useEffect(() => {
    const saved = savedVaultOrMessage('Could not create the note.')
    if (!alive.current) return
    if (saved.kind !== 'ready') {
      setState(saved)
      return
    }
    // Start the template read now. The form does not wait for it, so the
    // first frame never sits on a SAF round trip.
    template.current = loadTemplate(saved.vault)
    setState(saved)
  }, [alive])

  const close = useQuickClose()
  const submit = useQuickSubmit(close)
  useQuickVaultReady(state.kind === 'ready')
  useQuickSheet(close)
  function create() {
    if (state.kind !== 'ready' || !title.trim()) return
    const vault = state.vault
    const name = title.trim()
    const text = body
    submit(async () => {
      const pending = template.current
      if (!pending) throw new Error('The note template is unavailable.')
      const result = await pending
      if ('error' in result) {
        template.current = loadTemplate(vault)
        throw result.error
      }
      await createNote(vault, name, text, '', result.source)
    }, 'Could not create the note.')
  }

  const canCreate = state.kind === 'ready' && !!title.trim()

  return (
    <QuickScreen
      title="New note"
      actionLabel="Create"
      canSubmit={canCreate}
      closeLabel="Close quick note"
      actionAccessibilityLabel="Create note"
      onClose={close}
      onSubmit={create}
      status={quickStatusOf(state)}
    >
      <ScrollView style={s.flex} contentContainerStyle={f.form} keyboardShouldPersistTaps="handled">
        <QuickCreateForm
          title={title}
          body={body}
          bodyRef={bodyRef}
          bodyPlaceholder="Start anywhere. A sentence, a thought, a possibility…"
          bodyMinHeight={180}
          focusBodyOnTitleSubmit
          onTitleChange={setTitle}
          onBodyChange={setBody}
        />
      </ScrollView>
    </QuickScreen>
  )
}
