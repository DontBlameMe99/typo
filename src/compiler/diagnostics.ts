export type Diagnostic = {
  path: string
  line: number
  column: number
  severity: 'error' | 'warning' | 'hint'
  message: string
}

const LOCATED = /^(.+?):(\d+):(\d+): (error|warning|hint): (.*)$/u

export function formatDiagnostic(diagnostic: string): string {
  return diagnostic
    .replace(/^\/vault\//gmu, '')
    .replace(/^(.+?):(\d+):(\d+): (error|warning|hint): /gmu, '$1, line $2, column $3\n$4: ')
    .replace(/, hints: /gu, '\nHint: ')
}

export function parseDiagnostics(diagnostics: string[]): Diagnostic[] {
  const issues: Diagnostic[] = []
  const seen = new Set<string>()
  for (const diagnostic of diagnostics)
    for (const line of diagnostic.split(/\r?\n/u)) {
      const located = LOCATED.exec(line)
      if (!located) continue
      const [, path, row, column, severity, message] = located
      const lineNumber = Number(row)
      const columnNumber = Number(column)
      if (
        !Number.isSafeInteger(lineNumber) ||
        !Number.isSafeInteger(columnNumber) ||
        lineNumber < 1 ||
        columnNumber < 1
      )
        continue
      const issue: Diagnostic = {
        path: path.startsWith('/vault/') ? path.slice('/vault/'.length) : path,
        line: lineNumber,
        column: columnNumber,
        severity: severity as Diagnostic['severity'],
        message: message.replace(/, hints: /gu, '\nHint: '),
      }
      // One failure can name the same place repeatedly through includes.
      const key = JSON.stringify([
        issue.path,
        issue.line,
        issue.column,
        issue.severity,
        issue.message,
      ])
      if (seen.has(key)) continue
      seen.add(key)
      issues.push(issue)
    }
  return issues
}
