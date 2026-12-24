import { expect, test } from 'bun:test'
import { runtimeErrorScript } from '../../src/runtime/runtime-errors'

function runtime(component = 'Source editor') {
  const listeners = new Map<string, (event: object) => void>()
  const messages: { type: string; message: string }[] = []
  const window = {
    addEventListener: (type: string, listener: (event: object) => void) =>
      listeners.set(type, listener),
    ReactNativeWebView: { postMessage: (value: string) => messages.push(JSON.parse(value)) },
  }
  new Function('window', runtimeErrorScript(component))(window)
  return {
    emit: (type: string, event: object) => listeners.get(type)?.(event),
    messages,
  }
}

test('runtime reporting does not depend on Hermes preserving function source', () => {
  const original = Function.prototype.toString
  Function.prototype.toString = () => 'function reportRuntimeErrors() { [bytecode] }'
  try {
    const { emit, messages } = runtime('PDF viewer')
    emit('error', { message: 'Startup failed' })
    expect(messages[0]?.message).toBe('PDF viewer failed.\nStartup failed')
  } finally {
    Function.prototype.toString = original
  }
})
