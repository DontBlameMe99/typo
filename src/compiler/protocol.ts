import type { Diagnostic } from './diagnostics'

export type PackageSpec = { namespace: string; name: string; version: string }
export type CompileInput = {
  path: string
  source: string
  files: { path: string; base64: string }[]
}

export type CompileResult = { base64: string; dependencies: string[] }

export type CompileFailureKind = 'diagnostics' | 'runtime'

export function compileFailure(
  kind: CompileFailureKind,
  message: string,
  diagnostics: Diagnostic[] = []
): Error {
  return Object.assign(new Error(message), { compileFailure: kind, diagnostics })
}

function isDiagnostic(value: unknown): value is Diagnostic {
  if (!value || typeof value !== 'object') return false
  const { path, line, column, severity, message } = value as Record<string, unknown>
  return (
    typeof path === 'string' &&
    typeof line === 'number' &&
    Number.isSafeInteger(line) &&
    line >= 1 &&
    typeof column === 'number' &&
    Number.isSafeInteger(column) &&
    column >= 1 &&
    (severity === 'error' || severity === 'warning' || severity === 'hint') &&
    typeof message === 'string'
  )
}

export function diagnosticsOf(cause: unknown): Diagnostic[] {
  const value =
    typeof cause === 'object' && cause !== null
      ? (cause as { diagnostics?: unknown }).diagnostics
      : undefined
  return Array.isArray(value) ? value.filter(isDiagnostic) : []
}

export function isDiagnosticsFailure(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    (cause as { compileFailure?: CompileFailureKind }).compileFailure === 'diagnostics'
  )
}

export type CompileRequest = Omit<CompileInput, 'files'> & {
  files?: CompileInput['files']
  removed?: string[]
  resetFiles?: boolean
  id: number
  archives: { key: string; base64: string }[]
}

export function packageKey(spec: PackageSpec): string {
  if (
    !['preview', 'local'].includes(spec.namespace) ||
    !/^[a-z][a-z0-9-]*$/u.test(spec.name) ||
    !/^\d+\.\d+\.\d+$/u.test(spec.version)
  )
    throw new Error('The note requested an unsupported package name or version.')
  return `${spec.namespace}/${spec.name}/${spec.version}`
}

export function vaultPath(path: string): string {
  if (
    !path ||
    path.startsWith('/') ||
    path.split('/').some((part) => !part || part === '.' || part === '..') ||
    /[\\\p{Cc}]/u.test(path)
  )
    throw new Error('A compiler input has an unsafe path.')
  return `/vault/${path}`
}

export function isFontFile(path: string): boolean {
  return /\.(ttf|otf|ttc)$/iu.test(path)
}

type CompilerMessage =
  | { type: 'boot' }
  | { type: 'crash'; message?: string }
  | { type: 'error'; id?: number; message?: string }
  | { type: 'pdf'; id: number; base64: string; dependencies: string[] }
  | { type: 'diagnostics'; id: number; message?: string; issues: Diagnostic[] }
  | { type: 'packages'; id: number; packages: PackageSpec[] }

function messageText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function readIssues(value: unknown): Diagnostic[] {
  if (!Array.isArray(value)) return []
  const issues: Diagnostic[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const { path, line, column, severity, message } = item as Record<string, unknown>
    if (
      typeof path !== 'string' ||
      !Number.isSafeInteger(line) ||
      !Number.isSafeInteger(column) ||
      (line as number) < 1 ||
      (column as number) < 1 ||
      (severity !== 'error' && severity !== 'warning' && severity !== 'hint') ||
      typeof message !== 'string'
    )
      continue
    issues.push({
      path,
      line: line as number,
      column: column as number,
      severity,
      message,
    })
  }
  return issues
}
function readPackages(value: unknown): PackageSpec[] {
  if (!Array.isArray(value)) return []
  const packages: PackageSpec[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const { namespace, name, version } = item as Record<string, unknown>
    if (typeof namespace !== 'string' || typeof name !== 'string' || typeof version !== 'string')
      continue
    const spec = { namespace, name, version }
    try {
      packageKey(spec)
    } catch {
      continue
    }
    packages.push(spec)
  }
  return packages
}

export function compilerMessage(json: string): CompilerMessage | null {
  const value: unknown = JSON.parse(json)
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  switch (record.type) {
    case 'boot':
      return { type: 'boot' }
    case 'crash':
      return { type: 'crash', message: messageText(record.message) }
    case 'error': {
      if (record.id != null && typeof record.id !== 'number') return null
      const id = typeof record.id === 'number' ? record.id : undefined
      return { type: 'error', id, message: messageText(record.message) }
    }
    case 'pdf': {
      if (
        typeof record.id !== 'number' ||
        typeof record.base64 !== 'string' ||
        !record.base64.startsWith('JVBERi0') ||
        !Array.isArray(record.dependencies) ||
        !record.dependencies.every((path: unknown) => typeof path === 'string')
      )
        return null
      return {
        type: 'pdf',
        id: record.id,
        base64: record.base64,
        dependencies: record.dependencies as string[],
      }
    }
    case 'diagnostics': {
      if (typeof record.id !== 'number') return null
      return {
        type: 'diagnostics',
        id: record.id,
        message: messageText(record.message),
        issues: readIssues(record.issues),
      }
    }
    case 'packages': {
      if (typeof record.id !== 'number' || !Array.isArray(record.packages)) return null
      return { type: 'packages', id: record.id, packages: readPackages(record.packages) }
    }
    default:
      return null
  }
}
