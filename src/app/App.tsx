import { DMSans_400Regular } from '@expo-google-fonts/dm-sans/400Regular'
import { DMSans_600SemiBold } from '@expo-google-fonts/dm-sans/600SemiBold'
import Constants, { ExecutionEnvironment } from 'expo-constants'
import { loadAsync as loadFontAssets } from 'expo-font'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'
import { useCallback, useEffect, useState } from 'react'
import { AppState, StatusBar } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context'
import { resetDateFormatters } from '../core'
import { markStartup } from '../startup'
import { ThemeProvider, useTheme } from '../theme'
import { Library } from './Library'
import { DialogHost } from './ui'

const fonts = {
  DMSans_400Regular,
  DMSans_600SemiBold,
  JetBrainsMono_400Regular: require('../../assets/fonts/JetBrainsMono-Regular.ttf'),
}
// Fonts are files, so start them while the rest of the module graph evaluates.
const fontLoad = loadFontAssets(fonts).catch(() => {})
// JS startup baseline for the first library frame, which pairs with the native splash.
const appStartedAt = performance.now()
// The native splash stays up until the first library frame is painted. It is the
// launch screen, so dropping it early would trade a native frame for a JS one.
// Expo Go owns its own splash, so only real native builds can hold it.
if (Constants.executionEnvironment !== ExecutionEnvironment.StoreClient) {
  SplashScreen.setOptions({ duration: 0 })
  void SplashScreen.preventAutoHideAsync().catch(() => {})
}

export default function App() {
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let cancelled = false
    const settle = () => {
      if (cancelled) return
      markStartup('fonts')
      setLoaded(true)
    }
    void fontLoad.then(settle, settle)
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider>
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
          <AppShell loaded={loaded} />
        </SafeAreaProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  )
}

function AppShell({ loaded }: { loaded: boolean }) {
  const { colors, isDark, ready } = useTheme()
  const [dateRevision, setDateRevision] = useState(0)
  const reveal = useCallback(() => {
    void SplashScreen.hideAsync().catch(() => {})
    if (__DEV__)
      console.info(
        `[performance] First library frame: ${Math.round(performance.now() - appStartedAt)} ms`
      )
  }, [])
  useEffect(() => {
    // Activity recreation can preserve JS while the locale or time zone changes.
    const refresh = () => {
      resetDateFormatters()
      setDateRevision((value) => value + 1)
    }
    refresh()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh()
    })
    return () => subscription.remove()
  }, [])
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.paper).catch(() => {})
  }, [colors.paper])
  return (
    <DialogHost>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      {/*
        The native splash covers the first library commit. The library waits for
        the fonts because text measured without them stays wrapped once they load.
      */}
      {ready && loaded ? <Library onReady={reveal} dateRevision={dateRevision} /> : null}
    </DialogHost>
  )
}
