export type SelectionBox = { left: number; top: number; right: number; bottom: number }

// A range reports one rect per line box, so neighbouring boxes are merged into a
// band and the highlight shows no seams.
export function selectionBands(range: Range, bounds: DOMRect) {
  const bands: SelectionBox[] = []
  const rects = range.getClientRects()
  for (let index = 0; index < rects.length; index++) {
    const rect = rects[index]
    if (rect.width <= 0 || rect.height <= 0) continue
    const left = rect.left - bounds.left
    const top = rect.top - bounds.top
    const right = rect.right - bounds.left
    const bottom = rect.bottom - bounds.top
    let merged = false
    for (let index = bands.length - 1; index >= Math.max(0, bands.length - 4); index--) {
      const band = bands[index]
      const overlap = Math.min(bottom, band.bottom) - Math.max(top, band.top)
      const minHeight = Math.min(bottom - top, band.bottom - band.top)
      const gap = Math.max(left - band.right, band.left - right)
      if (overlap >= minHeight * 0.5 && gap <= Math.max(6, minHeight * 0.8)) {
        band.left = Math.min(band.left, left)
        band.top = Math.min(band.top, top)
        band.right = Math.max(band.right, right)
        band.bottom = Math.max(band.bottom, bottom)
        merged = true
        break
      }
    }
    if (!merged) bands.push({ left, top, right, bottom })
  }
  return bands
}
