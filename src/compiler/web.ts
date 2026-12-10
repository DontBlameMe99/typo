import { localBytes, send } from '../web-page'
import type { CompileRequest } from './protocol'

declare global {
  interface Window {
    typoCompile(request: CompileRequest): Promise<void>
  }
}
let activeId: number | undefined
const start = (async () => {
  const code = await localBytes('compiler-worker.bundle.js')
  const url = URL.createObjectURL(
    new Blob([code as Uint8Array<ArrayBuffer>], { type: 'text/javascript' })
  )
  const worker = new Worker(url)
  const ready = new Promise<void>((resolve, reject) => {
    worker.onmessage = (event) => {
      if (event.data.type === 'ready') {
        URL.revokeObjectURL(url)
        resolve()
      } else {
        if (event.data.type === 'error' && event.data.id == null)
          reject(new Error(event.data.message))
        else send(event.data)
      }
    }
    worker.onerror = (event) => {
      URL.revokeObjectURL(url)
      const detail =
        !event.message || /^script error\.?$/iu.test(event.message)
          ? 'Android did not provide script error details. Reopen the note to retry.'
          : event.message
      const location = event.filename
        ? `\n${event.filename.split('/').pop()}, line ${event.lineno}, column ${event.colno}`
        : ''
      const message = `PDF compiler worker failed.\n${detail}${location}`
      reject(new Error(message))
      send({ type: 'crash', id: activeId, message })
    }
  })
  // Attach before fetching resources so startup failures cannot become unhandled rejections.
  void ready.catch(() => {})
  const [wasm, ...fonts] = await Promise.all(
    [
      'compiler.wasm',
      'editor-font.ttf',
      'serif-regular.otf',
      'serif-bold.otf',
      'serif-italic.otf',
      'math.otf',
    ].map((path) => localBytes(path))
  )
  worker.postMessage(
    { type: 'init', wasm, fonts },
    [wasm, ...fonts].map((bytes) => bytes.buffer)
  )
  await ready
  return worker
})()
window.typoCompile = async (request) => {
  try {
    activeId = request.id
    const worker = await start
    worker.postMessage({ type: 'compile', request })
  } catch (cause) {
    send({
      type: 'error',
      id: request.id,
      message: cause instanceof Error ? cause.message : 'Cannot load the compiler.',
    })
  }
}
void start
  .then(() => send({ type: 'boot' }))
  .catch((cause: unknown) =>
    send({
      type: 'error',
      message: cause instanceof Error ? cause.message : 'Cannot load the compiler.',
    })
  )
