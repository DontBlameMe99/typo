import { mkdir, rm, writeFile } from 'node:fs/promises'
import {
  adb,
  hasText,
  screenSummary,
  tapText,
  tryAdb,
  wait,
  waitForApp,
  waitForBoot,
  waitForText,
} from './android'
import { parseArgs } from './args'

const args = parseArgs(process.argv)

const FOLDER = args.get('folder') ?? 'Download/typo-startup'
const NOTES = Number(args.get('notes') ?? 200)
const FIXTURE = 'startup-fixture-note-001'

function note(index: number) {
  const body = Array.from(
    { length: 12 },
    (_, line) => `Paragraph ${line} of note ${index}: a plain sentence with ordinary words.`
  ).join('\n')
  return `#set page(width: 12cm, height: auto)\n#set text(size: 10pt)\n\n${body}\n`
}

await waitForBoot()
await tryAdb('root')
await waitForBoot()

const storageDeadline = Date.now() + 60_000
while (Date.now() < storageDeadline) {
  if ((await tryAdb('shell', 'ls', '/sdcard')).exitCode === 0) break
  await wait(1000)
}
await tryAdb('shell', 'rm', '-rf', `/sdcard/${FOLDER}`)
await adb('shell', 'mkdir', '-p', `/sdcard/${FOLDER}`)

const scratch = `${process.env.TMPDIR ?? '/tmp'}/typo-startup-fixture`
await rm(scratch, { recursive: true, force: true })
await mkdir(scratch, { recursive: true })
for (let index = 1; index <= NOTES; index++) {
  const name = `startup-fixture-note-${String(index).padStart(3, '0')}.typ`
  await writeFile(`${scratch}/${name}`, note(index))
}
await adb('push', `${scratch}/.`, `/sdcard/${FOLDER}/`)
await rm(scratch, { recursive: true, force: true })

for (const picker of ['com.google.android.documentsui', 'com.android.documentsui'])
  await tryAdb('shell', 'pm', 'clear', picker)

const packageName = args.get('package') ?? 'org.dontblameme.typo'
await adb('shell', 'pm', 'clear', packageName)
await wait(10_000)
await adb('shell', 'am', 'start', '-n', `${packageName}/.MainActivity`)
await waitForApp(packageName)

await tapText('Open a folder', 60_000)
await tapText('USE THIS FOLDER', 15_000)
const segments = FOLDER.split('/')
for (const [index, segment] of segments.entries()) {
  try {
    await tapText(segment, 10_000)
  } catch {
    if (index > 0) throw new Error(`the file picker never showed "${segment}"`)
    await tapText('Show roots')
    await tapText(segment)
  }
}
await hasText(`${FIXTURE}.typ`, 30_000)
let allowed = false
for (let attempt = 0; attempt < 3 && !allowed; attempt++) {
  await tapText('USE THIS FOLDER')
  try {
    await tapText('Allow', 8_000)
    allowed = true
  } catch {
    await wait(1000)
  }
}
if (!allowed)
  throw new Error(
    `the folder picker never asked to allow access\nlast screen: ${await screenSummary()}`
  )

await waitForText('Paragraph 0 of note', 60_000, 'the app never opened the picked folder')

await waitForText(FIXTURE, 180_000, 'the fixture vault never appeared in the library')
await wait(4000)
await adb('shell', 'am', 'force-stop', packageName)
console.info(`startup-seed: ${NOTES} fixture notes are indexed at /sdcard/${FOLDER}.`)
