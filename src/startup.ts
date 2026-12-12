// Cold-start timings. Every mark is milliseconds from the first line of the JS
// bundle. One line with all of them is logged when the library paints, and the
// quick sheets log theirs at first keystroke. The startup workflow reads that
// line, so keep the mark names stable.
//
// Probe builds set EXPO_PUBLIC_TYPO_STARTUP=1. Release builds leave it unset
// and log nothing.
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
  // The quick sheets share a warm process with the library, so a later line is
  // allowed once marks land again. The quick path reports at first keystroke.
  unreported = false
  console.info(`[startup] ${JSON.stringify(marks)}`)
}
