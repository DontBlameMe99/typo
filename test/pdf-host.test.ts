import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import fc from 'fast-check'

const modules: Record<string, string> = {
  react: 'export const {useEffect,useMemo,useRef,useState,memo}=globalThis.hooks',
  'react/jsx-runtime': 'export const jsx=globalThis.jsx,jsxs=globalThis.jsx,Fragment="Fragment"',
  'expo-file-system/legacy': 'export const cacheDirectory="file:///cache/"',
  'react-native': `export const View="View",Text="Text",Pressable="Pressable",AccessibilityInfo={
      isReduceMotionEnabled:async()=>false,
      addEventListener:()=>({remove(){}})};
    export const StyleSheet={create:styles=>styles,hairlineWidth:1};
    export const Linking={openURL:async()=>{}};export const Alert={alert:()=>{}};
    export const Easing={linear:value=>value,cubic:value=>value,in:value=>value,out:value=>value};
    class Value{constructor(value){this.value=value}setValue(value){this.value=value}stopAnimation(){}interpolate(){return 0}}
    const animation={start(callback){callback?.({finished:true})},stop(){}};
    export const Animated={Value,View:"AnimatedView",Text:"AnimatedText",loop:()=>animation,
      timing:(value,config)=>{globalThis.timings.push(config.duration);return animation}}`,
  'react-native-svg': 'export const Svg="Svg",Circle="Circle",Path="Path"',
  'react-native-webview': 'export const WebView="WebView"',
  './about': 'export const issuesUrl="https://example.com/issues"',
  './ReportIssue': 'export const ReportIssue="ReportIssue"',
  './theme': `export const useTheme=()=>({colors:{soft:"#eee",ink:"#222",accent:"#555"},palette:{crust:"#11111b",surface0:"#313244",text:"#cdd6f4"}})`,
  './web-page': 'export const inlineJson=JSON.stringify',
  './web-runtime': `export const afterPaint=callback=>{callback();return ()=>{}};
    export const webRuntime=async()=>"file:///runtime/pdf.html";
    export const runtimeSourceProps=uri=>({source:{uri},originWhitelist:["file://*"],allowFileAccess:true,allowFileAccessFromFileURLs:true,javaScriptEnabled:true,domStorageEnabled:false,setSupportMultipleWindows:false,onShouldStartLoadWithRequest:request=>request.url===uri||request.url==="about:blank"})`,
}
const build = await Bun.build({
  entrypoints: [`${import.meta.dir}/../src/PdfViewer.tsx`],
  target: 'browser',
  format: 'cjs',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'native-host-test',
      setup(builder) {
        builder.onResolve({ filter: /^(react|expo-file-system|\.\/)/ }, (args) =>
          modules[args.path] ? { path: args.path, namespace: 'host-test' } : undefined
        )
        builder.onLoad({ filter: /.*/, namespace: 'host-test' }, (args) => ({
          contents: modules[args.path],
          loader: 'js',
        }))
      },
    },
  ],
})
if (!build.success) throw new AggregateError(build.logs, 'Cannot build the PDF host test.')
const code = await build.outputs[0].text()

type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void }
type Props = {
  source: { uri: string } | null
  active: boolean
  onError: (cause: Error) => void
}

async function host() {
  const slots: Slot[] = []
  const effects: (() => void)[] = []
  const timers = new Map<number, { callback: () => void; delay: number }>()
  const injections: string[] = []
  const errors: Error[] = []
  const timings: (number | undefined)[] = []
  let cursor = 0
  let timerId = 0
  let dirty = true
  let props: Props = {
    source: { uri: 'file:///a.pdf' },
    active: true,
    onError: (cause) => errors.push(cause),
  }
  let web:
    | {
        onMessage: (event: { nativeEvent: { data: string } }) => void
        onError: () => void
        onRenderProcessGone: () => void
      }
    | undefined
  let mounts = 0
  let webKey: unknown
  const slot = () => {
    const index = cursor++
    slots[index] ??= {}
    return slots[index]
  }
  const module = { exports: {} }
  runInNewContext(code, {
    module,
    timings,
    hooks: {
      useRef(initial: unknown) {
        const current = slot()
        current.value ??= { current: initial }
        return current.value
      },
      useState(initial: unknown) {
        const current = slot()
        if (!('value' in current)) current.value = initial
        return [
          current.value,
          (value: unknown) => {
            const next = typeof value === 'function' ? value(current.value) : value
            if (Object.is(current.value, next)) return
            current.value = next
            dirty = true
          },
        ]
      },
      useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
        const current = slot()
        if (current.deps?.every((value, index) => Object.is(value, deps[index]))) return
        current.deps = deps
        effects.push(() => {
          current.cleanup?.()
          current.cleanup = effect()
        })
      },
      useMemo(factory: () => unknown, deps: unknown[]) {
        const current = slot()
        if (
          'value' in current &&
          current.deps?.length === deps.length &&
          current.deps.every((value, index) => Object.is(value, deps[index]))
        )
          return current.value
        current.value = factory()
        current.deps = deps
        return current.value
      },
      memo(component: unknown) {
        return component
      },
    },
    jsx(
      type: string | ((props: Record<string, unknown>) => unknown),
      properties: Record<string, unknown>,
      key?: unknown
    ) {
      if (typeof type === 'function') return type(properties)
      if (type === 'WebView') {
        if (key !== webKey) mounts++
        webKey = key
        web = properties as typeof web
        const ref = properties.ref as { current: unknown }
        ref.current = { injectJavaScript: (script: string) => injections.push(script) }
      }
      return { type, properties }
    },
    setTimeout(callback: () => void, delay: number) {
      timers.set(++timerId, { callback, delay })
      return timerId
    },
    clearTimeout(id: number) {
      timers.delete(id)
    },
    setInterval(callback: () => void, delay: number) {
      const id = ++timerId
      const tick = () => {
        timers.set(id, { callback: tick, delay })
        callback()
      }
      timers.set(id, { callback: tick, delay })
      return id
    },
    clearInterval(id: number) {
      timers.delete(id)
    },
  })
  const render = (module.exports as { default: (props: Props) => unknown }).default
  let tree: unknown
  const types = () => {
    const found: string[] = []
    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object') return
      const element = node as { type?: string; properties?: { children?: unknown } }
      if (typeof element.type === 'string') found.push(element.type)
      const children = element.properties?.children
      if (Array.isArray(children)) children.forEach(visit)
      else visit(children)
    }
    visit(tree)
    return found
  }
  const flush = () => {
    let renders = 0
    while (dirty) {
      if (++renders > 20) throw new Error('PDF host did not settle')
      dirty = false
      cursor = 0
      tree = render(props)
      for (const effect of effects.splice(0)) effect()
    }
  }
  flush()
  await new Promise((resolve) => setImmediate(resolve))
  flush()
  return {
    errors,
    injections,
    flush,
    spinner() {
      return types().includes('Svg')
    },
    report() {
      return types().includes('ReportIssue')
    },
    texts() {
      const found: string[] = []
      const visit = (node: unknown) => {
        if (!node || typeof node !== 'object') return
        const element = node as { type?: string; properties?: { children?: unknown } }
        const children = element.properties?.children
        if (
          (element.type === 'Text' || element.type === 'AnimatedText') &&
          typeof children === 'string'
        )
          found.push(children)
        else if (Array.isArray(children)) children.forEach(visit)
        else visit(children)
      }
      visit(tree)
      return found.join('')
    },
    mounts: () => mounts,
    fadeDurations: () => timings.filter((duration) => duration === 180),
    webOpacity: () =>
      (web as unknown as { style?: { opacity?: number } } | undefined)?.style?.opacity,
    runTimers(delay: number) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== delay) continue
        timers.delete(id)
        timer.callback()
      }
      flush()
    },
    waitingForPage: () => [...timers.values()].some((timer) => timer.delay === 60_000),
    message(message: object, settle = true) {
      if (!web) throw new Error('WebView did not mount')
      web.onMessage({ nativeEvent: { data: JSON.stringify(message) } })
      if (settle) flush()
    },
    webError() {
      if (!web) throw new Error('WebView did not mount')
      web.onError()
      flush()
    },
    webGone() {
      if (!web) throw new Error('WebView did not mount')
      web.onRenderProcessGone()
      flush()
    },
    source(uri: string) {
      props = { ...props, source: { uri } }
      dirty = true
      flush()
    },
    setActive(active: boolean) {
      props = { ...props, active }
      dirty = true
      flush()
    },
    suspend() {
      props = { ...props, source: null }
      dirty = true
      flush()
    },
    refreshEffects() {
      for (const current of slots) current.deps = undefined
      dirty = true
      flush()
    },
  }
}

test('a fast first render is not reset by the boot load effect', async () => {
  const viewer = await host()
  viewer.message({ type: 'boot' }, false)
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' }, false)
  viewer.flush()
  expect(viewer.waitingForPage()).toBe(false)
  expect(viewer.injections.filter((script) => script.includes('.load('))).toHaveLength(1)
})

test('late rendered messages cannot undo the current PDF acknowledgement', async () => {
  const viewer = await host()
  viewer.message({ type: 'boot' })
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' })
  viewer.source('file:///b.pdf')
  expect(viewer.waitingForPage()).toBe(true)
  viewer.message({ type: 'rendered', uri: 'file:///b.pdf' })
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' })
  expect(viewer.waitingForPage()).toBe(false)
})

test('a viewer still behind the source shows no loading screen', async () => {
  const viewer = await host()
  viewer.message({ type: 'boot' })
  viewer.setActive(false)
  viewer.source('file:///b.pdf')
  viewer.runTimers(120)
  expect(viewer.spinner()).toBe(false)
  viewer.setActive(true)
  expect(viewer.spinner()).toBe(true)
  viewer.message({ type: 'rendered', uri: 'file:///b.pdf' })
  expect(viewer.spinner()).toBe(false)
})

test('the loading screen rotates its message, then settles on one and offers the tracker', async () => {
  const viewer = await host()
  viewer.message({ type: 'boot' })
  viewer.runTimers(120)
  viewer.runTimers(30_000)
  expect(viewer.texts()).toContain('Still compiling…')
  expect(viewer.report()).toBe(true)
  viewer.runTimers(5000)
  expect(viewer.texts()).toContain('Still compiling…')
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' })
  expect(viewer.texts()).toBe('')
  expect(viewer.report()).toBe(false)
})

test('a new PDF stays hidden until its first page is rendered', async () => {
  const viewer = await host()
  viewer.message({ type: 'boot' })
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' })
  viewer.source('file:///b.pdf')
  expect(viewer.spinner()).toBe(false)
  expect(viewer.webOpacity()).toBe(0)
  viewer.runTimers(120)
  expect(viewer.spinner()).toBe(true)
  viewer.message({ type: 'rendered', uri: 'file:///b.pdf' })
  expect(viewer.spinner()).toBe(false)
  expect(viewer.webOpacity()).toBe(1)
})

test('a transient viewer load failure remounts instead of failing the note', async () => {
  const viewer = await host()
  expect(viewer.mounts()).toBe(1)
  viewer.webError()
  expect(viewer.errors).toHaveLength(0)
  expect(viewer.mounts()).toBe(2)
  viewer.message({ type: 'boot' })
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' })
  expect(viewer.spinner()).toBe(false)
  expect(viewer.errors).toHaveLength(0)
})

test('a loaded viewer that is recycled remounts once more', async () => {
  const viewer = await host()
  viewer.message({ type: 'boot' })
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' })
  viewer.webGone()
  expect(viewer.errors).toHaveLength(0)
  expect(viewer.mounts()).toBe(2)
  viewer.message({ type: 'boot' })
  viewer.message({ type: 'rendered', uri: 'file:///a.pdf' })
  // The reload budget is per boot, so the next failure gets its own remount.
  viewer.webGone()
  expect(viewer.errors).toHaveLength(0)
  expect(viewer.mounts()).toBe(3)
})

test('a viewer that cannot load twice reports the failure', async () => {
  const viewer = await host()
  viewer.webError()
  viewer.webError()
  expect(viewer.errors.map((error) => error.message)).toEqual([
    'The offline PDF viewer could not load.',
  ])
})

// Property generalizations of the examples above. The recover budget is
// shared across failure kinds and resets only on boot (#175), the headline
// rotation clamps at the last message instead of wrapping (#183), and an
// inactive viewer shows no loading UI at all (#181).
test('failure sequences remount once per boot, then report every failure', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom('error' as const, 'gone' as const, 'boot' as const), {
        maxLength: 10,
      }),
      async (ops) => {
        const viewer = await host()
        let reloads = 0
        let mounts = 1
        const messages: string[] = []
        for (const op of ops) {
          if (op === 'boot') {
            viewer.message({ type: 'boot' })
            reloads = 0
          } else {
            if (op === 'error') viewer.webError()
            else viewer.webGone()
            if (reloads < 1) {
              reloads++
              mounts++
            } else {
              messages.push(
                op === 'error'
                  ? 'The offline PDF viewer could not load.'
                  : 'The PDF viewer stopped. Try reopening the PDF.'
              )
            }
          }
          expect(viewer.mounts()).toBe(mounts)
          expect(viewer.errors.map((error) => error.message)).toEqual(messages)
        }
      }
    ),
    { numRuns: 40, seed: 20261210 }
  )
})

test('the loading headline clamps at its last message and never wraps', async () => {
  const messages = [
    'Getting ready…',
    'Removing a Typo…',
    'Warming up…',
    'Setting the type…',
    'Compiling…',
    'Laying out pages…',
    'Measuring margins…',
    'Checking lines…',
    'Adding some polish…',
    'Almost there…',
  ]
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 15 }), async (turns) => {
      const viewer = await host()
      viewer.message({ type: 'boot' })
      viewer.runTimers(120)
      expect(viewer.texts()).toContain(messages[0])
      for (let turn = 0; turn < turns; turn++) viewer.runTimers(3000)
      const expected = messages[Math.min(turns, messages.length - 1)]
      expect(viewer.texts()).toContain(expected)
      expect(viewer.report()).toBe(false)
      if (turns >= messages.length) expect(viewer.texts()).not.toContain(messages[0])
    }),
    { numRuns: 32, seed: 20261210 }
  )
})

test('an inactive viewer never shows the loading screen', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 3 }),
      fc.boolean(),
      async (extraTurns, reactivate) => {
        const viewer = await host()
        viewer.message({ type: 'boot' })
        viewer.setActive(false)
        viewer.runTimers(120)
        for (let turn = 0; turn < extraTurns; turn++) viewer.runTimers(3000)
        viewer.runTimers(30_000)
        expect(viewer.spinner()).toBe(false)
        expect(viewer.report()).toBe(false)
        if (reactivate) {
          viewer.setActive(true)
          expect(viewer.spinner()).toBe(true)
        }
      }
    ),
    { numRuns: 24, seed: 20261210 }
  )
})
