import type { EditorView } from '@codemirror/view'

type GestureReport = { type: 'back'; editing: boolean } | { type: 'focus'; focused: boolean }

export function trackTouchGestures(
  view: EditorView,
  {
    enabled,
    send,
    now = () => performance.now(),
  }: { enabled: () => boolean; send: (report: GestureReport) => void; now?: () => number }
) {
  // The gesture root hands Android back-gesture touches to this
  // page as ordinary input. Report Back only on release.
  const BACK_ZONE = 40
  const inBackZone = (x: number) => x <= BACK_ZONE || x >= window.innerWidth - BACK_ZONE
  let backTouch: { id: number; x: number; y: number; drag: boolean; focused: boolean } | null = null
  let backSwipeAt = -Infinity
  const stopBackTouch = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  const findTouch = (list: TouchList | undefined, id: number) => {
    if (!list) return null
    for (let index = 0; index < list.length; index++)
      if (list[index].identifier === id) return list[index]
    return null
  }
  const inward = (from: number, to: number) => (from <= BACK_ZONE ? to - from > 0 : to - from < 0)
  window.addEventListener(
    'touchstart',
    (event) => {
      if (backTouch) return
      const touch = event.touches[0]
      if (!touch || !inBackZone(touch.clientX)) return
      if (!view.state.selection.main.empty) return
      backTouch = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        drag: false,
        focused: view.hasFocus,
      }
    },
    { capture: true, passive: true }
  )
  window.addEventListener(
    'touchmove',
    (event) => {
      if (!backTouch) return
      const touch = findTouch(event.touches, backTouch.id)
      if (!touch) return
      const across = Math.abs(touch.clientX - backTouch.x)
      const down = Math.abs(touch.clientY - backTouch.y)
      if (!backTouch.drag && across > 8 && across > down && inward(backTouch.x, touch.clientX))
        backTouch.drag = true
      if (backTouch.drag) stopBackTouch(event)
    },
    { capture: true, passive: false }
  )
  const endBackTouch = (event: TouchEvent) => {
    const touched = backTouch
    if (!touched) return
    const touch = findTouch(event.changedTouches, touched.id)
    if (!touch) return
    backTouch = null
    if (!touched.drag) return
    stopBackTouch(event)
    if (event.type !== 'touchend') return
    if (Math.abs(touch.clientX - touched.x) < 8 || !inward(touched.x, touch.clientX)) return
    const selection = view.state.selection.main
    if (!selection.empty) view.dispatch({ selection: { anchor: selection.head } })
    backSwipeAt = now()
    // Chromium restores the focus from touch start, so blur and
    // report only after the gesture ends.
    requestAnimationFrame(() => {
      if (view.hasFocus) view.contentDOM.blur()
    })
    send({ type: 'back', editing: touched.focused })
  }
  window.addEventListener('touchend', endBackTouch, { capture: true, passive: false })
  window.addEventListener('touchcancel', endBackTouch, { capture: true, passive: false })
  // CodeMirror focuses on the click after a touch, which would
  // undo that blur.
  window.addEventListener(
    'click',
    (event) => {
      if (now() - backSwipeAt < 300) stopBackTouch(event)
    },
    { capture: true }
  )
  // Report focus from the touch itself, so Back right after a tap
  // cannot run against a stale not-editing state.
  let reportedFocus = false
  view.contentDOM.addEventListener(
    'pointerdown',
    (event) => {
      if (!enabled() || view.hasFocus || reportedFocus || inBackZone(event.clientX)) return
      reportedFocus = true
      send({ type: 'focus', focused: true })
    },
    true
  )
  const settleFocus = () => {
    if (!reportedFocus) return
    requestAnimationFrame(() => {
      if (!reportedFocus) return
      reportedFocus = false
      if (!view.hasFocus) send({ type: 'focus', focused: false })
    })
  }
  window.addEventListener('pointerup', settleFocus, true)
  window.addEventListener('pointercancel', settleFocus, true)
}
