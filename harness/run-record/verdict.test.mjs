import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { buildPacket } from '../../kit/hooks/lib/packet.mjs'
import { appendRecord } from '../../kit/lib/store.mjs'
import { BROKEN_CHECK, JOB as KIT_JOB, MINUTE_MS, SESSION as KIT_SESSION, kitJson, newRepo, readKit, review as realReview, start, withTemp, write } from '../../kit/tests/helpers.mjs'
import { afterRun } from '../../kit/scripts/run.mjs'
import {
  BACKEND, FRONTEND, JOB, NO_PLAN, OTHER_JOB, SESSION, changedRow, countsOf, gate, handback, jcs, ofSlice, put, putAgents, putHandbacks, putKitLines, putPacket, review, runFile, sealed,
  sliceId, sliceRow, tree, withDir,
} from './fixtures.mjs'
import { joinHeads, readHandbacks, readSession } from './agents.mjs'
import { checksOf, gateKeys, gradesOf, judgeSlices, readCheckout } from './verdict.mjs'

const OTHER_SESSION = '7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const soon = () => performance.now() + 60_000
const FINAL = tree(2)

// ---- the gate receipt

const deferral = over => gate({ trigger: 'stop', verdict: 'deferred', gap: 'background-tasks', ...over })
const gateOf = (records, { hasRun = true, final = FINAL } = {}) => {
  const { gate_receipt, ...keys } = gateKeys(records, { session: SESSION, hasRun, final })
  assert.equal(gate_receipt === null, keys.gate_verdict === null)
  return { ...keys, at: records.findIndex(({ id }) => id === gate_receipt) }
}
const NONE = { gate_verdict: null, gate_trigger: null, at: -1 }

// wrong implementation: the newest verdict whatever its tree, or a deferral taken for one
test('T11-8 a deferral is no verdict, and a verdict on another tree is no receipt', () => {
  assert.deepEqual(gateOf([deferral(), deferral({ tree: tree(3) })]), { ...NONE, deferrals: 2 })
  assert.deepEqual(gateOf([gate(), deferral()]), { gate_verdict: 'covered', gate_trigger: 'after-run', at: 0, deferrals: 1 })
  assert.deepEqual(gateOf([gate(), deferral({ tree: tree(3) })], { final: tree(3) }), { ...NONE, deferrals: 1 })
  assert.deepEqual(gateOf([gate(), gate({ tree: tree(3), verdict: 'unverified' })]), { gate_verdict: 'covered', gate_trigger: 'after-run', at: 0, deferrals: 0 })
  assert.deepEqual(gateOf([gate({ trigger: 'stop', verdict: 'uncovered' }), gate({ verdict: 'unverified' })]).at, 1)
})

// wrong implementation: the null tree of a gap matched with a final tree nobody could take, or the gap of a stop taken for the check after the run
test('a gap is a receipt only from the check after the run', () => {
  const gap = over => gate({ tree: null, verdict: 'gap', gap: 'git-timeout', ...over })
  assert.deepEqual(gateOf([gate(), gap()]), { gate_verdict: 'gap', gate_trigger: 'after-run', at: 1, deferrals: 0 })
  assert.deepEqual(gateOf([gap({ trigger: 'stop' })], { final: null }), { ...NONE, deferrals: 0 })
  assert.deepEqual(gateOf([gate(), gap({ trigger: 'stop' })]).at, 0)
  assert.deepEqual(gateOf([deferral({ tree: null })], { final: null }), { ...NONE, deferrals: 1 })
})

// wrong implementation: another session's records in the same checkout counted, or a receipt for a run nobody started
test('only the session\'s own records count, and without its run there is no receipt', () => {
  assert.deepEqual(gateOf([gate({ session_id: OTHER_SESSION }), deferral({ session_id: OTHER_SESSION })]), { ...NONE, deferrals: 0 })
  assert.deepEqual(gateOf([gate(), deferral()], { hasRun: false }), { ...NONE, deferrals: 1 })
  assert.deepEqual(gateKeys(null, { session: SESSION, hasRun: true, final: FINAL }), { gate_receipt: null, gate_verdict: null, gate_trigger: null, deferrals: null })
})

// ---- the grade of a path

const A = { path: 'src/a.mjs', blob: 'aa' }
const graded = (pass, files, over = {}) => ({ pass, files: new Map(Object.entries(files)), receipt: review('r1', { pass, ...over }) })
const gradeOf = (changed, reviews, receipts = reviews.map(({ receipt }) => receipt)) => Object.fromEntries(gradesOf(changed, reviews, receipts))

// wrong implementation: the last grade of the slice's own head, so another caller's fail of the same content is lost
test('of two reviews of one content the newer decides, whoever asked for it', () => {
  const [pass, fail] = [graded(true, { 'src/a.mjs': 'aa' }), graded(false, { 'src/a.mjs': 'aa' }, { agent_id: 'r2' })]
  assert.deepEqual(gradeOf([A], [pass, fail]), { 'src/a.mjs': 'fail' })
  assert.deepEqual(gradeOf([A], [fail, pass]), { 'src/a.mjs': 'pass' })
})

// wrong implementation: GAP for a file edited after its FAIL, which makes an edit a way out of a failing review
test('an edit after a fail does not clear it, and one after a pass is not reviewed', () => {
  const [pass, fail] = [graded(true, { 'src/a.mjs': 'old' }), graded(false, { 'src/a.mjs': 'old' })]
  assert.deepEqual(gradeOf([A], [pass, fail]), { 'src/a.mjs': 'fail' })
  assert.deepEqual(gradeOf([A], [fail, pass]), { 'src/a.mjs': 'gap' })
  assert.deepEqual(gradeOf([A], []), { 'src/a.mjs': 'gap' })
})

// wrong implementation: the newest receipt asked, graded or not, so a reviewer that gave no grade clears the fail before it
test('a review with no grade that can be read neither clears a fail nor makes one', () => {
  const unread = review('r3', { grade: { overall: null, min_item: null }, pass: false })
  const fail = graded(false, { 'src/a.mjs': 'old' })
  assert.deepEqual(gradeOf([A], [fail], [fail.receipt, unread]), { 'src/a.mjs': 'fail' })
  assert.deepEqual(gradeOf([A], [], [unread]), { 'src/a.mjs': 'gap' })
})

// wrong implementation: a deletion or a nested repository taken as reviewed because no packet names it
test('a deleted file is reviewed by a packet without it, a nested repository by none', () => {
  const pass = graded(true, { 'src/a.mjs': 'aa' })
  const [gone, nested] = [{ path: 'gone.mjs', blob: null }, { path: 'lib', blob: 'c1', nested: true }]
  assert.deepEqual(gradeOf([A, gone, nested], [pass]), { 'src/a.mjs': 'pass', 'gone.mjs': 'pass', lib: 'gap' })
  assert.deepEqual(gradeOf([nested], [graded(false, {})]), { lib: 'fail' })
  assert.deepEqual(gradeOf([{ path: 'lib', blob: null }, nested], [pass]), { lib: 'gap' }, 'a folder of files that became a repository: the worse of its two rows')
})

// ---- the checks

const T1 = ['node', '--test']
const T2 = ['npm', 'run', 'lint']
const checkOf = (cmd, exit = 0) => ({ cmd, exit })
const ran = (cmd, exit, signal = null) => ({ cmd, exit, signal })
const failing = cmd => [{ cmd, base_exit: 0, exit: null }]

// wrong implementation: exit null read as a check that was not run, though it was killed at its time limit
test('a check fails by its exit or by the signal that ended it, and one nobody ran is a gap', () => {
  const state = receipts => checksOf([checkOf(T1)], { failing: failing(T1), receipts }).state
  assert.deepEqual([[ran(T1, 1)], [ran(T1, null, 'SIGTERM')], [ran(T1, 0), ran(T1, 1)], [ran(T1, 0)], [ran(T1, null)], [ran(T2, 1)], []].map(state),
    ['newly_failing', 'newly_failing', 'newly_failing', 'gap', 'gap', 'gap', 'gap'])
})

// wrong implementation: a check that already failed at the start counted against the run, or hidden behind one that passes
test('newly_failing goes before gap, gap before base_failing, base_failing before pass', () => {
  const [base, unknown] = [checkOf(['make'], 2), checkOf(['tsc'], null)]
  const state = (checks, seen) => checksOf(checks, { failing: [], receipts: [], ...seen }).state
  assert.deepEqual([state([]), state([checkOf(T1)]), state([checkOf(T1), base]), state([unknown])], ['pass', 'pass', 'base_failing', 'base_failing'])
  assert.equal(state([base, checkOf(T1)], { failing: failing(T1) }), 'gap')
  assert.equal(state([base, checkOf(T1), checkOf(T2)], { failing: [...failing(T1), ...failing(T2)], receipts: [ran(T2, 1)] }), 'newly_failing')
  assert.equal(state([checkOf(T1)], { failing: null }), 'gap', 'the kit could not say')
})

// wrong implementation: a check that fails in one packet and passes in another of the same content passes with nothing to show for it
test('a check that passes while another packet of this content has it failing is counted', () => {
  const seen = receipts => checksOf([checkOf(T1), checkOf(T2)], { failing: [], receipts })
  assert.deepEqual(seen([ran(T1, 0), ran(T1, 1), ran(T2, null, 'SIGKILL')]), { state: 'pass', disagree: 2 })
  assert.deepEqual(seen([ran(T1, 0)]), { state: 'pass', disagree: 0 })
  assert.equal(checksOf([checkOf(T1)], { failing: failing(T1), receipts: [ran(T1, 1)] }).disagree, 0)
})

// ---- the slices and the outcome

const gradesFor = grade => (...paths) => paths.map(path => [path, grade])
const [passed, failed, open] = ['pass', 'fail', 'gap'].map(gradesFor)
// The heads of a run from their hand-back records, each { id: over }; no git.
function headsFrom(records) {
  return withDir(dir => {
    const ids = Object.keys(records)
    putAgents(dir, Object.fromEntries(ids.map((id, i) => [id, { type: i % 2 === 0 ? BACKEND : FRONTEND }])))
    putHandbacks(dir, ...ids.map((id, i) => handback(id, { agent_type: i % 2 === 0 ? BACKEND : FRONTEND, ...records[id] })))
    return joinHeads({ arm: 'team', session: readSession(dir, SESSION), handbacks: readHandbacks(dir, SESSION), receipts: [] }).heads
  })
}
const judge = (grades, records = {}, checks = 'pass') => judgeSlices({ grades: grades === null ? null : new Map(grades), checks }, headsFrom(records))
const owns = (n, ...paths) => ({ slice: ofSlice(n), changed: paths.map(path => changedRow(path)) })
const GAP = { status: 'GAP', code: null, counts_as_fail: false }

// wrong implementation: the arms compared on the number of failing slices, where one failing check counts four times for a plan of four slices
test('one newly failing check fails every slice and is one failing outcome', () => {
  const four = Object.fromEntries([1, 2, 3, 4].map(n => [`a${n}`, owns(n, `src/${n}.mjs`)]))
  const { slices, outcome, counts } = judge(passed('src/1.mjs', 'src/2.mjs', 'src/3.mjs', 'src/4.mjs'), four, 'newly_failing')
  assert.deepEqual(slices.map(({ slice }) => slice), [1, 2, 3, 4].map(n => sliceId(n)))
  assert.deepEqual(counts, { unverified: 4, gap: 0, break_glass: 0, advisory: 0 })
  assert.deepEqual(outcome, { status: 'UNVERIFIED', code: 'newly_failing', counts_as_fail: true })
})

// wrong implementation: no path without a pass read as everything passed
test('a run that changed nothing is a GAP: nothing was reviewed', () => {
  assert.deepEqual(judge([]), { slices: [sliceRow('run', [], { grade: 'gap' })], counts: { unverified: 0, gap: 1, break_glass: 0, advisory: 0 }, outcome: GAP })
  const { slices, outcome } = judge([], { a1: owns(1, 'src/a.mjs') })
  assert.deepEqual([slices, outcome], [[sliceRow(sliceId(1), [], { grade: 'gap' })], GAP])
})

// wrong implementation: VERIFIED for the paths nobody could name, or an empty list in their place
test('without paths there is one slice, run, with null paths and a GAP', () => {
  const { slices, counts, outcome } = judge(null, { a1: owns(1, 'src/a.mjs') })
  assert.deepEqual([slices, counts.gap, outcome], [[{ slice: 'run', paths: null, ...GAP }], 1, GAP])
})

// wrong implementation: one grade for the run, or a gap that hides a fail
test('each slice has the worst grade of its own paths, and the outcome the worst of all', () => {
  const heads = { a1: owns(1, 'src/a.mjs', 'src/b.mjs', 'put-back.mjs'), a2: owns(2, 'web/c.mjs') }
  const { slices, outcome, counts } = judge([...passed('src/a.mjs', 'web/c.mjs'), ...failed('src/b.mjs'), ...open('lead.txt')], heads)
  assert.deepEqual(slices, [
    sliceRow(sliceId(1), ['src/a.mjs', 'src/b.mjs'], { grade: 'fail' }), sliceRow(sliceId(2), ['web/c.mjs']), sliceRow('run', ['lead.txt'], { grade: 'gap' }),
  ])
  assert.deepEqual(outcome, { status: 'UNVERIFIED', code: 'reviewer_fail', counts_as_fail: true })
  assert.deepEqual(counts, countsOf(slices))
  assert.deepEqual(judge([...passed('src/a.mjs'), ...open('lead.txt')], heads).outcome, GAP)
  assert.equal(judge(passed('src/a.mjs', 'lead.txt'), heads).outcome.status, 'VERIFIED')
})

// wrong implementation: a slice for each name in a record, though no plan says what it holds
test('records that name slices with no plan give the one slice run', () => {
  const { slices } = judge(passed('src/a.mjs', 'src/b.mjs'), { a1: { ...owns(1), plan: NO_PLAN, changed: [changedRow('src/a.mjs', null)] }, a2: { ...owns(2, 'src/b.mjs'), gaps: ['slice-not-in-plan'] } })
  assert.deepEqual(slices, [sliceRow('run', ['src/a.mjs', 'src/b.mjs'])])
})

// wrong implementation: slices joined by S1 alone, or a second head of a slice that replaces the first
test('a slice is its full id, with the paths of all its heads', () => {
  const heads = { a1: owns(1, 'src/a.mjs', 'src/d.mjs'), a2: { slice: ofSlice(1, OTHER_JOB), changed: [changedRow('src/b.mjs')] }, a3: owns(1, 'src/c.mjs', 'src/d.mjs') }
  const { slices } = judge(passed('src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs'), heads)
  assert.deepEqual(slices, [sliceRow(sliceId(1), ['src/a.mjs', 'src/c.mjs', 'src/d.mjs']), sliceRow(sliceId(1, OTHER_JOB), ['src/b.mjs'])])
})

// wrong implementation: every row of the head's diff in its slice, so what it changed outside its lease is hidden in it
test('a slice holds only the paths of its lease: an escape and a rename\'s old path outside it are in run', () => {
  const changed = [changedRow('src/new.mjs', 'own', 'old.mjs', 'escape'), changedRow('web/c.mjs', 'other:S2')]
  const { slices } = judge(passed('src/new.mjs', 'old.mjs', 'web/c.mjs'), { a1: { changed } })
  assert.deepEqual(slices, [sliceRow(sliceId(1), ['src/new.mjs']), sliceRow('run', ['old.mjs', 'web/c.mjs'])])
})

// ---- the checkout: files, no repository

const read = (top, session = SESSION) => readCheckout(top, session, soon())

// wrong implementation: the kit's reader alone, which drops a damaged line without a word
test('a line that is not JSON and a record that was changed are counted, and are no reviews', () => withDir(dir => {
  putKitLines(dir, 'reviews.jsonl', [review('r1'), JSON.stringify(review('r2')).slice(0, 40), { ...review('r3'), pass: false }, review('r4', { session_id: OTHER_SESSION })])
  putKitLines(dir, 'gates.jsonl', ['', deferral(), '{"id":"x","a":"\\ud800"}'])
  const { keys, reviews, evidence } = read(dir)
  assert.deepEqual(evidence, { unverified_records: 2, unreadable_lines: 1, checks_disagree: 0 })
  assert.deepEqual([keys.reviews, reviews.map(({ agent_id }) => agent_id), keys.deferrals], [{ total: 1, ungraded: 0 }, ['r1'], 1])
}))

// wrong implementation: a review whose grade could not be read taken for no review
test('reviews has the session\'s receipts and those without a grade that can be read', () => withDir(dir => {
  assert.deepEqual(read(dir).keys.reviews, { total: 0, ungraded: 0 })
  putKitLines(dir, 'reviews.jsonl', [review('r1', { grade: { overall: null, min_item: null }, pass: false })])
  assert.deepEqual(read(dir).keys.reviews, { total: 1, ungraded: 1 })
}))

// wrong implementation: 0 and empty lists for a kit file that is there and cannot be read, or an error that ends the work
test('what cannot be read is null, and the rest is still measured', () => withDir(dir => {
  put(join(dir, '.kit', 'run.json'), runFile())
  put(join(dir, '.kit', 'reviews.jsonl', 'a-folder'), '')
  put(join(dir, '.kit', 'gates.jsonl', 'a-folder'), '')
  const { keys, reviews, grades, checks } = read(dir)
  assert.deepEqual([keys.reviews, keys.receipts, keys.deferrals, reviews], [{ total: null, ungraded: null }, null, null, null])
  assert.deepEqual([keys.trees, keys.diff, grades, checks], [{ start: tree(1), final: null }, null, null, 'gap'], 'no repository')
}))

// wrong implementation: the start tree of a run that belongs to another session
test('a run file of another session, a damaged one and none at all give no start tree', () => withDir(dir => {
  const startIn = () => read(dir).keys.trees.start
  assert.equal(startIn(), null)
  for (const [text, expected] of [[runFile(), tree(1)], [runFile({ session_id: OTHER_SESSION }), null], ['{', null], [{ ...runFile(), at: 'x' }, null]]) {
    put(join(dir, '.kit', 'run.json'), text)
    assert.equal(startIn(), expected)
  }
}))

// wrong implementation: every folder under .team/tmp/ read as a packet, or the packet the run was started with listed as one of its own
test('packets are the slices\' packets on disk and the reviewed ones that are gone, without the one of the start', () => withDir(dir => {
  put(join(dir, '.kit', 'run.json'), runFile())
  const started = putPacket(dir, { job: OTHER_JOB, content: tree(1), base_tree: null, checks: [{ cmd: T1, exit: 0 }] })
  putPacket(dir, { content: tree(1), base_tree: null, checks: [{ cmd: T2, exit: 0 }] }) // started a second time
  assert.deepEqual([read(dir).keys.packets, read(dir).keys.receipts], [[], []])
  const one = putPacket(dir, { card: jcs(0xca), checks: [{ cmd: T1, exit: 1 }], labels: [{ label: 'packet_file_missing', path: 'x' }] })
  const two = putPacket(dir, { slice: 'S2' })
  put(join(two.dir, 'build.json'), one.build) // the build of another packet says nothing of this one
  put(join(dir, '.team', 'tmp', 'backend', 'S1', 'manifest.json'), '{')
  put(join(dir, '.team', 'tmp', JOB, 'R1', 'manifest.json'), '{')
  const receipts = [review('r1', { manifest: one.manifest.id }), review('r2', { manifest: jcs(0xdead) }), review('r3', { manifest: jcs(0xdead) }), review('r4', { packet: null, manifest: null }), review('r5', { manifest: started.manifest.id })]
  putKitLines(dir, 'reviews.jsonl', receipts)
  const { keys, evidence } = read(dir)
  assert.deepEqual(keys.packets, [
    { id: one.manifest.id, card: jcs(0xca), changed_lines: 2, tokens_est: 30, build_ms: 12, labels: 1 },
    { id: two.manifest.id, card: null, changed_lines: 2, tokens_est: 30, build_ms: null, labels: null },
    { id: jcs(0xdead), card: null, changed_lines: null, tokens_est: null, build_ms: null, labels: null },
  ].sort((a, b) => (a.id < b.id ? -1 : 1)))
  assert.deepEqual(keys.receipts, [...receipts, ...one.receipts].map(({ id }) => id).sort())
  assert.equal(evidence.unverified_records, 0)
}))

// wrong implementation: a damaged manifest, build file or check receipt left out without a trace
test('damaged packet files are counted and count as missing', () => withDir(dir => {
  const { dir: folder, manifest, receipts } = putPacket(dir, { checks: [{ cmd: T1, exit: 0 }, { cmd: T2, exit: 0 }] })
  put(join(folder, 'build.json'), '{')
  put(join(folder, 'checks', '2.json'), { ...receipts[1], exit: 1 })
  put(join(folder, 'checks', '2.out'), 'text')
  const { keys, evidence } = read(dir)
  assert.deepEqual([keys.packets.map(({ id, build_ms, labels }) => [id, build_ms, labels]), keys.receipts, evidence.unverified_records], [[[manifest.id, null, null]], [receipts[0].id], 2])
  for (const other of [{ v: 1, kind: 'other' }, { v: 1, kind: 'packet', tree: tree(2) }]) {
    put(join(folder, 'manifest.json'), sealed(other))
    assert.deepEqual([read(dir).keys.packets, read(dir).evidence.unverified_records], [[], 3])
  }
  rmSync(join(folder, 'build.json'))
  assert.equal(read(dir).evidence.unverified_records, 2, 'a file that is not there is not damaged')
}))

// ---- the checkout: real repositories, reviewed through the kit's own scripts and hooks

// One more review of the newest reviewed packet, with another result.
const reviewedAgain = (dir, over) => appendRecord(dir, 'reviews.jsonl', sealed({ ...readKit(dir, 'reviews.jsonl').at(-1), ...over }))

// wrong implementation: the diff counted from files that no reviewer sees, the grades of a tree that is gone, or a verdict on that tree
test('a real checkout: its diff, the newest grade of each path as it is now, and the receipt about it', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  start(dir, { checks: [BROKEN_CHECK] })
  write(dir, 'src/a.mjs', 'export const a = 3\nexport const c = 4\n')
  write(dir, 'logo.bin', Buffer.from([0, 1, 2, 0, 255]))
  write(dir, 'CLAUDE.md', 'one\ntwo\n')
  git('rm', '-q', 'src/b.mjs')
  const first = realReview(dir, { checks: [BROKEN_CHECK], extra: { agent_id: 'r1' } })
  const covered = afterRun(dir)
  const seen = () => readCheckout(dir, KIT_SESSION, soon())
  const { keys, grades, checks, evidence } = seen()
  assert.deepEqual([...grades], [['logo.bin', 'pass'], ['src/a.mjs', 'pass'], ['src/b.mjs', 'pass']])
  assert.deepEqual([keys.diff, keys.trees.final, checks], [{ files: 3, added: 2, deleted: 2 }, covered.tree, 'pass'])
  assert.deepEqual([keys.gate_receipt, keys.gate_verdict, keys.gate_trigger], [covered.id, 'covered', 'after-run'])
  assert.deepEqual([keys.packets.map(({ id }) => id), keys.reviews, evidence], [[first.built.id], { total: 1, ungraded: 0 }, { unverified_records: 0, unreadable_lines: 0, checks_disagree: 0 }])
  assert.deepEqual(keys.receipts, [readKit(dir, 'reviews.jsonl')[0].id, first.built.receipts[0].id].sort())

  reviewedAgain(dir, { agent_id: 'r2', pass: false })
  write(dir, 'src/b.mjs', 'export const b = 5\n')
  const edited = seen()
  assert.deepEqual([...edited.grades, edited.checks], [['logo.bin', 'fail'], ['src/a.mjs', 'fail'], ['src/b.mjs', 'fail'], 'gap'], 'the same content failed by a later review, an edit after it, and nobody ran the check')
  assert.deepEqual([edited.keys.gate_receipt, edited.keys.gate_verdict], [null, null], 'the verdict is about the tree before the edit')
}))

// wrong implementation: only the packet of a passing review asked, so a check that failed in front of everybody is a gap
test('a check that fails in a packet of this content is newly failing, whatever the review of that packet said', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir, { checks: [BROKEN_CHECK] })
  write(dir, 'src/a.mjs', 'export const broken = 1\n')
  realReview(dir, { checks: [BROKEN_CHECK], answer: 'It does not hold up.' })
  const seen = () => readCheckout(dir, KIT_SESSION, soon())
  assert.deepEqual([seen().checks, seen().keys.reviews], ['newly_failing', { total: 1, ungraded: 1 }])

  // The same check killed at its time limit, in the packet of a review that passed.
  reviewedAgain(dir, { grade: { overall: 9, min_item: 9 }, pass: true })
  const file = join(dir, '.team', 'tmp', KIT_JOB, 'S1', 'checks', '1.json')
  put(file, sealed({ ...JSON.parse(readFileSync(file, 'utf8')), exit: null, signal: 'SIGTERM' }))
  const { checks, grades } = seen()
  assert.deepEqual([checks, [...grades]], ['newly_failing', [['src/a.mjs', 'pass']]])
}))

// wrong implementation: what build.json says was left out not read, so an edit of a file the check never saw turns its failure into a gap
test('a file its packet left out may change since: a check that failed in that packet is still newly failing', () => withTemp(root => {
  const { dir } = newRepo(root)
  write(dir, '.gitattributes', 'notes.txt export-ignore\n')
  write(dir, 'notes.txt', 'one\n')
  start(dir)
  put(join(dir, '.kit', 'run.json'), sealed({ ...kitJson(dir, 'run.json'), checks: [{ cmd: BROKEN_CHECK, exit: 0 }] })) // as start leaves it when the check passes
  write(dir, 'src/a.mjs', 'export const broken = 1\n')
  const [cmd, ...args] = BROKEN_CHECK
  const { labels, receipts } = buildPacket(dir, { job: KIT_JOB, checks: [{ cmd, args }] })
  assert.deepEqual([labels, receipts.map(({ exit }) => exit)], [[{ label: 'packet_file_missing', path: 'notes.txt' }], [1]])
  write(dir, 'notes.txt', 'two\n')
  const { checks, grades } = readCheckout(dir, KIT_SESSION, performance.now() + 5 * MINUTE_MS)
  assert.deepEqual([checks, [...grades.keys()]], ['newly_failing', ['notes.txt', 'src/a.mjs']])
}))

// wrong implementation: a renamed file taken for one with no line changed, or the commit of a nested repository for a line of the checkout
test('diff has every line of a renamed file, and none of a nested repository', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  start(dir)
  renameSync(join(dir, 'src', 'b.mjs'), join(dir, 'src', 'c.mjs'))
  git('init', '-q', 'lib')
  git('-C', 'lib', 'commit', '-q', '--allow-empty', '-m', 'one')
  const { keys, grades } = readCheckout(dir, KIT_SESSION, performance.now() + 5 * MINUTE_MS)
  assert.deepEqual([...grades.keys()], ['lib', 'src/b.mjs', 'src/c.mjs'])
  assert.deepEqual(keys.diff, { files: 3, added: 1, deleted: 1 })
}))
