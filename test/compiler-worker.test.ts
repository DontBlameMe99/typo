import { beforeAll, expect, test } from 'bun:test'
import { compilerMessage } from '../src/compiler/message'
import type { CompileRequest } from '../src/compiler/protocol'
import { fromBase64, toBase64 } from '../src/web-page'

type Message = { type: string; id?: number; message?: string; base64?: string }

const messages: Message[] = []
let wake: (() => void) | null = null
const endpoint = globalThis as unknown as {
  postMessage(value: Message): void
  onmessage(event: { data: unknown }): void
}
endpoint.postMessage = (value) => {
  messages.push(value)
  wake?.()
}
await import('../src/compiler/worker')

const next = async () => {
  while (!messages.length) await new Promise<void>((resolve) => (wake = resolve))
  return messages.shift() as Message
}
const compile = async (request: CompileRequest) => {
  endpoint.onmessage({ data: { type: 'compile', request } })
  return next()
}

beforeAll(async () => {
  const wasm = new Uint8Array(
    await Bun.file(
      'node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm'
    ).arrayBuffer()
  )
  const fonts = await Promise.all(
    ['assets/fonts/typst/LibertinusSerif-Regular.otf'].map(
      async (path) => new Uint8Array(await Bun.file(path).arrayBuffer())
    )
  )
  endpoint.onmessage({ data: { type: 'init', wasm, fonts } })
  expect(await next()).toEqual({ type: 'ready' })
})

test('the worker reports Typst diagnostics apart from runtime failures', async () => {
  const request = { id: 1, path: 'bad.typ', source: '#unknown-function()', archives: [] }
  const diagnostics = await compile(request)
  expect(diagnostics.type).toBe('diagnostics')
  expect(diagnostics.message).toContain('unknown variable')
})

test('base64 decoding preserves bytes across chunk boundaries', () => {
  for (const length of [0, 8191, 8192, 8193, 20000]) {
    const bytes = Uint8Array.from({ length }, (_, index) => index % 251)
    expect(fromBase64(toBase64(bytes))).toEqual(bytes)
  }
})

test('worker messages validate their ids and payloads', () => {
  expect(compilerMessage('{"type":"boot","id":"x"}')).toEqual({ type: 'boot' })
  expect(compilerMessage('{"type":"crash","message":"boom"}')).toEqual({
    type: 'crash',
    message: 'boom',
  })
  expect(compilerMessage('{"type":"crash","message":3}')).toEqual({
    type: 'crash',
    message: undefined,
  })
  expect(compilerMessage('{"type":"error","id":"1","message":"boom"}')).toBeNull()
  expect(compilerMessage('{"type":"error","id":null,"message":"boom"}')).toEqual({
    type: 'error',
    id: undefined,
    message: 'boom',
  })
  expect(
    compilerMessage('{"type":"pdf","id":1,"base64":"JVBERi0x","dependencies":["a.typ"]}')
  ).toEqual({ type: 'pdf', id: 1, base64: 'JVBERi0x', dependencies: ['a.typ'] })
  expect(compilerMessage('{"type":"pdf","id":1,"base64":"nope","dependencies":[]}')).toBeNull()
  expect(compilerMessage('{"type":"pdf","id":1,"base64":"JVBERi0x","dependencies":[3]}')).toBeNull()
  expect(
    compilerMessage(
      JSON.stringify({
        type: 'diagnostics',
        id: 7,
        issues: [
          { path: 'a.typ', line: 1, column: 2, severity: 'error', message: 'bad' },
          { path: 'b.typ', line: '1', column: 2, severity: 'error', message: 'bad line' },
          { path: 'c.typ', line: 1, column: 2, severity: 'fatal', message: 'bad severity' },
        ],
      })
    )
  ).toEqual({
    type: 'diagnostics',
    id: 7,
    message: undefined,
    issues: [{ path: 'a.typ', line: 1, column: 2, severity: 'error', message: 'bad' }],
  })
  expect(compilerMessage('{"type":"diagnostics","id":"7","issues":[]}')).toBeNull()
  expect(compilerMessage('{"type":"packages","id":3,"packages":{}}')).toBeNull()
  expect(compilerMessage('{"type":"nope"}')).toBeNull()
  expect(() => compilerMessage('not json')).toThrow()
})
