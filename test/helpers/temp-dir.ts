import { afterAll } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Creates a temporary directory and removes it when the test file finishes.
export async function tempDir(name: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), name))
  afterAll(() => rm(directory, { recursive: true, force: true }))
  return directory
}
