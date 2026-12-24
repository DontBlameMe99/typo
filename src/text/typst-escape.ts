const TYPST_SPECIAL = /[\\/[\]{}#*_+=~`@<>$-]/gu

export function escapeTypstText(value: string): string {
  return value.replace(TYPST_SPECIAL, '\\$&').replace(/^([ \t]*)(\d+)([.)](?:\s|$))/gmu, '$1\\$2$3')
}
