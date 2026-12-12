import { File } from 'expo-file-system'
import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { FolderSheet } from './app/FolderSheet'
import { announceNoteImported } from './import-events'
import { invalidateVaultIndex, loadVaultIndexSync } from './library-cache'
import {
  QuickSheetRoot,
  QuickStatus,
  QuickToolbar,
  quickErrorText,
  toastQuickError,
  useQuickClose,
  useQuickSheet,
  useQuickStyles,
  useQuickVaultReady,
} from './quick-sheet'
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
  const alive = useRef(true)

  useQuickVaultReady(state.kind === 'ready', true)
  const close = useQuickClose()
  useQuickSheet(close)

  useEffect(() => {
    alive.current = true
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
      setState({ kind: 'error', message: quickErrorText(cause, 'That filename is not safe.') })
      return
    }
    let vault: Vault | null
    try {
      vault = readSavedVaultSync()
    } catch (cause) {
      setState({
        kind: 'error',
        message: quickErrorText(cause, 'Could not prepare the shared note.'),
      })
      return
    }
    if (!vault) {
      setState({ kind: 'missing', message: 'Choose a notes folder in Typo first.' })
      return
    }
    // The picker opens on the cached folders (or the root alone). The file
    // read and any folder scan finish behind it, and an import that beats
    // them awaits the same promises.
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
    return () => {
      alive.current = false
    }
  }, [error, name, uri])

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
    const segment = decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1))
    const candidate = segment.slice(segment.lastIndexOf('/') + 1)
    if (/\.typ$/iu.test(candidate)) return candidate
  } catch {
    // A provider can return an URI that cannot be decoded as a filename.
  }
  return title
}
