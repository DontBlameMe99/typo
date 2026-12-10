import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import {
  clampPage,
  clampZoom,
  columnOffset,
  contentHeight,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  PAGE_GAP,
  PAGE_PADDING,
  pageAtOffset,
  pageGeometry,
  pageLayout,
  retainPages,
  scrollLimit,
  viewportPages,
  zoomTransform,
  zoomView,
} from '../src/pdf/layout'

// Property tests for the PDF layout invariants behind the pinch and zoom
// fixes (#176, #177, #182): the point under the fingers stays under the
// fingers, the committed scroll is the scroll the gesture painted, and the
// cache and canvas bounds hold for every geometry, not only the examples in
// pdf.test.ts. Fixed seeds keep a failure reproducible in CI.

const run = { numRuns: 200, seed: 20261210 } as const

const positive = fc.double({ min: 1, max: 10_000, noNaN: true })
const point = fc.record({
  x: fc.double({ min: 0, max: 2000, noNaN: true }),
  y: fc.double({ min: 0, max: 2000, noNaN: true }),
})

describe('clamped page and zoom', () => {
  test('clampPage always lands on a page of the document', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.double({ noNaN: true }), fc.constant(Number.NaN)),
        fc.integer({ min: 1, max: 10_000 }),
        (page, count) => {
          const clamped = clampPage(page, count)
          expect(Number.isInteger(clamped)).toBe(true)
          expect(clamped).toBeGreaterThanOrEqual(1)
          expect(clamped).toBeLessThanOrEqual(count)
          if (Number.isNaN(page)) expect(clamped).toBe(1)
          else expect(clamped).toBe(Math.min(Math.max(1, Math.round(page)), count))
        }
      ),
      run
    )
  })

  test('clampZoom always lands inside the zoom range', () => {
    fc.assert(
      fc.property(fc.oneof(fc.double({ noNaN: true }), fc.constant(Number.NaN)), (zoom) => {
        const clamped = clampZoom(zoom)
        expect(clamped).toBeGreaterThanOrEqual(0.5)
        expect(clamped).toBeLessThanOrEqual(4)
        if (Number.isNaN(zoom)) expect(clamped).toBe(1)
        else expect(clamped).toBe(Math.min(4, Math.max(0.5, zoom)))
      }),
      run
    )
  })
})

describe('viewportPages', () => {
  test('orders the visible pages first, then the page before and after', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 0, max: 499 }),
        fc.integer({ min: 0, max: 10 }),
        (count, firstVisible, span) => {
          fc.pre(firstVisible < count)
          const lastVisible = Math.min(count - 1, firstVisible + span)
          const { first, last, order } = viewportPages(firstVisible, lastVisible, count)
          expect(first).toBe(Math.max(0, firstVisible - 1))
          expect(last).toBe(Math.min(count - 1, lastVisible + 1))
          expect(order.slice(0, lastVisible - firstVisible + 1)).toEqual(
            Array.from(
              { length: lastVisible - firstVisible + 1 },
              (_, index) => firstVisible + index
            )
          )
          const extras = order.slice(lastVisible - firstVisible + 1)
          for (const extra of extras) {
            expect(extra === first || extra === last).toBe(true)
            expect(extra < firstVisible || extra > lastVisible).toBe(true)
          }
          expect(new Set(order).size).toBe(order.length)
          for (const page of order) expect(page).toBeGreaterThanOrEqual(first)
          for (const page of order) expect(page).toBeLessThanOrEqual(last)
        }
      ),
      run
    )
  })
})

describe('retainPages', () => {
  test('partitions published pages, keeps the visible range, and bounds the cache', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 60 }), { minLength: 1, maxLength: 30 }),
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 10 }),
        fc.array(fc.integer({ min: 0, max: 3_000_000 }), { maxLength: 61 }),
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 6_000_000 }),
        (published, first, span, pixelsByIndex, extra, budget) => {
          const last = first + span
          const pixels = (index: number) => pixelsByIndex[index % pixelsByIndex.length] ?? 0
          const { keep, drop } = retainPages(published, first, last, pixels, extra, budget)
          // Every published page is kept or dropped exactly once.
          expect([...keep, ...drop].sort((a, b) => a - b)).toEqual(
            [...published].sort((a, b) => a - b)
          )
          expect(new Set([...keep, ...drop]).size).toBe(published.length)
          // The visible range always survives, even over budget.
          for (const index of published) {
            if (index >= first && index <= last) expect(keep).toContain(index)
            if (drop.includes(index)) expect(index < first || index > last).toBe(true)
          }
          // Outside the visible range at most `extra` pages survive, the newest
          // usable one always does, and more than one survivor fits the budget.
          const outside = keep.filter((index) => index < first || index > last)
          expect(outside.length).toBeLessThanOrEqual(Math.max(extra, 0))
          const candidates = published.filter(
            (index) => (index < first || index > last) && pixels(index) > 0
          )
          if (candidates.length > 0 && extra > 0) expect(outside.length).toBeGreaterThanOrEqual(1)
          if (outside.length > 1) {
            expect(outside.reduce((total, index) => total + pixels(index), 0)).toBeLessThanOrEqual(
              Math.max(budget, 0)
            )
          }
          // Zero-pixel pages outside the range are never retained.
          for (const index of outside) expect(pixels(index)).toBeGreaterThan(0)
        }
      ),
      run
    )
  })
})

describe('page geometry', () => {
  const geometry = fc.record({
    ratios: fc.array(fc.double({ min: 0.1, max: 5, noNaN: true }), {
      minLength: 1,
      maxLength: 20,
    }),
    width: fc.double({ min: 1, max: 2000, noNaN: true }),
  })

  test('stacks pages from the padding with the fixed gap', () => {
    fc.assert(
      fc.property(geometry, ({ ratios, width }) => {
        const { tops, bottoms } = pageGeometry(ratios, width)
        expect(tops).toHaveLength(ratios.length)
        expect(bottoms).toHaveLength(ratios.length)
        expect(tops[0]).toBe(PAGE_PADDING)
        for (let index = 0; index < ratios.length; index++) {
          expect(bottoms[index]).toBeCloseTo(tops[index] + width * ratios[index], 9)
          if (index > 0) expect(tops[index]).toBeCloseTo(bottoms[index - 1] + PAGE_GAP, 9)
        }
        expect(contentHeight({ tops, bottoms })).toBeCloseTo(
          bottoms[bottoms.length - 1] + PAGE_PADDING,
          9
        )
        expect(contentHeight(pageGeometry([], width))).toBe(PAGE_PADDING - PAGE_GAP + PAGE_PADDING)
      }),
      run
    )
  })

  test('pageAtOffset names the page under the offset and never moves backwards', () => {
    fc.assert(
      fc.property(geometry, ({ ratios, width }) => {
        const pages = pageGeometry(ratios, width)
        const oracle = (y: number) => {
          const found = pages.bottoms.findIndex((bottom) => bottom >= y)
          return found < 0 ? pages.bottoms.length - 1 : found
        }
        const span = contentHeight(pages)
        const offsets = fc.sample(fc.double({ min: -100, max: span + 100, noNaN: true }), {
          numRuns: 20,
          seed: 7,
        })
        let previous = -1
        for (const y of [...offsets].sort((a, b) => a - b)) {
          const page = pageAtOffset(pages, y)
          expect(page).toBe(oracle(y))
          expect(page).toBeGreaterThanOrEqual(previous)
          previous = page
        }
        for (let index = 0; index < ratios.length; index++) {
          expect(pageAtOffset(pages, pages.tops[index])).toBe(index)
          expect(pageAtOffset(pages, pages.bottoms[index])).toBe(index)
        }
      }),
      run
    )
  })
})

describe('column, scroll limits, and zoom transform', () => {
  const view = fc.record({
    column: fc.record({
      width: fc.double({ min: 1, max: 4000, noNaN: true }),
      height: fc.double({ min: 1, max: 8000, noNaN: true }),
    }),
    viewport: fc.record({
      width: fc.double({ min: 1, max: 4000, noNaN: true }),
      height: fc.double({ min: 1, max: 4000, noNaN: true }),
    }),
    zoom: fc.double({ min: 0.1, max: 10, noNaN: true }),
  })

  test('centers a narrow column and pins a wide one to the left edge', () => {
    fc.assert(
      fc.property(view, ({ column, viewport, zoom }) => {
        const offset = columnOffset(column, viewport, zoom)
        expect(offset).toBeGreaterThanOrEqual(0)
        if (column.width * zoom <= viewport.width) {
          expect(column.width * zoom + offset * 2).toBeCloseTo(viewport.width, 9)
        } else {
          expect(offset).toBe(0)
        }
        const limit = scrollLimit(column, viewport, zoom)
        expect(limit.x).toBe(Math.max(0, column.width * zoom - viewport.width))
        expect(limit.y).toBe(Math.max(0, column.height * zoom - viewport.height))
      }),
      run
    )
  })

  test('the transform carries exactly the centering offset', () => {
    fc.assert(
      fc.property(view, ({ column, viewport, zoom }) => {
        const transform = zoomTransform(column, viewport, zoom)
        const offset = columnOffset(column, viewport, zoom)
        if (zoom === 1 && !offset) {
          expect(transform).toBe('')
        } else {
          expect(transform).toBe(`translate3d(${offset}px, 0, 0) scale(${zoom})`)
        }
      }),
      run
    )
  })
})

describe('zoomView', () => {
  test('holds the grabbed point under the fingers and stays inside the scroll range', () => {
    fc.assert(
      fc.property(
        fc.record({
          column: fc.record({
            width: fc.double({ min: 200, max: 4000, noNaN: true }),
            height: fc.double({ min: 1000, max: 20_000, noNaN: true }),
          }),
          viewport: fc.record({
            width: fc.double({ min: 100, max: 2000, noNaN: true }),
            height: fc.double({ min: 100, max: 2000, noNaN: true }),
          }),
          zoom: fc.double({ min: 0.5, max: 4, noNaN: true }),
          anchor: fc.record({
            x: fc.double({ min: 0, max: 1, noNaN: true }),
            y: fc.double({ min: 0, max: 1, noNaN: true }),
          }),
          page: fc.record({
            top: fc.double({ min: 0, max: 10_000, noNaN: true }),
            height: fc.double({ min: 10, max: 5000, noNaN: true }),
          }),
          // The scroll the gesture asks for, inside the reachable range by
          // construction, so the clamp cannot excuse a moved point.
          scrollX: fc.double({ min: 0, max: 1, noNaN: true }),
          wildPoint: point,
          scrollY: fc.double({ min: 0, max: 1, noNaN: true }),
        }),
        ({ column, viewport, zoom, anchor, page, scrollX, scrollY, wildPoint }) => {
          const limit = scrollLimit(column, viewport, zoom)
          const wanted = { x: scrollX * limit.x, y: scrollY * limit.y }
          const finger = {
            x:
              columnOffset(column, viewport, zoom) +
              (PAGE_PADDING + anchor.x * (column.width - 2 * PAGE_PADDING)) * zoom -
              wanted.x,
            y: (page.top + anchor.y * page.height) * zoom - wanted.y,
          }
          const landed = zoomView({ column, viewport, zoom, point: finger, anchor, page })
          expect(landed.x).toBeCloseTo(wanted.x, 6)
          expect(landed.y).toBeCloseTo(wanted.y, 6)
          // Whatever the fingers asked for, the committed scroll is reachable.
          const wild = zoomView({ column, viewport, zoom, point: wildPoint, anchor, page })
          expect(wild.x).toBeGreaterThanOrEqual(0)
          expect(wild.x).toBeLessThanOrEqual(limit.x)
          expect(wild.y).toBeGreaterThanOrEqual(0)
          expect(wild.y).toBeLessThanOrEqual(limit.y)
        }
      ),
      run
    )
  })

  test('the same grabbed page point stays under the fingers at every zoom', () => {
    fc.assert(
      fc.property(
        fc.record({
          column: fc.record({
            width: fc.double({ min: 200, max: 4000, noNaN: true }),
            height: fc.double({ min: 1000, max: 20_000, noNaN: true }),
          }),
          viewport: fc.record({
            width: fc.double({ min: 100, max: 2000, noNaN: true }),
            height: fc.double({ min: 100, max: 2000, noNaN: true }),
          }),
          anchor: fc.record({
            x: fc.double({ min: 0, max: 1, noNaN: true }),
            y: fc.double({ min: 0, max: 1, noNaN: true }),
          }),
          page: fc.record({
            top: fc.double({ min: 0, max: 10_000, noNaN: true }),
            height: fc.double({ min: 10, max: 5000, noNaN: true }),
          }),
          finger: point,
          zoomA: fc.double({ min: 0.5, max: 4, noNaN: true }),
          zoomB: fc.double({ min: 0.5, max: 4, noNaN: true }),
        }),
        ({ column, viewport, anchor, page, finger, zoomA, zoomB }) => {
          // Where the grabbed page point sits in the column, in layout pixels.
          const grabbed = {
            x: PAGE_PADDING + anchor.x * (column.width - 2 * PAGE_PADDING),
            y: page.top + anchor.y * page.height,
          }
          const scrollAt = (zoom: number) => ({
            x: columnOffset(column, viewport, zoom) + grabbed.x * zoom - finger.x,
            y: grabbed.y * zoom - finger.y,
          })
          const limitA = scrollLimit(column, viewport, zoomA)
          const limitB = scrollLimit(column, viewport, zoomB)
          const wantedA = scrollAt(zoomA)
          const wantedB = scrollAt(zoomB)
          fc.pre(wantedA.x >= 0 && wantedA.x <= limitA.x && wantedA.y >= 0 && wantedA.y <= limitA.y)
          fc.pre(wantedB.x >= 0 && wantedB.x <= limitB.x && wantedB.y >= 0 && wantedB.y <= limitB.y)
          // Pinching from A to B lands on the B scroll for the same grabbed
          // point, so lifting the fingers moves nothing (#177, #182).
          const landedB = zoomView({ column, viewport, zoom: zoomB, point: finger, anchor, page })
          expect(landedB.x).toBeCloseTo(wantedB.x, 6)
          expect(landedB.y).toBeCloseTo(wantedB.y, 6)
          const landedA = zoomView({ column, viewport, zoom: zoomA, point: finger, anchor, page })
          expect(landedA.x).toBeCloseTo(wantedA.x, 6)
          expect(landedA.y).toBeCloseTo(wantedA.y, 6)
        }
      ),
      run
    )
  })
})

describe('pageLayout', () => {
  test('never produces a canvas past the pixel or side caps', () => {
    fc.assert(
      fc.property(
        positive,
        positive,
        positive,
        fc.oneof(
          fc.double({ min: 0.1, max: 8, noNaN: true }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY)
        ),
        (width, height, availableWidth, pixelRatio) => {
          const layout = pageLayout(width, height, availableWidth, pixelRatio)
          expect(layout.width).toBeGreaterThanOrEqual(1)
          expect(layout.height).toBeGreaterThanOrEqual(1)
          expect(layout.width).toBeLessThanOrEqual(MAX_CANVAS_SIDE)
          expect(layout.height).toBeLessThanOrEqual(MAX_CANVAS_SIDE)
          expect(layout.width * layout.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS)
          // The CSS size keeps the page aspect ratio.
          expect(layout.cssWidth / layout.cssHeight).toBeCloseTo(width / height, 6)
        }
      ),
      run
    )
  })

  test('rejects non-finite or non-positive dimensions', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(0),
          fc.constant(-1),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
          fc.constant(Number.NEGATIVE_INFINITY)
        ),
        positive,
        (bad, good) => {
          expect(() => pageLayout(bad, good, 384, 1)).toThrow('invalid dimensions')
          expect(() => pageLayout(good, bad, 384, 1)).toThrow('invalid dimensions')
          expect(() => pageLayout(good, good, bad, 1)).toThrow('invalid dimensions')
        }
      ),
      run
    )
  })
})
