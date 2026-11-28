import { File } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Keyboard, Pressable, Text, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { FolderSheet } from './app/FolderSheet'
import { announceNoteImported } from './import-events'
import { loadVaultIndexSync } from './library-cache'
import { finishQuickNote } from './quick-note-native'
import {
  QuickSheetRoot,
  QuickToolbar,
  quickErrorText,
  useQuickSheet,
  useQuickStyles,
} from './quick-sheet'
import { useTheme } from './theme'
import type { Vault } from './types'
import {
  importTypDocument,
  listNoteDirectories,
  readSavedVaultSync,
  sharedTypName,
  sharedTypSource,
} from './vault'

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; vault: Vault; folders: string[]; name: string; bytes: Uint8Array }
  | { kind: 'missing'; message: string }
  | { kind: 'error'; message: string }

export default function TypImport({
  uri,
  name,
  error,
}: {
  uri?: string
  name?: string
  error?: string
}) {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QuickSheetRoot>
        <ImportSheet
          uri={typeof uri === 'string' ? uri : ''}
          name={typeof name === 'string' ? name : ''}
          error={typeof error === 'string' ? error : ''}
        />
      </QuickSheetRoot>
    </GestureHandlerRootView>
  )
}

function ImportSheet({ uri, name, error }: { uri: string; name: string; error: string }) {
  const { colors, ready } = useTheme()
  const s = useQuickStyles()
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [saving, setSaving] = useState(false)
  const alive = useRef(true)

  const close = useCallback(() => {
    Keyboard.dismiss()
    finishQuickNote()
  }, [])
  useQuickSheet(close, saving)

  useEffect(() => {
    alive.current = true
    if (error) {
      setState({ kind: 'error', message: error })
      return
    }
    if (!uri || !name) {
      setState({ kind: 'error', message: 'That share does not include a .typ file.' })
      return
    }
    let filename: string
    try {
      filename = sharedTypName(name)
    } catch (cause) {
      void release(uri)
      setState({ kind: 'error', message: quickErrorText(cause, 'That filename is not safe.') })
      return
    }
    void (async () => {
      let bytes: Uint8Array
      try {
        bytes = await new File(uri).bytes()
      } catch (cause) {
        await release(uri)
        if (alive.current)
          setState({
            kind: 'error',
            message: quickErrorText(cause, 'Could not read the shared file.'),
          })
        return
      }
      await release(uri)
      if (!alive.current) return
      try {
        sharedTypSource(bytes)
        const vault = readSavedVaultSync()
        if (!vault) {
          setState({ kind: 'missing', message: 'Choose a notes folder in Typo first.' })
          return
        }
        const folders = loadVaultIndexSync(vault)?.folders ?? (await listNoteDirectories(vault))
        if (alive.current) setState({ kind: 'ready', vault, folders, name: filename, bytes })
      } catch (cause) {
        if (alive.current)
          setState({
            kind: 'error',
            message: quickErrorText(cause, 'Could not prepare the shared note.'),
          })
      }
    })()
    return () => {
      alive.current = false
    }
  }, [error, name, uri])

  async function importTo(directory: string) {
    if (state.kind !== 'ready' || saving) return
    setSaving(true)
    try {
      await importTypDocument(state.vault, directory, state.name, state.bytes)
      announceNoteImported()
      setSaving(false)
      if (alive.current) close()
    } catch (cause) {
      if (AppState.currentState !== 'active') finishQuickNote()
      setSaving(false)
      throw cause
    }
  }

  if (!ready) return null

  if (state.kind !== 'ready') {
    return (
      <View style={s.backdrop}>
        <View style={s.card}>
          <QuickToolbar
            title="Import note"
            actionLabel="Import"
            busyLabel="Importing…"
            canSubmit={false}
            saving={false}
            closeLabel="Close import sheet"
            actionAccessibilityLabel="Import note"
            onClose={close}
            onSubmit={() => {}}
          />
          <View style={s.center}>
            {state.kind === 'loading' ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <>
                <Text style={s.notice}>{state.message}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={close}
                  style={({ pressed }) => [s.noticeButton, pressed && s.pressed]}
                >
                  <Text style={s.noticeButtonText}>Close</Text>
                </Pressable>
              </>
            )}
          </View>
        </View>
      </View>
    )
  }

  return (
    <FolderSheet
      folders={state.folders}
      vault={state.vault}
      initial={null}
      mode="create-in"
      title="Import note"
      busyLabel="Importing…"
      actionVerb="Import"
      itemName={state.name}
      itemIcon="file"
      onConfirm={importTo}
      onClose={close}
      onFolderCreated={() => {}}
    />
  )
}

async function release(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})
}
