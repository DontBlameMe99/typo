import { useEffect, useRef, useState } from 'react'
import {
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ErrorSlot } from '../ErrorBanner'
import { Icon } from '../icons'
import { SyntaxTextInput } from '../SyntaxTextInput'
import { useTheme } from '../theme'
import type { Note, Vault } from '../types'
import type { NoteFolder } from '../vault'
import { createNote, readTemplate } from '../vault'
import { FolderSheet } from './FolderSheet'
import { errorText, folderName, keyboardBehavior, useAlive } from './shared'
import { useStyles } from './styles'
import { BarButton, ConfirmDialog, type Dismiss, inert, Screen } from './ui'

export type NoteDraft = {
  title: string
  body: string
  destination: string
  template: string | null
}

export function NewNote({
  vault,
  folders,
  directory,
  initialTemplate,
  initialTitle = '',
  initialBody = '',
  initialError = null,
  initialDestination,
  onClose,
  onCreated,
  onCreateFailed,
  onDismissed,
  onFolderCreated,
  onFoldersRemoved,
  onEditTemplate,
  obscured = false,
}: {
  vault: Vault
  folders: string[]
  directory: string
  initialTemplate?: string
  initialTitle?: string
  initialBody?: string
  initialError?: string | null
  initialDestination?: string
  onClose: () => void
  onCreated: (note: Note, vaultUri: string) => void
  onCreateFailed: (draft: NoteDraft, message: string, vaultUri: string) => void
  onDismissed: () => void
  onFolderCreated: (folder: NoteFolder) => void
  onFoldersRemoved?: (paths: string[]) => void
  onEditTemplate: (source: string, onSaved: (source: string) => void) => void
  obscured?: boolean
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const { top } = useSafeAreaInsets()
  const [title, setTitle] = useState(initialTitle)
  const [body, setBody] = useState(initialBody)
  const bodyRef = useRef<React.ComponentRef<typeof TextInput>>(null)
  const [destination, setDestination] = useState(initialDestination ?? directory)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [template, setTemplate] = useState<string | null>(initialTemplate ?? null)
  const [templateLoading, setTemplateLoading] = useState(initialTemplate === undefined)
  const submitted = useRef(false)
  const templateRead = useRef<Promise<string> | null>(null)
  const destinationBeforePick = useRef(directory)
  const [error, setError] = useState<string | null>(initialError)
  const [confirming, setConfirming] = useState(false)
  const alive = useAlive()
  const dismiss = useRef<Dismiss>(() => {})
  useEffect(() => {
    if (initialTemplate !== undefined) {
      setTemplate(initialTemplate)
      setTemplateLoading(false)
      return
    }
    setTemplate(null)
    setTemplateLoading(true)
    templateRead.current = readTemplate(vault)
    void templateRead.current
      .then((source) => {
        if (alive.current) setTemplate(source)
      })
      .catch((cause: unknown) => {
        if (alive.current) setError(errorText(cause))
      })
      .finally(() => {
        if (alive.current) setTemplateLoading(false)
      })
  }, [alive, vault, initialTemplate])
  const canCreate = !!title.trim()
  const close = () => {
    if (submitted.current) return
    if (confirming) {
      setConfirming(false)
      return
    }
    Keyboard.dismiss()
    if (title || body) setConfirming(true)
    else dismiss.current()
  }
  function create() {
    if (!title.trim() || submitted.current) return
    submitted.current = true
    setError(null)
    const draft: NoteDraft = { title: title.trim(), body, destination, template }
    // Slide away now and let the file land behind the library. The note
    // opens the moment it exists. A failure reopens this form with the
    // draft intact and the error showing.
    dismiss.current(() => {
      if (alive.current) onDismissed()
    })
    void (async () => {
      const source = draft.template ?? templateRead.current ?? readTemplate(vault)
      const resolved = typeof source === 'string' ? source : await source
      return createNote(vault, draft.title, draft.body, draft.destination, resolved)
    })().then(
      (note) => onCreated(note, vault.uri),
      (cause: unknown) => {
        // A rejected template read must not poison the retry.
        templateRead.current = null
        submitted.current = false
        onCreateFailed(draft, errorText(cause), vault.uri)
      }
    )
  }
  return (
    <>
      <Screen onClose={onClose} onRequestClose={close} edge="bottom" dismissRef={dismiss}>
        <View style={s.screen} {...inert(!pickingFolder && !obscured)}>
          {/* Android does not resize the window for the keyboard, so pad on both
              platforms. The offset is this screen's top safe-area padding. */}
          <KeyboardAvoidingView
            style={s.flex}
            importantForAccessibility={confirming ? 'no-hide-descendants' : 'auto'}
            behavior={keyboardBehavior}
            keyboardVerticalOffset={top}
          >
            <ScrollView
              style={s.flex}
              contentContainerStyle={s.newForm}
              keyboardShouldPersistTaps="handled"
            >
              <ErrorSlot message={error} onDismiss={() => setError(null)} style={s.errorInset} />
              <View style={s.newTitleBlock}>
                <TextInput
                  accessibilityLabel="Note title"
                  placeholder="Give it a title"
                  placeholderTextColor={colors.muted}
                  value={title}
                  onChangeText={setTitle}
                  maxLength={180}
                  style={s.newTitle}
                  cursorColor={colors.accent}
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => bodyRef.current?.focus()}
                />
                <View style={s.newDivider} />
                <SyntaxTextInput
                  ref={bodyRef}
                  accessibilityLabel="Note body"
                  editable
                  placeholder="Start anywhere. A sentence, a thought, a possibility…"
                  value={body}
                  onChangeText={setBody}
                  style={s.newBody}
                />
              </View>
            </ScrollView>
            <View style={s.barHintRow}>
              {!canCreate ? <Text style={s.barHint}>Add a title first</Text> : null}
            </View>
            <View style={s.barShell}>
              <BarButton label="Close new note" onPress={close} icon="close" />
              <View style={s.barCenter}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Create in ${destination || vault.name}. Choose folder`}
                  onPress={() => {
                    Keyboard.dismiss()
                    setPickingFolder(true)
                  }}
                  style={({ pressed }) => [s.barPill, pressed && s.pressed]}
                >
                  <Icon name="folderOpen" size={17} color={colors.muted} />
                  <Text numberOfLines={1} style={s.barPillText}>
                    {destination ? folderName(destination) : vault.name}
                  </Text>
                  <Icon name="chevronDown" size={16} color={colors.muted} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Edit note template"
                  disabled={templateLoading || template === null}
                  onPress={() => {
                    Keyboard.dismiss()
                    if (template !== null) onEditTemplate(template, (source) => setTemplate(source))
                  }}
                  style={({ pressed }) => [
                    s.barPill,
                    s.barPillFixed,
                    pressed && s.pressed,
                    (templateLoading || template === null) && s.disabled,
                  ]}
                >
                  <Icon name="edit" size={16} color={colors.accent} />
                  <Text numberOfLines={1} style={[s.barPillText, s.barPillAction]}>
                    Template
                  </Text>
                </Pressable>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={canCreate ? 'Create note' : 'Create note. Add a title first'}
                accessibilityState={{ disabled: !canCreate }}
                disabled={!canCreate}
                onPress={create}
                style={({ pressed }) => [
                  s.barConfirm,
                  canCreate && s.barConfirmEnabled,
                  pressed && s.pressed,
                ]}
              >
                <Text style={[s.barConfirmText, canCreate && s.barConfirmTextEnabled]}>Create</Text>
              </Pressable>
            </View>
          </KeyboardAvoidingView>
          <ConfirmDialog
            visible={confirming}
            title="Leave unsaved changes?"
            message="Your changes haven’t been saved to the notes folder."
            confirmLabel="Discard changes"
            onCancel={() => setConfirming(false)}
            onConfirm={() => {
              setConfirming(false)
              dismiss.current()
            }}
          />
        </View>
      </Screen>
      {pickingFolder && (
        <FolderSheet
          folders={folders}
          vault={vault}
          initial={destination}
          title="Create in"
          mode="create-in"
          onConfirm={(path) => {
            destinationBeforePick.current = destination
            setDestination(path)
          }}
          onRun={() => Promise.resolve()}
          onFailed={(cause, folders) => {
            setDestination(destinationBeforePick.current)
            onFoldersRemoved?.(folders)
            setError(errorText(cause))
          }}
          onFolderCreated={onFolderCreated}
          onClose={() => setPickingFolder(false)}
        />
      )}
    </>
  )
}
