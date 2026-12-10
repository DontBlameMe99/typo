import { describe, expect, test } from 'bun:test'
import { pdfHtml } from '../src/pdf/document'
import {
  clampZoom,
  MAX_CACHED_PIXELS,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  pageAtOffset,
  pageGeometry,
  pageLayout,
  retainPages,
} from '../src/pdf/layout'
import { RenderQueue } from '../src/pdf/render-queue'
import { selectionBands } from '../src/pdf/selection'
import { deferred } from './helpers/deferred'

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve))

describe('PDF layout', () => {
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

  test('rejects invalid page dimensions and clamps zoom input', () => {
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => pageLayout(value, 800, 384, 1)).toThrow('invalid dimensions')
    expect(() => pageLayout(1, 1e308, 384, 1)).toThrow('invalid dimensions')
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(clampZoom(0)).toBe(0.5)
    expect(clampZoom(2)).toBe(2)
    expect(clampZoom(99)).toBe(4)
  })
})

describe('PDF page geometry', () => {
  test('offsets pages the way the page column stacks them', () => {
    const ratios = [800 / 600, 400 / 800, 800 / 600]
    const { tops, bottoms } = pageGeometry(ratios, 336)
    expect(tops).toEqual([24, 24 + 448 + 16, 24 + 448 + 16 + 168 + 16])
    expect(pageAtOffset({ tops, bottoms }, 24 + 448)).toBe(0)
    expect(pageAtOffset({ tops, bottoms }, 24 + 448 + 16 + 168)).toBe(1)
  })
})

describe('PDF page retention', () => {
  test('keeps the visible range and the newest usable pages outside it', () => {
    expect(retainPages([0, 1, 8, 20, 21, 42], 20, 22, () => 1, 2)).toEqual({
      keep: [20, 21, 8, 42],
      drop: [0, 1],
    })
  })

  test('never retains zero pixel pages outside the visible range, and visible pages survive any budget', () => {
    expect(retainPages([0, 1, 2], 1, 1, (index) => (index === 0 ? 0 : 100), 4, 150)).toEqual({
      keep: [1, 2],
      drop: [0],
    })
    expect(retainPages([5], 5, 5, () => 9_999_999, 4, 10)).toEqual({ keep: [5], drop: [] })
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

  test('merges neighbouring boxes on the same line, measured from the selection surface', () => {
    const bands = selectionBands(
      range([
        [10, 20, 20, 10],
        [35, 20, 20, 10],
      ]),
      bounds(10, 5)
    )
    expect(bands).toEqual([{ left: 0, top: 15, right: 45, bottom: 25 }])
  })
})

describe('PDF render queue', () => {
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
  test('a throwing error handler does not strand the queued render', async () => {
    const started = deferred<void>()
    const release = deferred<void>()
    const seen: number[] = []
    const queue = new RenderQueue<number>(
      async (value) => {
        seen.push(value)
        if (value === 1) {
          started.resolve()
          await release.promise
          throw new Error('render boom')
        }
      },
      () => {
        throw new Error('handler boom')
      }
    )
    queue.request(1)
    await started.promise
    queue.request(2, false)
    release.resolve()
    await tick()
    await tick()
    expect(seen).toEqual([1, 2])
    expect(queue.busy).toBe(false)
  })
})

test('offline PDF shell loads only the local bundle under a restricted CSP', () => {
  const html = pdfHtml()
  expect(html).toContain('src="pdf.bundle.js"')
  expect(html).toContain("default-src 'none'")
  expect(html).toContain("connect-src 'self' file:")
  expect(html).not.toContain('https://')
  expect(html).not.toContain("'unsafe-eval'")
})
