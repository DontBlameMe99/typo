import { File } from 'expo-file-system'

/**
 * Write the new contents to a sibling file and move it over the destination, so
 * a half written file never replaces the saved one.
 */
export async function writeJsonAtomically(path: string, text: string): Promise<void> {
  const pending = new File(`${path}.writing`)
  await pending.write(text)
  await pending.move(new File(path), { overwrite: true })
}
