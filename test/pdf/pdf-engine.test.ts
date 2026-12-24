import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('offline build includes the PDF worker without PDF.js resources', async () => {
  const output = await mkdtemp(join(tmpdir(), 'typo-web-'))
  const previous = process.env.TYPO_WEB_OUT
  process.env.TYPO_WEB_OUT = output
  try {
    await import('../../scripts/build-web')
    for (const kind of ['pdf', 'pdf-worker', 'pdf-renderer']) {
      const bundle = Bun.file(`${output}/${kind}.bundle.txt`)
      expect(await bundle.exists()).toBe(true)
      expect(bundle.size).toBeGreaterThan(100_000)
    }
    expect(await Bun.file(`${output}/pdf-resources.txt`).exists()).toBe(false)
  } finally {
    if (previous === undefined) delete process.env.TYPO_WEB_OUT
    else process.env.TYPO_WEB_OUT = previous
    await rm(output, { recursive: true, force: true })
  }
}, 120_000)
