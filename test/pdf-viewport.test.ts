import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { pageLayout, viewportPages } from '../src/pdf/layout'

const build = await Bun.build({
  entrypoints: [`${import.meta.dir}/../src/pdf/web.ts`],
  target: 'browser',
  plugins: [
    {
      name: 'pdf-viewport-test',
      setup(builder) {
        builder.onResolve({ filter: /^(pdfjs-dist\/|\.\/local$)/ }, (args) => ({
          path: args.path,
          namespace: 'viewport-test',
        }))
        builder.onLoad({ filter: /.*/, namespace: 'viewport-test' }, (args) => ({
          contents:
            args.path === './local'
              ? 'export const localBytes=async()=>new Uint8Array([1])'
              : 'export const GlobalWorkerOptions={}; export const getDocument=()=>globalThis.pdfTask; export class TextLayer{constructor({container}){this.container=container;this.textDivs=[]} render(){const span=document.createElement("span");span.textContent="selectable";this.container.append(span);this.textDivs.push(span);return Promise.resolve()} cancel(){}}',
          loader: 'js',
        }))
      },
    },
  ],
})
if (!build.success) throw new AggregateError(build.logs, 'Cannot build the PDF viewport test.')
const code = await build.outputs[0].text()

type TouchEvent = { touches: { clientX: number; clientY: number }[]; preventDefault(): void }

class Node {
  children: Node[] = []
  parent: Node | null = null
  properties = new Map<string, string>()
  attributes = new Map<string, string>()
  listeners = new Map<string, (event: TouchEvent) => void>()
  style = {
    width: '',
    height: '',
    left: '',
    top: '',
    transform: '',
    transformOrigin: '',
    willChange: '',
    setProperty: (key: string, value: string) => this.properties.set(key, value),
  }
  width = 0
  height = 0
  scrollTop = 0
  scrollLeft = 0
  clientWidth = 384
  clientHeight = 480
  textContent = ''

  constructor(readonly tag: string) {}

  className = ''

  get offsetWidth(): number {
    return Number.parseFloat(this.parent?.properties.get('--page-width') ?? '336')
  }
  get offsetHeight(): number {
    return this.offsetWidth * Number(this.properties.get('--page-ratio') ?? 1)
  }
  get offsetTop(): number {
    const siblings = this.parent?.children ?? []
    return siblings
      .slice(0, siblings.indexOf(this))
      .reduce((top, node) => top + node.offsetHeight + 16, 24)
  }
  get offsetLeft() {
    return 24
  }
  getBoundingClientRect() {
    return { left: 0, top: 0 }
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  addEventListener(type: string, callback: (event: TouchEvent) => void) {
    this.listeners.set(type, callback)
  }
  dispatch(
    type: string,
    touches: { clientX: number; clientY: number }[] = [],
    extra: Record<string, unknown> = {}
  ) {
    this.listeners.get(type)?.({ touches, preventDefault() {}, ...extra })
  }
  append(...children: Node[]) {
    for (const child of children)
      for (const next of child.tag === 'fragment' ? [...child.children] : [child]) {
        next.remove()
        next.parent = this
        this.children.push(next)
      }
  }
  replaceChildren(...children: Node[]) {
    for (const previous of [...this.children]) previous.remove()
    this.append(...children)
  }
  remove() {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = null
  }
  querySelectorAll(tag: string): Node[] {
    return this.children.flatMap((node) => [
      ...(node.tag === tag ? [node] : []),
      ...node.querySelectorAll(tag),
    ])
  }
  scrollTo(x: number, y: number) {
    this.scrollLeft = x
    this.scrollTop = y
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const touches = (distance: number, x = 180, y = 200) => [
  { clientX: x - distance / 2, clientY: y },
  { clientX: x + distance / 2, clientY: y },
]

async function viewer(count = 120, options: { holdLayout?: boolean } = {}) {
  const scroll = new Node('scroll')
  const extent = new Node('extent')
  const pages = new Node('pages')
  const status = new Node('status')
  const frames = new Map<number, () => void>()
  const timers = new Map<number, () => void>()
  const events = new Map<string, () => void>()
  const renders: number[] = []
  const fetches = new Map<number, number>()
  const cleanups = new Map<number, number>()
  const messages: {
    type: string
    page?: number
    pages?: number
    uri?: string
    url?: string
    message?: string
  }[] = []
  let id = 0
  let destroyed = 0
  let workers = 0
  let terminated = 0
  let inFlight = 0
  let maxInFlight = 0
  let holdNextRaster = false
  let releaseRaster = () => {}
  // Documents differ in page shape, so a reload can keep the page count but not the heights.
  let wide = false
  // Holding the later size batches lets one render pass finish before the layout does.
  let releaseLayout = () => {}
  let layoutGate: Promise<void> | null = options.holdLayout
    ? new Promise<void>((resolve) => {
        releaseLayout = resolve
      })
    : null
  const pdfTask = {
    promise: Promise.resolve({
      numPages: count,
      async getPage(number: number) {
        // Alternate portrait and landscape pages to exercise per-page geometry.
        const [width, height] = wide ? [600, 400] : number % 2 ? [600, 800] : [800, 400]
        if (layoutGate && number > 16) await layoutGate
        fetches.set(number, (fetches.get(number) ?? 0) + 1)
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await Promise.resolve()
        inFlight--
        return {
          getViewport: ({ scale }: { scale: number }) => ({
            width: width * scale,
            height: height * scale,
            convertToViewportPoint: (x: number, y: number) => [x * scale, y * scale],
          }),
          streamTextContent: () => ({}),
          getAnnotations: () =>
            Promise.resolve([
              { subtype: 'Link', rect: [0, 0, 100, 50], url: 'https://example.com/' },
            ]),
          render() {
            renders.push(number)
            const promise = holdNextRaster
              ? new Promise<void>((resolve) => {
                  releaseRaster = resolve
                })
              : Promise.resolve()
            holdNextRaster = false
            return { promise, cancel: () => releaseRaster() }
          },
          cleanup() {
            cleanups.set(number, (cleanups.get(number) ?? 0) + 1)
          },
        }
      },
    }),
    async destroy() {
      destroyed++
    },
  }
  const window = {
    devicePixelRatio: 2,
    typoPdf: undefined as unknown as { load(uri: string): void },
    ReactNativeWebView: { postMessage: (message: string) => messages.push(JSON.parse(message)) },
    addEventListener: (type: string, callback: () => void) => events.set(type, callback),
  }
  runInNewContext(code, {
    window,
    document: {
      getElementById: (id: string) => ({ scroll, extent, pages, status })[id],
      createElement: (tag: string) => new Node(tag),
      createDocumentFragment: () => new Node('fragment'),
      addEventListener() {},
    },
    pdfTask,
    AbortController,
    Blob,
    URL: { createObjectURL: () => 'blob:worker', revokeObjectURL() {} },
    Worker: class {
      constructor() {
        workers++
      }
      terminate() {
        terminated++
      }
    },
    requestAnimationFrame: (callback: () => void) => {
      frames.set(++id, callback)
      return id
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    setTimeout: (callback: () => void) => {
      timers.set(++id, callback)
      return id
    },
    clearTimeout: (id: number) => timers.delete(id),
  })
  const frame = async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    for (const callback of callbacks) callback()
    await settle()
  }
  window.typoPdf.load('file:///first.pdf')
  // Page sizes arrive in batches, so let the viewer finish before reading the tree.
  for (let turn = 0; turn < 64 && pages.children.length < count; turn++) await settle()
  await settle()
  return {
    scroll,
    extent,
    pages,
    frames,
    renders,
    messages,
    frame,
    counts: () => ({ destroyed, workers, terminated, maxInFlight }),
    fetches,
    cleanups,
    load: (uri: string) => window.typoPdf.load(uri),
    setWidePages: () => {
      wide = true
    },
    holdNextRaster: () => {
      holdNextRaster = true
    },
    release: async () => {
      releaseRaster()
      await settle()
    },
    releaseLayout: async () => {
      releaseLayout()
      layoutGate = null
      await settle()
    },
    fireTimers: () => {
      const pending = [...timers.values()]
      timers.clear()
      for (const callback of pending) callback()
    },
    async close() {
      releaseRaster()
      events.get('pagehide')?.()
      await settle()
      expect(destroyed).toBeGreaterThan(0)
    },
  }
}

test('visible pages precede overscan, including document edges and one-page documents', () => {
  expect(viewportPages(100, 102, 200)).toEqual({
    first: 99,
    last: 103,
    order: [100, 101, 102, 99, 103],
  })
  expect(viewportPages(0, 1, 200).order).toEqual([0, 1, 2])
  expect(viewportPages(198, 199, 200).order).toEqual([198, 199, 197])
  expect(viewportPages(0, 0, 1).order).toEqual([0])
})

test('page placeholders ask for sizes in bounded batches and keep document order', async () => {
  const view = await viewer()
  try {
    // One raster fetch may overlap the batch that measures page sizes.
    expect(view.counts().maxInFlight).toBeLessThanOrEqual(17)
    expect(view.pages.children).toHaveLength(120)
    expect(view.pages.children[0].properties.get('--page-ratio')).toBe(String(800 / 600))
    expect(view.pages.children[1].properties.get('--page-ratio')).toBe(String(400 / 800))
    expect(view.pages.children[0].properties.get('--user-unit')).toBe('1')
  } finally {
    await view.close()
  }
})

test('every page carries its own number and total, including three-digit counts', async () => {
  const view = await viewer(100)
  try {
    const labels = view.pages.children.map((page) => page.attributes.get('data-page'))
    expect(labels[0]).toBe('1 / 100')
    expect(labels[9]).toBe('10 / 100')
    expect(labels[99]).toBe('100 / 100')
    expect(view.pages.children[99].attributes.get('aria-label')).toBe('Page 100 of 100')
  } finally {
    await view.close()
  }
})

test('a distant jump renders visible mixed-size pages first and keeps a bounded cache', async () => {
  const view = await viewer()
  try {
    const start = view.pages.querySelectorAll('canvas')
    expect(start).toHaveLength(3)
    const target = view.pages.children[100]
    view.scroll.clientHeight = 500
    view.scroll.scrollTop = target.offsetTop
    view.renders.length = 0
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(view.renders).toEqual([101, 102, 100, 103])
    expect(view.pages.children[100].children[0].height).toBe(896)
    expect(view.pages.children[101].children[0].height).toBe(336)
    // The pages of the first view stay behind for a scroll back.
    expect(view.pages.querySelectorAll('canvas')).toHaveLength(7)

    // A second jump keeps the newest four pages and releases the older canvases.
    const stale = view.pages.children[0]
    const recent = view.pages.children[100].children[0]
    view.scroll.scrollTop = view.pages.children[50].offsetTop
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(stale.children).toHaveLength(0)
    expect(recent.parent).toBe(view.pages.children[100])
    expect(view.pages.querySelectorAll('canvas')).toHaveLength(8)
  } finally {
    await view.close()
  }
})

test('scrolling away and back reuses the cached canvases', async () => {
  const view = await viewer()
  try {
    const show = async (index: number) => {
      view.scroll.scrollTop = view.pages.children[index].offsetTop
      view.scroll.dispatch('scroll')
      await view.frame()
    }
    view.scroll.clientHeight = 500
    view.renders.length = 0
    await show(100)
    expect(view.renders).toEqual([101, 102, 100, 103])
    view.renders.length = 0
    await show(95)
    expect(view.renders).toHaveLength(4)
    view.renders.length = 0
    await show(100)
    expect(view.renders).toEqual([])
    expect(view.pages.children[100].querySelectorAll('canvas')).toHaveLength(1)
  } finally {
    await view.close()
  }
})

test('a scroll that still needs the page in flight lets its raster finish', async () => {
  const view = await viewer()
  try {
    view.scroll.clientHeight = 500
    view.scroll.scrollTop = view.pages.children[100].offsetTop
    view.renders.length = 0
    view.holdNextRaster()
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(view.renders).toEqual([101])
    view.scroll.scrollTop = view.pages.children[101].offsetTop
    view.scroll.dispatch('scroll')
    await view.frame()
    await view.release()
    await view.frame()
    expect(
      view.messages.filter((message) => message.type === 'rendered' && message.page === 101)
    ).toHaveLength(1)
    expect(view.renders).toEqual([101, 102, 103, 104])
  } finally {
    await view.close()
  }
})

test('zooming keeps the painted page instead of drawing it again', async () => {
  const view = await viewer()
  try {
    const fetches = view.fetches.get(1) ?? 0
    const painted = view.pages.children[0].children[0]
    view.renders.length = 0
    for (const [from, to] of [
      [100, 200],
      [200, 100],
    ]) {
      view.scroll.dispatch('touchstart', touches(from))
      view.scroll.dispatch('touchmove', touches(to))
      view.scroll.dispatch('touchend')
      await settle()
    }
    expect(view.renders).toEqual([])
    expect(view.pages.children[0].children[0]).toBe(painted)
    expect(view.fetches.get(1)).toBe(fetches)
    expect(view.cleanups.get(1)).toBe(1)
  } finally {
    await view.close()
  }
})

test('a loaded document does not trip the load watchdog', async () => {
  const view = await viewer(40, { holdLayout: true })
  try {
    // The first pages are drawn while the rest of the sizes are still being read, so
    // a render pass finishes before the last batch arms the watchdog.
    for (let turn = 0; turn < 8; turn++) await settle()
    expect(view.pages.children).toHaveLength(16)
    await view.releaseLayout()
    for (let turn = 0; turn < 64 && view.pages.children.length !== 40; turn++) await settle()
    await settle()
    view.fireTimers()
    expect(view.messages.filter((message) => message.type === 'error')).toEqual([])
  } finally {
    await view.close()
  }
})

test('a stalled size batch keeps the watchdog armed', async () => {
  const view = await viewer(40, { holdLayout: true })
  try {
    // The first pages are drawn while the second batch waits on the document. That
    // pass must not disarm the timer covering the wait.
    for (let turn = 0; turn < 8; turn++) await settle()
    expect(view.pages.children).toHaveLength(16)
    view.fireTimers()
    const errors = view.messages.filter((message) => message.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toContain('took too long')
  } finally {
    await view.close()
  }
})

test('another document with the same page count gets its own page offsets', async () => {
  const view = await viewer(4)
  try {
    expect(view.pages.children[1].offsetTop).toBe(24 + 448 + 16)
    view.setWidePages()
    view.load('file:///second.pdf')
    for (let turn = 0; turn < 64 && view.pages.children.length !== 4; turn++) await settle()
    await settle()
    expect(view.pages.children[1].properties.get('--page-ratio')).toBe(String(400 / 600))
    // A wide page is 224 CSS pixels tall, so the second page starts much higher.
    expect(view.pages.children[1].offsetTop).toBe(24 + 224 + 16)
    // With these heights the fourth page already crosses the viewport bottom, which
    // the old geometry would have put far below it.
    view.renders.length = 0
    view.scroll.scrollTop = view.pages.children[1].offsetTop
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(view.renders).toEqual([4])
  } finally {
    await view.close()
  }
})

test('a fling through pages rasters each page once', async () => {
  const view = await viewer()
  try {
    view.scroll.clientHeight = 500
    view.renders.length = 0
    for (let index = 0; index < 12; index++) {
      view.scroll.scrollTop = view.pages.children[index].offsetTop
      view.scroll.dispatch('scroll')
      await view.frame()
      await settle()
    }
    const counts = new Map<number, number>()
    for (const number of view.renders) counts.set(number, (counts.get(number) ?? 0) + 1)
    expect([...counts].filter(([, count]) => count > 1)).toEqual([])
    expect(counts.size).toBeGreaterThanOrEqual(10)
    // Only the pages near the viewport keep a canvas: the visible few, their
    // overscan neighbours, and the four cached pages behind them.
    expect(view.pages.querySelectorAll('canvas').length).toBeLessThanOrEqual(9)
  } finally {
    await view.close()
  }
})

test('only pages on screen carry a selection layer', async () => {
  const view = await viewer()
  try {
    const layers = (index: number) =>
      view.pages.children[index].children.filter((child) => child.className === 'textLayer')
    // The third page is prerendered below the viewport, so it waits for its text.
    expect(layers(2)).toHaveLength(0)
    view.scroll.scrollTop = view.pages.children[2].offsetTop
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(layers(2)).toHaveLength(1)
  } finally {
    await view.close()
  }
})

test('a rendered page gets a selectable text layer and clickable link annotations', async () => {
  const view = await viewer(1)
  try {
    const page = view.pages.children[0]
    const textLayer = page.children.find((child) => child.className === 'textLayer')
    const linkLayer = page.children.find((child) => child.className === 'linkLayer')
    expect(textLayer?.children.map((child) => child.textContent)).toEqual(['selectable'])
    expect(linkLayer?.children).toHaveLength(1)
    expect(linkLayer?.children[0].style.left).toBe('0%')
    expect(linkLayer?.children[0].style.width).toBe(`${(100 * 100) / 600}%`)
    expect(linkLayer?.children[0].attributes.get('href')).toBe('https://example.com/')
    linkLayer?.children[0].dispatch('click')
    expect(view.messages).toContainEqual({ type: 'link', url: 'https://example.com/' })
  } finally {
    await view.close()
  }
})

test('opening another PDF reuses the worker until the viewer unloads', async () => {
  const view = await viewer()
  try {
    expect(view.counts().workers).toBe(1)
    view.load('file:///second.pdf')
    await settle()
    expect(view.messages.at(-1)?.uri).toBe('file:///second.pdf')
    expect(view.counts().workers).toBe(1)
    expect(view.counts().terminated).toBe(0)
    await view.close()
    expect(view.counts().terminated).toBe(1)
  } finally {
    await view.close()
  }
})

test('a superseded raster cannot publish a canvas after a jump or source change', async () => {
  const view = await viewer()
  try {
    view.holdNextRaster()
    view.scroll.scrollTop = view.pages.children[100].offsetTop
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(view.renders.at(-1)).toBe(101)
    view.scroll.scrollTop = view.pages.children[50].offsetTop
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(view.pages.children[100].children).toHaveLength(0)
    expect(
      view.messages.some((message) => message.type === 'rendered' && message.page === 101)
    ).toBe(false)
    expect(view.pages.children[50].querySelectorAll('canvas')).toHaveLength(1)

    view.holdNextRaster()
    view.scroll.scrollTop = view.pages.children[80].offsetTop
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(view.renders.at(-1)).toBe(81)
    view.load('file:///second.pdf')
    await settle()
    expect(
      view.messages.some((message) => message.page === 81 && message.uri === 'file:///first.pdf')
    ).toBe(false)
    expect(view.messages.at(-1)?.uri).toBe('file:///second.pdf')
  } finally {
    await view.close()
  }
})

test('a pinch moves the column and the scroll instead of laying the pages out', async () => {
  const view = await viewer()
  try {
    view.renders.length = 0
    view.scroll.dispatch('touchstart', touches(100))
    for (const distance of [120, 150, 200]) view.scroll.dispatch('touchmove', touches(distance))
    // The pages keep the width they were laid out at for the whole gesture.
    expect(view.pages.properties.get('--page-width')).toBe('336px')
    expect(view.frames.size).toBe(1)
    await view.frame()
    expect(view.pages.properties.get('--page-width')).toBe('336px')
    // The gesture holds the grabbed point of the page under the fingers, and it is
    // the state the fingers leave behind: same transform, same scroll.
    expect(view.pages.style.transform).toBe('translate3d(0px, 0, 0) scale(2)')
    expect(view.scroll.scrollLeft).toBe(180)
    expect(view.scroll.scrollTop).toBe(200)
    // The scroller needs a box of its own at the scaled size: the scroll range a zoom
    // asks for is clamped away if it comes from a transformed child alone.
    expect(view.extent.style.width).toBe('768px')
    // The compositor has to scale the painted pages, not rasterize them again.
    expect(view.pages.style.willChange).toBe('transform')
    expect(view.renders).toEqual([])
    view.scroll.dispatch('touchmove', touches(250))
    view.scroll.dispatch('touchmove', touches(300))
    view.scroll.dispatch('touchend')
    expect(view.frames.size).toBe(0)
    expect(view.pages.style.transform).toBe('translate3d(0px, 0, 0) scale(3)')
    expect(view.extent.style.width).toBe('1152px')
    expect(view.pages.style.willChange).toBe('')
    expect(view.pages.properties.get('--page-width')).toBe('336px')
    expect(view.scroll.scrollLeft).toBe(360)
    expect(view.scroll.scrollTop).toBe(400)
    await settle()
    // The page is already drawn at the width it occupies, so a pinch costs no
    // drawing at all: the same canvas is stretched and left alone.
    expect(view.renders).toEqual([])
    expect(view.pages.children[0].children[0].width).toBe(pageLayout(600, 800, 384, 2).width)
  } finally {
    await view.close()
  }
})

test('a pinch after a scroll holds the point the fingers grabbed', async () => {
  const view = await viewer()
  try {
    // The column is scrolled, so the gesture has to land on the page under the
    // fingers rather than on the first one.
    view.scroll.scrollTop = 1000
    view.scroll.dispatch('touchstart', touches(100))
    view.scroll.dispatch('touchmove', touches(200))
    await view.frame()
    expect(view.pages.style.transform).toBe('translate3d(0px, 0, 0) scale(2)')
    expect(view.scroll.scrollLeft).toBe(180)
    expect(view.scroll.scrollTop).toBe(2200)
  } finally {
    await view.close()
  }
})

test('a pinch out centers a column narrower than the viewport', async () => {
  const view = await viewer()
  try {
    // Zooming out leaves a column narrower than the viewport, so the transform
    // carries the offset that keeps it centered and nothing can scroll sideways.
    view.scroll.dispatch('touchstart', touches(200))
    view.scroll.dispatch('touchmove', touches(100))
    await view.frame()
    expect(view.pages.style.transform).toBe('translate3d(96px, 0, 0) scale(0.5)')
    expect(view.scroll.scrollLeft).toBe(0)
    view.scroll.dispatch('touchend')
    expect(view.pages.style.transform).toBe('translate3d(96px, 0, 0) scale(0.5)')
    expect(view.pages.properties.get('--page-width')).toBe('336px')
  } finally {
    await view.close()
  }
})

test('a zoomed column still finds the page a scroll offset lands on', async () => {
  const view = await viewer()
  try {
    view.scroll.dispatch('touchstart', touches(100))
    view.scroll.dispatch('touchmove', touches(200))
    view.scroll.dispatch('touchend')
    await settle()
    expect(view.pages.style.transform).toBe('translate3d(0px, 0, 0) scale(2)')
    // The page offsets are kept at the width the pages are laid out at, so a scroll
    // offset, which counts scaled pixels, has to be scaled back to find its page.
    view.scroll.clientHeight = 500
    view.scroll.scrollTop = view.pages.children[3].offsetTop * 2
    view.renders.length = 0
    view.scroll.dispatch('scroll')
    await view.frame()
    expect(view.renders[0]).toBe(4)
  } finally {
    await view.close()
  }
})

test('touch cancellation flushes pinch and source switching drops its pending frame', async () => {
  const view = await viewer()
  try {
    view.scroll.dispatch('touchstart', touches(100))
    view.scroll.dispatch('touchmove', touches(150))
    view.scroll.dispatch('touchcancel')
    expect(view.frames.size).toBe(0)
    expect(view.pages.style.willChange).toBe('')
    expect(view.pages.properties.get('--page-width')).toBe('336px')
    await settle()
    view.scroll.dispatch('touchstart', touches(100))
    view.scroll.dispatch('touchmove', touches(200))
    expect(view.frames.size).toBe(1)
    view.load('file:///second.pdf')
    expect(view.frames.size).toBe(0)
    await settle()
    expect(view.pages.properties.get('--page-width')).toBe('336px')
    expect(view.messages.at(-1)?.uri).toBe('file:///second.pdf')
  } finally {
    await view.close()
  }
})
