import type { CompileInput } from './protocol'

type Files = CompileInput['files']

export class CompilerInputs {
  private files: Files | null = null
  private loading: Promise<Files> | null = null

  constructor(private read: () => Promise<Files>) {}

  get(refresh = false): Promise<Files> {
    if (!refresh && this.files) return Promise.resolve(this.files)
    if (this.loading) return this.loading
    // Invoke the reader synchronously so concurrent callers share its read,
    // but turn a synchronous throw into a rejection of the shared promise.
    let started: Promise<Files>
    try {
      started = this.read()
    } catch (cause) {
      started = Promise.reject(cause)
    }
    this.loading = started
      .then((files) => {
        this.files = files
        return files
      })
      .catch((cause: unknown) => {
        this.files = null
        throw cause
      })
      .finally(() => {
        this.loading = null
      })
    return this.loading
  }
}
