export const ADB = process.env.ADB ?? 'adb'
const SERIAL = process.env.ANDROID_SERIAL ?? ''
export const ADB_ARGS = SERIAL ? ['-s', SERIAL] : []

export class AdbError extends Error {}

export async function adb(...command: string[]): Promise<string> {
  const result = await Bun.$`${ADB} ${ADB_ARGS} ${command}`.quiet().nothrow()
  if (result.exitCode !== 0)
    throw new AdbError(`adb ${command.join(' ')} failed: ${result.stderr.toString().trim()}`)
  return result.stdout.toString()
}

export async function tryAdb(...command: string[]) {
  const result = await Bun.$`${ADB} ${ADB_ARGS} ${command}`.quiet().nothrow()
  return { exitCode: result.exitCode, stdout: result.stdout.toString() }
}

export function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitForBoot(timeout = 180_000) {
  await adb('wait-for-device')
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if ((await tryAdb('shell', 'getprop', 'sys.boot_completed')).stdout.trim() === '1') return
    await wait(1000)
  }
  throw new AdbError('the device did not finish booting')
}

type UiNode = { text: string; label: string; bounds: [number, number, number, number] }

const BOUNDS = /bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/u
const UI_DUMP = '/sdcard/typo-ui.xml'

// uiautomator dump fails quietly at times. A missing dump means
// retry, never read the previous screen.
async function screenNodes(): Promise<UiNode[]> {
  if ((await tryAdb('shell', 'rm', '-f', UI_DUMP)).exitCode !== 0) return []
  if ((await tryAdb('shell', 'uiautomator', 'dump', UI_DUMP)).exitCode !== 0) return []
  const dump = await tryAdb('shell', 'cat', UI_DUMP)
  if (dump.exitCode !== 0) return []
  const xml = dump.stdout
  const nodes: UiNode[] = []
  for (const tag of xml.match(/<node\b[^>]*>/gu) ?? []) {
    const bounds = BOUNDS.exec(tag)
    if (!bounds) continue
    const text = /\btext="([^"]*)"/u.exec(tag)?.[1] ?? ''
    const label = /\bcontent-desc="([^"]*)"/u.exec(tag)?.[1] ?? ''
    if (!text && !label) continue
    nodes.push({
      text: decode(text),
      label: decode(label),
      bounds: [Number(bounds[1]), Number(bounds[2]), Number(bounds[3]), Number(bounds[4])],
    })
  }
  return nodes
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#10': '\n',
}

function decode(value: string) {
  return value.replace(/&(amp|lt|gt|quot|apos|#10);/gu, (entity, name: string) =>
    name in ENTITIES ? ENTITIES[name] : entity
  )
}

function matches(node: UiNode, text: string) {
  return node.text === text || node.label === text
}

async function tapCenter(bounds: UiNode['bounds']) {
  const [left, top, right, bottom] = bounds
  await adb(
    'shell',
    'input',
    'tap',
    `${Math.round((left + right) / 2)}`,
    `${Math.round((top + bottom) / 2)}`
  )
}

const NOT_RESPONDING = /(?:isn't|is not) responding/iu
const ANR_WINDOW = /not responding/iu

async function dismissAnr(nodes: UiNode[]) {
  if (!nodes.some((node) => NOT_RESPONDING.test(node.text) || NOT_RESPONDING.test(node.label)))
    return false
  // Never tap Close app. It kills the app under test.
  const wait = nodes.find((node) => matches(node, 'Wait'))
  if (!wait) return false
  await tapCenter(wait.bounds)
  return true
}

export async function tapText(text: string, timeout = 30_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const nodes = await screenNodes()
    if (await dismissAnr(nodes)) {
      await wait(1000)
      continue
    }
    const node =
      nodes.find((candidate) => matches(candidate, text)) ??
      nodes.find((candidate) => matches(candidate, text.toUpperCase())) ??
      nodes.find((candidate) => matches(candidate, text.toLowerCase())) ??
      nodes.find(
        (candidate) =>
          candidate.text.toLowerCase().includes(text.toLowerCase()) ||
          candidate.label.toLowerCase().includes(text.toLowerCase())
      )
    if (node) {
      await tapCenter(node.bounds)
      return
    }
    await wait(500)
  }
  const screen = await screenSummary()
  throw new AdbError(
    `no control with text "${text}" appeared within ${timeout} ms` +
      (screen ? `\nlast screen: ${screen}` : '')
  )
}

export async function screenSummary() {
  return (await screenNodes())
    .slice(0, 12)
    .map((node) => node.text || node.label)
    .filter(Boolean)
    .join(' | ')
}

export async function waitForApp(packageName: string, timeout = 120_000) {
  const deadline = Date.now() + timeout
  let focused = 'no window has focus'
  let nextAnrCheck = 0
  while (true) {
    const focus = await tryAdb('shell', 'dumpsys', 'window')
    const current = focus.stdout.split('\n').find((line) => line.includes('mCurrentFocus'))
    if (current) focused = current.trim()
    if (current?.includes(packageName) && !ANR_WINDOW.test(current)) return
    if (Date.now() >= deadline) break
    if (Date.now() >= nextAnrCheck) {
      nextAnrCheck = Date.now() + 5000
      if (await dismissAnr(await screenNodes())) await wait(1000)
      continue
    }
    await wait(1000)
  }
  const log = await tryAdb('logcat', '-d', '-t', '40')
  throw new AdbError(
    `${packageName} never came to the foreground after ${timeout} ms\n` +
      `last focus: ${focused}\nlast log:\n${log.stdout.trim() || '(no log lines)'}`
  )
}

export async function hasText(text: string, timeout = 0) {
  const deadline = Date.now() + timeout
  let dismissals = 0
  while (true) {
    const nodes = await screenNodes()
    if (await dismissAnr(nodes)) {
      if (++dismissals > 3) return false
      await wait(1000)
      continue
    }
    if (
      nodes.some(
        (node) => matches(node, text) || node.text.includes(text) || node.label.includes(text)
      )
    )
      return true
    if (Date.now() >= deadline) return false
    await wait(500)
  }
}

export async function waitForText(text: string, timeout: number, failure: string) {
  const deadline = Date.now() + timeout
  for (;;) {
    if (await hasText(text)) return
    if (Date.now() >= deadline) break
    await wait(1000)
  }
  throw new Error(`${failure}\nlast screen: ${await screenSummary()}`)
}
