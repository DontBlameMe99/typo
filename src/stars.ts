import { File } from 'expo-file-system'
import * as FileSystem from 'expo-file-system/legacy'
import { fingerprint } from './compiler/fingerprint'
import type { Vault } from './types'

function location(vault: Vault, directory: string) {
  if (!FileSystem.documentDirectory) throw new Error('Private document storage is unavailable.')
  const base = `${FileSystem.documentDirectory}${directory}/`
  return { directory: base, uri: `${base}${fingerprint(vault.uri)}.json` }
}

function read(vault: Vault, directory: string, key: string): string[] | null {
  try {
    const value = JSON.parse(new File(location(vault, directory).uri).textSync())
    if (value.version !== 1 || value.vault !== vault.uri || !Array.isArray(value[key])) return null
    return value[key].filter((path: unknown): path is string => typeof path === 'string')
  } catch {
    return null
  }
}

export function loadStarsSync(vault: Vault): string[] {
  return read(vault, 'typo-stars', 'stars') ?? read(vault, 'typo-favorites', 'favorites') ?? []
}

export async function loadStars(vault: Vault): Promise<string[]> {
  return loadStarsSync(vault)
}

export async function storeStars(vault: Vault, stars: string[]): Promise<void> {
  const { directory, uri } = location(vault, 'typo-stars')
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true })
  await FileSystem.writeAsStringAsync(uri, JSON.stringify({ version: 1, vault: vault.uri, stars }))
}
