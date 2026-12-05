import { describe, expect, test } from 'bun:test'
import { pdfHtml } from '../src/pdf/document'
import {
  clampPage,
  clampZoom,
  columnOffset,
  MAX_CACHED_PAGES,
  MAX_CACHED_PIXELS,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  pageAtOffset,
  pageGeometry,
  pageLayout,
  retainPages,
  scrollLimit,
  zoomTransform,
  zoomView,
} from '../src/pdf/layout'
import { RenderQueue } from '../src/pdf/render-queue'
import { selectionBands } from '../src/pdf/selection'
import { deferred } from './helpers/deferred'

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve))

describe('PDF layout', () => {
  test('fits page width with a margin and uses the screen pixel ratio', () => {
    const layout = pageLayout(600, 800, 384, 2)
    expect(layout.cssWidth).toBeCloseTo(336)
    expect(layout.cssHeight).toBeCloseTo(448)
    expect(layout.width).toBe(672)
    expect(layout.height).toBe(896)
  })

  test('caps canvas pixels and each side on large screens', () => {
    for (const [width, height] of [
      [600, 800],
      [200, 10000],
      [10000, 200],
    ]) {
      const layout = pageLayout(width, height, 2500, 4)
      expect(layout.width * layout.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS)
      expect(layout.width).toBeLessThanOrEqual(MAX_CANVAS_SIDE)
      expect(layout.height).toBeLessThanOrEqual(MAX_CANVAS_SIDE)
      expect(layout.width).toBeGreaterThan(0)
      expect(layout.height).toBeGreaterThan(0)
    }
  })

  test('rejects invalid page dimensions and clamps page and zoom input', () => {
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => pageLayout(value, 800, 384, 1)).toThrow('invalid dimensions')
    expect(() => pageLayout(1, 1e308, 384, 1)).toThrow('invalid dimensions')
    expect(clampPage(-5, 50)).toBe(1)
    expect(clampPage(500, 50)).toBe(50)
    expect(clampPage(2.6, 50)).toBe(3)
    expect(clampPage(Number.NaN, 50)).toBe(1)
    expect(clampZoom(0.1)).toBe(0.5)
    expect(clampZoom(10)).toBe(4)
    expect(clampZoom(Number.NaN)).toBe(1)
  })
})

describe('PDF page geometry', () => {
  test('offsets pages the way the page column stacks them', () => {
    const ratios = [800 / 600, 400 / 800, 800 / 600]
    const { tops, bottoms } = pageGeometry(ratios, 336)
    expect(tops).toEqual([24, 24 + 448 + 16, 24 + 448 + 16 + 168 + 16])
    expect(bottoms[0]).toBe(24 + 448)
    // A point at a page border stays on that page, and one inside the gap below it
    // belongs to the page underneath.
    expect(pageAtOffset({ tops, bottoms }, 0)).toBe(0)
    expect(pageAtOffset({ tops, bottoms }, 24 + 448)).toBe(0)
    expect(pageAtOffset({ tops, bottoms }, 24 + 448 + 1)).toBe(1)
    expect(pageAtOffset({ tops, bottoms }, 24 + 448 + 16 + 168)).toBe(1)
    expect(pageAtOffset({ tops, bottoms }, 24 + 448 + 16 + 169)).toBe(2)
    expect(pageGeometry([], 336)).toEqual({ tops: [], bottoms: [] })
  })

  test('centers the column while it is narrower than the viewport', () => {
    const column = { width: 384, height: 1000 }
    expect(columnOffset(column, { width: 384, height: 800 }, 1)).toBe(0)
    expect(columnOffset(column, { width: 384, height: 800 }, 0.5)).toBe(96)
    // A wide viewport centers the column, so its page sits 24px inside that offset.
    expect(columnOffset(column, { width: 1200, height: 800 }, 1)).toBe(408)
    expect(zoomTransform(column, { width: 384, height: 800 }, 1)).toBe('')
    expect(zoomTransform(column, { width: 384, height: 800 }, 2)).toBe(
      'translate3d(0px, 0, 0) scale(2)'
    )
    // A column still narrower than a wide viewport stays centered.
    expect(zoomTransform(column, { width: 900, height: 800 }, 2)).toBe(
      'translate3d(66px, 0, 0) scale(2)'
    )
  })

  test('scrolls the column as far as its scaled pixels reach', () => {
    const column = { width: 384, height: 1000 }
    const viewport = { width: 384, height: 800 }
    expect(scrollLimit(column, viewport, 1)).toEqual({ x: 0, y: 200 })
    expect(scrollLimit(column, viewport, 2)).toEqual({ x: 384, y: 1200 })
    expect(scrollLimit(column, viewport, 0.5)).toEqual({ x: 0, y: 0 })
  })

  test('holds the grabbed point of a page under the fingers', () => {
    const column = { width: 384, height: 2000 }
    const viewport = { width: 384, height: 800 }
    const anchor = { x: 0.5, y: 0.25 }
    const page = { top: 424, height: 1000 }
    // Zooming in around a point halfway across a page puts that point back under the
    // same pixel, and the scroll it lands on is the scroll the gesture painted.
    expect(
      zoomView({ column, viewport, zoom: 1, point: { x: 192, y: 400 }, anchor, page })
    ).toEqual({ x: 0, y: 274 })
    expect(
      zoomView({ column, viewport, zoom: 2, point: { x: 192, y: 400 }, anchor, page })
    ).toEqual({ x: 192, y: 948 })
    // Zoomed out the column is narrower than the viewport, so it centers and cannot
    // scroll sideways at all.
    expect(
      zoomView({ column, viewport, zoom: 0.5, point: { x: 192, y: 400 }, anchor, page })
    ).toEqual({ x: 0, y: 0 })
  })
})

describe('PDF page retention', () => {
  test('keeps the visible range and the newest usable pages outside it', () => {
    const { keep, drop } = retainPages([0, 1, 8, 20, 21, 42], 20, 22, () => 1)
    expect(keep).toEqual([20, 21, 0, 1, 8, 42])
    expect(drop).toEqual([])
    expect(retainPages([0, 1, 8, 20, 21, 42], 20, 22, () => 1, 2)).toEqual({
      keep: [20, 21, 8, 42],
      drop: [0, 1],
    })
  })

  test('drops pages that are stale or older than the cache size', () => {
    const usable = (index: number) => (index % 2 === 0 ? 1 : 0)
    expect(retainPages([1, 2, 3, 4, 5, 6], 10, 11, usable)).toEqual({
      keep: [2, 4, 6],
      drop: [1, 3, 5],
    })
    expect(retainPages([0, 1, 2, 3, 4, 5], 0, 1, () => 1, 2)).toEqual({
      keep: [0, 1, 4, 5],
      drop: [2, 3],
    })
    expect(retainPages([0, 1], 5, 6, () => 1, 0)).toEqual({ keep: [], drop: [0, 1] })
    expect(MAX_CACHED_PAGES).toBeGreaterThan(0)
  })

  test('keeps one page even when it alone exceeds the pixel budget', () => {
    const large = 4_000_000
    expect(retainPages([0, 1, 2], 10, 11, () => large, 4, MAX_CACHED_PIXELS)).toEqual({
      keep: [2],
      drop: [0, 1],
    })
    expect(MAX_CACHED_PIXELS).toBeGreaterThan(0)
  })
})

describe('PDF selection bands', () => {
  const range = (rects: [number, number, number, number][]) =>
    ({
      getClientRects: () =>
        rects.map(([left, top, width, height]) => ({
          left,
          top,
          width,
          height,
          right: left + width,
          bottom: top + height,
        })),
    }) as unknown as Range
  const bounds = (left: number, top: number) => ({ left, top }) as DOMRect

  test('merges neighbouring boxes of one line into a single band', () => {
    const bands = selectionBands(
      range([
        [0, 0, 20, 10],
        [22, 0, 20, 10],
      ]),
      bounds(0, 0)
    )
    expect(bands).toEqual([{ left: 0, top: 0, right: 42, bottom: 10 }])
  })

  test('keeps boxes on separate lines apart and ignores empty ones', () => {
    const bands = selectionBands(
      range([
        [0, 0, 20, 10],
        [0, 0, 0, 10],
        [0, 40, 20, 10],
      ]),
      bounds(0, 0)
    )
    expect(bands).toEqual([
      { left: 0, top: 0, right: 20, bottom: 10 },
      { left: 0, top: 40, right: 20, bottom: 50 },
    ])
  })

  test('measures boxes from the corner of the selection surface', () => {
    const bands = selectionBands(range([[10, 20, 30, 10]]), bounds(10, 5))
    expect(bands).toEqual([{ left: 0, top: 15, right: 30, bottom: 25 }])
  })
})

describe('PDF render queue', () => {
  test('reports whether a pass is still pending or running', async () => {
    const release = deferred<void>()
    const started = deferred<void>()
    const queue = new RenderQueue<number>(
      async () => {
        started.resolve()
        await release.promise
      },
      () => {}
    )
    expect(queue.busy).toBe(false)
    queue.request(1)
    expect(queue.busy).toBe(true)
    await started.promise
    expect(queue.busy).toBe(true)
    release.resolve()
    await queue.dispose()
    expect(queue.busy).toBe(false)
  })

  test('coalesces rapid input and cancels before reusing the canvas', async () => {
    const release = deferred<void>()
    const started = deferred<void>()
    const rendered = deferred<void>()
    const seen: number[] = []
    let active: AbortSignal | undefined
    const errors: unknown[] = []
    const queue = new RenderQueue<number>(
      async (value, signal) => {
        seen.push(value)
        if (value === 1) {
          active = signal
          started.resolve()
          await release.promise
        } else rendered.resolve()
      },
      (cause) => errors.push(cause)
    )
    queue.request(1)
    await started.promise
    queue.request(2)
    queue.request(3)
    expect(active?.aborted).toBe(true)
    await tick()
    expect(seen).toEqual([1])
    release.resolve()
    await rendered.promise
    await queue.dispose()
    expect(seen).toEqual([1, 3])
    expect(errors).toEqual([])
  })

  test('a request that keeps the active render running still starts the newest work', async () => {
    const release = deferred<void>()
    const started = deferred<void>()
    const rendered = deferred<void>()
    const seen: number[] = []
    let canceled = false
    const queue = new RenderQueue<number>(
      async (value, signal) => {
        seen.push(value)
        if (value === 1) {
          started.resolve()
          await release.promise
          canceled = signal.aborted
        } else rendered.resolve()
      },
      () => {}
    )
    queue.request(1)
    await started.promise
    queue.request(2, false)
    await tick()
    expect(seen).toEqual([1])
    release.resolve()
    await rendered.promise
    await queue.dispose()
    expect(canceled).toBe(false)
    expect(seen).toEqual([1, 2])
  })

  test('synchronous requests render only the latest page', async () => {
    const rendered = deferred<void>()
    const seen: number[] = []
    const queue = new RenderQueue<number>(
      async (value) => {
        seen.push(value)
        rendered.resolve()
      },
      () => {}
    )
    queue.request(1)
    queue.request(20)
    queue.request(100)
    await rendered.promise
    await queue.dispose()
    expect(seen).toEqual([100])
  })

  test('reports real errors and ignores canceled render failures', async () => {
    const started = deferred<void>()
    const release = deferred<void>()
    const failed = deferred<void>()
    const errors: unknown[] = []
    const queue = new RenderQueue<number>(
      async (value) => {
        if (value === 1) {
          started.resolve()
          await release.promise
        }
        throw new Error(`page ${value}`)
      },
      (cause) => {
        errors.push(cause)
        failed.resolve()
      }
    )
    queue.request(1)
    await started.promise
    queue.request(2)
    release.resolve()
    await failed.promise
    await queue.dispose()
    expect(errors.map(String)).toEqual(['Error: page 2'])
  })

  test('disposal waits for cleanup and never starts a pending or future page', async () => {
    const started = deferred<void>()
    const release = deferred<void>()
    const seen: number[] = []
    const queue = new RenderQueue<number>(
      async (value) => {
        seen.push(value)
        started.resolve()
        await release.promise
      },
      () => {}
    )
    queue.request(1)
    await started.promise
    queue.request(2)
    let disposed = false
    const disposing = queue.dispose().then(() => {
      disposed = true
    })
    await tick()
    expect(disposed).toBe(false)
    release.resolve()
    await disposing
    queue.request(3)
    await tick()
    expect(seen).toEqual([1])
  })
})

test('offline PDF shell has continuous pages, no toolbar or remote scripts, and a restricted CSP', () => {
  const html = pdfHtml()
  for (const id of ['scroll', 'extent', 'pages', 'status']) expect(html).toContain(`id="${id}"`)
  expect(html).not.toContain('<button')
  expect(html).not.toContain('<nav')
  expect(html).toContain('padding:24px')
  expect(html).toContain('gap:16px')
  expect(html).toContain('box-shadow:0 10px 30px rgba(0,0,0,.5)')
  // The page keeps a white placeholder only until its canvas is painted, so no white
  // shows through the canvas edge as a seam at a fractional page offset.
  expect(html).toContain('.page:has(canvas){background:transparent}')
  expect(html).toContain('height:calc(var(--page-width) * var(--page-ratio))')
  expect(html).toContain('content:attr(data-page)')
  expect(html).toContain('white-space:nowrap')
  expect(html).not.toContain('aspect-ratio')
  expect(html).toContain('touch-action:pan-x pan-y')
  expect(html).toContain('overflow-anchor:none')
  expect(html).toContain('scrollbar-width:none')
  expect(html).toContain('#scroll::-webkit-scrollbar{display:none}')
  expect(html).not.toContain('scrollbar-gutter')
  expect(html).toContain('aria-label="PDF pages" tabindex="0"')
  expect(html).toContain('src="pdf.bundle.js"')
  expect(html).toContain("default-src 'none'")
  expect(html).toContain("connect-src 'self' file:")
  expect(html).not.toContain('https://')
  expect(html).not.toContain("'unsafe-eval'")
  expect(html).not.toContain('Loading')
  expect(html).not.toContain('Rendering')
  expect(html).toContain('aria-live="polite"></div>')
})
