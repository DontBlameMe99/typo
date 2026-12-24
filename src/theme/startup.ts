const startedAt = performance.now()
const enabled = process.env.EXPO_PUBLIC_TYPO_STARTUP === '1'
const marks: Record<string, number> = {}
let unreported = false
export function markStartup(name: string) {
  if (!enabled) return
  marks[name] = Math.round(performance.now() - startedAt)
  unreported = true
}

export function reportStartup() {
  if (!enabled || !unreported) return
  unreported = false
  console.info(`[startup] ${JSON.stringify(marks)}`)
}
