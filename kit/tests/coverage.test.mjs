import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FIX_ROUNDS, MAX_BLOCKS, REVIEW_ROUNDS, afterRunVerdict, coverage, stopVerdict } from '../lib/coverage.mjs'

const files = entries => new Map(Object.entries(entries))
const BLOB = { a1: '1'.repeat(40), a2: '2'.repeat(40), b1: '3'.repeat(40) }

// wrong implementation: a path counted as covered when any passing packet holds it, whatever its blob
test('a changed path is covered only by a passing packet that holds its final blob, or lacks it when it was deleted', () => {
  const reviewed = { pass: true, files: files({ 'src/a.mjs': BLOB.a1, 'src/b.mjs': BLOB.b1 }) }
  assert.deepEqual(coverage({ changed: [], receipts: [] }), { verdict: 'covered', uncovered: [], newly_failing: [] })
  assert.deepEqual(coverage({ changed: [{ path: 'src/a.mjs', blob: BLOB.a1 }], receipts: [reviewed] }), { verdict: 'covered', uncovered: [], newly_failing: [] })
  assert.deepEqual(coverage({ changed: [{ path: 'src/a.mjs', blob: BLOB.a2 }], receipts: [reviewed] }).uncovered, ['src/a.mjs'])
  assert.deepEqual(coverage({ changed: [{ path: 'src/a.mjs', blob: BLOB.a1 }], receipts: [{ ...reviewed, pass: false }] }).uncovered, ['src/a.mjs'])
  const deleted = [{ path: 'src/b.mjs', blob: null }]
  assert.deepEqual(coverage({ changed: deleted, receipts: [reviewed] }).uncovered, ['src/b.mjs'])
  assert.equal(coverage({ changed: deleted, receipts: [{ pass: true, files: files({ 'src/a.mjs': BLOB.a1 }) }] }).verdict, 'covered')
  const failing = [{ cmd: ['npm', 'test'], exit: 1 }]
  assert.deepEqual(coverage({ changed: [], receipts: [], newlyFailing: failing }), { verdict: 'uncovered', uncovered: [], newly_failing: failing })
})

// wrong implementation: any passing receipt that ever held the content counted, so a later failing review of it changes nothing; or the newest receipt
// taken for every path, though its packet holds other content for it
test('the newest review whose packet holds the final content decides a path: a later fail takes back an earlier pass', () => {
  const [held, moved] = [{ 'src/a.mjs': BLOB.a1 }, { 'src/a.mjs': BLOB.a2 }]
  const uncovered = (change, ...reviews) => coverage({ changed: [change], receipts: reviews.map(([pass, entries]) => ({ pass, files: files(entries) })) }).uncovered
  const change = { path: 'src/a.mjs', blob: BLOB.a1 }
  assert.deepEqual(uncovered(change, [true, held], [false, held]), ['src/a.mjs'])
  assert.deepEqual(uncovered(change, [false, held], [true, held]), [])
  assert.deepEqual(uncovered(change, [true, held], [false, held], [true, held]), [])
  assert.deepEqual(uncovered(change, [true, held], [false, moved]), [], 'a fail of other content says nothing about this one')
  assert.deepEqual(uncovered(change, [false, held], [true, moved]), ['src/a.mjs'], 'nor does a pass of other content')
  const deleted = { path: 'src/a.mjs', blob: null }
  assert.deepEqual(uncovered(deleted, [true, {}], [false, {}]), ['src/a.mjs'])
  assert.deepEqual(uncovered(deleted, [true, {}], [false, held]), [], 'a packet that still holds the deleted file says nothing about its deletion')
})

// wrong implementation: a nested repository looked up in the packets like a file, so its removal is covered by any packet without it
test('no receipt covers a change of a nested repository, a removed one included', () => {
  const reviewed = [{ pass: true, files: files({ 'lib/inner': BLOB.a1 }) }]
  for (const blob of [BLOB.a1, null]) assert.deepEqual(coverage({ changed: [{ path: 'lib/inner', blob, nested: true }], receipts: reviewed }).uncovered, ['lib/inner'])
  assert.deepEqual(coverage({ changed: [{ path: 'lib/inner', blob: null, nested: true }], receipts: [{ pass: true, files: files({}) }] }).uncovered, ['lib/inner'])
})

// wrong implementation: a cap counted in fix rounds alone, so the first review's block is not counted
test('an uncovered stop blocks for one review and two fix rounds, then passes as unverified; after the run it is unverified', () => {
  assert.equal(MAX_BLOCKS, REVIEW_ROUNDS + FIX_ROUNDS)
  assert.deepEqual([REVIEW_ROUNDS, FIX_ROUNDS], [1, 2])
  const uncovered = { verdict: 'uncovered', uncovered: ['src/a.mjs'], newly_failing: [] }
  const covered = { verdict: 'covered', uncovered: [], newly_failing: [] }
  for (const blocks of [0, 1, 2]) assert.deepEqual(stopVerdict(uncovered, blocks), { verdict: 'uncovered', block: true }, String(blocks))
  for (const blocks of [3, 4]) assert.deepEqual(stopVerdict(uncovered, blocks), { verdict: 'unverified', block: false }, String(blocks))
  for (const blocks of [0, 3]) assert.deepEqual(stopVerdict(covered, blocks), { verdict: 'covered', block: false })
  assert.equal(afterRunVerdict(uncovered), 'unverified')
  assert.equal(afterRunVerdict(covered), 'covered')
})
