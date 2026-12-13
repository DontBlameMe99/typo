import { luminance, parseHex } from './color'

export { luminance }
export const accentNames = [
  'rosewater',
  'flamingo',
  'pink',
  'mauve',
  'red',
  'maroon',
  'peach',
  'yellow',
  'green',
  'teal',
  'sky',
  'sapphire',
  'blue',
  'lavender',
] as const
export type Accent = (typeof accentNames)[number]
export const flavorNames = ['latte', 'frappe', 'macchiato', 'mocha'] as const
export type Flavor = (typeof flavorNames)[number]
export const lightFlavorNames = ['latte'] as const
export const darkFlavorNames = ['frappe', 'macchiato', 'mocha'] as const
export type AppearanceMode = 'system' | 'light' | 'dark'
export type ThemeSettings = {
  mode: AppearanceMode
  lightFlavor: Flavor
  darkFlavor: Flavor
  accent: Accent
  customAccent: string | null
  amoled: boolean
}

export type Palette = Record<
  | Accent
  | 'text'
  | 'subtext1'
  | 'subtext0'
  | 'overlay2'
  | 'overlay1'
  | 'overlay0'
  | 'surface2'
  | 'surface1'
  | 'surface0'
  | 'base'
  | 'mantle'
  | 'crust',
  string
>

export const palettes: Record<Flavor, Palette> = {
  latte: {
    rosewater: '#dc8a78',
    flamingo: '#dd7878',
    pink: '#ea76cb',
    mauve: '#8839ef',
    red: '#d20f39',
    maroon: '#e64553',
    peach: '#fe640b',
    yellow: '#df8e1d',
    green: '#40a02b',
    teal: '#179299',
    sky: '#04a5e5',
    sapphire: '#209fb5',
    blue: '#1e66f5',
    lavender: '#7287fd',
    text: '#4c4f69',
    subtext1: '#5c5f77',
    subtext0: '#65687e',
    overlay2: '#7c7f93',
    overlay1: '#8c8fa1',
    overlay0: '#9ca0b0',
    surface2: '#acb0be',
    surface1: '#bcc0cc',
    surface0: '#ccd0da',
    base: '#eff1f5',
    mantle: '#e6e9ef',
    crust: '#dce0e8',
  },
  frappe: {
    rosewater: '#f2d5cf',
    flamingo: '#eebebe',
    pink: '#f4b8e4',
    mauve: '#ca9ee6',
    red: '#e78284',
    maroon: '#ea999c',
    peach: '#ef9f76',
    yellow: '#e5c890',
    green: '#a6d189',
    teal: '#81c8be',
    sky: '#99d1db',
    sapphire: '#85c1dc',
    blue: '#8caaee',
    lavender: '#babbf1',
    text: '#c6d0f5',
    subtext1: '#b5bfe2',
    subtext0: '#a5adce',
    overlay2: '#949cbb',
    overlay1: '#838ba7',
    overlay0: '#737994',
    surface2: '#626880',
    surface1: '#51576d',
    surface0: '#414559',
    base: '#303446',
    mantle: '#292c3c',
    crust: '#232634',
  },
  macchiato: {
    rosewater: '#f4dbd6',
    flamingo: '#f0c6c6',
    pink: '#f5bde6',
    mauve: '#c6a0f6',
    red: '#ed8796',
    maroon: '#ee99a0',
    peach: '#f5a97f',
    yellow: '#eed49f',
    green: '#a6da95',
    teal: '#8bd5ca',
    sky: '#91d7e3',
    sapphire: '#7dc4e4',
    blue: '#8aadf4',
    lavender: '#b7bdf8',
    text: '#cad3f5',
    subtext1: '#b8c0e0',
    subtext0: '#a5adcb',
    overlay2: '#939ab7',
    overlay1: '#8087a2',
    overlay0: '#6e738d',
    surface2: '#5b6078',
    surface1: '#494d64',
    surface0: '#363a4f',
    base: '#24273a',
    mantle: '#1e2030',
    crust: '#181926',
  },
  mocha: {
    rosewater: '#f5e0dc',
    flamingo: '#f2cdcd',
    pink: '#f5c2e7',
    mauve: '#cba6f7',
    red: '#f38ba8',
    maroon: '#eba0ac',
    peach: '#fab387',
    yellow: '#f9e2af',
    green: '#a6e3a1',
    teal: '#94e2d5',
    sky: '#89dceb',
    sapphire: '#74c7ec',
    blue: '#89b4fa',
    lavender: '#b4befe',
    text: '#cdd6f4',
    subtext1: '#bac2de',
    subtext0: '#a6adc8',
    overlay2: '#9399b2',
    overlay1: '#7f849c',
    overlay0: '#6c7086',
    surface2: '#585b70',
    surface1: '#45475a',
    surface0: '#313244',
    base: '#1e1e2e',
    mantle: '#181825',
    crust: '#11111b',
  },
}

export const defaultThemeSettings: ThemeSettings = {
  mode: 'system',
  lightFlavor: 'latte',
  darkFlavor: 'mocha',
  accent: 'mauve',
  customAccent: null,
  amoled: false,
}

function normalizeFlavor<T extends Flavor>(value: unknown, names: readonly T[], fallback: T): T {
  return names.includes(value as T) ? (value as T) : fallback
}

function parseCustomAccent(value: unknown): string | null {
  return typeof value === 'string' ? parseHex(value) : null
}

export function parseThemeSettings(value: unknown): ThemeSettings {
  if (!value || typeof value !== 'object') return { ...defaultThemeSettings }
  return mergeThemeSettings(defaultThemeSettings, value as Partial<ThemeSettings>)
}

export function mergeThemeSettings(
  previous: ThemeSettings,
  patch: Partial<ThemeSettings>
): ThemeSettings {
  // A corrupt previous value normalizes first, so invalid fields in it fall
  // back to defaults instead of propagating into every later merge.
  const raw = (previous ?? {}) as Partial<ThemeSettings>
  const base: ThemeSettings = {
    mode: ['system', 'light', 'dark'].includes(raw.mode as string)
      ? (raw.mode as AppearanceMode)
      : defaultThemeSettings.mode,
    lightFlavor: normalizeFlavor(
      raw.lightFlavor,
      lightFlavorNames,
      defaultThemeSettings.lightFlavor
    ),
    darkFlavor: normalizeFlavor(raw.darkFlavor, darkFlavorNames, defaultThemeSettings.darkFlavor),
    accent: accentNames.includes(raw.accent as Accent)
      ? (raw.accent as Accent)
      : defaultThemeSettings.accent,
    customAccent: parseCustomAccent(raw.customAccent),
    amoled: typeof raw.amoled === 'boolean' ? raw.amoled : defaultThemeSettings.amoled,
  }
  const result = { ...base }
  if (!patch || typeof patch !== 'object') return result
  if (['system', 'light', 'dark'].includes(patch.mode as string))
    result.mode = patch.mode as AppearanceMode
  result.lightFlavor = normalizeFlavor(patch.lightFlavor, lightFlavorNames, base.lightFlavor)
  result.darkFlavor = normalizeFlavor(patch.darkFlavor, darkFlavorNames, base.darkFlavor)
  if (accentNames.includes(patch.accent as Accent)) result.accent = patch.accent as Accent
  if (typeof patch.customAccent === 'string' && parseHex(patch.customAccent) !== null)
    result.customAccent = patch.customAccent.toUpperCase()
  else if (patch.customAccent === null) result.customAccent = null
  if (typeof patch.amoled === 'boolean') result.amoled = patch.amoled
  return result
}

function accentColor(settings: ThemeSettings, palette: Palette): string {
  return parseCustomAccent(settings.customAccent) ?? palette[settings.accent] ?? palette.mauve
}

export function onColor(hex: string): string {
  return luminance(hex) > 0.179 ? '#000000' : '#ffffff'
}

export function resolveTheme(settings: ThemeSettings, systemDark: boolean) {
  const safe = parseThemeSettings(settings)
  const darkSlot = safe.mode === 'dark' || (safe.mode === 'system' && systemDark)
  const flavor = darkSlot
    ? normalizeFlavor(safe.darkFlavor, darkFlavorNames, defaultThemeSettings.darkFlavor)
    : normalizeFlavor(safe.lightFlavor, lightFlavorNames, defaultThemeSettings.lightFlavor)
  const palette = palettes[flavor]
  const isDark = flavor !== 'latte'
  const accent = accentColor(safe, palette)
  const colors = {
    paper: isDark && safe.amoled ? '#000000' : palette.base,
    ink: palette.text,
    muted: palette.subtext0,
    subtle: palette.subtext1,
    line: palette.surface0,
    surface: palette.surface0,
    surface2: palette.surface2,
    surfaceHi: palette.surface1,
    overlay: palette.overlay0,
    crust: palette.crust,
    sage: accent,
    accent,
    onAccent: onColor(accent),
    soft: isDark && safe.amoled ? palette.crust : palette.mantle,
    white: isDark && safe.amoled ? palette.mantle : palette.base,
    coral: palette.red,
    coralSoft: palette.surface0,
  }
  return { colors, isDark, flavor, palette }
}

export function syntaxColors(palette: Palette) {
  return {
    variable: palette.text,
    property: palette.lavender,
    function: palette.blue,
    keyword: palette.mauve,
    punctuation: palette.overlay2,
    operator: palette.sky,
    number: palette.peach,
    string: palette.green,
    raw: palette.teal,
    comment: palette.overlay2,
    heading: palette.blue,
    strong: palette.red,
    italic: palette.yellow,
    link: palette.sapphire,
    math: palette.yellow,
  }
}

export type ThemeColors = ReturnType<typeof resolveTheme>['colors']
