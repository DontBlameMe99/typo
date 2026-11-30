import { File } from 'expo-file-system'

/**
 * A launch that is killed while the file is written must not leave a corrupt
 * file behind: the previous version stays readable until the new one replaces
 * it in a single move.
 */
export async function writeJsonAtomically(path: string, text: string): Promise<void> {
  const pending = new File(`${path}.writing`)
  await pending.write(text)
  await pending.move(new File(path), { overwrite: true })
}
