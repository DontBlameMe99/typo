import { File } from 'expo-file-system'

const writes = new Map<string, Promise<void>>()
let sequence = 0

async function writeOnce(path: string, text: string): Promise<void> {
  const pending = new File(`${path}.writing-${++sequence}-${Math.random().toString(36).slice(2)}`)
  try {
    await pending.write(text)
    await pending.move(new File(path), { overwrite: true })
  } catch (cause) {
    try {
      await pending.delete()
    } catch {}
    throw cause
  }
}

/**
 * Write the new contents to a sibling file and move it over the destination, so
 * a half written file never replaces the saved one. Calls for one path run in
 * order behind a unique sibling name, so concurrent writers cannot cross.
 */
export function writeJsonAtomically(path: string, text: string): Promise<void> {
  const previous = writes.get(path) ?? Promise.resolve()
  const next = previous.then(
    () => writeOnce(path, text),
    () => writeOnce(path, text)
  )
  writes.set(path, next)
  const cleanup = () => {
    if (writes.get(path) === next) writes.delete(path)
  }
  void next.then(cleanup, cleanup)
  return next
}
