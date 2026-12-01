const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const shard = require('./performance-shard.cjs')
const { METHOD } = require('./performance-report.cjs')

const HEAD = '3'.repeat(40)
const BASE = '1'.repeat(40)
const A = '4'.repeat(40)
const B = '5'.repeat(40)
const C = '6'.repeat(40)

function meta(floor, baseSha = null) {
  return {
    kind: baseSha ? 'pull_request' : 'push',
    headSha: HEAD,
    baseSha,
    floor,
    budgets: {},
  }
}

function report(names) {
  return {
    method: METHOD,
    runtime: 'Bun 1.4.2',
    os: 'linux',
    cpu: 'test',
    results: names.map((name) => ({
      name,
      criterion: 'test criterion',
      budgetMs: 100,
      samples: 15,
      repeat: 1,
      medianMs: 1,
      worstMedianMs: 1,
      p95Ms: 1,
      worstP95Ms: 1,
      maxTimerGapMs: 1,
      worstTimerGapMs: 1,
      noisePercent: 0,
    })),
  }
}

function owners(names, floor, shards, baseSha = null) {
  const m = meta(floor, baseSha)
  const anchors = shard.anchorShas(m)
  return names.map((name) => shard.ownerOf({ meta: m, anchors, shards, name }))
}

test('the head and the base are never shard anchors', () => {
  assert.deepEqual(shard.anchorShas(meta({ m: HEAD, n: BASE }, BASE)), [])
  assert.deepEqual(shard.anchorShas(meta({ m: A, n: HEAD, o: BASE }, BASE)), [A])
})

test('ceiling commits are split once each, in a stable order', () => {
  const m = meta({ a: A, b: A, c: B, d: C, e: HEAD })
  const shards = 3
  const assigned = [0, 1, 2].flatMap((index) => shard.anchorsOf({ meta: m, shards, index }))
  assert.deepEqual(assigned.sort(), [A, B, C])
  assert.equal(new Set(assigned).size, 3, 'a ceiling commit must be measured once')
})

test('a workload lives on the shard that measures its ceiling commit', () => {
  const floor = { a: A, b: A, c: B, d: C }
  const shards = 3
  const m = meta(floor)
  for (const [name, sha] of Object.entries(floor)) {
    const owner = owners([name], floor, shards)[0]
    assert.ok(
      shard.anchorsOf({ meta: m, shards, index: owner }).includes(sha),
      `${name} must be measured where ${sha} is`
    )
  }
})

test('every workload has exactly one owner, including ones with no ceiling', () => {
  const names = ['a', 'b', 'c', 'fresh', 'also-fresh', 'pdf/20-pages/open']
  const floor = { a: A, b: A, c: B }
  const shards = 4
  const all = owners(names, floor, shards)
  for (const owner of all) assert.ok(owner >= 0 && owner < shards)
  // The same input always produces the same split, which is what lets shards
  // work it out independently.
  assert.deepEqual(owners(names, floor, shards), all)
  // Every shard must receive something once there are enough workloads.
  assert.equal(new Set(all).size > 1, true)
})

test('a workload whose ceiling is the head stays on the first shard', () => {
  assert.equal(owners(['a'], { a: HEAD }, 4)[0], 0)
})

test('a base that holds a ceiling does not break the split on a pull request', () => {
  // Only a pull request has a base, so only it can find the base in the floor.
  const floor = { a: BASE, b: A, c: B }
  const m = meta(floor, BASE)
  assert.equal(owners(['a'], floor, 4, BASE)[0], 0)
  const kept = [0, 1].map((index) =>
    shard
      .filter({ report: report(['a', 'b', 'c']), meta: m, shards: 2, index })
      .results.map((result) => result.name)
  )
  assert.deepEqual(kept[0].sort(), ['a', 'b'])
  assert.deepEqual(kept[1], ['c'])
})

test('filter keeps only the owned workloads', () => {
  const names = ['a', 'b', 'c']
  const floor = { a: A, b: B, c: C }
  const shards = 3
  const m = meta(floor)
  const kept = names.map((_, index) =>
    shard
      .filter({ report: report(names), meta: m, shards, index })
      .results.map((result) => result.name)
  )
  assert.deepEqual(
    kept.flat().sort(),
    [...names].sort(),
    'each workload is kept by exactly one shard'
  )
  assert.equal(new Set(kept.flat()).size, names.length, 'no workload is kept twice')
})

test('a shard that owns nothing keeps nothing instead of failing', () => {
  // Every ceiling on one commit is the state just after a timing-method bump,
  // because the update records all of them at the same head.
  const m = meta({ a: A, b: A })
  const kept = [0, 1, 2, 3].map(
    (index) =>
      shard.filter({ report: report(['a', 'b']), meta: m, shards: 4, index }).results.length
  )
  assert.deepEqual(kept, [2, 0, 0, 0])
  // An empty partial still merges, and the union keeps every workload.
  const merged = shard.merge({
    reports: [report(['a', 'b']), report([]), report([]), report([])],
    label: 'head',
  })
  assert.deepEqual(
    merged.results.map((result) => result.name),
    ['a', 'b']
  )
})

test('merge joins disjoint shards and rejects a workload measured twice', () => {
  const merged = shard.merge({ reports: [report(['b']), report(['a'])], label: 'head' })
  assert.deepEqual(
    merged.results.map((result) => result.name),
    ['a', 'b']
  )
  assert.throws(
    () => shard.merge({ reports: [report(['a']), report(['a'])], label: 'head' }),
    /more than one shard/
  )
  assert.throws(() => shard.merge({ reports: [], label: 'head' }), /no head shards/)
})

test('a partial is only validated when it holds results', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-'))
  const empty = path.join(dir, 'partial-head-0.json')
  fs.writeFileSync(empty, JSON.stringify({ results: [] }))
  assert.deepEqual(shard.readPartial(empty).results, [])
  const broken = path.join(dir, 'partial-head-1.json')
  fs.writeFileSync(broken, JSON.stringify({ results: [{ name: 'a' }] }))
  assert.throws(() => shard.readPartial(broken), /runtime/)
  const notAnObject = path.join(dir, 'partial-head-2.json')
  fs.writeFileSync(notAnObject, JSON.stringify([]))
  assert.throws(() => shard.readPartial(notAnObject), /must be an object/)
})

test('merge fails when a ceiling commit has no report', () => {
  const build = (withCeiling) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shard-'))
    fs.writeFileSync(
      path.join(dir, 'meta.json'),
      JSON.stringify({ kind: 'push', headSha: HEAD, baseSha: null, floor: { a: A }, budgets: {} })
    )
    fs.writeFileSync(path.join(dir, 'partial-head-0.json'), JSON.stringify(report(['a'])))
    if (withCeiling) fs.writeFileSync(path.join(dir, `${A}.json`), JSON.stringify(report(['a'])))
    return dir
  }
  assert.throws(
    () => shard.runMerge({ dir: build(false), shards: 1 }),
    /no measurement for ceiling commits/
  )
  const dir = build(true)
  shard.runMerge({ dir, shards: 1 })
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dir, 'head.json'), 'utf8')).results.map((r) => r.name),
    ['a']
  )
})
