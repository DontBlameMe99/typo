import { File } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import { writeJsonAtomically } from './atomic-file'
import { fingerprint } from './compiler/fingerprint'
import { parseVaultIndex, serializeVaultIndex, type VaultIndex } from './library-index'
import type { Vault } from './types'

// The index belongs in documents, not the cache. Android can evict a cache at
// any time, and a missing index means the next launch scans the whole vault.
function location(vault: Vault) {
  if (!FileSystem.documentDirectory) throw new Error('Private document storage is unavailable.')
  const directory = `${FileSystem.documentDirectory}typo-library/`
  return { directory, uri: `${directory}${fingerprint(vault.uri)}.json` }
}

// Indexes written before the move to documents still open without a scan.
function legacyLocation(vault: Vault): string | null {
  if (!FileSystem.cacheDirectory) return null
  return `${FileSystem.cacheDirectory}typo-library/${fingerprint(vault.uri)}.json`
}

function read(vault: Vault, uri: string): VaultIndex | null {
  try {
    return parseVaultIndex(new File(uri).textSync(), vault)
  } catch {
    return null
  }
}

// The startup path reads the index synchronously: a bridge round trip costs
// more than parsing an index of this size.
export function loadVaultIndexSync(vault: Vault): VaultIndex | null {
  const current = read(vault, location(vault).uri)
  if (current) return current
  const legacy = legacyLocation(vault)
  if (!legacy) return null
  const migrated = read(vault, legacy)
  if (migrated)
    void storeVaultIndex(vault, migrated)
      .then(() => FileSystem.deleteAsync(legacy, { idempotent: true }))
      .catch(() => {})
  return migrated
}

export async function loadVaultIndex(vault: Vault): Promise<VaultIndex | null> {
  return loadVaultIndexSync(vault)
}

export async function invalidateVaultIndex(vault: Vault): Promise<void> {
  await FileSystem.deleteAsync(location(vault).uri, { idempotent: true })
  const legacy = legacyLocation(vault)
  if (legacy) await FileSystem.deleteAsync(legacy, { idempotent: true })
}

export async function storeVaultIndex(vault: Vault, library: VaultIndex): Promise<void> {
  const { directory, uri } = location(vault)
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true })
  await writeJsonAtomically(uri, serializeVaultIndex(vault, library))
}
