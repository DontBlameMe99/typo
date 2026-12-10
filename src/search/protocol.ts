import type { Note, SearchMode } from '../types'

export type SearchNote = Pick<Note, 'path' | 'title'> & { source?: string }
export type SearchHit = { path: string; line?: number; snippet?: string }
export type SearchRequest = {
  id: number
  query: string
  mode: SearchMode
  updated: SearchNote[]
  removed: string[]
}

export type SearchMessage =
  | { type: 'boot' }
  | { type: 'error'; id?: number; message?: string }
  | { type: 'results'; id: number; results: SearchHit[] }

function readHits(value: unknown): SearchHit[] | null {
  if (!Array.isArray(value)) return null
  const hits: SearchHit[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') return null
    const { path, line, snippet } = item as Record<string, unknown>
    if (typeof path !== 'string') return null
    const hit: SearchHit = { path }
    if (typeof line === 'number') hit.line = line
    if (typeof snippet === 'string') hit.snippet = snippet
    hits.push(hit)
  }
  return hits
}

export function searchMessage(json: string): SearchMessage | null {
  const value: unknown = JSON.parse(json)
  if (typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  switch (record.type) {
    case 'boot':
      return { type: 'boot' }
    case 'error': {
      if (record.id != null && !Number.isSafeInteger(record.id)) return null
      const id = Number.isSafeInteger(record.id) ? (record.id as number) : undefined
      const message = typeof record.message === 'string' ? record.message : undefined
      return { type: 'error', id, message }
    }
    case 'results': {
      if (!Number.isSafeInteger(record.id)) return null
      const results = readHits(record.results)
      // The host reports a malformed reply instead of waiting for the deadline.
      if (!results) throw new Error('Invalid search results.')
      return { type: 'results', id: record.id as number, results }
    }
    default:
      return null
  }
}
