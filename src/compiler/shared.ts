import { sha256 } from '../hash'

export function sharedStamp(hashes: Map<string, string>): string {
  const shared = [...hashes]
    .filter(
      ([path]) =>
        path === 'bibliography.yml' || (path.startsWith('style/') && path.endsWith('.typ'))
    )
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, hash]) => JSON.stringify([path, hash]))
    .join('\n')
  return sha256(shared)
}
