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
  const candidates: number[] = []
  const drop: number[] = []
  for (const index of published) {
    if (index >= first && index <= last) keep.push(index)
    else if (cached(index) > 0) candidates.push(index)
    else drop.push(index)
  }
  // The newest pages win, and the first one is always kept so a scroll back is never empty.
  const kept = new Set<number>()
  let total = 0
  for (let position = candidates.length - 1; position >= 0 && kept.size < extra; position--) {
    const index = candidates[position]
    const pixels = cached(index)
    if (kept.size > 0 && total + pixels > budget) continue
    kept.add(index)
    total += pixels
  }
  for (const index of candidates) {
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

export function pageLeft(viewport: number, pageWidth: number): number {
  return (Math.max(viewport, pageWidth + 2 * PAGE_PADDING) - pageWidth) / 2
}

// The content height of the whole column, which is the last page plus the padding.
export function contentHeight(geometry: PageGeometry): number {
  return (geometry.bottoms[geometry.bottoms.length - 1] ?? PAGE_PADDING - PAGE_GAP) + PAGE_PADDING
}

export type PinchView = {
  scale: number
  // The fraction of the anchor page the fingers grabbed.
  anchor: { x: number; y: number }
  // The anchor page and the document as the committed layout holds them.
  page: { top: number; left: number; width: number; height: number; index: number }
  content: number
  count: number
  viewport: { width: number; height: number }
  // Where the column was scrolled to when the fingers landed.
  scroll: { x: number; y: number }
  // The fingers right now, in viewport coordinates.
  point: { x: number; y: number }
}

// The transform a pinch paints before the layout catches up. It mirrors the layout
// the zoom will commit to, including the scroll the browser clamps at the document
// edges, so lifting the fingers does not move the pages.
export function pinchView(view: PinchView): { dx: number; dy: number } {
  const { scale, anchor, page, viewport, point } = view
  const width = page.width * scale
  const height = page.height * scale
  const top = PAGE_PADDING + (page.top - PAGE_PADDING) * scale + page.index * PAGE_GAP * (1 - scale)
  const left = pageLeft(viewport.width, width)
  const content =
    view.content * scale + (1 - scale) * (2 * PAGE_PADDING + (view.count - 1) * PAGE_GAP)
  const scrollX = clamp(
    left + anchor.x * width - point.x,
    0,
    width + 2 * PAGE_PADDING - viewport.width
  )
  const scrollY = clamp(top + anchor.y * height - point.y, 0, content - viewport.height)
  // The painted column is inside the scroller, so its own scroll offset comes off
  // the transform before the new one is applied.
  return {
    dx: left - page.left * scale - scrollX + view.scroll.x,
    dy: top - page.top * scale - scrollY + view.scroll.y,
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
