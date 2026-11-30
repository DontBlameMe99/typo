export type EditorTheme = {
  background: string
  foreground: string
  muted: string
  accent: string
  selection: string
  surface: string
  line: string
  error: string
  gutter?: string
  activeLine?: string
  syntax: Record<string, string>
}

export function syntaxStyles(theme: EditorTheme) {
  return Object.fromEntries(
    Object.entries(theme.syntax).map(([name, color]) => [`.ts-${name}`, { color }])
  )
}
