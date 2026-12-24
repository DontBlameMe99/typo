import { Pressable, ScrollView, Text, View } from 'react-native'
import { Icon } from '../../theme/icons'
import { useTheme } from '../../theme/theme'
import { useStyles } from '../styles'

export function Onboarding({ picking, onOpen }: { picking: boolean; onOpen: () => void }) {
  const s = useStyles()
  const { colors, palette } = useTheme()
  return (
    <ScrollView contentContainerStyle={s.onboarding} keyboardShouldPersistTaps="handled">
      <View style={s.onboardSpacer}>
        <View style={s.onboardArt}>
          <View style={s.onboardPaper}>
            <Text style={[s.onboardCode, { color: colors.accent }]}>{'== Observations'}</Text>
            <View style={s.onboardCodeGap} />
            <Text style={s.onboardCode}>Tide in early today.</Text>
            <Text style={s.onboardCode}>Light on the water.</Text>
            <View style={s.onboardCodeGap} />
            <Text style={[s.onboardCode, { color: palette.yellow }]}>{'$n -> infinity$'}</Text>
            <View style={s.onboardCodeGap} />
            <Text style={[s.onboardCode, { color: palette.blue }]}>{'#align(center)['}</Text>
            <Text style={[s.onboardCode, s.onboardCodeIndent]}>Still here.</Text>
            <Text style={[s.onboardCode, { color: palette.blue }]}>{']'}</Text>
            <Text style={[s.onboardCode, { color: palette.overlay2 }]}>{'// begin here'}</Text>
          </View>
          <View style={s.onboardPen}>
            <Icon name="edit" size={25} color={colors.onAccent} />
          </View>
        </View>
      </View>
      <Text style={s.onboardTitle}>{'Good things start\nwith a little note.'}</Text>
      <Text style={s.onboardBody}>
        Pick a folder to keep your notes in. They stay as plain .typ files you can open anywhere.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open a folder"
        disabled={picking}
        onPress={onOpen}
        style={({ pressed }) => [s.onboardButton, pressed && s.pressed, picking && s.disabled]}
      >
        <Icon name="folderOpen" size={22} color={colors.onAccent} />
        <Text style={s.onboardButtonText}>Open a folder</Text>
      </Pressable>
    </ScrollView>
  )
}
