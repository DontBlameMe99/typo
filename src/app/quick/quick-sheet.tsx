import { DMSans_400Regular, DMSans_600SemiBold, useFonts } from '@expo-google-fonts/dm-sans'
import * as SplashScreen from 'expo-splash-screen'
import type * as React from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import {
  initialWindowMetrics,
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context'
import { SyntaxTextInput } from '../../editor/SyntaxTextInput'
import type { Vault } from '../../model/types'
import { errorMessage } from '../../text/text'
import { markStartup, reportStartup } from '../../theme/startup'
import { ThemeProvider, useTheme } from '../../theme/theme'
import { readSavedVaultSync } from '../../vault/vault'
import { markQuickTileOpened } from '../../webview/quick-tile-session'
import { finishQuickTile, toastQuickFailure } from './quick-tile-native'

const fonts = { DMSans_400Regular, DMSans_600SemiBold }

const fallbackFonts = {
  regular: Platform.select({ android: 'sans-serif', default: undefined }),
  semiBold: Platform.select({ android: 'sans-serif-medium', default: undefined }),
}
const loadedFonts = {
  regular: 'DMSans_400Regular',
  semiBold: 'DMSans_600SemiBold',
}

type QuickFonts = { regular: string | undefined; semiBold: string | undefined }

type QuickSheetContextValue = {
  fonts: QuickFonts
  reveal: () => void
  firstFocus: () => void
  firstKeystroke: () => void
}

const QuickSheetContext = createContext<QuickSheetContextValue | null>(null)

export function useQuickFonts(): QuickFonts {
  return useContext(QuickSheetContext)?.fonts ?? loadedFonts
}

export function useQuickCapture(): QuickSheetContextValue {
  const value = useContext(QuickSheetContext)
  if (!value) throw new Error('useQuickCapture must be used inside QuickSheetRoot.')
  return value
}

export function useQuickVaultReady(ready: boolean, reportOnReady = false): void {
  const reveal = useQuickCapture().reveal
  useEffect(() => {
    if (!ready) return
    markStartup('quick-vault')
    reveal()
    if (reportOnReady) reportStartup()
  }, [ready, reveal, reportOnReady])
}

export function QuickSheetRoot({ children }: { children: React.ReactNode }) {
  const [loaded] = useFonts(fonts)
  const revealed = useRef(false)
  const focused = useRef(false)
  const keystroked = useRef(false)
  const fontsReady = loaded
  useEffect(() => {
    markQuickTileOpened()
    markStartup('quick-sheet')
  }, [])
  useEffect(() => {
    if (fontsReady) markStartup('quick-fonts')
  }, [fontsReady])
  const reveal = useCallback(() => {
    if (revealed.current) return
    revealed.current = true
    markStartup('quick-reveal')
    void SplashScreen.hideAsync().catch(() => {})
  }, [])
  const firstFocus = useCallback(() => {
    if (focused.current) return
    focused.current = true
    markStartup('quick-focus')
    reveal()
  }, [reveal])
  const firstKeystroke = useCallback(() => {
    if (keystroked.current) return
    keystroked.current = true
    markStartup('quick-keystroke')
    reportStartup()
  }, [])
  const value = useMemo<QuickSheetContextValue>(
    () => ({
      fonts: fontsReady ? loadedFonts : fallbackFonts,
      reveal,
      firstFocus,
      firstKeystroke,
    }),
    [fontsReady, reveal, firstFocus, firstKeystroke]
  )
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <QuickSheetContext.Provider value={value}>
        <ThemeProvider>{children}</ThemeProvider>
      </QuickSheetContext.Provider>
    </SafeAreaProvider>
  )
}

export function useQuickSheet(close: () => void): void {
  useEffect(() => {
    // A tile opening can emit a background event while the Quick
    // Settings panel closes. Wait for an active frame first.
    let active = AppState.currentState === 'active'
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        active = true
        return
      }
      if (active && state === 'background') close()
    })
    return () => subscription.remove()
  }, [close])
}
export function useQuickClose(): () => void {
  return useCallback(() => {
    Keyboard.dismiss()
    finishQuickTile()
  }, [])
}

export function toastQuickError(cause: unknown, fallback: string): void {
  toastQuickFailure(errorMessage(cause, fallback))
}

// One submit per sheet: start the write, close behind it, and toast a failure
// on the screen that remains. A second submit while one is in flight is a no-op.
export function useQuickSubmit(
  close: () => void
): (write: () => Promise<unknown>, fallback: string) => void {
  const submitted = useRef(false)
  return useCallback(
    (write, fallback) => {
      if (submitted.current) return
      submitted.current = true
      const pending = write()
      close()
      void pending.catch((cause) => toastQuickError(cause, fallback))
    },
    [close]
  )
}
// The status a load state shows in the scaffold: spinning while loading,
// the failure copy when settled without a vault, nothing once ready.
export function quickStatusOf(state: {
  kind: string
  message?: string
}): 'loading' | { message: string } | undefined {
  return state.kind === 'ready'
    ? undefined
    : state.kind === 'loading'
      ? 'loading'
      : { message: state.message ?? '' }
}

export function QuickStatus({
  status,
  onClose,
}: {
  status: 'loading' | { message: string }
  onClose: () => void
}) {
  const { colors } = useTheme()
  const s = useQuickStyles()
  const reveal = useContext(QuickSheetContext)?.reveal
  const isLoading = status === 'loading'
  useEffect(() => {
    if (!isLoading) reveal?.()
  }, [reveal, isLoading])
  return (
    <View style={s.center}>
      {status === 'loading' ? (
        <ActivityIndicator color={colors.accent} />
      ) : (
        <>
          <Text style={s.notice}>{status.message}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={({ pressed }) => [s.noticeButton, pressed && s.pressed]}
          >
            <Text style={s.noticeButtonText}>Close</Text>
          </Pressable>
        </>
      )}
    </View>
  )
}

export function QuickToolbar({
  title,
  actionLabel,
  canSubmit,
  closeLabel,
  actionAccessibilityLabel,
  actionIcon,
  onClose,
  onSubmit,
}: {
  title: string
  actionLabel: string
  canSubmit: boolean
  closeLabel: string
  actionAccessibilityLabel: string
  actionIcon?: React.ReactNode
  onClose: () => void
  onSubmit: () => void
}) {
  const s = useQuickStyles()
  return (
    <View style={s.toolbar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        onPress={onClose}
        style={({ pressed }) => [s.close, pressed && s.pressed]}
      >
        <Text style={s.closeText}>Close</Text>
      </Pressable>
      <Text style={s.heading}>{title}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={actionAccessibilityLabel}
        disabled={!canSubmit}
        onPress={onSubmit}
        style={({ pressed }) => [s.action, pressed && s.pressed, !canSubmit && s.actionOff]}
      >
        <View style={s.actionContent}>
          {actionIcon}
          <Text style={[s.actionText, !canSubmit && s.actionTextOff]}>{actionLabel}</Text>
        </View>
      </Pressable>
    </View>
  )
}

// Every quick sheet is the same shell: keyboard-avoiding backdrop, card, and
// toolbar, with either a status or a form inside. Share hands its backdrop to
// a pressable so a tap outside dismisses; the tile sheets keep a plain scrim.
export function QuickScreen({
  title,
  actionLabel,
  canSubmit,
  closeLabel,
  actionAccessibilityLabel,
  actionIcon,
  onClose,
  onSubmit,
  status,
  dismissOnBackdrop = false,
  children,
}: {
  title: string
  actionLabel: string
  canSubmit: boolean
  closeLabel: string
  actionAccessibilityLabel: string
  actionIcon?: React.ReactNode
  onClose: () => void
  onSubmit: () => void
  status?: 'loading' | { message: string }
  dismissOnBackdrop?: boolean
  children?: React.ReactNode
}) {
  const s = useQuickStyles()
  const content = (
    <>
      <QuickToolbar
        title={title}
        actionLabel={actionLabel}
        canSubmit={canSubmit}
        closeLabel={closeLabel}
        actionAccessibilityLabel={actionAccessibilityLabel}
        actionIcon={actionIcon}
        onClose={onClose}
        onSubmit={onSubmit}
      />
      {status ? <QuickStatus status={status} onClose={onClose} /> : children}
    </>
  )
  return (
    <KeyboardAvoidingView style={s.root} behavior="padding">
      {dismissOnBackdrop ? (
        <>
          <Pressable
            accessibilityLabel={closeLabel}
            importantForAccessibility="no"
            onPress={onClose}
            style={[StyleSheet.absoluteFill, s.backdrop]}
          />
          <View style={s.card}>{content}</View>
        </>
      ) : (
        <View style={s.backdrop}>
          <View style={s.card}>{content}</View>
        </View>
      )}
    </KeyboardAvoidingView>
  )
}

// The title and body fields every create-a-note sheet shares. The first
// keystroke and first focus are what reveal the sheet, so both inputs report
// them before their own change lands.
export function QuickCreateForm({
  title,
  body,
  bodyRef,
  bodyPlaceholder,
  bodyMinHeight,
  focusBodyOnTitleSubmit = false,
  onTitleChange,
  onBodyChange,
}: {
  title: string
  body: string
  bodyRef?: React.RefObject<React.ComponentRef<typeof TextInput> | null>
  bodyPlaceholder?: string
  bodyMinHeight: number
  focusBodyOnTitleSubmit?: boolean
  onTitleChange: (text: string) => void
  onBodyChange: (text: string) => void
}) {
  const { colors } = useTheme()
  const f = useQuickFormStyles(bodyMinHeight)
  const capture = useQuickCapture()
  return (
    <>
      <TextInput
        accessibilityLabel="Note title"
        placeholder="Give it a title"
        placeholderTextColor={colors.muted}
        value={title}
        onChangeText={(text) => {
          capture.firstKeystroke()
          onTitleChange(text)
        }}
        onFocus={capture.firstFocus}
        autoFocus
        maxLength={180}
        cursorColor={colors.accent}
        returnKeyType={focusBodyOnTitleSubmit ? 'next' : undefined}
        submitBehavior={focusBodyOnTitleSubmit ? 'submit' : undefined}
        onSubmitEditing={focusBodyOnTitleSubmit ? () => bodyRef?.current?.focus() : undefined}
        style={f.title}
      />
      <View style={f.divider} />
      <SyntaxTextInput
        ref={bodyRef}
        accessibilityLabel="Note body"
        editable
        placeholder={bodyPlaceholder}
        value={body}
        onChangeText={(text) => {
          capture.firstKeystroke()
          onBodyChange(text)
        }}
        onFocus={capture.firstFocus}
        style={f.body}
      />
    </>
  )
}

export function useQuickStyles() {
  const { colors } = useTheme()
  const { bottom } = useSafeAreaInsets()
  const fonts = useQuickFonts()
  return useMemo(() => quickStyles(colors, bottom, fonts), [colors, bottom, fonts])
}

function quickStyles(
  colors: ReturnType<typeof useTheme>['colors'],
  bottom: number,
  fonts: QuickFonts
) {
  return StyleSheet.create({
    root: { flex: 1 },
    backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.45)' },
    card: {
      flex: 1,
      marginTop: 96,
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      backgroundColor: colors.paper,
      paddingBottom: bottom + 12,
    },
    flex: { flex: 1 },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingTop: 16,
      paddingHorizontal: 16,
      paddingBottom: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    heading: {
      flex: 1,
      fontFamily: fonts.semiBold,
      fontSize: 22,
      letterSpacing: -0.4,
      color: colors.ink,
      textAlign: 'center',
    },
    close: { minWidth: 64, height: 44, justifyContent: 'center' },
    closeText: { fontFamily: fonts.semiBold, fontSize: 15, color: colors.muted },
    action: {
      minWidth: 96,
      height: 44,
      paddingHorizontal: 20,
      borderRadius: 22,
      backgroundColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionOff: { backgroundColor: colors.surface },
    actionContent: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    actionText: { fontFamily: fonts.semiBold, fontSize: 16, color: colors.onAccent },
    actionTextOff: { color: colors.muted },
    pressed: { opacity: 0.6 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 20 },
    notice: {
      fontFamily: fonts.regular,
      fontSize: 16,
      lineHeight: 24,
      color: colors.muted,
      textAlign: 'center',
    },
    noticeButton: {
      height: 44,
      paddingHorizontal: 24,
      borderRadius: 22,
      backgroundColor: colors.soft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    noticeButtonText: {
      fontFamily: fonts.semiBold,
      fontSize: 16,
      color: colors.ink,
    },
    errorInset: { paddingHorizontal: 4, marginBottom: 12 },
  })
}

export function useQuickFormStyles(bodyMinHeight: number) {
  const { colors } = useTheme()
  const fonts = useQuickFonts()
  return useMemo(() => formStyles(colors, bodyMinHeight, fonts), [colors, bodyMinHeight, fonts])
}

type SavedVault =
  | { kind: 'ready'; vault: Vault }
  | { kind: 'missing'; message: string }
  | { kind: 'error'; message: string }

// Every quick sheet opens on the same saved-vault read. The follow-up after
// this (template, target, index) stays with each sheet.
export function savedVaultOrMessage(fallback: string): SavedVault {
  try {
    const vault = readSavedVaultSync()
    if (!vault) return { kind: 'missing', message: 'Choose a notes folder in Typo first.' }
    return { kind: 'ready', vault }
  } catch (cause) {
    return { kind: 'error', message: errorMessage(cause, fallback) }
  }
}

function formStyles(
  colors: ReturnType<typeof useTheme>['colors'],
  bodyMinHeight: number,
  fonts: QuickFonts
) {
  return StyleSheet.create({
    form: { paddingTop: 24, paddingHorizontal: 20, paddingBottom: 40, flexGrow: 1 },
    title: {
      fontFamily: fonts.semiBold,
      fontSize: 32,
      lineHeight: 38,
      letterSpacing: -0.8,
      color: colors.ink,
      padding: 0,
    },
    divider: { height: 1, backgroundColor: colors.line, marginVertical: 16 },
    target: {
      paddingBottom: 16,
      marginBottom: 16,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    targetText: {
      fontFamily: fonts.regular,
      fontSize: 14,
      color: colors.muted,
    },
    body: {
      flex: 1,
      minHeight: bodyMinHeight,
      padding: 0,
      fontFamily: fonts.regular,
      fontSize: 18,
      lineHeight: 27,
      color: colors.ink,
    },
  })
}
