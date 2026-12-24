// Shards are built from ceiling commits, not workloads, so each workload
// is compared with its ceiling on the same runner.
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
  if (sha === meta.headSha || sha === meta.baseSha) return 0
  return shardOfCommit(sha, anchors, shards)
}

function anchorsOf({ meta, shards, index }) {
  const anchors = anchorShas(meta)
  return anchors.filter((sha) => shardOfCommit(sha, anchors, shards) === index)
}

function filter({ report, meta, shards, index }) {
  const anchors = anchorShas(meta)
  return {
    ...report,
    results: report.results.filter(
      (result) => ownerOf({ meta, anchors, shards, name: result.name }) === index
    ),
  }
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
  })
  fs.writeFileSync(args.out, `${JSON.stringify(filtered, null, 2)}\n`)
}

function readPartial(file) {
  const report = readJson(file)
  if (report === null || typeof report !== 'object' || Array.isArray(report))
    fail(`${file} must be an object`)
  if (!Array.isArray(report.results)) fail(`${file}.results must be an array`)
  return report.results.length === 0 ? report : validateReport(report, path.basename(file))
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
      files.push(readPartial(file))
    }
    return files
  }
  const meta = validateMeta(readJson(path.join(args.dir, 'meta.json')), 'meta.json')
  const head = validateReport(
    merge({ reports: collect('partial-head'), label: 'head' }),
    'head.json'
  )
  fs.writeFileSync(path.join(args.dir, 'head.json'), `${JSON.stringify(head, null, 2)}\n`)
  fs.copyFileSync(path.join(args.dir, 'head.json'), path.join(args.dir, `${meta.headSha}.json`))
  const written = ['head.json', `${meta.headSha}.json`]
  if (base) {
    const merged = validateReport(
      merge({ reports: collect('partial-base'), label: 'base' }),
      'base.json'
    )
    fs.writeFileSync(path.join(args.dir, 'base.json'), `${JSON.stringify(merged, null, 2)}\n`)
    fs.copyFileSync(path.join(args.dir, 'base.json'), path.join(args.dir, `${base}.json`))
    written.push('base.json', `${base}.json`)
  }
  const absent = [...new Set(Object.values(meta.floor))].filter(
    (sha) => !fs.existsSync(path.join(args.dir, `${sha}.json`))
  )
  if (absent.length > 0) fail(`no measurement for ceiling commits ${absent.join(', ')}`)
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

module.exports = {
  anchorShas,
  anchorsOf,
  filter,
  hashOf,
  merge,
  ownerOf,
  readPartial,
  runMerge,
  shardOfCommit,
}

if (require.main === module) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
}
