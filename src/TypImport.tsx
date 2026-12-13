import { File } from 'expo-file-system'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { FolderSheet } from './app/FolderSheet'
import { useAlive } from './app/shared'
import { announceNoteImported } from './import-events'
import { invalidateVaultIndex, loadVaultIndexSync } from './library-cache'
import {
  QuickSheetRoot,
  QuickStatus,
  QuickToolbar,
  savedVaultOrMessage,
  toastQuickError,
  useQuickClose,
  useQuickSheet,
  useQuickStyles,
  useQuickVaultReady,
} from './quick-sheet'
import { errorMessage } from './text'
import type { Vault } from './types'
import { importTypDocument, listNoteDirectories, sharedTypName, sharedTypSource } from './vault'
import { documentId } from './vault-io'

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; vault: Vault; folders: string[]; name: string; bytes: Promise<Uint8Array> }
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
  const s = useQuickStyles()
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const alive = useAlive()

  useQuickVaultReady(state.kind === 'ready', true)
  const close = useQuickClose()
  useQuickSheet(close)

  useEffect(() => {
    if (error) {
      setState({ kind: 'error', message: error })
      return
    }
    if (!uri) {
      setState({ kind: 'error', message: 'That share does not include a .typ file.' })
      return
    }
    let filename: string
    try {
      filename = sharedTypName(sharedName(uri, name))
    } catch (cause) {
      setState({ kind: 'error', message: errorMessage(cause, 'That filename is not safe.') })
      return
    }
    const saved = savedVaultOrMessage('Could not prepare the shared note.')
    if (saved.kind !== 'ready') {
      setState(saved)
      return
    }
    const vault = saved.vault
    const bytes = (async () => {
      const read = await new File(uri).bytes()
      sharedTypSource(read)
      return read
    })()
    bytes.catch(() => {})
    const cached = loadVaultIndexSync(vault)?.folders
    setState({ kind: 'ready', vault, folders: cached ?? [''], name: filename, bytes })
    if (!cached) {
      void listNoteDirectories(vault)
        .then((folders) => {
          if (alive.current)
            setState((current) => (current.kind === 'ready' ? { ...current, folders } : current))
        })
        .catch(() => {})
    }
  }, [alive, error, name, uri])

  async function importTo(directory: string) {
    if (state.kind !== 'ready') return
    const bytes = await state.bytes
    await importTypDocument(state.vault, directory, state.name, bytes)
    await invalidateVaultIndex(state.vault)
    announceNoteImported()
  }

  if (state.kind !== 'ready') {
    return (
      <View style={s.backdrop}>
        <View style={s.card}>
          <QuickToolbar
            title="Import note"
            actionLabel="Import"
            canSubmit={false}
            closeLabel="Close import sheet"
            actionAccessibilityLabel="Import note"
            onClose={close}
            onSubmit={() => {}}
          />
          <QuickStatus
            status={state.kind === 'loading' ? 'loading' : { message: state.message }}
            onClose={close}
          />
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
      actionVerb="Import"
      itemName={state.name}
      itemIcon="file"
      onConfirm={() => {}}
      onRun={importTo}
      onFailed={(cause, folders) => {
        toastQuickError(cause, 'Could not import the note.')
        if (alive.current)
          setState((current) =>
            current.kind === 'ready'
              ? { ...current, folders: current.folders.filter((path) => !folders.includes(path)) }
              : current
          )
      }}
      onClose={close}
      onFolderCreated={(folder) =>
        setState((current) =>
          current.kind === 'ready' && !current.folders.includes(folder.path)
            ? { ...current, folders: [...current.folders, folder.path] }
            : current
        )
      }
    />
  )
}

function sharedName(uri: string, title: string): string {
  try {
    const segment = documentId(uri)
    const candidate = segment.slice(segment.lastIndexOf('/') + 1)
    if (/\.typ$/iu.test(candidate)) return candidate
  } catch {}
  return title
}
