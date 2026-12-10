import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { runtimeErrorScript } from '../src/runtime-errors'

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

test('any component name yields a runnable script that prefixes its failures', () => {
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom('a', '"', "'", '\\', '\n', '<', '}', '(', 'é', '/'), {
        maxLength: 16,
      }),
      fc.string({ maxLength: 20 }),
      (chars, detail) => {
        const component = chars.join('')
        const { emit, messages } = runtime(component)
        emit('error', { message: detail || 'Boom' })
        expect(messages).toHaveLength(1)
        expect(messages[0]?.type).toBe('error')
        expect(messages[0]?.message.startsWith(`${component} failed.\n`)).toBe(true)
        emit('unhandledrejection', { reason: detail })
        expect(messages[1]?.message).toBe(`${component} failed.\n${detail}`)
      }
    ),
    { numRuns: 100, seed: 20261210 }
  )
})
