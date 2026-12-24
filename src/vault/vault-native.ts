import { requireOptionalNativeModule } from 'expo-modules-core'

type VaultEntry = {
  uri: string
  isDirectory: boolean
  size?: number
  modificationTime?: number
}

type TypoVaultModule = {
  listChildren(uri: string): Promise<VaultEntry[]>
  readText(uri: string): Promise<string>
  readBase64(uri: string, maxBytes: number): Promise<string>
}

const nativeModule = requireOptionalNativeModule<TypoVaultModule>('TypoVault')

function readNativeString(pending: Promise<string> | undefined): Promise<string | null> | null {
  return pending ? pending.then((text) => (typeof text === 'string' ? text : null)) : null
}

export function readVaultText(uri: string): Promise<string | null> | null {
  return readNativeString(nativeModule?.readText(uri))
}

export function readVaultBase64(uri: string, maxBytes: number): Promise<string | null> | null {
  return readNativeString(nativeModule?.readBase64(uri, maxBytes))
}

export async function listVaultEntries(uri: string): Promise<VaultEntry[] | null> {
  if (!nativeModule) return null
  const entries: unknown = await nativeModule.listChildren(uri)
  return Array.isArray(entries) ? entries : null
}
