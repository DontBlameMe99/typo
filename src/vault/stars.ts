import { File } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import { fingerprint } from '../model/fingerprint'
import type { Vault } from '../model/types'

function location(vault: Vault, directory: string) {
  if (!FileSystem.documentDirectory) throw new Error('Private document storage is unavailable.')
  const base = `${FileSystem.documentDirectory}${directory}/`
  return { directory: base, uri: `${base}${fingerprint(vault.uri)}.json` }
}

function read(vault: Vault, directory: string, key: string): string[] | null {
  try {
    const value = JSON.parse(new File(location(vault, directory).uri).textSync())
    if (value.version !== 1 || value.vault !== vault.uri || !Array.isArray(value[key])) return null
    return [
      ...new Set(
        value[key].filter(
          (path: unknown): path is string => typeof path === 'string' && path.length > 0
        )
      ),
    ]
  } catch {
    return null
  }
}

export function loadStarsSync(vault: Vault): string[] {
  return read(vault, 'typo-stars', 'stars') ?? read(vault, 'typo-favorites', 'favorites') ?? []
}

export async function storeStars(vault: Vault, stars: string[]): Promise<void> {
  const { directory, uri } = location(vault, 'typo-stars')
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true })
  const unique = [...new Set(stars.filter((path) => path.length > 0))]
  await FileSystem.writeAsStringAsync(
    uri,
    JSON.stringify({ version: 1, vault: vault.uri, stars: unique })
  )
  // The main file now holds the stars, so the legacy favorites it replaced
  // must not come back if the main file is ever lost.
  await FileSystem.deleteAsync(location(vault, 'typo-favorites').uri, { idempotent: true }).catch(
    () => {}
  )
}
