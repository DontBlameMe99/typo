import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { BackGate } from '../src/back-gate'
import { CompilerInputs } from '../src/compiler/inputs'
import { CompilationQueue } from '../src/compiler/queue'
import { RenderQueue } from '../src/pdf/render-queue'
import { initialWebViewResumeState, nextWebViewResumeState } from '../src/webview-resume-state'

// Sequence properties for the small state machines: the back gate, the
// WebView resume guard, and the render and compile queues. Each drives
// generated operation sequences and checks the invariants the example tests
// sample one path at a time.

const run = { numRuns: 100, seed: 20261210 } as const
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('BackGate', () => {
  const op = fc.oneof(
    fc.record({ kind: fc.constant('begin' as const), exit: fc.boolean() }),
    fc.constantFrom('blockOpening' as const, 'finish' as const, 'cancel' as const)
  )

  test('every answer matches the pending-turn model', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 24 }), (ops) => {
        const gate = new BackGate()
        let pending: { exit: boolean; tapped: boolean } | null = null
        for (const entry of ops) {
          if (typeof entry === 'string') {
            if (entry === 'blockOpening') {
              const expected = pending !== null
              if (pending) pending.tapped = true
              expect(gate.blockOpening()).toBe(expected)
            } else if (entry === 'finish') {
              const expected = !!pending?.exit && !pending.tapped
              pending = null
              expect(gate.finish()).toBe(expected)
            } else {
              pending = null
              gate.cancel()
            }
          } else {
            const expected = pending === null
            if (pending) pending.exit &&= entry.exit
            else pending = { exit: entry.exit, tapped: false }
            expect(gate.begin(entry.exit)).toBe(expected)
          }
        }
        // The turn still pending, if any, finishes by the same rule, and
        // nothing can exit twice after it clears.
        expect(gate.finish()).toBe(!!pending?.exit && !pending.tapped)
        expect(gate.finish()).toBe(false)
      }),
      run
    )
  })
})

describe('webview resume', () => {
  const event = fc.record({
    state: fc.constantFrom('active', 'background'),
    session: fc.integer({ min: 0, max: 2 }),
  })

  test('reload fires once per tile session and only on return to active', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2 }),
        fc.array(event, { maxLength: 24 }),
        (initialSession, events) => {
          let state = initialWebViewResumeState(initialSession, 'active')
          const reloaded = new Set<number>()
          for (const { state: appState, session } of events) {
            const before = state
            const { state: next, reload } = nextWebViewResumeState(state, appState, session)
            if (appState !== 'active') {
              expect(reload).toBe(false)
              expect(next.backgrounded).toBe(true)
              expect(next.handled).toBe(before.handled)
            } else {
              if (reload) {
                // A reload is a tile session returning that was never handled.
                expect(before.backgrounded).toBe(true)
                expect(before.handled).not.toBe(session)
                expect(before.tileBackgroundSession).toBe(session)
                expect(next.handled).toBe(session)
                expect(reloaded.has(session)).toBe(false)
                reloaded.add(session)
              }
              if (!before.backgrounded) {
                expect(reload).toBe(false)
                expect(next).toBe(before)
              } else {
                expect(next.backgrounded).toBe(false)
                expect(next.tileBackgroundSession).toBeNull()
              }
              if (!reload) expect(next.handled).toBe(before.handled)
            }
            // A handled session stays handled until a background under a new
            // session reloads it exactly once, so drop it from the seen set
            // only when that new background is recorded with its own session.
            if (appState !== 'active' && session !== next.handled) reloaded.delete(session)
            state = next
          }
        }
      ),
      run
    )
  })

  test('an active repeat never reloads twice in a row', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
        (handled, tile) => {
          fc.pre(tile !== handled)
          let state = initialWebViewResumeState(handled, 'background')
          state = nextWebViewResumeState(state, 'background', tile).state
          const first = nextWebViewResumeState(state, 'active', tile)
          expect(first.reload).toBe(true)
          const second = nextWebViewResumeState(first.state, 'active', tile)
          expect(second.reload).toBe(false)
          // And the same tile backgrounding again after being handled is inert.
          const again = nextWebViewResumeState(second.state, 'background', tile).state
          expect(nextWebViewResumeState(again, 'active', tile).reload).toBe(false)
        }
      ),
      run
    )
  })
})

describe('RenderQueue', () => {
  test('a synchronous burst renders only the last value', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 8 }),
        async (values) => {
          const rendered: number[] = []
          const queue = new RenderQueue<number>(
            async (value) => {
              rendered.push(value)
            },
            () => {}
          )
          for (const value of values) queue.request(value)
          await tick()
          await tick()
          expect(queue.busy).toBe(false)
          expect(rendered).toEqual(values.slice(-1))
          await queue.dispose()
        }
      ),
      run
    )
  })

  test('one render at a time, aborted renders stay silent, the last request wins', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            interrupt: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 }
        ),
        async (steps) => {
          const errors: unknown[] = []
          const held: {
            value: number
            signal: AbortSignal
            settle: () => void
          }[] = []
          const started: number[] = []
          let active = 0
          let maxActive = 0
          const queue = new RenderQueue<number>(
            (value, signal) => {
              active++
              maxActive = Math.max(maxActive, active)
              started.push(value)
              return new Promise<void>((resolve, reject) => {
                held.push({
                  value,
                  signal,
                  settle: () => {
                    active--
                    if (signal.aborted) reject(new Error('aborted'))
                    else resolve()
                  },
                })
              })
            },
            (cause) => errors.push(cause)
          )
          steps.forEach((step, index) => {
            queue.request(index, step.interrupt)
          })
          // Release held renders one at a time until the queue drains.
          for (let guard = 0; guard < 40; guard++) {
            await tick()
            const next = held.shift()
            if (!next) {
              if (!queue.busy) break
              continue
            }
            next.settle()
          }
          await tick()
          expect(queue.busy).toBe(false)
          expect(maxActive).toBeLessThanOrEqual(1)
          // Aborted rejections never reach onError.
          expect(errors).toEqual([])
          // The burst was synchronous, so the drain only ever starts the
          // last requested value.
          expect(started).toEqual([steps.length - 1])
          await queue.dispose()
        }
      ),
      run
    )
  })
})

describe('CompilerInputs', () => {
  test('concurrent gets share one read, failures clear the cache for a retry', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          batch: fc.integer({ min: 1, max: 5 }),
          failFirst: fc.boolean(),
        }),
        async ({ batch, failFirst }) => {
          let reads = 0
          const gates: {
            resolve: (v: { path: string; base64: string }[]) => void
            reject: (e: Error) => void
          }[] = []
          const inputs = new CompilerInputs(() => {
            reads++
            const mine = reads
            return new Promise((resolve, reject) => {
              gates.push({
                resolve: () => resolve([{ path: 'a.typ', base64: String(mine) }]),
                reject,
              })
            })
          })
          const first = Array.from({ length: batch }, () => inputs.get())
          expect(reads).toBe(1)
          if (failFirst) {
            gates[0].reject(new Error('read failed'))
            for (const pending of first) await expect(pending).rejects.toThrow('read failed')
            const retry = inputs.get()
            expect(reads).toBe(2)
            gates[1].resolve([])
            await expect(retry).resolves.toEqual([{ path: 'a.typ', base64: '2' }])
          } else {
            gates[0].resolve([])
            const values = await Promise.all(first)
            for (const value of values) expect(value[0]?.base64).toBe('1')
            // Cached now: no further read without a refresh.
            await inputs.get()
            expect(reads).toBe(1)
            const refreshed = inputs.get(true)
            expect(reads).toBe(2)
            // A refresh during the read shares it instead of starting another.
            const shared = inputs.get(true)
            expect(reads).toBe(2)
            gates[1].resolve([])
            await refreshed
            await shared
          }
        }
      ),
      run
    )
  })
})

describe('CompilationQueue', () => {
  test('a synchronous burst compiles only the last source', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string({ minLength: 1, maxLength: 12 }), { minLength: 1, maxLength: 5 }),
        async (sources) => {
          const ran: string[] = []
          const published: string[] = []
          const queue = new CompilationQueue<string>({
            run: async (source) => {
              ran.push(source)
              return `pdf:${source}`
            },
            success: async (value) => {
              published.push(value)
            },
            error: () => {},
            discard: () => {},
          })
          for (const source of sources) queue.request(source, 0)
          const value = await queue.current()
          expect(value).toBe(`pdf:${sources.at(-1)}`)
          expect(ran).toEqual(sources.slice(-1))
          expect(published).toEqual([`pdf:${sources.at(-1)}`])
          expect(queue.busy).toBe(false)
          queue.dispose()
        }
      ),
      run
    )
  })

  test('an edit during a compile supersedes it and never publishes the stale result', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 12 }),
        fc.string({ minLength: 1, maxLength: 12 }),
        async (first, second) => {
          fc.pre(first !== second)
          const published: string[] = []
          const gates: (() => void)[] = []
          let active = 0
          let maxActive = 0
          const queue = new CompilationQueue<string>({
            run: (source) =>
              new Promise<string>((resolve) => {
                active++
                maxActive = Math.max(maxActive, active)
                gates.push(() => {
                  active--
                  resolve(`pdf:${source}`)
                })
              }),
            success: async (value) => {
              published.push(value)
            },
            error: () => {},
            discard: () => {},
          })
          queue.request(first, 0)
          await tick()
          await tick()
          expect(queue.busy).toBe(true)
          queue.request(second, 0)
          const current = queue.current()
          // Release compiles as they start until the queue settles.
          for (let guard = 0; guard < 20; guard++) {
            await tick()
            const gate = gates.shift()
            if (gate) gate()
            else if (!queue.busy) break
          }
          await expect(current).resolves.toBe(`pdf:${second}`)
          expect(published).toEqual([`pdf:${second}`])
          expect(maxActive).toBe(1)
          queue.dispose()
        }
      ),
      run
    )
  })
})
