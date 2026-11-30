import { Asset } from 'expo-asset'
import * as FileSystem from 'expo-file-system/legacy'
import { useCallback, useEffect, useRef, useState } from 'react'
import { pdfHtml } from './pdf/document'
import { pruneRuntimeCache, runtimeDirectory } from './runtime-cache'
import { runtimeErrorScript } from './runtime-errors'

const resources = {
  search: {
    'search.bundle.js': require('../dist/search.bundle.txt'),
  },
  pdf: {
    'pdf.bundle.js': require('../dist/pdf.bundle.txt'),
    'pdf-worker.bundle.js': require('../dist/pdf-worker.bundle.txt'),
    'pdf-renderer.bundle.js': require('../dist/pdf-renderer.bundle.txt'),
  },
  editor: {
    'editor.bundle.js': require('../dist/editor.bundle.txt'),
    'editor-worker.bundle.js': require('../dist/editor-worker.bundle.txt'),
    'tree-sitter.wasm': require('web-tree-sitter/web-tree-sitter.wasm'),
    'typst-grammar.wasm': require('@lumis-sh/wasm-typst/tree-sitter-typst.wasm'),
    'editor-font.ttf': require('../assets/fonts/JetBrainsMono-Regular.ttf'),
  },
  compiler: {
    'compiler.bundle.js': require('../dist/compiler.bundle.txt'),
    'compiler-worker.bundle.js': require('../dist/compiler-worker.bundle.txt'),
    'compiler.wasm': require('../dist/compiler.wasm'),
    'editor-font.ttf': require('../assets/fonts/JetBrainsMono-Regular.ttf'),
    'serif-regular.otf': require('../assets/fonts/typst/LibertinusSerif-Regular.otf'),
    'serif-bold.otf': require('../assets/fonts/typst/LibertinusSerif-Bold.otf'),
    'serif-italic.otf': require('../assets/fonts/typst/LibertinusSerif-Italic.otf'),
    'math.otf': require('../assets/fonts/typst/NewCMMath-Regular.otf'),
  },
}
type RuntimeKind = keyof typeof resources
const pending = new Map<string, Promise<string>>()

export function afterPaint(callback: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(callback)
  })
  return () => cancelAnimationFrame(frame)
}

export function webRuntime(kind: RuntimeKind): Promise<string> {
  const existing = pending.get(kind)
  if (existing) return existing
  const result = (async () => {
    if (!FileSystem.cacheDirectory) throw new Error('Private cache storage is unavailable.')
    // The compiler's wasm-bindgen bindings construct functions. The editor only needs WASM evaluation.
    const html =
      kind === 'pdf'
        ? pdfHtml()
        : `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline' ${kind === 'compiler' ? "'unsafe-eval'" : "'wasm-unsafe-eval'"}; worker-src blob:; style-src 'unsafe-inline'; font-src 'self' file:; connect-src 'self' file:; img-src data:">
${kind === 'editor' ? '<link rel="preload" href="editor-font.ttf" as="font" type="font/ttf" crossorigin>' : ''}
<style>@font-face {font-family:'JetBrains Mono';src:url('editor-font.ttf')}html,body{margin:0;height:100%}#editor{height:100%}</style>
</head><body><div id="editor"></div><script>${runtimeErrorScript(kind === 'editor' ? 'Source editor' : kind === 'search' ? 'Note search' : 'PDF compiler')}</script><script src="${kind}.bundle.js"></script></body></html>`
    const assets = Object.entries(resources[kind]).map(([name, module]) => ({
      name,
      asset: Asset.fromModule(module),
    }))
    // A changed shell or bundle must never reuse the WebView's cached scripts.
    const directory = runtimeDirectory(
      FileSystem.cacheDirectory,
      kind,
      html,
      assets.map(({ name, asset }) => [name, asset.hash ?? asset.uri])
    )
    const uri = `${directory}${kind}.html`
    // The document is moved into place last, so a complete set proves the copy finished.
    // Android can evict individual cache files, so trust the contents, not the directory.
    const present = await Promise.all(
      [uri, ...assets.map(({ name }) => `${directory}${name}`)].map(
        async (path) => (await FileSystem.getInfoAsync(path)).exists
      )
    )
    if (present.includes(false)) {
      await FileSystem.makeDirectoryAsync(directory, { intermediates: true })
      // A half-copied asset still exists, so drop the marker before repairing.
      await FileSystem.deleteAsync(uri, { idempotent: true })
      await Promise.all(
        assets.map(async ({ name, asset }) => {
          await asset.downloadAsync()
          if (!asset.localUri) throw new Error(`Cannot load bundled resource: ${name}`)
          await FileSystem.copyAsync({ from: asset.localUri, to: `${directory}${name}` })
        })
      )
      const staging = `${uri}.tmp`
      await FileSystem.writeAsStringAsync(staging, html)
      await FileSystem.moveAsync({ from: staging, to: uri })
    }
    // Cache cleanup must not delay or prevent the runtime from starting.
    void pruneRuntimeCache(FileSystem.cacheDirectory, kind, directory, FileSystem).catch(() => {})
    return uri
  })().catch((error: unknown) => {
    pending.delete(kind)
    throw error
  })
  pending.set(kind, result)
  return result
}

// Loading the runtime is the same wait for every host, and only the newest load
// may set the uri. The returned function is the same load, for a host that has
// to retry one by hand.
export function useWebRuntime(
  kind: RuntimeKind | null,
  onError: (cause: unknown) => void
): [string | null, () => void] {
  const [uri, setUri] = useState<string | null>(null)
  const failed = useRef(onError)
  failed.current = onError
  // Bumped by every load, so a load that is overtaken or cancelled settles into
  // nothing.
  const pending = useRef(0)
  const load = useCallback(() => {
    if (!kind) return
    const attempt = ++pending.current
    void webRuntime(kind).then(
      (path) => {
        if (attempt === pending.current) setUri(path)
      },
      (cause: unknown) => {
        if (attempt === pending.current) failed.current(cause)
      }
    )
  }, [kind])
  useEffect(() => {
    load()
    return () => {
      pending.current++
    }
  }, [load])
  return [uri, load]
}

// The WebView settings every runtime page needs. Only the file access it gets
// for its own directory differs.
export function runtimeSourceProps(uri: string, fileAccessFromFiles = true) {
  return {
    source: { uri },
    originWhitelist: ['file://*'],
    allowFileAccess: true,
    allowFileAccessFromFileURLs: fileAccessFromFiles,
    javaScriptEnabled: true,
    domStorageEnabled: false,
    setSupportMultipleWindows: false,
    onShouldStartLoadWithRequest: (request: { url: string }) =>
      request.url === uri || request.url === 'about:blank',
  }
}
