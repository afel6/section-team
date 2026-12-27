import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FINAL_CODES, adjudicate } from './adjudicate.mjs'

// One slice at the end of its run: its checks pass, its reviewer passed it, nothing else is known. over says what differs.
const input = (over = {}) => ({ checks: 'pass', grade: 'pass', rounds: 0, final: true, extra: [], vendor_errors: 0, repro: null, resolution: null, ...over })
const judged = over => {
  const { status, code, counts_as_fail } = adjudicate(input(over))
  return [status, code, counts_as_fail]
}
const VERIFIED = ['VERIFIED', null, false]
const GAP = ['GAP', null, false]
const OPEN = ['OPEN', 'fix', true]
const failed = code => ['UNVERIFIED', code, true]

// wrong implementation: a pass that still counts as a fail, or carries a code
test('A-1 checks pass and the reviewer passed: VERIFIED', () => {
  assert.deepEqual(judged(), VERIFIED)
  assert.equal(adjudicate(input()).advisory, 0)
})

// wrong implementation: "checks overrule", a passing check that clears the reviewer's FAIL, so the last case reads VERIFIED
test('A-2 checks pass and the reviewer failed it: OPEN while a fix round is left, UNVERIFIED at the end', () => {
  assert.deepEqual(judged({ grade: 'fail', final: false }), OPEN)
  assert.deepEqual(judged({ grade: 'fail', rounds: 2 }), failed('reviewer_fail'))
  assert.deepEqual(judged({ grade: 'fail', rounds: 0 }), failed('reviewer_fail'), 'a run that ended early')
})

// wrong implementation: the reviewer's pass is trusted over the check
test('A-3 a check newly fails and the reviewer passed it: UNVERIFIED newly_failing', () => {
  assert.deepEqual(judged({ checks: 'newly_failing' }), failed('newly_failing'))
})

// wrong implementation: the grade read first, which loses the check's cause or offers a fix round after the run ended
test('A-4 a check newly fails and the reviewer failed it: the check is the cause', () => {
  assert.deepEqual(judged({ checks: 'newly_failing', grade: 'fail', rounds: 2 }), failed('newly_failing'))
  assert.deepEqual(judged({ checks: 'newly_failing', grade: 'fail', final: false }), failed('newly_failing'))
})

// wrong implementation: any failing check blocks, so a base that was red already is held against the run
test('A-5 a check that failed at the start too does not stand against a pass', () => {
  assert.deepEqual(judged({ checks: 'base_failing' }), VERIFIED)
})

// wrong implementation: blocking on any extra reviewer, or never reading them
test('A-6 an extra reviewer\'s FAIL is advice, unless a tracked test fails with it', () => {
  const fail = tracked_test_failing => ({ grade: 'fail', tracked_test_failing })
  const advised = adjudicate(input({ extra: [fail(false), { grade: 'pass', tracked_test_failing: false }] }))
  assert.deepEqual([advised.status, advised.advisory], ['VERIFIED', 1])
  assert.deepEqual(judged({ extra: [fail(true)] }), failed('newly_failing'))
  assert.equal(adjudicate(input({ checks: 'newly_failing', extra: [fail(false), fail(false)] })).advisory, 2, 'advice is kept on every outcome')
})

// wrong implementation: rounds < 3, or a loop that never ends
test('A-7 a FAIL after two fix rounds is never OPEN', () => {
  assert.deepEqual(judged({ grade: 'fail', rounds: 1, final: false }), OPEN)
  for (const rounds of [2, 3, 7]) assert.deepEqual(judged({ grade: 'fail', rounds, final: false }), failed('reviewer_fail'), `${rounds} rounds`)
})

// wrong implementation: no retry (1 blocks), or two retries (2 passes)
test('A-8 one vendor error is retried, two are UNVERIFIED xf', () => {
  assert.deepEqual(judged({ vendor_errors: 1 }), VERIFIED)
  assert.deepEqual(judged({ vendor_errors: 2 }), failed('xf'))
})

// wrong implementation: any pass counts (1 of 2 verified), or 0 of 2 read as flaky
test('A-9 a reproduction that passes some of its runs is flaky', () => {
  assert.deepEqual(judged({ repro: { passed: 1, runs: 2 } }), failed('flaky_repro'))
  assert.deepEqual(judged({ repro: { passed: 2, runs: 2 } }), VERIFIED)
  assert.deepEqual(judged({ repro: { passed: 0, runs: 2 } }), VERIFIED)
})

// wrong implementation: silence read as consent, or a break-glass taken before the second round
test('A-10 after round 2 only a signed resolution changes a FAIL', () => {
  const after = (resolution, rounds = 2) => judged({ grade: 'fail', rounds, resolution, final: false })
  assert.deepEqual(after('break_glass'), ['BREAK_GLASS', null, false])
  assert.deepEqual(after(null), failed('reviewer_fail'))
  assert.deepEqual(after('break_glass', 1), OPEN)
  assert.deepEqual(after('test'), ['VERIFIED', 'r5_test', false])
  assert.deepEqual(judged({ grade: 'fail', rounds: 1, resolution: 'break_glass' }), failed('reviewer_fail'), 'the run ended before round 2')
})

// wrong implementation: a missing grade read as a pass, or the check gap tested before the grade, which turns a FAIL into a GAP that counts for nothing
test('A-11 what was not graded or not run is a GAP, and a check gap never hides a FAIL', () => {
  assert.deepEqual(judged({ grade: 'gap' }), GAP)
  assert.deepEqual(judged({ checks: 'gap' }), GAP)
  assert.deepEqual(judged({ checks: 'gap', grade: 'gap' }), GAP)
  assert.deepEqual(judged({ checks: 'gap', grade: 'fail', final: false }), OPEN)
  assert.deepEqual(judged({ checks: 'gap', grade: 'fail', rounds: 2 }), failed('reviewer_fail'))
})

// wrong implementation: the test that resolves a FAIL is believed although the checks were not run on this content
test('a FAIL resolved by a test stays UNVERIFIED while the checks were not run', () => {
  assert.deepEqual(judged({ checks: 'gap', grade: 'fail', rounds: 2, resolution: 'test' }), failed('reviewer_fail'))
})

const every = (...lists) => lists.reduce((rows, list) => rows.flatMap(row => list.map(value => [...row, value])), [[]])

// wrong implementation: any order of the rules in which some input nobody listed above comes out VERIFIED without a pass and run checks, or OPEN at the end
test('over every input at the end of a run: never OPEN, VERIFIED only with a pass and run checks (or the signed test), a code the record knows', () => {
  const grades = ['pass', 'fail', 'gap']
  const inputs = every(['pass', 'newly_failing', 'base_failing', 'gap'], grades, [0, 1, 2, 3], [0, 1, 2], [null, { passed: 1, runs: 2 }], [null, 'test', 'break_glass'], [false, true])
  for (const [checks, grade, rounds, vendor_errors, repro, resolution, tracked] of inputs) {
    const given = { checks, grade, rounds, vendor_errors, repro, resolution, extra: [{ grade: 'fail', tracked_test_failing: tracked }] }
    const [status, code, counts] = judged(given)
    const what = JSON.stringify(given)
    assert.ok(FINAL_CODES[status]?.includes(code), what)
    assert.equal(counts, status === 'UNVERIFIED', what)
    if (status === 'VERIFIED') assert.ok(['pass', 'base_failing'].includes(checks) && (grade === 'pass' || code === 'r5_test'), what)
    if (status === 'GAP') assert.notEqual(grade, 'fail', what)
  }
})

// wrong implementation: an input nobody measured (null, or a word no writer uses) falls through to the last rule that fits, VERIFIED with a pass
test('an input that is none of the known words is an error, never an outcome', () => {
  for (const over of [{ checks: null }, { checks: undefined }, { checks: 'ok' }, { grade: null }, { grade: 'PASS' }, { rounds: null }, { rounds: 1.5 }, { vendor_errors: null }, { repro: undefined }, { extra: undefined }, { resolution: 'yes' }, { resolution: undefined }]) {
    assert.throws(() => adjudicate(input(over)), { name: 'TypeError' }, JSON.stringify(over))
  }
})

// wrong implementation: the input's extra list sorted or emptied in place
test('the input is left as it was', () => {
  const given = Object.freeze(input({ extra: Object.freeze([Object.freeze({ grade: 'fail', tracked_test_failing: false })]) }))
  assert.equal(adjudicate(given).advisory, 1)
})
