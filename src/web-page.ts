declare global {
  interface Window {
    ReactNativeWebView?: { postMessage: (message: string) => void }
  }
}

export function send(message: object): void {
  window.ReactNativeWebView?.postMessage(JSON.stringify(message))
}

export function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
}

export type LocalBytesOptions = {
  timeoutMs?: number
  signal?: AbortSignal
  maxBytes?: number
  messages?: {
    load: string
    timeout: string
    empty?: string
    tooLarge?: string
    canceled?: string
  }
}

// The PDF viewer reads larger files than the bundled workers, so it allows longer and caps size.
export const pdfLocalBytesOptions: LocalBytesOptions = {
  timeoutMs: 60000,
  messages: {
    load: 'Cannot read the offline PDF resource.',
    timeout: 'Reading the PDF resource timed out.',
    empty: 'The PDF resource is empty or unavailable.',
    tooLarge: 'This PDF exceeds the 100 MiB viewer limit.',
    canceled: 'PDF loading canceled.',
  },
}

export function localBytes(
  path: string,
  { timeoutMs = 30000, signal, maxBytes, messages }: LocalBytesOptions = {}
): Promise<Uint8Array> {
  const load = messages?.load ?? `Cannot load bundled resource: ${path}`
  const timeout = messages?.timeout ?? `Timed out loading bundled resource: ${path}`
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    const abort = () => request.abort()
    const fail = (message: string) => reject(new Error(message))
    request.open('GET', path)
    request.responseType = 'arraybuffer'
    request.timeout = timeoutMs
    request.onload = () => {
      if (request.status !== 0 && request.status !== 200) {
        fail(load)
        return
      }
      const bytes = new Uint8Array(request.response ?? new ArrayBuffer(0))
      if (maxBytes && bytes.length > maxBytes) fail(messages?.tooLarge ?? load)
      else if (messages?.empty && !bytes.length) fail(messages.empty)
      else if (!request.response) fail(load)
      else resolve(bytes)
    }
    request.onprogress = (event) => {
      if (maxBytes && (event.loaded > maxBytes || event.total > maxBytes)) {
        fail(messages?.tooLarge ?? load)
        request.abort()
      }
    }
    request.onerror = () => fail(load)
    request.ontimeout = () => fail(timeout)
    request.onabort = () =>
      reject(new DOMException(messages?.canceled ?? 'Loading canceled.', 'AbortError'))
    request.onloadend = () => signal?.removeEventListener('abort', abort)
    if (signal?.aborted) {
      reject(new DOMException(messages?.canceled ?? 'Loading canceled.', 'AbortError'))
      return
    }
    signal?.addEventListener('abort', abort, { once: true })
    request.send()
  })
}

export function fromBase64(value: string): Uint8Array {
  const decoded = atob(value)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index)
  return bytes
}

export function toBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let index = 0; index < bytes.length; index += 8192)
    chunks.push(String.fromCharCode(...bytes.subarray(index, index + 8192)))
  return btoa(chunks.join(''))
}
