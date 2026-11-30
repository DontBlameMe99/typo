import { File } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import { writeJsonAtomically } from './atomic-file'
import { fingerprint } from './compiler/fingerprint'
import { parseVaultIndex, serializeVaultIndex, type VaultIndex } from './library-index'
import type { Vault } from './types'

function location(vault: Vault) {
  if (!FileSystem.cacheDirectory) throw new Error('Private cache storage is unavailable.')
  const directory = `${FileSystem.cacheDirectory}typo-library/`
  return { directory, uri: `${directory}${fingerprint(vault.uri)}.json` }
}

// The startup path reads the index synchronously: a bridge round trip costs
// more than parsing a cache of this size.
export function loadVaultIndexSync(vault: Vault): VaultIndex | null {
  try {
    return parseVaultIndex(new File(location(vault).uri).textSync(), vault)
  } catch {
    return null
  }
}

export async function loadVaultIndex(vault: Vault): Promise<VaultIndex | null> {
  return loadVaultIndexSync(vault)
}

export async function invalidateVaultIndex(vault: Vault): Promise<void> {
  await FileSystem.deleteAsync(location(vault).uri, { idempotent: true })
}

export async function storeVaultIndex(vault: Vault, library: VaultIndex): Promise<void> {
  const { directory, uri } = location(vault)
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true })
  await writeJsonAtomically(uri, serializeVaultIndex(vault, library))
}
