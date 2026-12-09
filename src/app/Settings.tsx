import { useEffect, useRef, useState } from 'react'
import type { ScrollViewInstance } from 'react-native'
import { Alert, Linking, Pressable, ScrollView, Text, View } from 'react-native'
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated'
import { appCommit, appVersion, commitUrl, issuesUrl, repositoryUrl } from '../about'
import { Icon } from '../icons'
import { type QuickAppendTarget, quickAppendLabel } from '../quick-append-config'
import type { AppearanceMode, Flavor } from '../theme'
import {
  accentNames,
  darkFlavorNames,
  lightFlavorNames,
  onColor,
  palettes,
  useTheme,
} from '../theme'
import type { Note, Vault } from '../types'
import type { TrashedItem } from '../vault-trash'
import { CustomColorSheet } from './CustomColorSheet'
import { PillTabs, spring } from './motion'
import { QuickAppendSheet } from './QuickAppendSheet'
import { SWIPE_SPRING } from './shared'
import { useStyles } from './styles'
import { TrashSheet } from './TrashSheet'
import { type Dismiss, inert, Screen, SheetRow } from './ui'

// The AMOLED track is 52 wide and the 24 thumb sits 4 from each edge.
const TOGGLE_TRAVEL = 20

const APPEARANCE_MODE_OPTIONS: readonly { value: AppearanceMode; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const SETTINGS_TABS = [
  { value: 'interface', label: 'Interface' },
  { value: 'library', label: 'Library' },
  { value: 'about', label: 'About' },
] as const

type SettingsTab = (typeof SETTINGS_TABS)[number]['value']

export function Settings({
  vault,
  vaultName,
  notes,
  quickTarget,
  picking,
  onChangeFolder,
  onSaveQuickTarget,
  onClearQuickTarget,
  onRestoreTrashed,
  onEmptiedTrash,
  onClose,
}: {
  vault: Vault
  vaultName: string
  notes: Note[]
  quickTarget: QuickAppendTarget | null
  picking: boolean
  onChangeFolder: () => void
  onSaveQuickTarget: (target: QuickAppendTarget) => void
  onClearQuickTarget: () => void
  onRestoreTrashed: (item: TrashedItem) => Promise<void>
  onEmptiedTrash: () => void
  onClose: () => void
}) {
  const s = useStyles()
  const { settings, updateSettings, palette, colors, persistenceError } = useTheme()
  const [customOpen, setCustomOpen] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [tab, setTab] = useState<SettingsTab>('interface')
  const scroll = useRef<ScrollViewInstance>(null)
  const dismiss = useRef<Dismiss>(() => {})
  const custom = settings.customAccent
  const open = (url: string) => {
    void Linking.openURL(url).catch(() => Alert.alert('Cannot open link', url))
  }
  const shortCommit = appCommit ? appCommit.slice(0, 7) : null
  const amoled = useSharedValue(settings.amoled ? 1 : 0)
  useEffect(() => {
    amoled.value = spring(settings.amoled ? 1 : 0, SWIPE_SPRING)
  }, [amoled, settings.amoled])
  const toggleTrack = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(amoled.value, [0, 1], [colors.surface, colors.accent]),
  }))
  const toggleThumb = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(amoled.value, [0, 1], [colors.muted, colors.onAccent]),
    transform: [{ translateX: amoled.value * TOGGLE_TRAVEL }],
  }))
  return (
    <>
      {/* Settings is a menu: it appears and leaves in the frame of the tap, so
          the row under the finger is the row that was tapped and the library is
          live again the moment it is dismissed. */}
      <Screen onClose={onClose} swipeBack={!trashOpen} instantIn instantOut dismissRef={dismiss}>
        <View style={s.screen} {...inert(!trashOpen)}>
          {persistenceError ? (
            <View style={s.errorInset}>
              <Text accessibilityLiveRegion="polite" style={[s.errorText, { flex: 0 }]}>
                {persistenceError}
              </Text>
            </View>
          ) : null}
          <ScrollView ref={scroll} contentContainerStyle={s.settingsBody}>
            {tab === 'library' ? (
              <View style={s.settingsGroup}>
                <SheetRow
                  icon="folderOpen"
                  title="Notes folder"
                  detail={vaultName}
                  trailingIcon="swap"
                  accessibilityLabel={`Notes folder: ${vaultName}. Choose folder`}
                  disabled={picking}
                  onPress={onChangeFolder}
                  style={picking && s.disabled}
                />
                <SheetRow
                  icon="edit"
                  title="Quick append"
                  detail={quickTarget ? quickAppendLabel(quickTarget) : 'Not set'}
                  trailingIcon="chevronRight"
                  accessibilityLabel={
                    quickTarget
                      ? `Quick append target: ${quickAppendLabel(quickTarget)}. Choose target`
                      : 'Quick append target not set. Choose target'
                  }
                  onPress={() => setQuickOpen(true)}
                />
                <SheetRow
                  icon="trash"
                  title="Trash"
                  detail="Restore deleted notes and folders"
                  trailingIcon="chevronRight"
                  accessibilityLabel="Trash. Browse deleted notes and folders"
                  onPress={() => setTrashOpen(true)}
                />
              </View>
            ) : null}
            <View style={[s.settingsGroup, tab !== 'interface' && s.hiddenTab]}>
              <PillTabs
                options={APPEARANCE_MODE_OPTIONS}
                value={settings.mode}
                onSelect={(mode) => updateSettings({ mode })}
                style={s.modeRow}
                itemStyle={s.modeButton}
                textStyle={s.modeText}
                maxFontSizeMultiplier={1.25}
                inset={4}
              />
              <View style={s.flavorRow}>
                <View accessibilityRole="radiogroup" style={s.flavorLight}>
                  <FlavorOption
                    flavor={lightFlavorNames[0]}
                    selected={settings.lightFlavor === lightFlavorNames[0]}
                    onPress={() => updateSettings({ lightFlavor: lightFlavorNames[0] })}
                  />
                </View>
                <View style={s.flavorDivider} />
                <View style={s.flavorDarkGroup}>
                  <View accessibilityRole="radiogroup" style={s.flavorDarkRow}>
                    {darkFlavorNames.map((flavor) => (
                      <FlavorOption
                        key={flavor}
                        flavor={flavor}
                        selected={settings.darkFlavor === flavor}
                        onPress={() => updateSettings({ darkFlavor: flavor })}
                      />
                    ))}
                  </View>
                </View>
              </View>
              <View accessibilityRole="radiogroup" style={s.accentGrid}>
                {accentNames.map((accent) => (
                  <AccentSwatch
                    key={accent}
                    label={accent}
                    color={palette[accent]}
                    selected={!custom && settings.accent === accent}
                    onPress={() => updateSettings({ accent, customAccent: null })}
                  />
                ))}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={custom ? 'Edit custom color' : 'Choose a custom color'}
                onPress={() => setCustomOpen(true)}
                style={({ pressed }) => [s.customRow, pressed && s.pressed]}
              >
                <View
                  style={[
                    s.customCircle,
                    custom && { backgroundColor: custom, borderColor: custom },
                  ]}
                >
                  {custom ? (
                    <Icon name="check" size={18} color={onColor(custom)} />
                  ) : (
                    <Icon name="plus" size={16} color={colors.muted} />
                  )}
                  {custom ? <View style={s.selectedRing} /> : null}
                </View>
                <View style={s.flex}>
                  <Text style={s.customTitle}>Custom color</Text>
                  {custom ? <Text style={s.customHex}>{custom}</Text> : null}
                </View>
                {custom ? (
                  <View style={s.customEdit}>
                    <Icon name="edit" size={16} color={colors.accent} />
                    <Text style={s.customEditText}>Edit</Text>
                  </View>
                ) : null}
              </Pressable>
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel="AMOLED black. Use pure black in dark mode."
                accessibilityState={{ checked: settings.amoled }}
                onPress={() => updateSettings({ amoled: !settings.amoled })}
                style={({ pressed }) => [s.amoledRow, pressed && s.pressed]}
              >
                <View style={s.flex}>
                  <Text style={s.amoledTitle}>AMOLED black</Text>
                  <Text style={s.amoledBody}>Pure black in dark mode.</Text>
                </View>
                <Reanimated.View style={[s.toggleTrack, toggleTrack]}>
                  <Reanimated.View style={[s.toggleThumb, toggleThumb]} />
                </Reanimated.View>
              </Pressable>
            </View>
            {tab === 'about' ? (
              <View style={s.settingsGroup}>
                <SheetRow
                  icon="info"
                  title="Version"
                  trailing={<Text style={s.aboutValue}>{appVersion}</Text>}
                />
                <SheetRow
                  icon="commit"
                  title="Commit"
                  detail={shortCommit ?? 'Development build'}
                  accessibilityRole="link"
                  accessibilityLabel={
                    shortCommit
                      ? `Commit ${shortCommit}. Opens in your browser`
                      : 'Development build'
                  }
                  disabled={!shortCommit}
                  onPress={() => {
                    if (appCommit) open(commitUrl(appCommit))
                  }}
                  trailing={
                    shortCommit ? <Icon name="external" size={16} color={colors.muted} /> : null
                  }
                />
                <SheetRow
                  icon="bug"
                  title="Report an issue"
                  detail={issuesUrl.replace('https://', '')}
                  trailingIcon="external"
                  trailingSize={16}
                  accessibilityRole="link"
                  accessibilityLabel="Report an issue. Opens in your browser"
                  onPress={() => open(issuesUrl)}
                />
                <SheetRow
                  icon="code"
                  title="Source"
                  detail={repositoryUrl.replace('https://', '')}
                  trailingIcon="external"
                  trailingSize={16}
                  accessibilityRole="link"
                  accessibilityLabel="Source code. Opens in your browser"
                  onPress={() => open(repositoryUrl)}
                />
              </View>
            ) : null}
          </ScrollView>
          <View style={s.noteDockShell}>
            <View style={s.noteDock}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close settings"
                onPress={() => dismiss.current()}
                style={({ pressed }) => [s.barButton, s.barButtonFloating, pressed && s.pressed]}
              >
                <Icon name="close" size={30} color={colors.ink} />
              </Pressable>
              <PillTabs
                options={SETTINGS_TABS}
                value={tab}
                onSelect={(next) => {
                  scroll.current?.scrollTo({ y: 0, animated: false })
                  setTab(next)
                }}
                style={s.noteSegments}
                itemStyle={s.noteSegment}
                textStyle={s.settingsSegmentText}
                maxFontSizeMultiplier={1}
              />
            </View>
          </View>
        </View>
      </Screen>
      {quickOpen && (
        <QuickAppendSheet
          vault={vault}
          notes={notes}
          current={quickTarget}
          onSave={(target) => void onSaveQuickTarget(target)}
          onClear={() => void onClearQuickTarget()}
          onClose={() => setQuickOpen(false)}
        />
      )}
      {trashOpen && (
        <TrashSheet
          vault={vault}
          onRestore={onRestoreTrashed}
          onEmptied={onEmptiedTrash}
          onClose={() => setTrashOpen(false)}
        />
      )}
      {customOpen && (
        <CustomColorSheet
          initial={custom ?? colors.accent}
          onClose={() => setCustomOpen(false)}
          onPick={(hex) => {
            updateSettings({ customAccent: hex })
            setCustomOpen(false)
          }}
        />
      )}
    </>
  )
}

function AccentSwatch({
  label,
  color,
  selected,
  onPress,
}: {
  label: string
  color: string
  selected: boolean
  onPress: () => void
}) {
  const s = useStyles()
  const mark = useSharedValue(selected ? 1 : 0)
  const settle = useSharedValue(1)
  useEffect(() => {
    // The switch itself is immediate: the ring lands on the new color in the
    // frame of the tap, and only the little settle after it animates. A swatch
    // that mounts already selected has nothing to settle.
    const next = selected ? 1 : 0
    if (mark.value === next) return
    mark.value = next
    if (!next) return
    settle.value = 1.14
    settle.value = spring(1, SWIPE_SPRING)
  }, [mark, selected, settle])
  const motion = useAnimatedStyle(() => ({
    opacity: mark.value,
    transform: [{ scale: mark.value * settle.value }],
  }))
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={s.accentPressable}
    >
      <View style={[s.accentSwatch, { backgroundColor: color }]}>
        <Reanimated.View style={[s.selectedRing, motion]} />
        <Reanimated.View style={motion}>
          <Icon name="check" size={18} color={onColor(color)} />
        </Reanimated.View>
      </View>
    </Pressable>
  )
}

function FlavorOption({
  flavor,
  selected,
  onPress,
}: {
  flavor: Flavor
  selected: boolean
  onPress: () => void
}) {
  const s = useStyles()
  const { settings, colors } = useTheme()
  const preview = palettes[flavor]
  const dot = selected ? colors.accent : preview[settings.accent]
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`${flavor} palette`}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [s.flavorCard, pressed && s.pressed]}
    >
      <View
        style={[
          s.flavorPreview,
          { backgroundColor: preview.base },
          selected && { borderColor: colors.accent },
        ]}
      >
        <View style={[s.flavorDot, { backgroundColor: dot }]} />
        <View style={[s.flavorBar, { backgroundColor: preview.text }]} />
      </View>
      <Text
        maxFontSizeMultiplier={1}
        numberOfLines={1}
        style={[s.flavorText, selected && s.flavorTextSelected]}
      >
        {flavor === 'frappe' ? 'Frappé' : flavor.charAt(0).toUpperCase() + flavor.slice(1)}
      </Text>
    </Pressable>
  )
}
