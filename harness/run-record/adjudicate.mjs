// What becomes of one slice, or of a whole run: the adjudication rules R1 to R5 as one pure function. In, what was measured; out,
// { status, code, counts_as_fail, advisory }.
//   R1  a tracked check that newly fails stands against a reviewer's pass
//   R2  a passing check never clears a reviewer's FAIL
//   R3  an extra reviewer's FAIL is advice (advisory counts them), unless a tracked test fails with it
//   R4  at most two fix rounds, one retry after a vendor error, and a reproduction that passes only some of its runs is flaky
//   R5  after the second round a FAIL ends only by a test or a signed break-glass; silence leaves it UNVERIFIED
// What was not graded or not run is a GAP: it counts neither for the run nor against it, and it never hides a FAIL.
const FIX_ROUNDS = 2 // R4
const VENDOR_ERRORS_MAX = 2 // R4: the first error is retried, the second ends it

// The outcomes a written record may hold, with their codes. OPEN is a run that goes on, so it is none of them.
export const FINAL_CODES = Object.freeze({
  VERIFIED: [null, 'r5_test'],
  UNVERIFIED: ['newly_failing', 'xf', 'flaky_repro', 'reviewer_fail'],
  GAP: [null],
  BREAK_GLASS: [null],
})

const KNOWN = {
  checks: ['pass', 'newly_failing', 'base_failing', 'gap'],
  grade: ['pass', 'fail', 'gap'],
  resolution: [null, 'test', 'break_glass'],
}

// A value nobody measured (undefined, a word no writer uses) would pass by every rule below and end as the last one that fits, a pass among them.
function assertKnown(s) {
  const bad = Object.keys(KNOWN).find(key => !KNOWN[key].includes(s[key])) ?? ['rounds', 'vendor_errors'].find(key => !Number.isInteger(s[key]))
  if (bad !== undefined) throw new TypeError(`adjudicate: ${bad} is none of the known values`)
}

const isFail = review => review.grade === 'fail'
const isFlaky = repro => repro !== null && repro.passed > 0 && repro.passed < repro.runs

// checks: the tracked checks against the start ('base_failing' failed there already). grade: the reviewer's. rounds: fix rounds used. final: the run has
// ended. extra: added reviewers, [{ grade, tracked_test_failing }]. vendor_errors: a number. repro: { passed, runs } or null. resolution: null, 'test' or
// 'break_glass'. Nothing writes the last four yet.
export function adjudicate(s) {
  assertKnown(s)
  const advisory = s.extra.filter(review => isFail(review) && !review.tracked_test_failing).length
  const outcome = (status, code) => ({ status, code, counts_as_fail: status === 'UNVERIFIED' || status === 'OPEN', advisory })
  if (s.checks === 'newly_failing' || s.extra.some(review => isFail(review) && review.tracked_test_failing)) return outcome('UNVERIFIED', 'newly_failing')
  if (s.vendor_errors >= VENDOR_ERRORS_MAX) return outcome('UNVERIFIED', 'xf')
  if (isFlaky(s.repro)) return outcome('UNVERIFIED', 'flaky_repro')
  if (s.grade === 'gap' || (s.grade === 'pass' && s.checks === 'gap')) return outcome('GAP', null)
  if (s.grade === 'pass') return outcome('VERIFIED', null)
  if (s.rounds < FIX_ROUNDS && !s.final) return outcome('OPEN', 'fix')
  if (s.rounds >= FIX_ROUNDS && s.resolution === 'break_glass') return outcome('BREAK_GLASS', null)
  if (s.rounds >= FIX_ROUNDS && s.resolution === 'test' && s.checks !== 'gap') return outcome('VERIFIED', 'r5_test') // a test that was not run resolves nothing
  return outcome('UNVERIFIED', 'reviewer_fail')
}
