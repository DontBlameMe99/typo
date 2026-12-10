export const MAX_CANVAS_PIXELS = 4_000_000
export const MAX_CANVAS_SIDE = 4096
export const MAX_PDF_BYTES = 100 * 1024 * 1024
const MIN_ZOOM = 0.5
const MAX_ZOOM = 4
// Recently rendered pages kept outside the viewport, bounded by the pixels they hold
// so a scroll back is cheap without keeping more canvases than a phone can afford.
export const MAX_CACHED_PAGES = 4
export const MAX_CACHED_PIXELS = 6_000_000
export function clampPage(page: number, count: number): number {
  return Math.min(Math.max(1, Math.round(Number.isFinite(page) ? page : 1)), count)
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(zoom) ? zoom : 1))
}

export function viewportPages(firstVisible: number, lastVisible: number, count: number) {
  const first = Math.max(0, firstVisible - 1)
  const last = Math.min(count - 1, lastVisible + 1)
  const order: number[] = []
  for (let index = firstVisible; index <= lastVisible; index++) order.push(index)
  if (first < firstVisible) order.push(first)
  if (last > lastVisible) order.push(last)
  return { first, last, order }
}

// Splits published pages into the visible range plus the newest cached pages that
// still fit the cache, so a small scroll back does not raster the same page again.
// A page reports the pixels it would cost to keep, or 0 when it cannot be kept.
export function retainPages(
  published: number[],
  first: number,
  last: number,
  cached: (index: number) => number,
  extra = MAX_CACHED_PAGES,
  budget = MAX_CACHED_PIXELS
) {
  const keep: number[] = []
  const candidates: { index: number; pixels: number }[] = []
  const drop: number[] = []
  for (const index of published) {
    if (index >= first && index <= last) keep.push(index)
    else {
      const pixels = cached(index)
      if (pixels > 0) candidates.push({ index, pixels })
      else drop.push(index)
    }
  }
  // The newest pages win, and the first one is always kept so a scroll back is never empty.
  const kept = new Set<number>()
  let total = 0
  for (let position = candidates.length - 1; position >= 0 && kept.size < extra; position--) {
    const { index, pixels } = candidates[position]
    if (kept.size > 0 && total + pixels > budget) continue
    kept.add(index)
    total += pixels
  }
  for (const { index } of candidates) {
    if (kept.has(index)) keep.push(index)
    else drop.push(index)
  }
  return { keep, drop }
}

// Pages stack with a fixed gap inside the padded page column, so their offsets
// follow from the sizes PDF.js reports. Reading offsetTop would force a reflow of
// every page during a scroll, which is what this geometry replaces.
export const PAGE_GAP = 16
export const PAGE_PADDING = 24

export type PageGeometry = { tops: number[]; bottoms: number[] }

export function pageGeometry(ratios: number[], pageWidth: number): PageGeometry {
  const tops: number[] = []
  const bottoms: number[] = []
  let top = PAGE_PADDING
  for (const ratio of ratios) {
    const height = pageWidth * ratio
    tops.push(top)
    bottoms.push(top + height)
    top += height + PAGE_GAP
  }
  return { tops, bottoms }
}

// The first page whose bottom is at or below the point, which is the page under it.
export function pageAtOffset(geometry: PageGeometry, y: number): number {
  const { bottoms } = geometry
  let low = 0
  let high = bottoms.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (bottoms[mid] < y) low = mid + 1
    else high = mid
  }
  return low
}

// The content height of the whole column, which is the last page plus the padding.
export function contentHeight(geometry: PageGeometry): number {
  return (geometry.bottoms[geometry.bottoms.length - 1] ?? PAGE_PADDING - PAGE_GAP) + PAGE_PADDING
}

export type Column = { width: number; height: number }
export type Viewport = { width: number; height: number }

// The column is laid out once, at the width the viewport gives it, and a zoom only
// scales those pixels. It is centered while it is narrower than the viewport and
// pinned to the left edge once it is wider, so the transform carries the offset.
export function columnOffset(column: Column, viewport: Viewport, zoom: number): number {
  return Math.max(0, (viewport.width - column.width * zoom) / 2)
}

// How far the column can be scrolled at a zoom, in viewport pixels.
export function scrollLimit(column: Column, viewport: Viewport, zoom: number) {
  return {
    x: Math.max(0, column.width * zoom - viewport.width),
    y: Math.max(0, column.height * zoom - viewport.height),
  }
}

// The transform that paints the column at a zoom its layout does not hold.
export function zoomTransform(column: Column, viewport: Viewport, zoom: number): string {
  const left = columnOffset(column, viewport, zoom)
  return zoom === 1 && !left ? '' : `translate3d(${left}px, 0, 0) scale(${zoom})`
}

type ZoomView = {
  column: Column
  viewport: Viewport
  zoom: number
  // The point the fingers hold, in viewport coordinates, and where in the page it
  // sits as a fraction of that page.
  point: { x: number; y: number }
  anchor: { x: number; y: number }
  page: { top: number; height: number }
}

// The scroll a zoom of the column holds. Every way of zooming lands on this state,
// and a pinch paints it frame by frame, so lifting the fingers leaves the pages
// exactly where the gesture put them.
export function zoomView(view: ZoomView): { x: number; y: number } {
  const left = columnOffset(view.column, view.viewport, view.zoom)
  const limit = scrollLimit(view.column, view.viewport, view.zoom)
  const width = view.column.width - 2 * PAGE_PADDING
  return {
    x: clamp(left + (PAGE_PADDING + view.anchor.x * width) * view.zoom - view.point.x, 0, limit.x),
    y: clamp(
      (view.page.top + view.anchor.y * view.page.height) * view.zoom - view.point.y,
      0,
      limit.y
    ),
  }
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), Math.max(low, high))
}

// A page is rastered once, at the width it is laid out at. A zoom scales the
// finished bitmap instead of asking for a new one, so the zoom is not a parameter.
export function pageLayout(
  width: number,
  height: number,
  availableWidth: number,
  pixelRatio: number
) {
  if (![width, height, availableWidth].every((value) => Number.isFinite(value) && value > 0))
    throw new Error('The PDF page has invalid dimensions.')
  const scale = Math.max(1, availableWidth - 48) / width
  const cssWidth = width * scale
  const cssHeight = height * scale
  if (!Number.isFinite(cssWidth * cssHeight))
    throw new Error('The PDF page has invalid dimensions.')
  const ratio = Math.min(
    Math.max(1, Number.isFinite(pixelRatio) ? pixelRatio : 1),
    Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight)),
    MAX_CANVAS_SIDE / cssWidth,
    MAX_CANVAS_SIDE / cssHeight
  )
  return {
    scale,
    cssWidth,
    cssHeight,
    width: Math.max(1, Math.floor(cssWidth * ratio)),
    height: Math.max(1, Math.floor(cssHeight * ratio)),
    ratio,
  }
}
