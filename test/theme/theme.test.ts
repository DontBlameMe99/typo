import { describe, expect, test } from 'bun:test'
import {
  defaultThemeSettings,
  flavorNames,
  luminance,
  mergeThemeSettings,
  palettes,
  parseThemeSettings,
  resolveTheme,
} from '../../src/theme/theme-data'

function contrastRatio(first: string, second: string): number {
  const [bright, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (bright + 0.05) / (dark + 0.05)
}

describe('theme settings', () => {
  test('parse valid partial settings and ignore invalid values', () => {
    expect(
      parseThemeSettings({
        mode: 'light',
        lightFlavor: 'latte',
        darkFlavor: 'macchiato',
        accent: 'teal',
        customAccent: '#ff9f43',
        amoled: true,
      })
    ).toEqual({
      mode: 'light',
      lightFlavor: 'latte',
      darkFlavor: 'macchiato',
      accent: 'teal',
      customAccent: '#FF9F43',
      amoled: true,
    })
    expect(
      parseThemeSettings({
        mode: 'sepia',
        lightFlavor: 'mocha',
        darkFlavor: 'unknown',
        accent: 'orange',
        amoled: 'yes',
      })
    ).toEqual({
      mode: 'system',
      lightFlavor: 'latte',
      darkFlavor: 'mocha',
      accent: 'mauve',
      customAccent: null,
      amoled: false,
    })
    expect(parseThemeSettings(null)).toEqual(defaultThemeSettings)
    expect(parseThemeSettings('mocha')).toEqual(defaultThemeSettings)
  })
  test('an invalid patch field keeps the previous setting', () => {
    const previous = {
      mode: 'dark' as const,
      lightFlavor: 'latte' as const,
      darkFlavor: 'mocha' as const,
      accent: 'teal' as const,
      customAccent: '#A6FF00',
      amoled: true,
    }
    expect(
      mergeThemeSettings(previous, {
        mode: 'sepia',
        accent: 'orange',
        amoled: 'yes',
        customAccent: 'red',
      } as never)
    ).toEqual(previous)
    expect(mergeThemeSettings(previous, { accent: 'green', customAccent: null })).toMatchObject({
      accent: 'green',
      customAccent: null,
    })
  })

  test('rejects invalid custom accents and falls back to the named accent', () => {
    for (const customAccent of ['#ff9f4', 'CBA6F7', '#GGGGGG', '', 42]) {
      const parsed = parseThemeSettings({ accent: 'teal', customAccent })
      expect(parsed.customAccent).toBeNull()
      const theme = resolveTheme(parsed, false)
      expect(theme.colors.accent).toBe(palettes.latte.teal)
    }
  })
})

describe('resolved theme', () => {
  test('follows the system appearance by default', () => {
    const light = resolveTheme(defaultThemeSettings, false)
    expect(light.isDark).toBe(false)
    expect(light.flavor).toBe('latte')
    expect(light.colors.accent).toBe(palettes.latte.mauve)

    const dark = resolveTheme(defaultThemeSettings, true)
    expect(dark.isDark).toBe(true)
    expect(dark.flavor).toBe('mocha')
    expect(dark.colors.accent).toBe(palettes.mocha.mauve)

    const explicitLight = resolveTheme({ ...defaultThemeSettings, mode: 'light' }, true)
    expect(explicitLight.flavor).toBe('latte')
    expect(explicitLight.isDark).toBe(false)

    const explicitDark = resolveTheme({ ...defaultThemeSettings, mode: 'dark' }, false)
    expect(explicitDark.flavor).toBe('mocha')
    expect(explicitDark.isDark).toBe(true)
  })
  test('uses pure black for AMOLED dark mode only', () => {
    const amoled = resolveTheme({ ...defaultThemeSettings, mode: 'dark', amoled: true }, false)
    expect(amoled.colors.paper).toBe('#000000')
    expect(amoled.colors.soft).toBe(palettes.mocha.crust)

    const light = resolveTheme({ ...defaultThemeSettings, mode: 'light', amoled: true }, false)
    expect(light.colors.paper).toBe(palettes.latte.base)
  })

  test('error banner text meets WCAG AA contrast in every flavor', () => {
    for (const flavor of flavorNames) {
      for (const amoled of [false, true]) {
        const { colors } = resolveTheme(
          {
            ...defaultThemeSettings,
            mode: flavor === 'latte' ? 'light' : 'dark',
            darkFlavor: flavor === 'latte' ? 'mocha' : flavor,
            amoled,
          },
          false
        )
        expect(contrastRatio(colors.ink, colors.coralSoft)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
