import { type Deferred, deferred } from '../model/deferred'

type Request = { version: number; source: string }

export class CompilationQueue<T> {
  private version = 0
  private pending: Request | null = null
  private running = false
  private disposed = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private result: { version: number; value: T } | null = null
  private failure: { version: number; error: unknown } | null = null
  private waiters: Deferred<T>[] = []

  constructor(
    private callbacks: {
      run(source: string, current: () => boolean): Promise<T>
      success(value: T, current: () => boolean): Promise<void>
      error(error: unknown): void
      discard?(value: T): void
    }
  ) {}

  get busy() {
    return this.running || this.pending !== null
  }

  request(source: string, delay = 450) {
    if (this.disposed) return
    this.pending = { version: ++this.version, source }
    this.failure = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.pump()
    }, delay)
  }

  current(): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('The note was closed.'))
    if (this.result?.version === this.version) return Promise.resolve(this.result.value)
    if (this.failure?.version === this.version) return Promise.reject(this.failure.error)
    if (this.version === 0 && !this.pending && !this.running)
      return Promise.reject(new Error('No compilation was requested.'))
    const waiter = deferred<T>()
    this.waiters.push(waiter)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    void this.pump()
    return waiter.promise
  }

  dispose() {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.pending = null
    this.rejectWaiters(() => new Error('The note was closed.'))
  }

  private resolveWaiters(value: T) {
    this.waiters.splice(0).forEach((waiter) => {
      waiter.resolve(value)
    })
  }

  private rejectWaiters(make: () => unknown) {
    this.waiters.splice(0).forEach((waiter) => {
      waiter.reject(make())
    })
  }

  private async pump() {
    if (this.running || this.disposed || this.timer || !this.pending) return
    const request = this.pending
    this.pending = null
    this.running = true
    const current = () => !this.disposed && this.version === request.version
    // A throwing error callback must not strand the waiters it precedes.
    const report = (error: unknown) => {
      try {
        this.callbacks.error(error)
      } catch {
        // The failure still settles the waiters below.
      }
    }
    const fail = (error: unknown) => {
      this.failure = { version: request.version, error }
      report(error)
      this.rejectWaiters(() => error)
    }
    try {
      const value = await this.callbacks.run(request.source, current)
      if (!current()) {
        this.callbacks.discard?.(value)
        return
      }
      try {
        await this.callbacks.success(value, current)
      } catch (error) {
        try {
          this.callbacks.discard?.(value)
        } catch {
          // The failure below is the one callers need.
        }
        if (current()) fail(error)
        return
      }
      if (!current()) {
        this.callbacks.discard?.(value)
        return
      }
      this.result = { version: request.version, value }
      this.resolveWaiters(value)
    } catch (error) {
      if (current()) fail(error)
    } finally {
      this.running = false
      if (this.pending && !this.timer) void this.pump()
    }
  }
}
