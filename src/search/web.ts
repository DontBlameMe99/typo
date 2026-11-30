import type { Note } from '../types'
import { send } from '../web-page'
import { createNoteSearch } from './engine'
import type { SearchRequest } from './protocol'

declare global {
  interface Window {
    typoSearch(request: SearchRequest): Promise<void>
  }
}

const notes = new Map<string, Note>()
const search = createNoteSearch([])
let latest = 0

window.typoSearch = async (request) => {
  latest = request.id
  try {
    if (request.updated.length || request.removed.length) {
      for (const note of request.updated)
        notes.set(note.path, {
          ...note,
          source: note.source ?? notes.get(note.path)?.source ?? '',
          uri: note.path,
          modifiedAt: null,
        })
      for (const path of request.removed) notes.delete(path)
      search.update([...notes.values()].sort((a, b) => a.path.localeCompare(b.path)))
    }
    if (!request.query.trim()) {
      // Build the content index while the library is visible so the first
      // search does not pay for folding every note.
      await search.warm()
      return
    }
    const results = await search(request.query, request.mode, () => latest !== request.id)
    if (latest === request.id)
      send({
        type: 'results',
        id: request.id,
        results: results.map(({ note, line, snippet }) => ({ path: note.path, line, snippet })),
      })
  } catch (cause) {
    if (latest === request.id) send({ type: 'error', id: request.id, message: String(cause) })
  }
}
send({ type: 'boot' })
