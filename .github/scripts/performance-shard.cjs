// Split one performance measurement across several runners.
//
// The ceiling gate compares each workload with the commit that holds its ceiling,
// measured in the same session so runner speed cancels out. That invariant is why
// the work cannot simply be divided by workload: the head measurement has to sit
// on the same runner as the ceiling it is compared with. Shards are therefore
// built from ceiling commits. Every shard measures the head and the base itself
// and keeps only the workloads whose ceiling commit it owns, so each workload is
// still compared with a measurement made by the runner that measured it.
//
// A commit that holds ceilings for several workloads is measured once, by one
// shard, and every workload it holds follows it there. A workload with no ceiling
// yet has nothing to share a runner with, so it is spread by name. Name spreading
// is decided after measuring, because the head report is the only place the full
// workload list exists.

const fs = require('node:fs')
const path = require('node:path')

const { validateMeta, validateReport } = require('./performance-report.cjs')

function fail(message) {
  throw new Error(message)
}

function positive(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) fail(`${label} must be an integer >= 1`)
  return value
}

// Ceiling commits in a stable order, so every shard agrees without talking.
function anchorShas(meta) {
  const shas = new Set(Object.values(meta.floor))
  shas.delete(meta.headSha)
  if (meta.baseSha) shas.delete(meta.baseSha)
  return [...shas].sort()
}

function shardOfCommit(sha, anchors, shards) {
  const index = anchors.indexOf(sha)
  if (index === -1) fail(`${sha} is not an assigned ceiling commit`)
  return index % shards
}

// FNV-1a, so a workload without a ceiling lands on the same shard every run.
function hashOf(name) {
  let hash = 0x811c9dc5
  for (let index = 0; index < name.length; index++) {
    hash ^= name.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

function ownerOf({ meta, anchors, shards, name }) {
  const sha = meta.floor[name]
  if (!sha) return hashOf(name) % shards
  // The head and the base are measured by every shard rather than by the shard
  // that owns their commit, so a workload using either as its ceiling is kept by
  // the first shard and compared against the head that shard measured.
  if (sha === meta.headSha || sha === meta.baseSha) return 0
  return shardOfCommit(sha, anchors, shards)
}

// The ceiling commits this shard measures. The head and the base are measured
// separately by every shard, so they are never shard anchors.
function anchorsOf({ meta, shards, index }) {
  const anchors = anchorShas(meta)
  return anchors.filter((sha) => shardOfCommit(sha, anchors, shards) === index)
}

// Keep only the workloads this shard owns. An owned workload that is missing
// means the shard measured something different from what it planned.
function filter({ report, meta, shards, index, label }) {
  const anchors = anchorShas(meta)
  const kept = report.results.filter(
    (result) => ownerOf({ meta, anchors, shards, name: result.name }) === index
  )
  const expected = report.results.length === 0 ? 0 : kept.length
  if (expected === 0 && report.results.length > 0)
    fail(`${label} kept no workloads for shard ${index}`)
  return { ...report, results: kept }
}

function merge({ reports, label }) {
  if (reports.length === 0) fail(`no ${label} shards were merged`)
  const results = []
  const names = new Set()
  for (const report of reports) {
    for (const result of report.results) {
      if (names.has(result.name)) fail(`${label} measured ${result.name} on more than one shard`)
      names.add(result.name)
      results.push(result)
    }
  }
  const [first] = reports
  return { ...first, results: results.sort((a, b) => (a.name < b.name ? -1 : 1)) }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    if (!key.startsWith('--')) fail(`Unknown argument ${key}`)
    args[key.slice(2)] = argv[index + 1]
  }
  return args
}

function runPlan(args) {
  if (!args.meta) fail('--meta is required')
  const meta = validateMeta(readJson(args.meta), 'meta.json')
  const anchors = anchorsOf({
    meta,
    shards: positive(Number(args.shards), '--shards'),
    index: Number(args.index),
  })
  for (const sha of anchors) console.log(sha)
}

function runFilter(args) {
  if (!args.meta || !args.report || !args.out) fail('--meta, --report, and --out are required')
  const meta = validateMeta(readJson(args.meta), 'meta.json')
  const report = validateReport(readJson(args.report), path.basename(args.report))
  const filtered = filter({
    report,
    meta,
    shards: positive(Number(args.shards), '--shards'),
    index: Number(args.index),
    label: path.basename(args.report),
  })
  fs.writeFileSync(args.out, `${JSON.stringify(filtered, null, 2)}\n`)
}

function runMerge(args) {
  if (!args.dir) fail('--dir is required')
  const shards = positive(Number(args.shards), '--shards')
  const base = args.base && args.base !== '' ? args.base : null
  const collect = (prefix) => {
    const files = []
    for (let index = 0; index < shards; index++) {
      const file = path.join(args.dir, `${prefix}-${index}.json`)
      if (!fs.existsSync(file)) fail(`shard ${index} is missing ${path.basename(file)}`)
      files.push(validateReport(readJson(file), path.basename(file)))
    }
    return files
  }
  // Publishers and the ceiling update both read the head by its commit name.
  const meta = validateMeta(readJson(path.join(args.dir, 'meta.json')), 'meta.json')
  const head = merge({ reports: collect('partial-head'), label: 'head' })
  fs.writeFileSync(path.join(args.dir, 'head.json'), `${JSON.stringify(head, null, 2)}\n`)
  fs.copyFileSync(path.join(args.dir, 'head.json'), path.join(args.dir, `${meta.headSha}.json`))
  const written = ['head.json', `${meta.headSha}.json`]
  if (base) {
    const merged = merge({ reports: collect('partial-base'), label: 'base' })
    if (merged.results.length !== head.results.length)
      fail('the merged base measured a different number of workloads than the head')
    fs.writeFileSync(path.join(args.dir, 'base.json'), `${JSON.stringify(merged, null, 2)}\n`)
    fs.copyFileSync(path.join(args.dir, 'base.json'), path.join(args.dir, `${base}.json`))
    written.push('base.json', `${base}.json`)
  }
  // The partials are the shard's private view; only the merged reports are shared.
  for (let index = 0; index < shards; index++)
    for (const prefix of ['partial-head', 'partial-base'])
      fs.rmSync(path.join(args.dir, `${prefix}-${index}.json`), { force: true })
  console.log(`Merged ${shards} shards into ${written.join(', ')}.`)
}

function main() {
  const [command, ...rest] = process.argv.slice(2)
  const args = parseArgs(rest)
  if (command === 'plan') return runPlan(args)
  if (command === 'filter') return runFilter(args)
  if (command === 'merge') return runMerge(args)
  fail('Use plan, filter, or merge.')
}

module.exports = { anchorShas, anchorsOf, filter, hashOf, merge, ownerOf, shardOfCommit }

if (require.main === module) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
}
