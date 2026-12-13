import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  AppState,
  BackHandler,
  DeviceEventEmitter,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  Text,
  type TextInput,
  View,
} from 'react-native'
import Reanimated, { ReduceMotion, SlideInRight, SlideOutRight } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { BackGate } from '../back-gate'
import { type CompilerHandle, CompilerHost } from '../CompilerHost'
import { DEFAULT_TEMPLATE, isRootTemplate, type NoteSort, reconcileNotes } from '../core'
import { ErrorSlot } from '../ErrorBanner'
import { Icon } from '../icons'
import { NOTE_IMPORTED } from '../import-events'
import { loadVaultIndexSync, storeVaultIndex } from '../library-cache'
import type { VaultIndex } from '../library-index'
import type { FolderRowItem, FolderRowsCache, LibraryRow } from '../library-rows'
import { NoteSearch } from '../NoteSearch'
import {
  clearQuickAppendTarget,
  type QuickAppendTarget,
  readQuickAppendTarget,
  storeQuickAppendTarget,
} from '../quick-append-config'
import { SearchBox } from '../SearchBox'
import { parseSetupRoute } from '../setup-route'
import { loadSortSync, storeSort } from '../sort'
import { loadStarsSync, storeStars } from '../stars'
import { markStartup, reportStartup } from '../startup'
import { useTheme } from '../theme'
import type { Note, SearchResult, Vault } from '../types'
import { usePdfWorkspace } from '../usePdfWorkspace'
import { VaultSetup } from '../VaultSetup'
import {
  forgetVaultSelection,
  moveNoteToFolder,
  type NoteFolder,
  pickVault,
  readNote,
  readSavedVaultSync,
  type ScanStamps,
  scanVaultLibrary,
  type VaultScanProgress,
  vaultReachable,
} from '../vault'
import {
  emptyTrash,
  moveFolderToFolder,
  restoreFolder,
  restoreNote,
  type TrashedItem,
  type TrashedNote,
  trashFolder,
  trashNote,
} from '../vault-trash'
import { afterPaint, webRuntime } from '../web-runtime'
import { FolderSheet } from './FolderSheet'
import { buildLibraryViews } from './library-view'
import { Fade, SwapFaces } from './motion'
import { NewNote, type NoteDraft } from './NewNote'
import { NoteDetail } from './NoteDetail'
import { LibraryNotice, TrashNotice } from './notice'
import { Onboarding } from './Onboarding'
import { FolderChip, NoteCard, SearchResultRow } from './rows'
import { Settings } from './Settings'
import { SortSheet } from './SortSheet'
import {
  EMPTY_NOTES,
  errorText,
  type FolderEntry,
  folderName,
  keyboardBehavior,
  MARK_SIZE,
  type MovingItem,
  type NoteSession,
  type LibraryNotice as NoticeData,
  noteSorts,
  parentFolder,
  pendingMoveApplies,
  sameList,
  type TrashUndo,
  warmNote,
} from './shared'
import { useStyles } from './styles'
import { TemplateEditor } from './TemplateEditor'
import { EmptyState, inert } from './ui'

const MemoNoteDetail = memo(NoteDetail)
const MemoNoteSearch = memo(NoteSearch)
const MemoCompilerHost = memo(CompilerHost)

const folderIn = SlideInRight.duration(147).reduceMotion(ReduceMotion.System)
const folderOut = SlideOutRight.duration(147).reduceMotion(ReduceMotion.System)

const WARM_STEP_DELAY = 1500
const WARM_STEPS = 3

type LaunchLibrary = {
  vault: Vault | null
  index: VaultIndex | null
  stars: string[]
  error: string | null
}
const readLaunchLibrary = (): LaunchLibrary => {
  try {
    const vault = readSavedVaultSync()
    const library: LaunchLibrary = {
      vault,
      index: vault ? loadVaultIndexSync(vault) : null,
      stars: vault ? loadStarsSync(vault) : [],
      error: null,
    }
    markStartup('library')
    return library
  } catch (cause) {
    markStartup('library')
    return { vault: null, index: null, stars: [], error: errorText(cause) }
  }
}

export function Library({ onReady, dateRevision }: { onReady: () => void; dateRevision: number }) {
  const s = useStyles()
  const { top, right, bottom, left } = useSafeAreaInsets()
  const { colors } = useTheme()
  const [launch] = useState(readLaunchLibrary)
  const cachedRows =
    !!launch.index && (launch.index.notes.length > 0 || launch.index.folders.length > 1)
  const [vault, setVault] = useState<Vault | null>(launch.vault)
  const [quickTarget, setQuickTarget] = useState<QuickAppendTarget | null>(() => {
    try {
      return readQuickAppendTarget()
    } catch {
      return null
    }
  })
  const [notes, setNotes] = useState<Note[]>(launch.index?.notes ?? EMPTY_NOTES)
  const [folders, setFolders] = useState<string[]>(launch.index?.folders ?? [''])
  const notesRef = useRef(notes)
  notesRef.current = notes
  const foldersRef = useRef(folders)
  foldersRef.current = folders
  const [folder, setFolder] = useState('')
  const [folderStack, setFolderStack] = useState<string[]>([''])
  const [startupReady, setStartupReady] = useState(launch.vault === null || cachedRows)
  const [scanning, setScanning] = useState(false)
  const [setup, setSetup] = useState<VaultScanProgress | null>(null)
  const [setupDone, setSetupDone] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(launch.error)
  const [saveError, setSaveError] = useState<{ uri: string; message: string } | null>(null)
  const [trashError, setTrashError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const queryRef = useRef(query)
  queryRef.current = query
  const [sort, setSort] = useState<NoteSort>(loadSortSync)
  const [sortOpen, setSortOpen] = useState(false)
  const [selected, setSelected] = useState<NoteSession | null>(null)
  const [prepared, setPrepared] = useState<NoteSession | null>(null)
  const pendingNote = useRef<NoteSession | null>(null)
  const openingScreen = useRef<'note' | 'new' | 'move' | 'settings' | null>(null)
  const libraryVisibleRef = useRef(true)
  const [backGate] = useState(() => new BackGate())
  const backFrame = useRef<number | null>(null)
  const noteSession = useRef(0)
  const detailNoteUri = useRef('')
  const openingStarted = useRef<{ session: number; at: number } | null>(null)
  const noticeSession = useRef(0)
  const skippedReport = useRef('')
  const [creating, setCreating] = useState(false)
  const [failedCreate, setFailedCreate] = useState<
    (NoteDraft & { message: string; id: number }) | null
  >(null)
  const failedCreateId = useRef(0)
  const templateSave = useRef<{
    previous: string
    revert: (source: string) => void
    vault: string
  } | null>(null)
  const [templateEditor, setTemplateEditor] = useState<{
    source: string
    onSaved: (source: string) => void
  } | null>(null)
  const creatingRef = useRef(false)
  creatingRef.current = creating
  const [moving, setMoving] = useState<MovingItem | null>(null)
  const [notice, setNotice] = useState<NoticeData | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    'interface' | 'library' | 'about' | undefined
  >(undefined)
  const [settingsRouteNonce, setSettingsRouteNonce] = useState(0)
  const [stars, setStars] = useState<string[]>(launch.stars)
  const starsRef = useRef(stars)
  starsRef.current = stars
  const starsReady = useRef(launch.vault !== null)
  const [trashNotice, setTrashNotice] = useState<{ id: number; title: string } | null>(null)
  const [trashUndo, setTrashUndo] = useState<TrashUndo | null>(null)
  const undoingTrash = useRef(false)
  const trashNoticeId = useRef(0)
  const trashQueue = useRef<Promise<void>>(Promise.resolve())
  const trashing = useRef(new Set<string>())
  const settledTrash = useRef<string[]>([])
  const [templateCache, setTemplateCache] = useState<{ vault: string; source: string } | null>(null)
  const templateVersion = useRef(0)
  const compiler = useRef<CompilerHandle>(null)
  const generation = useRef(0)
  const mounted = useRef(true)
  const scanningRef = useRef(false)
  const scanStamps = useRef<{ uri: string; stamps: ScanStamps } | null>(null)
  const pendingRefresh = useRef<Vault | null>(null)
  const scanDuration = useRef(0)
  const lastScanEnd = useRef(0)
  const writtenIndex = useRef<{ vault: string; notes: Note[]; folders: string[] } | null>(null)
  const vaultRef = useRef<Vault | null>(launch.vault)
  const busy = useRef(false)
  const modalWasOpen = useRef(false)
  const vaultWasOpen = useRef(false)
  const foreground = useRef(AppState.currentState === 'active')
  busy.current = picking
  const [warm, setWarm] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const initialScan = useRef<{ vault: Vault; quiet: boolean } | null>(
    cachedRows && launch.vault ? { vault: launch.vault, quiet: true } : null
  )
  useLayoutEffect(() => {
    markStartup('commit')
  }, [])

  const isTrashing = useCallback((path: string) => {
    for (const target of trashing.current) {
      if (path === target || path.startsWith(`${target}/`)) return true
    }
    return false
  }, [])

  const dropVault = useCallback(async () => {
    generation.current++
    scanningRef.current = false
    pendingRefresh.current = null
    trashing.current.clear()
    settledTrash.current = []
    starsReady.current = false
    vaultRef.current = null
    scanStamps.current = null
    pendingNote.current = null
    openingScreen.current = null
    setVault(null)
    setNotes([])
    setFolders([''])
    setStars([])
    setFolder('')
    setFolderStack([''])
    setSelected(null)
    setPrepared(null)
    setCreating(false)
    setMoving(null)
    setSettingsOpen(false)
    setSortOpen(false)
    setTrashNotice(null)
    setTrashUndo(null)
    setTemplateCache(null)
    setSetup(null)
    setSetupDone(false)
    setScanning(false)
    setStartupReady(true)
    setQuery('')
    setError(null)
    setTrashError(null)
    setActionError(null)
    templateSave.current = null
    await forgetVaultSelection().catch(() => {})
  }, [])

  const index = useCallback(
    async (target: Vault, options?: { quiet?: boolean }) => {
      if (scanningRef.current) {
        pendingRefresh.current = target
        return
      }
      const quiet = options?.quiet === true
      const templateVersionAtStart = templateVersion.current
      const started = performance.now()
      let firstBatch = true
      let lastProgress = 0
      let completed = false
      const request = ++generation.current
      scanningRef.current = true
      for (const path of settledTrash.current) trashing.current.delete(path)
      settledTrash.current = []
      if (!quiet) {
        setScanning(true)
        setError(null)
        setSetupDone(false)
        setSetup({ stage: 'folders', folders: 1, notes: 0, done: 0, path: '' })
      }
      if (scanStamps.current?.uri !== target.uri)
        scanStamps.current = { uri: target.uri, stamps: new Map() }
      const stamps = scanStamps.current.stamps
      try {
        const result = await scanVaultLibrary(
          target,
          quiet
            ? undefined
            : (progress) => {
                if (!mounted.current || request !== generation.current) return
                const now = performance.now()
                if (progress.done < progress.notes && now - lastProgress < 100) return
                lastProgress = now
                setSetup(progress)
              },
          () => !mounted.current || request !== generation.current,
          quiet
            ? undefined
            : (partial, partialFolders) => {
                if (mounted.current && request === generation.current) {
                  if (__DEV__ && firstBatch) {
                    console.info(
                      `[performance] First notes: ${Math.round(performance.now() - started)} ms`
                    )
                    firstBatch = false
                  }
                  const visible = partial.filter((note) => !isTrashing(note.path))
                  setNotes((previous) => (sameList(previous, visible) ? previous : visible))
                  const scanned = partialFolders.filter((path) => !isTrashing(path))
                  setFolders((previous) => (sameList(previous, scanned) ? previous : scanned))
                  if (visible.length > 0) setStartupReady(true)
                }
              },
          stamps
        )
        if (mounted.current && request === generation.current) {
          const scannedNotes = result.notes.filter((note) => !isTrashing(note.path))
          const scannedFolders = result.folders.filter((path) => !isTrashing(path))
          setNotes((previous) => reconcileNotes(previous, scannedNotes))
          setFolders((previous) => (sameList(previous, scannedFolders) ? previous : scannedFolders))
          const refreshSession = (session: NoteSession | null) => {
            if (!session) return session
            const fresh = scannedNotes.find((note) => note.uri === session.note.uri)
            return fresh && fresh.source !== session.note.source
              ? { ...session, note: fresh, openError: undefined }
              : session
          }
          setSelected((current) => refreshSession(current))
          setPrepared((current) => refreshSession(current))
          if (templateVersion.current === templateVersionAtStart) {
            const templates = scannedNotes.filter((note) => isRootTemplate(note.path))
            const folder = scannedFolders.some(isRootTemplate)
            const skippedTemplate = result.skipped.some((path) => isRootTemplate(path))
            if (folder || templates.length > 1 || skippedTemplate) setTemplateCache(null)
            else if (!creatingRef.current)
              setTemplateCache((previous) => {
                const source = templates[0]?.source ?? DEFAULT_TEMPLATE
                return previous?.vault === target.uri && previous.source === source
                  ? previous
                  : { vault: target.uri, source }
              })
          }
          setError(null)
          const skippedReportKey = `${target.uri}\n${result.skipped.join('\n')}`
          if (skippedReportKey !== skippedReport.current) {
            skippedReport.current = skippedReportKey
            if (result.skipped.length > 0) {
              const count = result.skipped.length
              setNotice({
                id: ++noticeSession.current,
                icon: 'fileAlert',
                title: `${count} note${count === 1 ? '' : 's'} could not be read`,
                body: result.skipped.slice(0, 3).join(', '),
              })
            }
          }
          if (__DEV__)
            console.info(
              `[performance] Vault scan: ${result.notes.length} notes in ${Math.round(performance.now() - started)} ms`
            )
          completed = true
        }
      } catch (cause) {
        if (!mounted.current || request !== generation.current) return
        const reachable = await vaultReachable(target)
        if (!mounted.current || request !== generation.current) return
        if (reachable) setError(errorText(cause))
        else if (!modalWasOpen.current) await dropVault()
      } finally {
        scanDuration.current = performance.now() - started
        lastScanEnd.current = performance.now()
        if (mounted.current && request === generation.current) {
          scanningRef.current = false
          const pending = pendingRefresh.current
          pendingRefresh.current = null
          if (pending) void index(pending, { quiet: true })
          if (!quiet) {
            setScanning(false)
            if (completed) setSetupDone(true)
            else {
              setSetup(null)
              setSetupDone(false)
            }
          }
        }
      }
    },
    [dropVault, isTrashing]
  )

  const quietScan = useCallback(() => {
    const target = vaultRef.current
    if (!target || scanningRef.current || busy.current) return
    if (!foreground.current) return
    return index(target, { quiet: true })
  }, [index])

  useLayoutEffect(() => {
    if (!startupReady) return
    markStartup('reveal')
  }, [startupReady])

  useEffect(() => {
    if (!startupReady) return
    const cancel = afterPaint(() => {
      markStartup('paint')
      markStartup('visible')
      reportStartup()
      onReady()
      setRevealed(true)
    })
    return cancel
  }, [startupReady, onReady])

  const idle = !selected && !creating && !moving && !settingsOpen && !sortOpen && !query
  useEffect(() => {
    if (!revealed || !idle || warm >= WARM_STEPS) return
    const timer = setTimeout(() => setWarm((step) => step + 1), WARM_STEP_DELAY)
    return () => clearTimeout(timer)
  }, [idle, revealed, warm])

  useEffect(() => {
    if (query) setWarm((step) => Math.max(step, 2))
  }, [query])
  useEffect(() => {
    if (selected || prepared) setWarm((step) => Math.max(step, 1))
  }, [selected, prepared])

  const noteWarm = warm >= 1
  const searchWarm = warm >= 2
  const scanWarm = warm >= WARM_STEPS

  useEffect(() => {
    mounted.current = true
    if (launch.vault && !cachedRows) {
      void index(launch.vault).finally(() => {
        if (mounted.current) setStartupReady(true)
      })
    }
    return () => {
      mounted.current = false
      generation.current++
    }
  }, [index, launch.vault, cachedRows])

  useEffect(() => {
    if (!scanWarm) return
    const pending = initialScan.current
    if (!pending) return
    initialScan.current = null
    void index(pending.vault, { quiet: pending.quiet })
  }, [scanWarm, index])

  useEffect(() => {
    foreground.current = AppState.currentState === 'active'
    const listener = AppState.addEventListener('change', (state) => {
      foreground.current = state === 'active'
      if (state === 'active') void quietScan()
    })
    return () => listener.remove()
  }, [quietScan])

  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(NOTE_IMPORTED, () => {
      const target = vaultRef.current
      if (target) void index(target, { quiet: true })
    })
    return () => subscription.remove()
  }, [index])

  useEffect(() => {
    const target = vaultRef.current
    if (!target || !starsReady.current) return
    const timer = setTimeout(() => {
      void storeStars(target, stars).catch(() => {})
    }, 300)
    return () => clearTimeout(timer)
  }, [stars])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    const run = async () => {
      if (cancelled) return
      const wait = Math.max(15_000, scanDuration.current * 2)
      const sinceLast = performance.now() - lastScanEnd.current
      if (sinceLast < wait) {
        timer = setTimeout(run, wait - sinceLast)
        return
      }
      await quietScan()
      if (cancelled) return
      timer = setTimeout(run, Math.max(15_000, scanDuration.current * 2))
    }
    timer = setTimeout(run, 15_000)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [quietScan])

  useEffect(() => {
    const vaultOpen = !!selected || creating || !!moving
    if (vaultWasOpen.current && !vaultOpen) void quietScan()
    vaultWasOpen.current = vaultOpen
    modalWasOpen.current = vaultOpen || settingsOpen || sortOpen
  }, [selected, creating, moving, settingsOpen, sortOpen, quietScan])

  async function chooseVault() {
    if (picking || backGate.blockOpening()) return
    Keyboard.dismiss()
    setPicking(true)
    setError(null)
    setSaveError(null)
    setTrashError(null)
    setActionError(null)
    templateSave.current = null
    try {
      const next = await pickVault()
      if (!mounted.current) return
      if (!next) {
        if (!vaultRef.current) setError('No folder was selected. Choose a folder to get started.')
        return
      }
      generation.current++
      scanningRef.current = false
      starsReady.current = false
      folderRows.current.clear()
      if (vaultRef.current?.uri !== next.uri) {
        trashing.current.clear()
        settledTrash.current = []
        setSortOpen(false)
        setTrashNotice(null)
        setTrashUndo(null)
        try {
          if (readQuickAppendTarget()?.vaultUri !== next.uri) {
            void clearQuickAppendTarget().catch(() => {})
            setQuickTarget(null)
          }
        } catch {
          void clearQuickAppendTarget().catch(() => {})
          setQuickTarget(null)
        }
      }
      setVault(next)
      vaultRef.current = next
      setNotes([])
      setFolders([''])
      setStars([])
      setFolder('')
      setFolderStack([''])
      setTemplateCache(null)
      setMoving(null)
      setNotice(null)
      setTrashError(null)
      setActionError(null)
      templateSave.current = null
      setPrepared(null)
      pendingNote.current = null
      openingScreen.current = null
      setSetupDone(false)
      setSetup({ stage: 'folders', folders: 1, notes: 0, done: 0, path: '' })
      const cached = loadVaultIndexSync(next)
      if (!mounted.current) return
      const cachedNotes = (cached?.notes ?? []).filter((note) => !isTrashing(note.path))
      const cachedFolders = cached ? cached.folders.filter((path) => !isTrashing(path)) : ['']
      setNotes(cachedNotes)
      setFolders(cachedFolders)
      const cachedRows = cachedNotes.length > 0 || cachedFolders.length > 1
      if (cachedRows) {
        setSetup(null)
        setSetupDone(false)
      }
      setStars(loadStarsSync(next))
      starsReady.current = true
      if (!mounted.current) return
      setQuery('')
      void index(next, { quiet: cachedRows })
    } catch (cause) {
      if (mounted.current) {
        setError(errorText(cause))
        setSetup(null)
        setSetupDone(false)
      }
    } finally {
      if (mounted.current) setPicking(false)
    }
  }

  const deferredQuery = useDeferredValue(query)
  const [searchResults, setResults] = useState<SearchResult[]>([])
  const searchFailure = useRef<string | null>(null)
  const [searchPending, setSearchPending] = useState(false)
  const searchBusy = searchPending || deferredQuery !== query
  const notesByUri = useMemo(() => new Map(notes.map((note) => [note.uri, note])), [notes])
  const results = useMemo(
    () =>
      searchResults.flatMap((result) => {
        const note = notesByUri.get(result.note.uri)
        return note ? [{ ...result, note }] : []
      }),
    [notesByUri, searchResults]
  )
  const isSearching = query.trim().length > 0
  const sortOption =
    noteSorts.find((option) => option.ascValue === sort || option.descValue === sort) ??
    noteSorts[0]
  const sortLabel = `${sortOption.label}, ${sort === sortOption.ascValue ? sortOption.ascending : sortOption.descending}`
  useEffect(() => {
    if (!isSearching) setResults((current) => (current.length ? [] : current))
  }, [isSearching])
  const searchInput = useRef<React.ComponentRef<typeof TextInput>>(null)
  useEffect(() => {
    const listener = Keyboard.addListener('keyboardDidHide', () => searchInput.current?.blur())
    return () => listener.remove()
  }, [])
  const notesByFolder = useMemo(() => {
    const map = new Map<string, Note[]>()
    for (const note of notes) {
      const parent = parentFolder(note.path)
      const list = map.get(parent)
      if (list) list.push(note)
      else map.set(parent, [note])
    }
    return map
  }, [notes])
  const foldersByParent = useMemo(() => {
    const map = new Map<string, FolderRowItem[]>()
    for (const path of folders) {
      if (!path) continue
      const parent = parentFolder(path)
      const item: FolderRowItem = { kind: 'folder', path, name: folderName(path) }
      const list = map.get(parent)
      if (list) list.push(item)
      else map.set(parent, [item])
    }
    return map
  }, [folders])
  const starPaths = useMemo(() => new Set(stars), [stars])
  const noteCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const note of notes) {
      let path = parentFolder(note.path)
      while (true) {
        counts.set(path, (counts.get(path) ?? 0) + 1)
        if (!path) break
        path = parentFolder(path)
      }
    }
    return counts
  }, [notes])
  const folderRows = useRef<FolderRowsCache>(new Map())
  const folderViews = useMemo(
    () =>
      buildLibraryViews(
        folderStack,
        folder,
        foldersByParent,
        notesByFolder,
        starPaths,
        folderRows.current,
        sort
      ),
    [starPaths, folder, folderStack, foldersByParent, notesByFolder, sort]
  )
  const clearSearch = useCallback(() => {
    if (!queryRef.current) return
    setQuery('')
  }, [])
  const stopIndex = useCallback(() => {
    generation.current++
    scanningRef.current = false
    setScanning(false)
    setSetup(null)
    setSetupDone(false)
  }, [])
  const finishSetup = useCallback(() => {
    setSetup(null)
    setSetupDone(false)
  }, [])
  const goToFolder = useCallback(
    (path: string) => {
      if (path === folder || backGate.blockOpening()) return
      Keyboard.dismiss()
      searchInput.current?.blur()
      stopIndex()
      setFolderStack((stack) => {
        const index = stack.lastIndexOf(path)
        return index >= 0 ? stack.slice(0, index + 1) : [...stack, path]
      })
      setFolder(path)
    },
    [backGate, folder, stopIndex]
  )
  const toggleStar = useCallback((path: string) => {
    setStars((previous) =>
      previous.includes(path) ? previous.filter((item) => item !== path) : [...previous, path]
    )
  }, [])
  const enqueue = useCallback(
    (
      target: Vault,
      task: () => Promise<TrashedNote>,
      trashed: {
        noticeId: number
        path: string
        stars: string[]
        notes: Note[]
        folders: string[]
      },
      moving: MovingItem
    ) => {
      let settle: (value: TrashedNote | null) => void = () => {}
      const result = new Promise<TrashedNote | null>((resolve) => {
        settle = resolve
      })
      setTrashUndo({
        noticeId: trashed.noticeId,
        item: moving,
        stars: trashed.stars,
        notes: trashed.notes,
        folders: trashed.folders,
        result,
      })
      trashQueue.current = trashQueue.current.then(async () => {
        try {
          const stored = await task()
          settle(stored)
          if (vaultRef.current?.uri === target.uri) settledTrash.current.push(trashed.path)
        } catch (cause) {
          settle(null)
          if (vaultRef.current?.uri === target.uri) trashing.current.delete(trashed.path)
          if (!mounted.current || vaultRef.current?.uri !== target.uri) return
          setTrashNotice((current) => (current?.id === trashed.noticeId ? null : current))
          setTrashUndo((current) => (current?.noticeId === trashed.noticeId ? null : current))
          if (trashed.stars.length > 0) {
            setStars((previous) => [
              ...previous,
              ...trashed.stars.filter((path) => !previous.includes(path)),
            ])
          }
          const failure = errorText(cause)
          await index(target, { quiet: true })
          if (!mounted.current || vaultRef.current?.uri !== target.uri) return
          setError(failure)
        }
      })
    },
    [index]
  )
  const trashFolderHere = useCallback(
    (target: Vault, item: { kind: 'folder'; entry: FolderEntry }) => {
      const { entry } = item
      const prefix = `${entry.path}/`
      const inside = (path: string) => path === entry.path || path.startsWith(prefix)
      const removedStars = starsRef.current.filter(inside)
      const removedNotes = notesRef.current.filter((note) => inside(note.path))
      const removedFolders = foldersRef.current.filter(inside)
      setNotes((previous) => previous.filter((note) => !inside(note.path)))
      setFolders((previous) => previous.filter((path) => !inside(path)))
      setStars((previous) => previous.filter((path) => !inside(path)))
      setPrepared((current) => (current && inside(current.note.path) ? null : current))
      setSelected((current) => (current && inside(current.note.path) ? null : current))
      if (pendingNote.current && inside(pendingNote.current.note.path)) {
        pendingNote.current = null
      }
      const notice = { id: ++trashNoticeId.current, title: entry.name }
      setTrashNotice(notice)
      trashing.current.add(entry.path)
      enqueue(
        target,
        () => trashFolder(target, entry.path),
        {
          noticeId: notice.id,
          path: entry.path,
          stars: removedStars,
          notes: removedNotes,
          folders: removedFolders,
        },
        item
      )
    },
    [enqueue]
  )
  const trashNoteHere = useCallback(
    (target: Vault, item: { kind: 'note'; result: SearchResult }) => {
      const { note } = item.result
      const removedStars = starsRef.current.filter((path) => path === note.path)
      if (isRootTemplate(note.path)) {
        templateVersion.current += 1
        setTemplateCache(null)
      }
      setNotes((previous) => previous.filter((item) => item.uri !== note.uri))
      setStars((previous) => previous.filter((path) => path !== note.path))
      setPrepared((current) => (current?.note.uri === note.uri ? null : current))
      setSelected((current) => (current?.note.uri === note.uri ? null : current))
      if (pendingNote.current?.note.uri === note.uri) pendingNote.current = null
      const notice = { id: ++trashNoticeId.current, title: note.title }
      setTrashNotice(notice)
      trashing.current.add(note.path)
      enqueue(
        target,
        () => trashNote(target, note),
        {
          noticeId: notice.id,
          path: note.path,
          stars: removedStars,
          notes: [note],
          folders: [],
        },
        item
      )
    },
    [enqueue]
  )
  const moveToTrash = useCallback(
    (item: MovingItem) => {
      const target = vaultRef.current
      if (!target) return
      stopIndex()
      setError(null)
      if (item.kind === 'folder') trashFolderHere(target, item)
      else trashNoteHere(target, item)
    },
    [stopIndex, trashFolderHere, trashNoteHere]
  )
  const undoLastTrash = useCallback(() => {
    const pending = trashUndo
    const target = vaultRef.current
    if (!pending || !target || undoingTrash.current) return
    undoingTrash.current = true
    setError(null)
    const original =
      pending.item.kind === 'note' ? pending.item.result.note.path : pending.item.entry.path
    trashing.current.delete(original)
    settledTrash.current = settledTrash.current.filter((path) => path !== original)
    setNotes((previous) => {
      const next = new Map(previous.map((note) => [note.uri, note]))
      for (const note of pending.notes) next.set(note.uri, note)
      return [...next.values()].sort((a, b) => a.path.localeCompare(b.path))
    })
    if (pending.folders.length > 0) {
      setFolders((previous) =>
        [...new Set([...previous, ...pending.folders])].sort((a, b) => a.localeCompare(b))
      )
    }
    if (pending.stars.length > 0) {
      setStars((previous) => [...new Set([...previous, ...pending.stars])])
    }
    setTrashUndo(null)
    setTrashNotice(null)
    trashQueue.current = trashQueue.current
      .then(async () => {
        const trashed = await pending.result
        if (!trashed) {
          await index(target, { quiet: true })
          return
        }
        if (pending.item.kind === 'note') await restoreNote(target, trashed, original)
        else await restoreFolder(target, trashed, original)
        if (vaultRef.current?.uri === target.uri) await index(target, { quiet: true })
      })
      .catch((cause) => {
        if (!mounted.current || vaultRef.current?.uri !== target.uri) return
        if (pending.stars.length > 0) {
          setStars((previous) => previous.filter((path) => !pending.stars.includes(path)))
        }
        setError(errorText(cause))
        void index(target, { quiet: true })
      })
      .finally(() => {
        undoingTrash.current = false
      })
  }, [index, trashUndo])
  const restoreTrashed = useCallback(
    async (item: TrashedItem) => {
      const target = vaultRef.current
      if (!target) throw new Error('No folder is open.')
      stopIndex()
      const trashed = { uri: item.uri, path: item.path }
      try {
        if (item.directory) await restoreFolder(target, trashed, item.originalPath)
        else await restoreNote(target, trashed, item.originalPath)
      } catch (cause) {
        if (mounted.current && vaultRef.current?.uri === target.uri) setTrashError(errorText(cause))
        throw cause
      }
      void index(target, { quiet: true })
    },
    [index, stopIndex]
  )
  const emptyTrashNow = useCallback(() => {
    const target = vaultRef.current
    setTrashUndo(null)
    setTrashNotice(null)
    setTrashError(null)
    if (!target) return Promise.resolve()
    const emptied = trashQueue.current.then(() => emptyTrash(target))
    trashQueue.current = emptied.catch((cause) => {
      if (!mounted.current || vaultRef.current?.uri !== target.uri) return
      setTrashError(errorText(cause))
    })
    return emptied
  }, [])
  const settleBack = useCallback(
    (exit: boolean, drain = true) => {
      if (!backGate.begin(exit)) return
      if (!drain) {
        if (backGate.finish()) BackHandler.exitApp()
        return
      }
      backFrame.current = requestAnimationFrame(() => {
        backFrame.current = requestAnimationFrame(() => {
          backFrame.current = null
          if (backGate.finish()) BackHandler.exitApp()
        })
      })
    },
    [backGate]
  )
  useLayoutEffect(() => {
    const cancelOpening = () => {
      if (!openingScreen.current) return false
      openingScreen.current = null
      stopIndex()
      pendingNote.current = null
      setSelected(null)
      setCreating(false)
      setMoving(null)
      setSettingsOpen(false)
      return true
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!libraryVisibleRef.current) return false
      if (cancelOpening()) settleBack(false)
      else if (queryRef.current) {
        clearSearch()
        settleBack(false)
      } else if (folder) {
        goToFolder(parentFolder(folder))
        settleBack(false)
      } else settleBack(true)
      return true
    })
    return () => subscription.remove()
  }, [clearSearch, folder, goToFolder, settleBack, stopIndex])
  useLayoutEffect(
    () => () => {
      if (backFrame.current !== null) cancelAnimationFrame(backFrame.current)
      backGate.cancel()
    },
    [backGate]
  )
  const prepareNote = useCallback((result: SearchResult) => {
    Keyboard.dismiss()
    const next = { ...result, session: ++noteSession.current }
    openingStarted.current = { session: next.session, at: performance.now() }
    pendingNote.current = next
    setPrepared(next)
    return next
  }, [])
  const editorPrepared = useCallback((session: number) => {
    const started = openingStarted.current
    if (started?.session === session) {
      if (__DEV__)
        console.info(
          `[performance] Note editor ready: ${(performance.now() - started.at).toFixed(1)} ms`
        )
      openingStarted.current = null
    }
  }, [])
  const openNote = useCallback(
    async (result: SearchResult) => {
      if (backGate.blockOpening()) return
      openingScreen.current = 'note'
      const next =
        pendingNote.current?.note.uri === result.note.uri
          ? pendingNote.current
          : prepareNote(result)
      pendingNote.current = null
      stopIndex()
      Keyboard.dismiss()
      let request = generation.current
      setSelected({ ...next, opening: true })
      try {
        let note: Note
        while (true) {
          note = await readNote(result.note)
          if (!mounted.current) return
          if (request === generation.current) break
          request = generation.current
        }
        scanStamps.current?.stamps.delete(note.uri)
        setNotes((previous) =>
          previous.some((item) => item.uri === note.uri && item !== note)
            ? previous.map((item) => (item.uri === note.uri ? note : item))
            : previous
        )
        setPrepared((current) =>
          current?.session === next.session ? { ...current, note } : current
        )
        setSelected((current) =>
          current?.session === next.session ? { ...current, note, opening: false } : current
        )
      } catch (cause) {
        if (mounted.current) {
          const message = errorText(cause)
          const current = request === generation.current
          if (current) setError(message)
          setSelected((selected) =>
            selected?.session === next.session
              ? { ...selected, opening: false, openError: current ? message : selected.openError }
              : selected
          )
        }
      }
    },
    [backGate, prepareNote, stopIndex]
  )
  const updateNote = useCallback(
    (note: Note) => {
      stopIndex()
      scanStamps.current?.stamps.delete(note.uri)
      if (vault && isRootTemplate(note.path)) {
        templateVersion.current += 1
        setTemplateCache({ vault: vault.uri, source: note.source })
      }
      setNotes((previous) => previous.map((item) => (item.uri === note.uri ? note : item)))
      setPrepared((current) => (current?.note.uri === note.uri ? { ...current, note } : current))
      setSelected((current) =>
        current?.note.uri === note.uri ? { ...current, note, openError: undefined } : current
      )
      setError(null)
      setSaveError((current) => (current?.uri === note.uri ? null : current))
    },
    [stopIndex, vault]
  )
  const showNotice = useCallback(
    (icon: NoticeData['icon'], title: string, body?: string) =>
      setNotice({ id: ++noticeSession.current, icon, title, body }),
    []
  )
  const startMove = useCallback(
    (item: MovingItem) => {
      if (backGate.blockOpening()) return
      Keyboard.dismiss()
      openingScreen.current = 'move'
      setMoving(item)
    },
    [backGate]
  )
  const movePending = useRef<{
    item: MovingItem
    vault: Vault
    notes: Note[]
    folders: string[]
    stars: string[]
    template: { vault: string; source: string } | null
    originalPath: string
    predictedPath: string
  } | null>(null)
  type PendingMove = NonNullable<typeof movePending.current>
  const applyMove = useCallback(
    (destination: string) => {
      const item = moving
      const target = vaultRef.current
      if (!item || !target) return
      stopIndex()
      const snapshot = {
        vault: target,
        notes: notesRef.current,
        folders: foldersRef.current,
        stars: starsRef.current,
        template: templateCache,
      }
      if (item.kind === 'note') {
        const result = item.result
        const movedPath = destination
          ? `${destination}/${folderName(result.note.path)}`
          : folderName(result.note.path)
        movePending.current = {
          item,
          ...snapshot,
          originalPath: result.note.path,
          predictedPath: movedPath,
        }
        trashing.current.add(result.note.path)
        if (isRootTemplate(result.note.path) || isRootTemplate(movedPath)) {
          templateVersion.current += 1
          setTemplateCache(null)
        }
        setNotes((previous) =>
          previous
            .map((note) =>
              note.uri === result.note.uri
                ? {
                    ...note,
                    path: movedPath,
                    pdfUri: undefined,
                    pdfHash: undefined,
                    sharedHash: undefined,
                  }
                : note
            )
            .sort((a, b) => a.path.localeCompare(b.path))
        )
        setStars((previous) =>
          previous.map((path) => (path === result.note.path ? movedPath : path))
        )
        setPrepared((current) => (current?.note.uri === result.note.uri ? null : current))
        setSelected((current) => (current?.note.uri === result.note.uri ? null : current))
        if (pendingNote.current?.note.uri === result.note.uri) pendingNote.current = null
        showNotice('folderOpen', 'Note moved', movedPath)
        return movePending.current
      }
      const entry = item.entry
      const movedPath = destination ? `${destination}/${entry.name}` : entry.name
      movePending.current = {
        item,
        ...snapshot,
        originalPath: entry.path,
        predictedPath: movedPath,
      }
      trashing.current.add(entry.path)
      const prefix = `${entry.path}/`
      const inside = (path: string) => path === entry.path || path.startsWith(prefix)
      const shifted = (path: string) => `${movedPath}${path.slice(entry.path.length)}`
      setNotes((previous) =>
        previous
          .map((note) =>
            inside(note.path)
              ? {
                  ...note,
                  path: shifted(note.path),
                  pdfUri: undefined,
                  pdfHash: undefined,
                  sharedHash: undefined,
                }
              : note
          )
          .sort((a, b) => a.path.localeCompare(b.path))
      )
      setFolders((previous) =>
        previous
          .map((path) => (inside(path) ? shifted(path) : path))
          .sort((a, b) => a.localeCompare(b))
      )
      setStars((previous) => previous.map((path) => (inside(path) ? shifted(path) : path)))
      setPrepared((current) => (current && inside(current.note.path) ? null : current))
      setSelected((current) => (current && inside(current.note.path) ? null : current))
      if (pendingNote.current && inside(pendingNote.current.note.path)) pendingNote.current = null
      showNotice('folderOpen', 'Folder moved', movedPath)
      return movePending.current
    },
    [moving, showNotice, stopIndex, templateCache]
  )
  const runMove = useCallback(async (destination: string, token: unknown) => {
    const pending = token as PendingMove | null
    if (!pending) throw new Error('This item is no longer available.')
    const target = pending.vault
    const { item } = pending
    if (item.kind === 'note') {
      const result = item.result
      const moved = await moveNoteToFolder(target, result.note, destination)
      if (!mounted.current) return
      if (!pendingMoveApplies(pending.vault, vaultRef.current)) {
        if (movePending.current === pending) movePending.current = null
        return
      }
      setNotes((previous) =>
        previous
          .map((note) => (note.uri === result.note.uri ? moved : note))
          .sort((a, b) => a.path.localeCompare(b.path))
      )
      if (moved.path !== pending.predictedPath)
        setStars((previous) =>
          previous.map((path) => (path === pending.predictedPath ? moved.path : path))
        )
    } else {
      const entry = item.entry
      const moved = await moveFolderToFolder(target, entry.path, destination)
      if (!mounted.current) return
      if (!pendingMoveApplies(pending.vault, vaultRef.current)) {
        if (movePending.current === pending) movePending.current = null
        return
      }
      const renamed = new Map(moved.notes.map((note) => [note.uri, note.nextUri]))
      setNotes((previous) =>
        previous.map((note) =>
          renamed.has(note.uri) ? { ...note, uri: renamed.get(note.uri) ?? note.uri } : note
        )
      )
      if (moved.path !== pending.predictedPath) {
        const realign = (path: string) =>
          path === pending.predictedPath || path.startsWith(`${pending.predictedPath}/`)
            ? `${moved.path}${path.slice(pending.predictedPath.length)}`
            : path
        setFolders((previous) => previous.map(realign))
        setStars((previous) => previous.map(realign))
        setNotes((previous) => previous.map((note) => ({ ...note, path: realign(note.path) })))
      }
    }
    trashing.current.delete(pending.originalPath)
    settledTrash.current.push(pending.originalPath)
    if (movePending.current === pending) movePending.current = null
  }, [])
  const moveFailed = useCallback(
    (cause: unknown, folders: string[], token: unknown) => {
      const pending = token as PendingMove | null
      if (!mounted.current) return
      if (pending && !pendingMoveApplies(pending.vault, vaultRef.current)) {
        if (movePending.current === pending) movePending.current = null
        return
      }
      if (pending) {
        trashing.current.delete(pending.originalPath)
        if (movePending.current === pending) {
          movePending.current = null
          setNotes(pending.notes)
          setFolders(pending.folders)
          setStars(pending.stars)
          setTemplateCache(pending.template)
        }
      }
      setNotice(null)
      setActionError(errorText(cause))
      if (pending && movePending.current !== null) {
        if (folders.length > 0)
          setFolders((previous) => previous.filter((path) => !folders.includes(path)))
        return
      }
      const target = vaultRef.current
      if (target) void index(target, { quiet: true })
    },
    [index]
  )
  const folderCreated = useCallback((created: NoteFolder) => {
    setFolders((previous) =>
      previous.includes(created.path)
        ? previous
        : [...previous, created.path].sort((a, b) => a.localeCompare(b))
    )
  }, [])
  const startMoveNote = useCallback(
    (result: SearchResult) => startMove({ kind: 'note', result }),
    [startMove]
  )
  const openResult = useCallback((result: SearchResult) => void openNote(result), [openNote])
  const startMoveFolder = useCallback(
    (entry: FolderEntry) => startMove({ kind: 'folder', entry }),
    [startMove]
  )
  const trashNoteItem = useCallback(
    (result: SearchResult) => moveToTrash({ kind: 'note', result }),
    [moveToTrash]
  )
  const trashFolderItem = useCallback(
    (entry: FolderEntry) => moveToTrash({ kind: 'folder', entry }),
    [moveToTrash]
  )
  const starNoteItem = useCallback(
    (result: SearchResult) => toggleStar(result.note.path),
    [toggleStar]
  )
  const starFolderItem = useCallback((entry: FolderEntry) => toggleStar(entry.path), [toggleStar])
  const keyExtractor = useCallback((item: LibraryRow) => item.key, [])
  const resultKey = useCallback((result: SearchResult) => `result:${result.note.uri}`, [])
  const renderResult = useCallback(
    ({ item }: { item: SearchResult }) => (
      <SearchResultRow
        result={item}
        query={query}
        star={starPaths.has(item.note.path)}
        vaultName={vault?.name ?? ''}
        onPress={openResult}
        onLongPress={startMoveNote}
        onToggleStar={starNoteItem}
        onTrash={trashNoteItem}
      />
    ),
    [starNoteItem, starPaths, openResult, query, startMoveNote, trashNoteItem, vault]
  )
  const renderLibraryItem = useCallback(
    ({ item }: { item: LibraryRow }) => {
      if (item.kind === 'space') return <View style={{ height: item.height }} />
      if (item.kind === 'folders')
        return (
          <View style={s.chipGrid}>
            {item.items.map((entry) => (
              <FolderChip
                key={entry.path}
                entry={entry}
                count={noteCounts.get(entry.path) ?? 0}
                star={starPaths.has(entry.path)}
                onPress={goToFolder}
                onLongPress={startMoveFolder}
                onToggleStar={starFolderItem}
                onTrash={trashFolderItem}
              />
            ))}
            {item.items.length === 1 ? <View style={s.chipSpacer} /> : null}
          </View>
        )
      return (
        <NoteCard
          result={item.result}
          dateRevision={dateRevision}
          star={starPaths.has(item.result.note.path)}
          onPressIn={prepareNote}
          onPress={openNote}
          onLongPress={startMoveNote}
          onToggleStar={starNoteItem}
          onTrash={trashNoteItem}
        />
      )
    },
    [
      dateRevision,
      starFolderItem,
      starNoteItem,
      starPaths,
      goToFolder,
      noteCounts,
      openNote,
      prepareNote,
      s,
      startMoveFolder,
      startMoveNote,
      trashFolderItem,
      trashNoteItem,
    ]
  )

  const { workspace } = usePdfWorkspace({
    vault,
    notes,
    enabled: noteWarm && !scanning && !picking,
    compiler,
  })

  useEffect(() => {
    if (!vault) {
      setTemplateCache(null)
      return
    }
    if (!noteWarm) return
    void webRuntime('editor').catch(() => {})
  }, [vault, noteWarm])

  useEffect(() => {
    if (!vault || !noteWarm || scanning) return
    const timer = setTimeout(() => {
      void webRuntime('pdf').catch(() => {})
    }, 1000)
    return () => clearTimeout(timer)
  }, [vault, noteWarm, scanning])

  const detail = selected ?? prepared
  detailNoteUri.current = detail?.note.uri ?? detailNoteUri.current
  const closeNote = useCallback(() => {
    settleBack(false, false)
    openingScreen.current = null
    stopIndex()
    pendingNote.current = null
    setSelected(null)
  }, [settleBack, stopIndex])
  const saveNoteError = useCallback((message: string) => {
    setSaveError({ uri: detailNoteUri.current, message })
  }, [])
  const searchResultsReady = useCallback((next: SearchResult[]) => {
    setResults(next)
    if (searchFailure.current !== null) {
      const failure = searchFailure.current
      searchFailure.current = null
      setError((current) => (current === failure ? null : current))
    }
  }, [])
  const searchError = useCallback((message: string) => {
    searchFailure.current = message
    setResults([])
    setError(message)
  }, [])
  const noteVisible = !!selected
  const libraryVisible = !noteVisible && !creating && !moving && !settingsOpen
  const libraryInteractive = libraryVisible && !setup && !sortOpen
  useLayoutEffect(() => {
    libraryVisibleRef.current = libraryVisible
  }, [libraryVisible])
  useEffect(() => {
    if (!vault || scanning || picking || !libraryVisible || !noteWarm) return
    const written = writtenIndex.current
    if (written?.vault === vault.uri && written.notes === notes && written.folders === folders)
      return
    const timer = setTimeout(() => {
      void storeVaultIndex(vault, { notes, folders })
        .then(() => {
          writtenIndex.current = { vault: vault.uri, notes, folders }
        })
        .catch(() => {})
    }, 300)
    return () => clearTimeout(timer)
  }, [vault, notes, folders, scanning, picking, libraryVisible, noteWarm])
  const closeSettings = () => {
    settleBack(false, false)
    openingScreen.current = null
    setSettingsOpen(false)
    setSettingsInitialTab(undefined)
  }
  useEffect(() => {
    let cancelled = false
    const apply = (url: string | null | undefined) => {
      const route = parseSetupRoute(url)
      if (!route || cancelled) return
      if (route === 'settings-library') {
        if (backGate.blockOpening()) return
        Keyboard.dismiss()
        openingScreen.current = 'settings'
        setSettingsInitialTab('library')
        setSettingsRouteNonce((nonce) => nonce + 1)
        setSettingsOpen(true)
      } else {
        openingScreen.current = null
        setSettingsInitialTab(undefined)
        setSettingsOpen(false)
      }
    }
    void Linking.getInitialURL()
      .then(apply)
      .catch(() => {})
    const subscription = Linking.addEventListener('url', ({ url }) => apply(url))
    return () => {
      cancelled = true
      subscription.remove()
    }
  }, [backGate])
  const openCreate = () => {
    if (backGate.blockOpening()) return
    Keyboard.dismiss()
    setNotice(null)
    setFailedCreate(null)
    stopIndex()
    openingScreen.current = 'new'
    setCreating(true)
  }
  const stopSearch = () => {
    searchInput.current?.blur()
    Keyboard.dismiss()
    clearSearch()
  }
  return (
    <View style={s.screen}>
      <View
        style={[
          s.screen,
          {
            zIndex: 1,
            paddingTop: top,
            paddingRight: right,
            paddingBottom: bottom,
            paddingLeft: left,
          },
        ]}
        {...inert(libraryInteractive)}
      >
        {!vault ? (
          <>
            <ErrorSlot message={error} onDismiss={() => setError(null)} style={s.errorInset} />
            <Onboarding picking={picking} onOpen={() => void chooseVault()} />
          </>
        ) : !setup || setupDone ? (
          <>
            {(error || saveError || trashError || actionError) && (
              <View style={s.errorInset}>
                <ErrorSlot message={error} onDismiss={() => setError(null)} />
                <ErrorSlot message={saveError?.message} onDismiss={() => setSaveError(null)} />
                <ErrorSlot message={trashError} onDismiss={() => setTrashError(null)} />
                <ErrorSlot message={actionError} onDismiss={() => setActionError(null)} />
              </View>
            )}
            <View style={s.flex}>
              {isSearching ? (
                <View style={s.flex}>
                  <FlatList
                    style={s.flex}
                    data={results}
                    keyExtractor={resultKey}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode="on-drag"
                    contentContainerStyle={[s.searchList, results.length === 0 && s.emptyList]}
                    initialNumToRender={12}
                    maxToRenderPerBatch={16}
                    updateCellsBatchingPeriod={16}
                    windowSize={5}
                    renderItem={renderResult}
                    ListEmptyComponent={
                      searchBusy ? (
                        <View style={s.empty}>
                          <Text style={s.emptyBody}>Searching…</Text>
                        </View>
                      ) : (
                        <EmptyState
                          icon="search"
                          title="No notes found."
                          action={
                            <Pressable
                              accessibilityRole="button"
                              onPress={stopSearch}
                              style={s.textLink}
                            >
                              <Text style={s.linkText}>Clear search</Text>
                            </Pressable>
                          }
                        />
                      )
                    }
                  />
                </View>
              ) : (
                <View style={s.flex}>
                  {folderViews.map((view, index) => {
                    const parent = parentFolder(view.path)
                    const parentLabel = parent === '' ? vault.name : folderName(parent)
                    return (
                      <Reanimated.View
                        key={`folder:${view.path}`}
                        entering={view.path === '' ? undefined : folderIn}
                        exiting={view.path === '' ? undefined : folderOut}
                        style={
                          index === folderViews.length - 1 ? [s.flex, s.listLayer] : s.hiddenList
                        }
                        {...inert(view.current)}
                      >
                        <FlatList
                          style={s.flex}
                          bounces={false}
                          alwaysBounceVertical={false}
                          overScrollMode="never"
                          initialNumToRender={12}
                          maxToRenderPerBatch={16}
                          updateCellsBatchingPeriod={16}
                          windowSize={5}
                          data={view.rows}
                          getItemLayout={view.getItemLayout}
                          keyExtractor={keyExtractor}
                          keyboardShouldPersistTaps="handled"
                          keyboardDismissMode="on-drag"
                          contentContainerStyle={[s.list, view.empty && s.emptyList]}
                          renderItem={renderLibraryItem}
                          ListHeaderComponent={
                            view.path ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Up to ${parentLabel}`}
                                onPress={() => goToFolder(parent)}
                                style={({ pressed }) => [s.parentRow, pressed && s.pressed]}
                              >
                                <Icon name="arrowLeft" size={18} color={colors.muted} />
                                <Text numberOfLines={1} style={s.parentName}>
                                  {parentLabel}
                                </Text>
                              </Pressable>
                            ) : undefined
                          }
                          ListEmptyComponent={
                            view.empty && startupReady && !scanning ? (
                              <EmptyState
                                icon={view.path ? 'folderOpen' : 'file'}
                                iconColor={view.path ? colors.accent : colors.ink}
                                iconSize={32}
                                title={view.path ? 'This folder is empty.' : 'A fresh page awaits.'}
                                body={
                                  view.path
                                    ? undefined
                                    : 'Create your first note, or add .typ files to this folder. They’ll feel right at home.'
                                }
                                action={
                                  <Pressable
                                    accessibilityRole="button"
                                    onPress={openCreate}
                                    style={({ pressed }) => [s.emptyButton, pressed && s.pressed]}
                                  >
                                    <Icon name="plus" size={20} color={colors.onAccent} />
                                    <Text style={s.emptyButtonText}>
                                      {view.path ? 'Write a note here' : 'Write your first note'}
                                    </Text>
                                  </Pressable>
                                }
                              />
                            ) : undefined
                          }
                        />
                      </Reanimated.View>
                    )
                  })}
                </View>
              )}
              <View style={s.listFade}>
                <View pointerEvents="none" style={s.listFadeRamp}>
                  <Fade id="library-fade" color={colors.paper} mid={0} />
                </View>
                <View style={s.listFadeSolid} />
              </View>
            </View>
            <KeyboardAvoidingView behavior={keyboardBehavior} style={s.dockShell}>
              <View style={s.dock}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isSearching ? 'Cancel search' : 'Settings'}
                  onPress={() => {
                    if (isSearching) {
                      stopSearch()
                      return
                    }
                    if (backGate.blockOpening()) return
                    Keyboard.dismiss()
                    openingScreen.current = 'settings'
                    setSettingsInitialTab(undefined)
                    setSettingsOpen(true)
                  }}
                  style={({ pressed }) => [s.markButton, pressed && s.pressed]}
                >
                  <SwapFaces
                    swapped={isSearching}
                    size={MARK_SIZE}
                    front={<Icon name="settings" size={30} color={colors.accent} />}
                    back={<Icon name="close" size={30} color={colors.ink} />}
                  />
                </Pressable>
                <Pressable
                  accessible={false}
                  onPress={() => searchInput.current?.focus()}
                  style={s.searchHit}
                >
                  <SearchBox
                    inputRef={searchInput}
                    active={isSearching}
                    style={s.flex}
                    label="Search..."
                    placeholder="Search..."
                    value={query}
                    onChangeText={setQuery}
                    action={
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Sort notes. ${sortLabel}`}
                        accessibilityElementsHidden={isSearching}
                        importantForAccessibility={isSearching ? 'no-hide-descendants' : 'auto'}
                        disabled={isSearching}
                        hitSlop={8}
                        onPress={() => {
                          if (backGate.blockOpening()) return
                          Keyboard.dismiss()
                          searchInput.current?.blur()
                          setSortOpen(true)
                        }}
                        style={s.searchAction}
                      >
                        <SwapFaces
                          swapped={isSearching}
                          size={22}
                          front={<Icon name="sort" size={22} color={colors.muted} />}
                          back={null}
                        />
                      </Pressable>
                    }
                  />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Create a new note"
                  onPress={openCreate}
                  style={s.dockButton}
                >
                  {({ pressed }) => (
                    <View style={[s.fab, pressed && s.fabPressed]}>
                      <Icon name="plus" size={32} color={colors.onAccent} />
                    </View>
                  )}
                </Pressable>
              </View>
            </KeyboardAvoidingView>
            {trashNotice ? (
              <TrashNotice
                key={trashNotice.id}
                title={trashNotice.title}
                onUndo={
                  trashUndo?.noticeId === trashNotice.id ? () => void undoLastTrash() : undefined
                }
                onDone={() => setTrashNotice(null)}
              />
            ) : notice ? (
              <LibraryNotice key={notice.id} notice={notice} onDone={() => setNotice(null)} />
            ) : null}
          </>
        ) : null}
        {setup && <VaultSetup progress={setup} done={setupDone} onDone={finishSetup} />}
      </View>
      {searchWarm && vault && (
        <MemoNoteSearch
          key={`search:${vault.uri}`}
          notes={notes}
          query={deferredQuery}
          mode="all"
          onResults={searchResultsReady}
          onError={searchError}
          onPending={setSearchPending}
        />
      )}
      {noteWarm && workspace && <MemoCompilerHost key={vault?.uri} ref={compiler} />}
      {noteWarm && vault && workspace && (
        <MemoNoteDetail
          key={`detail:${vault.uri}`}
          workspace={workspace}
          active={noteVisible}
          instantIn={!!selected?.created}
          onPrepared={editorPrepared}
          session={detail?.session ?? 0}
          note={detail?.note ?? warmNote}
          opening={!!selected?.opening}
          openError={selected?.openError}
          initialLine={detail?.line}
          initialQuery={isSearching && detail?.line ? query : ''}
          onClose={closeNote}
          onSave={updateNote}
          onSaveError={saveNoteError}
        />
      )}
      {creating && vault && (
        <NewNote
          key={failedCreate ? `failed:${failedCreate.id}` : 'new'}
          vault={vault}
          folders={folders}
          directory={folder}
          initialTemplate={
            failedCreate?.template ??
            (templateCache?.vault === vault.uri ? templateCache.source : undefined)
          }
          initialTitle={failedCreate?.title}
          initialBody={failedCreate?.body}
          initialError={failedCreate?.message ?? null}
          initialDestination={failedCreate?.destination}
          onFolderCreated={folderCreated}
          onFoldersRemoved={(paths) =>
            setFolders((previous) => previous.filter((path) => !paths.includes(path)))
          }
          onEditTemplate={(source, onSaved) => setTemplateEditor({ source, onSaved })}
          obscured={!!templateEditor}
          onClose={() => {
            settleBack(false, false)
            openingScreen.current = null
            setFailedCreate(null)
            setCreating(false)
          }}
          onCreated={(note, vaultUri) => {
            if (!mounted.current || vaultRef.current?.uri !== vaultUri) return
            setFailedCreate(null)
            stopIndex()
            setNotes((previous) => [...previous, note].sort((a, b) => a.path.localeCompare(b.path)))
            clearSearch()
            openingScreen.current = 'note'
            setSelected({ ...prepareNote({ note }), created: true })
          }}
          onCreateFailed={(draft, message, vaultUri) => {
            if (!mounted.current || vaultRef.current?.uri !== vaultUri) return
            setFailedCreate({ ...draft, message, id: ++failedCreateId.current })
            setCreating(true)
          }}
          onDismissed={() => setCreating(false)}
        />
      )}
      {templateEditor && vault && (
        <TemplateEditor
          vault={vault}
          source={templateEditor.source}
          onClose={() => setTemplateEditor(null)}
          onSaved={(source) => {
            const pending = templateEditor
            templateSave.current = {
              previous: pending.source,
              revert: pending.onSaved,
              vault: vault.uri,
            }
            setTemplateEditor(null)
            pending.onSaved(source)
            templateVersion.current += 1
            setTemplateCache({ vault: vault.uri, source })
            for (const item of notes)
              if (isRootTemplate(item.path)) scanStamps.current?.stamps.delete(item.uri)
            void index(vault, { quiet: true })
          }}
          onSaveFailed={(message) => {
            const failed = templateSave.current
            templateSave.current = null
            if (!failed || !mounted.current || vaultRef.current?.uri !== failed.vault) return
            failed.revert(failed.previous)
            setTemplateCache({ vault: failed.vault, source: failed.previous })
            setActionError(message)
            void index(vaultRef.current, { quiet: true })
          }}
        />
      )}
      {moving && vault && (
        <FolderSheet
          folders={folders}
          vault={vault}
          initial={null}
          excludeTree={moving.kind === 'folder' ? moving.entry.path : undefined}
          defaultParent={parentFolder(
            moving.kind === 'folder' ? moving.entry.path : moving.result.note.path
          )}
          title="Move"
          mode="move"
          counts={noteCounts}
          itemName={
            moving.kind === 'note' ? folderName(moving.result.note.path) : moving.entry.name
          }
          itemIcon={moving.kind === 'note' ? 'file' : 'folder'}
          onConfirm={applyMove}
          onRun={runMove}
          onFailed={moveFailed}
          onFolderCreated={folderCreated}
          onClose={() => {
            settleBack(false, false)
            openingScreen.current = null
            setMoving(null)
          }}
        />
      )}
      {settingsOpen && vault && (
        <Settings
          key={settingsRouteNonce}
          vault={vault}
          vaultName={vault.name}
          notes={notes}
          quickTarget={quickTarget}
          picking={picking}
          onRestoreTrashed={restoreTrashed}
          onEmptyTrash={emptyTrashNow}
          onChangeFolder={() => {
            closeSettings()
            void chooseVault()
          }}
          onSaveQuickTarget={(target) => {
            const previous = quickTarget
            setQuickTarget(target)
            void storeQuickAppendTarget(target).catch((cause: unknown) => {
              setQuickTarget((current) => (current === target ? previous : current))
              setError(errorText(cause))
            })
          }}
          onClearQuickTarget={() => {
            const previous = quickTarget
            setQuickTarget(null)
            void clearQuickAppendTarget().catch((cause: unknown) => {
              setQuickTarget((current) => current ?? previous)
              setError(errorText(cause))
            })
          }}
          onClose={closeSettings}
          initialTab={settingsInitialTab}
        />
      )}
      {sortOpen && (
        <SortSheet
          sort={sort}
          onChange={(value) => {
            if (value === sort) return
            setSort(value)
            void storeSort(value).catch(() => {})
          }}
          onClose={() => setSortOpen(false)}
        />
      )}
    </View>
  )
}
