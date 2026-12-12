import * as FileSystem from 'expo-file-system/legacy'
import * as IntentLauncher from 'expo-intent-launcher'
import * as Sharing from 'expo-sharing'
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  AccessibilityInfo,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  type TextInputInstance,
  View,
} from 'react-native'
import Reanimated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { PdfWorkspace } from '../compiler/workspace'
import { isRootTemplate } from '../core'
import { ErrorBanner, ErrorSlot } from '../ErrorBanner'
import { Icon } from '../icons'
import { noteReload } from '../note-reload'
import Pdf from '../PdfViewer'
import { SearchBox } from '../SearchBox'
import { SourceEditor, type SourceEditorHandle } from '../SourceEditor'
import { useTheme } from '../theme'
import type { Note } from '../types'
import { useAutoPdf } from '../useAutoPdf'
import { prepareSource, readNote, saveNote } from '../vault'
import { preparePdf } from '../vault-pdf'
import { findSelections, initialFindSelection } from './find'
import { Fade, IconFade, PillTabs, SLIDE_TIMING, Ticker, timing } from './motion'
import { errorText, keyboardBehavior, useAlive } from './shared'
import { useStyles } from './styles'
import { Action, BarButton, type Dismiss, IconButton, inert, Screen } from './ui'

const NOTE_MODE_OPTIONS = [
  { value: 'source', label: 'Source' },
  { value: 'pdf', label: 'PDF' },
] as const

const AUTO_SAVE_DELAY = 600

export function NoteDetail({
  workspace,
  active,
  instantIn,
  onPrepared,
  session,
  note,
  opening = false,
  openError,
  initialLine,
  initialQuery,
  onClose,
  onSave,
  onSaveError,
}: {
  workspace: PdfWorkspace
  active: boolean
  instantIn: boolean
  onPrepared: (session: number) => void
  session: number
  note: Note
  opening?: boolean
  openError?: string
  initialLine?: number
  initialQuery: string
  onClose: () => void
  onSave: (note: Note) => void
  onSaveError: (message: string) => void
}) {
  const s = useStyles()
  const { colors } = useTheme()
  const { top } = useSafeAreaInsets()
  const documentId = `${note.uri}:${session}`
  const [currentDocument, setCurrentDocument] = useState(documentId)
  const [savedNote, setSavedNote] = useState(note)
  const [source, setSource] = useState(note.source)
  const [mode, setMode] = useState<'source' | 'pdf'>('source')
  const [find, setFind] = useState(initialQuery)
  const [findOpen, setFindOpen] = useState(!!initialQuery || !!initialLine)
  const [focusFind, setFocusFind] = useState(false)
  const findInput = useRef<TextInputInstance>(null)
  const [barArea, setBarArea] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const page = useSharedValue(mode === 'pdf' ? 1 : 0)
  const sourceSlide = useAnimatedStyle(() => ({
    transform: [{ translateX: -page.value * contentWidth }],
  }))
  useEffect(() => {
    page.value = timing(mode === 'pdf' ? 1 : 0, SLIDE_TIMING)
  }, [mode, page])
  const findProgress = useSharedValue(findOpen ? 1 : 0)
  const barTrackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -findProgress.value * barArea }],
  }))
  useEffect(() => {
    findProgress.value = timing(findOpen ? 1 : 0, { duration: 220 })
    if (!findOpen || !focusFind) return
    const timer = setTimeout(() => findInput.current?.focus(), 80)
    return () => clearTimeout(timer)
  }, [findOpen, findProgress, focusFind])
  const [matchIndex, setMatchIndex] = useState(0)
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>()
  const [sharing, setSharing] = useState(false)
  const [openingPdf, setOpeningPdf] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const shareEpoch = useRef(0)
  const alive = useAlive()
  const editor = useRef<SourceEditorHandle>(null)
  const pendingSave = useRef<ReturnType<typeof setTimeout> | null>(null)
  const writing = useRef<Promise<string | null> | null>(null)
  const closing = useRef(false)
  // The bar carries no title, so the note is named for screen readers once per
  // open rather than on every title-changing autosave.
  const announced = useRef<string | null>(null)
  const dismiss = useRef<Dismiss>(() => {})
  const editState = useRef({ documentId, source, savedNote, active, opening })
  editState.current = { documentId, source, savedNote, active, opening }
  useLayoutEffect(() => {
    const current = editState.current
    if (note.source === current.savedNote.source) return
    if (current.source === current.savedNote.source) {
      setSavedNote(note)
      setSource(note.source)
    } else {
      setError(
        'The file changed on disk while opening. Your edits have been kept. Reopen the note to load the file.'
      )
    }
  }, [note])
  const autoPdf = useAutoPdf({ note: savedNote, source, workspace, enabled: active })
  // Returning from another activity (a quick tile appends behind the open
  // note) can leave disk ahead of savedNote. Re-reading the one open note
  // here lands before the editor can be typed in again, instead of waiting
  // for the whole-vault scan, whose clean-reload loses the race to the next
  // keystroke. A diverged editor keeps its edits and the save guard keeps
  // refusing to overwrite disk.
  async function checkDiskOnReturn() {
    const before = editState.current
    if (!alive.current || closing.current || !before.active || before.opening) return
    const documentIdAtRead = before.documentId
    let fresh: Note
    try {
      fresh = await readNote(before.savedNote)
    } catch {
      return
    }
    const current = editState.current
    if (!alive.current || closing.current || current.documentId !== documentIdAtRead) return
    // A save landed during the read, so this fresh copy is measured against
    // an older base. The next save or return re-decides against current disk.
    if (current.savedNote.source !== before.savedNote.source) return
    const decision = noteReload(fresh.source, current.savedNote.source, current.source)
    if (decision === 'adopt') adoptDisk(fresh)
    else if (decision === 'conflict')
      setError(
        'The file changed on disk while you were away. Your edits have been kept. Reopen the note to load the file.'
      )
  }
  function adoptDisk(fresh: Note) {
    editState.current.savedNote = fresh
    if (editState.current.source !== fresh.source) {
      editState.current.source = fresh.source
      setSource(fresh.source)
    }
    setSavedNote(fresh)
    setError(null)
    onSave(fresh)
  }
  const diskCheck = useRef(checkDiskOnReturn)
  diskCheck.current = checkDiskOnReturn
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return
      if (writing.current) void writing.current.then(() => void diskCheck.current())
      else void diskCheck.current()
    })
    return () => subscription.remove()
  }, [])
  useEffect(() => {
    if (!active) {
      announced.current = null
      return
    }
    // The cached title can be stale until the opening read lands.
    if (opening) return
    if (announced.current === documentId) return
    announced.current = documentId
    AccessibilityInfo.announceForAccessibility(note.title)
  }, [active, documentId, note.title, opening])
  useEffect(() => {
    if (autoPdf.preview?.uri) setPdfError(null)
  }, [autoPdf.preview?.uri])
  // Counting matches lowercases the whole note, so it runs on the deferred
  // source and never blocks a keystroke while the find bar is open. The count
  // settles one frame later, which the ticker already tolerates.
  const deferredSource = useDeferredValue(source)
  const matches = useMemo(() => findSelections(deferredSource, find), [deferredSource, find])
  const matchCount = matches.length
  const matchCurrent = matchCount ? Math.min(matchIndex + 1, matchCount) : 0
  // changeFind asks for the first match without scanning in the handler.
  // The deferred memo above already scans for the count, so this applies
  // matches[0] once that scan describes the current source. Navigation and
  // edits clear the flag so a late settle cannot override their selection.
  const findSelectionPending = useRef(false)
  useLayoutEffect(() => {
    if (!findSelectionPending.current || deferredSource !== source) return
    findSelectionPending.current = false
    setSelection(matches[0])
  }, [matches, deferredSource, source])
  useEffect(() => {
    const current = editState.current
    if (current.documentId !== documentId || current.source !== current.savedNote.source) return
    const initial = initialFindSelection(note.source, initialLine, initialQuery)
    if (initial) {
      setSelection(initial.selection)
      if (initial.matchIndex !== undefined) setMatchIndex(initial.matchIndex)
    }
  }, [initialLine, initialQuery, note.source, documentId])

  if (currentDocument !== documentId) {
    setCurrentDocument(documentId)
    setSavedNote(note)
    setSource(note.source)
    setMode('source')
    setFind(initialQuery)
    setFindOpen(!!initialQuery || !!initialLine)
    setFocusFind(false)
    setMatchIndex(0)
    setSelection(undefined)
    findSelectionPending.current = false
    setSharing(false)
    setOpeningPdf(false)
    setError(null)
    setPdfError(null)
    editor.current?.blur()
    setEditing(false)
  }

  function close() {
    if (closing.current) return
    closing.current = true
    shareEpoch.current++
    setSharing(false)
    setOpeningPdf(false)
    editor.current?.blur()
    Keyboard.dismiss()
    // The save finishes behind the library instead of holding the note on
    // screen. The library carries the failure: it is where the user now is.
    void flushSave().then((failure) => {
      if (failure) onSaveError(failure)
    })
    closing.current = false
    onClose()
  }
  function switchMode(next: 'source' | 'pdf') {
    if (next === mode) return
    if (findOpen) closeFind()
    editor.current?.blur()
    Keyboard.dismiss()
    if (next === 'pdf') setEditing(false)
    setMode(next)
  }
  // Callers share the write in flight, so two saves never race each other.
  function save(): Promise<string | null> {
    writing.current ??= write().finally(() => {
      writing.current = null
    })
    return writing.current
  }
  async function write(): Promise<string | null> {
    for (;;) {
      const current = editState.current
      if (current.source === current.savedNote.source) return null
      const source = current.source
      setError(null)
      try {
        const saved = await saveNote(current.savedNote, source)
        const updated = { ...current.savedNote, ...saved, pdfHash: undefined }
        // Stay ahead of React so the next write compares against the file we just wrote.
        editState.current.savedNote = updated
        if (alive.current) setSavedNote(updated)
        onSave(updated)
      } catch (cause) {
        const message = errorText(cause)
        // The disk copy moved since savedNote (a tile append, an external
        // edit). A clean editor, or one already matching disk, adopts disk
        // and finishes. A diverged editor keeps the guard's error and its
        // edits; saving stays refused until the note is reopened.
        let fresh: Note | null = null
        try {
          fresh = await readNote(current.savedNote)
        } catch {
          fresh = null
        }
        if (fresh && alive.current) {
          const now = editState.current
          if (
            now.documentId === current.documentId &&
            now.savedNote.uri === current.savedNote.uri &&
            now.savedNote.source === current.savedNote.source
          ) {
            if (noteReload(fresh.source, now.savedNote.source, now.source) === 'adopt') {
              adoptDisk(fresh)
              continue
            }
          }
        }
        if (alive.current) setError(message)
        return message
      }
    }
  }
  function scheduleSave() {
    if (pendingSave.current) clearTimeout(pendingSave.current)
    pendingSave.current = setTimeout(() => {
      pendingSave.current = null
      void save()
    }, AUTO_SAVE_DELAY)
  }
  function flushSave(nextSource?: string): Promise<string | null> {
    if (pendingSave.current) {
      clearTimeout(pendingSave.current)
      pendingSave.current = null
    }
    if (nextSource !== undefined) editState.current.source = nextSource
    return save()
  }
  async function share() {
    if (!active || opening || sharing) return
    const epoch = ++shareEpoch.current
    const current = () => alive.current && shareEpoch.current === epoch
    setSharing(true)
    setOpeningPdf(false)
    setError(null)
    try {
      if (!(await Sharing.isAvailableAsync()))
        throw new Error('Sharing is not available on this device.')
      if (mode === 'source') {
        const uri = await prepareSource(savedNote, source)
        if (current())
          await Sharing.shareAsync(uri, {
            mimeType: 'application/octet-stream',
            dialogTitle: savedNote.title,
            UTI: 'public.data',
          })
      } else {
        const preview = await autoPdf.current()
        if (!current()) return
        const uri = await preparePdf({ ...savedNote, pdfUri: preview.uri })
        if (current())
          await Sharing.shareAsync(uri, {
            mimeType: 'application/pdf',
            dialogTitle: savedNote.title,
            UTI: 'com.adobe.pdf',
          })
      }
    } catch (cause) {
      if (current()) setError(errorText(cause))
    } finally {
      if (current()) setSharing(false)
    }
  }
  async function openNativePdf() {
    if (!active || opening || openingPdf || sharing) return
    const epoch = ++shareEpoch.current
    const current = () => alive.current && shareEpoch.current === epoch
    setOpeningPdf(true)
    setError(null)
    try {
      const preview = await autoPdf.current()
      if (!current()) return
      const uri = await preparePdf({ ...savedNote, pdfUri: preview.uri })
      if (!current()) return
      if (Platform.OS === 'android') {
        const content = await FileSystem.getContentUriAsync(uri)
        await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
          data: content,
          type: 'application/pdf',
          flags: 1,
        })
      } else {
        if (!(await Sharing.isAvailableAsync()))
          throw new Error('Opening PDFs is not available on this device.')
        await Sharing.shareAsync(uri, {
          mimeType: 'application/pdf',
          dialogTitle: savedNote.title,
          UTI: 'com.adobe.pdf',
        })
      }
    } catch (cause) {
      if (current()) setError(errorText(cause))
    } finally {
      if (current()) setOpeningPdf(false)
    }
  }
  function closeFind() {
    findSelectionPending.current = false
    setSelection(undefined)
    setFindOpen(false)
    setFocusFind(false)
    Keyboard.dismiss()
    editor.current?.blur()
  }
  function changeFind(value: string) {
    setFind(value)
    setMatchIndex(0)
    findSelectionPending.current = true
  }
  function moveMatch(direction: number) {
    // Deferred matches still describe the previous source, so navigation
    // recomputes against the current text instead of applying stale offsets.
    findSelectionPending.current = false
    const currentMatches = deferredSource === source ? matches : findSelections(source, find)
    if (!currentMatches.length) return
    const next =
      (Math.min(matchIndex, currentMatches.length - 1) + direction + currentMatches.length) %
      currentMatches.length
    setMatchIndex(next)
    setSelection(currentMatches[next])
  }

  // Back leaves Find before editing before the note, so the current step always closes first
  // instead of the note closing.
  function leave(fromEditor = editing) {
    if (findOpen) {
      closeFind()
      return
    }
    if (!fromEditor && !Keyboard.isVisible()) {
      dismiss.current()
      return
    }
    editor.current?.blur()
    Keyboard.dismiss()
  }

  // Show whatever PDF already exists instead of waiting for the next compile.
  const pdfUri = autoPdf.preview?.uri ?? null
  const pdfSource = useMemo(() => (pdfUri ? { uri: pdfUri } : null), [pdfUri])
  const onPdfError = useCallback((cause: Error) => setPdfError(errorText(cause)), [])
  const compileError = autoPdf.error
  const issues = autoPdf.diagnostics
  // Only the open note can be underlined. Issues from imports still show their
  // file in the popup, so pass them through with their path.
  const editorIssues = useMemo(
    () =>
      issues.map(({ path, ...issue }) => (path === savedNote.path ? issue : { ...issue, path })),
    [issues, savedNote.path]
  )
  const revealIndex = Math.max(
    0,
    issues.findIndex((issue) => issue.severity === 'error')
  )
  const firstIssue = issues[revealIndex]
  const failureHint = firstIssue
    ? firstIssue.path === savedNote.path
      ? 'Check the source for the error.'
      : `The error is in ${firstIssue.path}, line ${firstIssue.line}.`
    : compileError
  // In PDF mode the viewer also mounts before the first compile, so it can show the spinner
  // and have its webview booted by the time the PDF is ready.
  const showPdf = !pdfError && (!!autoPdf.preview || (mode === 'pdf' && !autoPdf.error))
  // A failure covers the page it replaced, so it rises over it instead of
  // appearing whole. A failure found while the source is open plays the rise
  // when the PDF is opened, not off-screen.
  const failureVisible = !!compileError && !pdfError && mode === 'pdf'
  const failureReveal = useSharedValue(0)
  useEffect(() => {
    if (!failureVisible) return
    failureReveal.value = 0
    failureReveal.value = timing(1, { duration: 200 })
  }, [failureReveal, failureVisible])
  const failureMotion = useAnimatedStyle(() => ({
    opacity: failureReveal.value,
    transform: [{ translateY: (1 - failureReveal.value) * 8 }],
  }))

  const pdfActionDisabled = mode === 'pdf' && (openingPdf || !!autoPdf.error || !!pdfError)
  const shareDisabled = opening || sharing || (mode === 'pdf' && (!!autoPdf.error || !!pdfError))

  return (
    <Screen
      onClose={close}
      onRequestClose={() => leave()}
      onDismissStart={() => {
        shareEpoch.current++
        setSharing(false)
        setOpeningPdf(false)
        void flushSave()
      }}
      visible={active}
      instantIn={instantIn}
      swipeBack
      dismissOnSwipe={!editing && !findOpen}
      dismissRef={dismiss}
    >
      <View style={s.screen}>
        {/* Android does not resize the window for the keyboard, so pad on both
            platforms. The offset is this screen's top safe-area padding. */}
        <KeyboardAvoidingView
          style={s.flex}
          enabled={active}
          behavior={keyboardBehavior}
          keyboardVerticalOffset={top}
        >
          <ErrorSlot
            message={error || openError || autoPdf.storageError}
            onDismiss={error ? () => setError(null) : undefined}
            style={s.errorInset}
          />
          <View
            style={[s.flex, s.contentClip]}
            onLayout={(event) => setContentWidth(event.nativeEvent.layout.width)}
          >
            {/* Under the source on purpose: the page keeps its place, so the
                viewer paints it before the slide instead of during it. */}
            <View style={StyleSheet.absoluteFill} {...inert(mode === 'pdf')}>
              {pdfError && (
                <View style={s.errorInset}>
                  <ErrorBanner title="PDF viewer failed" message={pdfError} />
                  <Action
                    label="Retry PDF"
                    onPress={() => {
                      setPdfError(null)
                      autoPdf.retry()
                    }}
                  />
                </View>
              )}
              {showPdf ? (
                <Pdf
                  source={pdfSource}
                  placeKey={documentId}
                  style={s.pdf}
                  active={active && mode === 'pdf' && !compileError}
                  onError={onPdfError}
                />
              ) : null}
              {compileError && !pdfError ? (
                <Reanimated.View
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                  style={[s.pdfFailure, failureMotion]}
                >
                  <Icon name="alert" size={30} color={colors.coral} />
                  <Text style={s.pdfFailureTitle}>PDF compilation failed</Text>
                  <Text numberOfLines={8} style={s.pdfFailureText}>
                    {failureHint}
                  </Text>
                  {issues.length > 0 && (
                    <Action
                      label="Check source"
                      onPress={() => {
                        switchMode('source')
                        // Let the source view become visible before revealing the error.
                        setTimeout(() => editor.current?.revealIssue(revealIndex), 50)
                      }}
                    />
                  )}
                </Reanimated.View>
              ) : null}
            </View>
            <Reanimated.View style={[s.sourcePane, sourceSlide]} {...inert(mode === 'source')}>
              {isRootTemplate(savedNote.path) && (
                <TemplateHint
                  onInsert={(placeholder) => editor.current?.insert(placeholder)}
                  disabled={opening}
                />
              )}
              <SourceEditor
                ref={editor}
                documentId={documentId}
                value={source}
                issues={editorIssues}
                onChangeText={(text) => {
                  setSource(text)
                  setSelection(undefined)
                  findSelectionPending.current = false
                  scheduleSave()
                }}
                selection={selection}
                editable={active && mode === 'source' && !opening}
                waitForKeyboardHide={!findOpen}
                onPainted={() => onPrepared(session)}
                onFocusChange={setEditing}
                onError={(message, fatal = true) => {
                  setError(message)
                  if (fatal) onPrepared(session)
                }}
                onSave={(text) => void flushSave(text)}
                onBack={leave}
              />
            </Reanimated.View>
            <View pointerEvents="none" style={s.noteContentFade}>
              <Fade id="note-content-fade" color={colors.paper} mid={0.15} />
            </View>
          </View>
          <View style={s.noteDockShell}>
            <View style={s.noteDock}>
              <BarButton
                label={findOpen ? 'Close find' : 'Close note'}
                onPress={() => (findOpen ? closeFind() : dismiss.current())}
                floating={false}
                icon="close"
              />
              {/* One track, two bars: the mode bar and the find field, so the
                  field slides in over the buttons instead of squeezing them. */}
              <View
                style={s.noteBarArea}
                onLayout={(event) => setBarArea(event.nativeEvent.layout.width)}
              >
                <Reanimated.View style={[s.noteBarTrack, barTrackStyle]}>
                  <View
                    style={[s.noteBarPanel, { width: barArea || '100%' }]}
                    {...inert(!findOpen)}
                  >
                    <PillTabs
                      options={NOTE_MODE_OPTIONS}
                      value={mode}
                      onSelect={switchMode}
                      style={s.noteSegments}
                      itemStyle={s.noteSegment}
                      textStyle={s.noteSegmentText}
                    />
                    <BarButton
                      label={mode === 'pdf' ? 'Open PDF in the device viewer' : 'Find in note'}
                      disabled={pdfActionDisabled}
                      floating={false}
                      onPress={() => {
                        if (mode === 'pdf') {
                          void openNativePdf()
                          return
                        }
                        editor.current?.blur()
                        setFocusFind(true)
                        setFindOpen(true)
                      }}
                    >
                      <IconFade
                        from="search"
                        to="maximize"
                        swapped={mode === 'pdf'}
                        size={24}
                        color={colors.ink}
                      />
                    </BarButton>
                    <BarButton
                      label={mode === 'source' ? 'Share Typst source' : 'Share PDF'}
                      disabled={shareDisabled}
                      floating={false}
                      onPress={() => void share()}
                      icon="share"
                      size={22}
                    />
                  </View>
                  <View style={[s.noteBarPanel, { width: barArea || '100%' }]} {...inert(findOpen)}>
                    <SearchBox
                      inputRef={findInput}
                      style={s.flex}
                      label="Find in source"
                      autoFocus={focusFind}
                      selectTextOnFocus
                      placeholder="Find in note"
                      value={find}
                      onChangeText={changeFind}
                      onSubmitEditing={() => moveMatch(1)}
                      action={
                        <View pointerEvents="box-none" style={s.findActions}>
                          <View pointerEvents="none">
                            <Ticker current={matchCurrent} total={matchCount} style={s.findCount} />
                          </View>
                          <IconButton
                            name="chevronUp"
                            label="Previous match"
                            onPress={() => moveMatch(-1)}
                            disabled={!matches.length}
                          />
                          <IconButton
                            name="chevronDown"
                            label="Next match"
                            onPress={() => moveMatch(1)}
                            disabled={!matches.length}
                          />
                        </View>
                      }
                    />
                  </View>
                </Reanimated.View>
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Screen>
  )
}

function TemplateHint({
  onInsert,
  disabled = false,
}: {
  onInsert: (placeholder: string) => void
  disabled?: boolean
}) {
  const s = useStyles()
  return (
    <View style={s.templateHint}>
      <Text style={s.templateHintText}>New notes start from template.typ.</Text>
      {[
        ['{{title}}', 'becomes the note title'],
        ['{{body}}', 'becomes the note body'],
      ].map(([placeholder, hint]) => (
        <View key={placeholder} style={s.placeholderRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Insert ${placeholder}`}
            disabled={disabled}
            onPress={() => onInsert(placeholder)}
            style={({ pressed }) => [
              s.placeholderChip,
              pressed && s.rowPressed,
              disabled && s.disabled,
            ]}
          >
            <Text style={s.placeholderText}>{placeholder}</Text>
          </Pressable>
          <Text style={s.placeholderHint}>{hint}</Text>
        </View>
      ))}
    </View>
  )
}
