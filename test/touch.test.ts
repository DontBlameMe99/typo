import { afterEach, expect, test } from 'bun:test'
import type { EditorView } from '@codemirror/view'
import { trackTouchGestures } from '../src/editor/touch'

type Handler = (event: TestTouchEvent) => void
type TestTouch = { identifier: number; clientX: number; clientY: number }
type TestTouchEvent = {
  type: string
  touches: TestTouch[]
  changedTouches: TestTouch[]
  preventDefault(): void
  stopPropagation(): void
}

const touchEvent = (type: string, touches: TestTouch[]): TestTouchEvent => ({
  type,
  touches,
  changedTouches: touches,
  preventDefault: () => {},
  stopPropagation: () => {},
})

function setup(selectionEmpty: boolean) {
  const handlers = new Map<string, Handler[]>()
  const reports: unknown[] = []
  const view = {
    hasFocus: true,
    state: { selection: { main: { empty: selectionEmpty, head: 0 } } },
    dispatch: () => {},
    contentDOM: { addEventListener: () => {}, blur: () => {} },
  } as unknown as EditorView
  const fakeWindow = {
    innerWidth: 400,
    addEventListener: (type: string, handler: Handler) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler])
    },
  }
  const globals = globalThis as unknown as Record<string, unknown>
  globals.window = fakeWindow
  globals.requestAnimationFrame = (run: () => void) => run()
  trackTouchGestures(view, {
    enabled: () => true,
    send: (report) => reports.push(report),
  })
  const fire = (type: string, event: TestTouchEvent) => {
    for (const handler of handlers.get(type) ?? []) handler({ ...event, type })
  }
  return { fire, reports }
}

afterEach(() => {
  const globals = globalThis as unknown as Record<string, unknown>
  delete globals.window
  delete globals.requestAnimationFrame
})

const swipeFromRightEdge = (fire: ReturnType<typeof setup>['fire']) => {
  fire('touchstart', touchEvent('touchstart', [{ identifier: 1, clientX: 395, clientY: 100 }]))
  const move = touchEvent('touchmove', [{ identifier: 1, clientX: 360, clientY: 100 }])
  fire('touchmove', move)
  fire('touchend', touchEvent('touchend', [{ identifier: 1, clientX: 360, clientY: 100 }]))
  return move
}

test('an inward edge drag with text selected adjusts the selection', () => {
  const { fire, reports } = setup(false)
  swipeFromRightEdge(fire)
  expect(reports).toEqual([])
})

test('an inward edge drag with no selection still reports back', () => {
  const { fire, reports } = setup(true)
  swipeFromRightEdge(fire)
  expect(reports).toEqual([{ type: 'back', editing: true }])
})

test('a click right after load is not swallowed as a back swipe', () => {
  const { fire } = setup(true)
  let prevented = false
  const now = performance.now
  performance.now = () => 100
  try {
    fire('click', {
      type: 'click',
      touches: [],
      changedTouches: [],
      preventDefault: () => {
        prevented = true
      },
      stopPropagation: () => {},
    } as TestTouchEvent)
  } finally {
    performance.now = now
  }
  expect(prevented).toBe(false)
})

test('focus is reported once for repeated pointerdowns before focus lands', () => {
  const reports: unknown[] = []
  const windowHandlers = new Map<string, ((event: never) => void)[]>()
  const pointerHandlers: ((event: { clientX: number }) => void)[] = []
  const view = {
    hasFocus: false,
    state: { selection: { main: { empty: true, head: 0 } } },
    dispatch: () => {},
    contentDOM: {
      addEventListener: (_type: string, handler: (event: { clientX: number }) => void) => {
        pointerHandlers.push(handler)
      },
      blur: () => {},
    },
  } as unknown as EditorView
  const globals = globalThis as unknown as Record<string, unknown>
  globals.window = {
    innerWidth: 400,
    addEventListener: (type: string, handler: (event: never) => void) => {
      windowHandlers.set(type, [...(windowHandlers.get(type) ?? []), handler])
    },
  }
  globals.requestAnimationFrame = (run: () => void) => run()
  trackTouchGestures(view, {
    enabled: () => true,
    send: (report) => reports.push(report),
  })
  for (const handler of pointerHandlers) handler({ clientX: 200 })
  for (const handler of pointerHandlers) handler({ clientX: 200 })
  expect(reports).toEqual([{ type: 'focus', focused: true }])
  for (const handler of windowHandlers.get('pointerup') ?? [])
    (handler as (event: never) => void)({} as never)
  expect(reports).toEqual([
    { type: 'focus', focused: true },
    { type: 'focus', focused: false },
  ])
})
