import { fromBase64, toBase64 } from '../web-page'
import { createCompiler, initializeCompiler } from './engine'
import { type CompileRequest, isFontFile, packageKey, vaultPath } from './protocol'

type Input =
  | { type: 'init'; wasm: Uint8Array; fonts: Uint8Array[] }
  | { type: 'compile'; request: CompileRequest }
const endpoint = globalThis as unknown as {
  postMessage(value: object): void
  onmessage: ((event: MessageEvent<Input>) => void) | null
}
let fonts: Uint8Array[] = []
let busy = false
let files = new Map<string, Uint8Array>()
const archives = new Map<string, Uint8Array>()
let compiler: Awaited<ReturnType<typeof createCompiler>> | null = null
let previousMain: { path: string; bytes: Uint8Array | undefined } | null = null
endpoint.onmessage = (event) => {
  void (async () => {
    const input = event.data
    if (input.type === 'init') {
      try {
        await initializeCompiler(input.wasm)
        fonts = input.fonts
        endpoint.postMessage({ type: 'ready' })
      } catch (cause) {
        endpoint.postMessage({
          type: 'error',
          message: cause instanceof Error ? cause.message : 'Cannot initialize the compiler.',
        })
      }
      return
    }
    const { request } = input
    const send = (value: object) => endpoint.postMessage({ ...value, id: request.id })
    if (busy) {
      send({ type: 'error', message: 'The compiler is already running.' })
      return
    }
    busy = true
    try {
      // Validate and decode everything before touching the retained files, so
      // a malformed request cannot leave a half-applied delta behind. The
      // host transport has already recorded the delta as sent.
      const filesDelta = (request.files ?? []).map((file) => ({
        path: vaultPath(file.path),
        bytes: fromBase64(file.base64),
      }))
      const removedPaths = (request.removed ?? []).map((path) => vaultPath(path))
      const main = vaultPath(request.path)
      const archiveEntries = request.archives.map((archive) => ({
        key: archive.key,
        bytes: fromBase64(archive.base64),
      }))
      const changedArchives = archiveEntries
        .filter((archive) => {
          const existing = archives.get(archive.key)
          return (
            !existing ||
            existing.length !== archive.bytes.length ||
            existing.some((byte, index) => byte !== archive.bytes[index])
          )
        })
        .map((archive) => archive.key)
      if (previousMain) {
        if (previousMain.bytes) files.set(previousMain.path, previousMain.bytes)
        else files.delete(previousMain.path)
        previousMain = null
      }
      const fontsChanged =
        request.files?.some((file) => isFontFile(file.path)) ||
        request.removed?.some((path) => isFontFile(path))
      if (request.resetFiles || fontsChanged || changedArchives.length) {
        compiler?.dispose()
        compiler = null
      }
      if (request.resetFiles) files = new Map()
      // A changed archive must not be masked by files a warm compiler
      // extracted from the old archive under the same key.
      for (const key of changedArchives) {
        const prefix = `/packages/${key}/`
        for (const path of [...files.keys()]) if (path.startsWith(prefix)) files.delete(path)
      }
      for (const file of filesDelta) files.set(file.path, file.bytes)
      for (const path of removedPaths) files.delete(path)
      previousMain = { path: main, bytes: files.get(main) }
      files.set(main, new TextEncoder().encode(request.source))
      for (const archive of archiveEntries) archives.set(archive.key, archive.bytes)
      if (!compiler) {
        const currentFonts = [...fonts]
        for (const [path, bytes] of files) if (isFontFile(path)) currentFonts.push(bytes)
        compiler = await createCompiler(files, currentFonts, archives)
      }
      const result = compiler.compile(request.path)
      if (result.missing.length)
        send({
          type: 'packages',
          packages: result.missing.map((spec) => ({ ...spec, key: packageKey(spec) })),
        })
      else if (result.pdf)
        send({ type: 'pdf', base64: toBase64(result.pdf), dependencies: result.dependencies })
      else if (result.diagnostics.length)
        send({
          type: 'diagnostics',
          message: result.diagnostics.join('\n'),
          issues: result.issues,
        })
      else send({ type: 'error', message: 'Typst could not generate this PDF.' })
    } catch (cause) {
      send({ type: 'error', message: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      busy = false
    }
  })()
}
