import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GIT_BUDGET_MS } from '../hooks/lib/deadline.mjs'
import { parseDigest, recordId, verifyRecord } from '../hooks/lib/digest.mjs'
import { reviewReceipt } from '../hooks/review-receipt.mjs'
import { blockReason, stopGate } from '../hooks/stop-gate.mjs'
import { MAX_BLOCKS } from '../lib/coverage.mjs'
import { afterRun } from '../scripts/run.mjs'
import {
  BROKEN_CHECK, FAILING_CHECK, KIT, MINUTE_MS, NO_ENV, NOW, OTHER_SESSION, SESSION, askFor, gate, gradeText, kitJson, newRepo, otherDigest, readKit,
  review, reviewerStop, reviewerTranscript, start, stopEvent, withTemp, write,
} from './helpers.mjs'

const GATE_KEYS = ['at', 'blocks', 'gap', 'id', 'kind', 'ms', 'newly_failing', 'session_id', 'start_tree', 'tree', 'trigger', 'uncovered', 'v', 'verdict']
const HOOK_TIMEOUT_MS = 10_000 // the Stop hook's timeout in hooks.json
const RECORDED_MAIN_SESSION = '6d172806-bdaa-48cb-a649-18cba893fffe' // the main session of the last recorded run: its only Stop is line 96

const stateOf = dir => kitJson(dir, 'state.json')

// A judged stop: its record is the last line of .kit/gates.jsonl and carries its own id.
function judged(dir, result, verdict) {
  assert.ok(result.record !== null, 'a judged stop has a record')
  assert.deepEqual(readKit(dir, 'gates.jsonl').at(-1), result.record)
  assert.ok(verifyRecord(result.record))
  assert.deepEqual(Object.keys(result.record).sort(), GATE_KEYS)
  assert.equal(result.record.verdict, verdict)
  return result.record
}

// A blocked stop whose reason names exactly the uncovered paths given.
function blocked(dir, result, paths) {
  assert.equal(result.output?.decision, 'block')
  const record = judged(dir, result, 'uncovered')
  assert.deepEqual(record.uncovered, paths)
  for (const path of paths) assert.ok(result.output.reason.includes(path), `${path}: ${result.output.reason}`)
  assert.ok(!/[\r\n]/.test(result.output.reason))
  return record
}

// wrong implementation: every path judged, so the run's own records and agent files under .team/, .claude/ and CLAUDE.md block it
test('no change since the run started is allowed and recorded as covered; changes to excluded paths are not judged', () => withTemp(root => {
  const { dir } = newRepo(root)
  const run = start(dir)
  const result = gate(dir)
  assert.equal(result.output, null)
  const { id, ms, ...rest } = judged(dir, result, 'covered')
  assert.deepEqual(rest, {
    v: 1, kind: 'gate', trigger: 'stop', session_id: SESSION, start_tree: run.start_tree, tree: run.start_tree, verdict: 'covered', uncovered: [],
    newly_failing: [], blocks: 0, gap: null, at: NOW.toISOString(),
  })
  for (const path of ['.team/notes/x.md', 'CLAUDE.md', 'sub/AGENTS.md', '.claude/settings.json']) write(dir, path, 'x\n')
  assert.deepEqual([gate(dir).output, readKit(dir, 'gates.jsonl').at(-1).verdict], [null, 'covered'])
}))

// wrong implementation: ignored files put into the tree, so a build's output or a local settings file holds the stop
test('a run that changes only a file git ignores is covered with no review', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  write(dir, '.gitignore', '*.log\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'ignore')
  start(dir)
  write(dir, 'out.log', 'one\n')
  const result = gate(dir)
  assert.equal(result.output, null)
  judged(dir, result, 'covered')
}))

// wrong implementation: the stop blocked with a generic reason, or for every file of the checkout
test('a changed path no passing review covers blocks the stop, and the reason names each such path', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  write(dir, 'src/c.mjs', 'export const c = 1\n')
  const result = gate(dir)
  blocked(dir, result, ['src/a.mjs', 'src/c.mjs'])
  assert.ok(!result.output.reason.includes('src/b.mjs'))
  assert.equal(result.record.blocks, 1)
  assert.equal(stateOf(dir).blocks, 1)
}))

// wrong implementation: coverage by path alone, so an edit after the review stays covered
test('a passing review of the final files covers them; a file edited after it blocks again, by itself', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\r\n')
  write(dir, 'src/c.mjs', 'export const c = 1\n')
  review(dir)
  const covered = gate(dir)
  assert.equal(covered.output, null)
  judged(dir, covered, 'covered')
  write(dir, 'src/a.mjs', 'export const a = 4\n')
  blocked(dir, gate(dir), ['src/a.mjs'])
}))

// wrong implementation: a deletion counted as covered by any passing packet, or never covered
test('a deleted file is covered by a passing packet without it, and not by one built while it was there', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  review(dir)
  rmSync(join(dir, 'src', 'b.mjs'))
  blocked(dir, gate(dir), ['src/b.mjs'])
  review(dir, { slice: 'S2' })
  assert.equal(gate(dir).output, null)
}))

// wrong implementation: any receipt counted, whatever its grade or citation
test('a failing grade, an unreadable grade or a packet that fails the citation checks covers nothing', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  review(dir, { overall: 7 })
  review(dir, { overall: 9, low: 5 })
  review(dir, { answer: 'Fine by me.' })
  review(dir, { cite: built => `Packet: ${built.dir} ${built.manifest.tree} ${otherDigest(built.id)}` })
  assert.equal(readKit(dir, 'reviews.jsonl').length, 4)
  blocked(dir, gate(dir), ['src/a.mjs'])
}))

// wrong implementation: the cap read from stop_hook_active, so a new turn after background work starts the count again, or a
// stop_hook_active stop is let through before the cap
test('one review and two fix rounds: the fourth stop passes as unverified, across background waits, new turns and stop_hook_active', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  assert.equal(blocked(dir, gate(dir), ['src/a.mjs']).blocks, 1)
  assert.equal(blocked(dir, gate(dir, { stop_hook_active: true }), ['src/a.mjs']).blocks, 2)
  const waits = gate(dir, { background_tasks: [{ id: 'b1', status: 'running' }] })
  assert.deepEqual([waits.output, judged(dir, waits, 'deferred').blocks, stateOf(dir).blocks], [null, 2, 2])
  assert.equal(blocked(dir, gate(dir, { stop_hook_active: false }), ['src/a.mjs']).blocks, MAX_BLOCKS)
  for (const active of [false, true]) {
    const result = gate(dir, { stop_hook_active: active })
    assert.equal(result.output, null)
    assert.deepEqual([judged(dir, result, 'unverified').uncovered, result.record.blocks], [['src/a.mjs'], MAX_BLOCKS])
  }
}))

// wrong implementation: background_tasks ignored, or read as running when it is empty; the deferral left without a record, or recorded at every stop of a
// long wait; or its record told from an earlier one by the tree alone, so a deferral after a judged stop of the same tree is lost
test('a stop while background tasks run is deferred: allowed, not counted, and recorded once per tree', () => withTemp(root => {
  const { dir } = newRepo(root)
  const run = start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const waiting = { background_tasks: [{ id: 'b1' }] }
  const first = gate(dir, waiting)
  assert.equal(first.output, null)
  const { id, ms, tree, ...rest } = judged(dir, first, 'deferred')
  assert.deepEqual(rest, {
    v: 1, kind: 'gate', trigger: 'stop', session_id: SESSION, start_tree: run.start_tree, verdict: 'deferred', uncovered: [], newly_failing: [], blocks: 0,
    gap: 'background-tasks', at: NOW.toISOString(),
  })
  assert.notEqual(tree, run.start_tree, 'the tree as it is now')
  for (const tasks of [[{ id: 'b2' }], { b1: { status: 'running' } }]) assert.deepEqual(gate(dir, { background_tasks: tasks }), { output: null, record: null })
  assert.deepEqual(gate(dir, { ...waiting, session_id: OTHER_SESSION }), { output: null, record: null }, "another session's wait is not this run's")
  assert.equal(readKit(dir, 'gates.jsonl').length, 1)
  write(dir, 'src/c.mjs', 'export const c = 1\n')
  assert.notEqual(judged(dir, gate(dir, waiting), 'deferred').tree, tree)
  for (const [i, tasks] of [[], {}, undefined, null].entries()) judged(dir, gate(dir, { background_tasks: tasks }), i < MAX_BLOCKS ? 'uncovered' : 'unverified')
  assert.equal(readKit(dir, 'gates.jsonl').length, 6)
  assert.equal(judged(dir, gate(dir, waiting), 'deferred').blocks, MAX_BLOCKS, 'the newest record is a judged stop, so the wait is noted again')
  assert.equal(stateOf(dir).blocks, MAX_BLOCKS)
}))

// wrong implementation: a tree git cannot give ends the deferral as a judged GAP, or as one more record at each stop
test('a deferred stop where git gives no tree is recorded once, with tree null', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  writeFileSync(join(dir, '.git', 'index'), 'damaged\n')
  const waiting = { background_tasks: [{ id: 'b1' }] }
  const record = judged(dir, gate(dir, waiting), 'deferred')
  assert.deepEqual([record.tree, record.gap], [null, 'background-tasks'])
  assert.deepEqual(gate(dir, waiting), { output: null, record: null })
}))

// wrong implementation: the newest receipt taken for every path, or any earlier pass of the content kept for good
test('a later failing review of the same content takes back a pass; an unreadable grade, an unread packet or a fail of other content does not', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const verdict = () => gate(dir).record.verdict
  review(dir)
  review(dir, { answer: 'Fine by me.' })
  review(dir, { overall: 5, cite: () => 'Grade src/a.mjs.' })
  assert.equal(verdict(), 'covered')
  write(dir, 'src/a.mjs', 'export const a = 4\n')
  review(dir, { overall: 5, slice: 'S2' })
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  assert.equal(verdict(), 'covered', 'the failed content is gone')
  review(dir, { overall: 5, slice: 'S3' })
  blocked(dir, gate(dir), ['src/a.mjs'])
  review(dir, { slice: 'S4' })
  assert.equal(verdict(), 'covered')
}))

// wrong implementation: every review whose tree cannot be read skipped, so an older pass of the same content decides in place of a later fail; or one
// that passed taken as covering what it cannot show
test('a failing review whose packet tree git no longer has takes back an older pass; a passing one like it covers nothing', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  // A review of the checkout with one file more, so that its packet's tree is no other review's and no later stop writes it again; then without its tree.
  const reviewThenLoseTree = options => {
    write(dir, 'src/extra.mjs', 'export const extra = 1\n')
    const hex = parseDigest(review(dir, options).built.manifest.tree, 'git-tree')
    rmSync(join(dir, 'src', 'extra.mjs'))
    rmSync(join(dir, '.git', 'objects', hex.slice(0, 2), hex.slice(2)))
  }
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  rmSync(join(dir, 'src', 'b.mjs'))
  review(dir)
  assert.equal(gate(dir).record.verdict, 'covered')
  reviewThenLoseTree({ overall: 4, slice: 'S2' })
  blocked(dir, gate(dir), ['src/a.mjs', 'src/b.mjs'])
  review(dir, { slice: 'S3' })
  assert.equal(gate(dir).record.verdict, 'covered', 'a newer passing review clears it')
  write(dir, 'src/a.mjs', 'export const a = 5\n')
  reviewThenLoseTree({ slice: 'S4' })
  blocked(dir, gate(dir), ['src/a.mjs'])
}))

// wrong implementation: bare paths, so a deleted file reads like one to open; every path of a large change printed; or the count taken from the shown ones
test("the reason says how each path changed, shows at most 50, and asks for the list in the reviewer's prompt", () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  rmSync(join(dir, 'src', 'b.mjs'))
  write(dir, 'src/c.mjs', 'export const c = 1\n')
  const few = gate(dir)
  blocked(dir, few, ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'])
  assert.ok(few.output.reason.includes('changed src/a.mjs, deleted src/b.mjs, new src/c.mjs.'), few.output.reason)
  assert.match(few.output.reason, /grade it with this list of paths in its prompt beside the one line Packet: <dir> <packet>/)
  for (let i = 10; i < 60; i++) write(dir, `many/f${i}.mjs`, 'x\n')
  const many = gate(dir)
  assert.equal(many.record.uncovered.length, 53)
  assert.equal(many.output.reason.match(/(?:new|changed|deleted) \S+\.mjs/g).length, 50)
  assert.ok(many.output.reason.includes('new many/f59.mjs and 3 more.'), many.output.reason)
}))

// wrong implementation: a path printed as it is, so a line break in a file name (which Windows has not, other systems have) breaks the one line
test('a path with a control character is quoted in the reason', () => {
  const changed = [{ path: 'src/a\nb.mjs', blob: '1'.repeat(40), change: 'new' }]
  const reason = blockReason({ changed, uncovered: ['src/a\nb.mjs'], newly_failing: [] }, 1)
  assert.ok(reason.includes('new "src/a\\nb.mjs".') && !/[\r\n]/.test(reason), reason)
})

// wrong implementation: a hook file that decides but never prints or writes when it runs as a process, or prints for a stop it allows
test('each kit hook run as a process, event on stdin: the receipt is written, the block is one JSON object on stdout, and an allowed stop prints nothing', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const { CLAUDE_PROJECT_DIR: _project, ...env } = process.env
  const hook = (name, input) => {
    const out = spawnSync(process.execPath, [join(KIT, 'hooks', name)], { input, encoding: 'utf8', cwd: root, env: { ...env, HOME: root, USERPROFILE: root }, timeout: MINUTE_MS })
    assert.deepEqual([out.status, out.stderr], [0, ''], name)
    return out.stdout
  }
  const stop = extra => hook('stop-gate.mjs', JSON.stringify(stopEvent(dir, extra)))
  assert.equal(stop({ background_tasks: [{ id: 'b1' }] }), '')
  const decision = JSON.parse(stop())
  assert.deepEqual([Object.keys(decision), decision.decision], [['decision', 'reason'], 'block'])
  assert.ok(decision.reason.includes('changed src/a.mjs'), decision.reason)
  const { built } = review(dir, { extra: { session_id: OTHER_SESSION } }) // the packet alone: that session's receipt is not written
  assert.deepEqual(readKit(dir, 'reviews.jsonl'), [])
  const event = reviewerStop(dir, reviewerTranscript(dir, askFor(`Packet: ${built.dir} ${built.packet}`), gradeText(9)))
  assert.equal(hook('review-receipt.mjs', JSON.stringify(event)), '')
  assert.deepEqual(readKit(dir, 'reviews.jsonl').map(r => [r.agent_id, r.packet, r.pass]), [[event.agent_id, built.manifest.tree, true]])
  assert.equal(stop(), '')
  assert.deepEqual(readKit(dir, 'gates.jsonl').map(r => r.verdict), ['deferred', 'uncovered', 'covered'])
  for (const name of ['stop-gate.mjs', 'review-receipt.mjs']) assert.equal(hook(name, 'not json'), '')
}))

// wrong implementation: checks taken from any packet, a check that was already failing counted, a check missing from the review's
// packet counted as passing, or the reason naming it in shell form or as one that failed when it did not run
test('a tracked check that passed at the start blocks once it fails or is not run in the newest passing packet; one that failed at the start does not', () => withTemp(root => {
  const { dir } = newRepo(root)
  const run = start(dir, { checks: [BROKEN_CHECK, FAILING_CHECK] })
  assert.deepEqual(run.checks, [{ cmd: BROKEN_CHECK, exit: 0 }, { cmd: FAILING_CHECK, exit: 1 }])
  write(dir, 'src/a.mjs', 'export const a = "broken"\n')
  review(dir, { checks: [BROKEN_CHECK, FAILING_CHECK] })
  const failing = blocked(dir, gate(dir), [])
  assert.deepEqual(failing.newly_failing, [{ cmd: BROKEN_CHECK, base_exit: 0, exit: 1 }])
  const reason = gate(dir).output.reason
  assert.ok(reason.includes(`${JSON.stringify(BROKEN_CHECK)} exited 1 there`), reason)
  write(dir, 'src/a.mjs', 'export const a = "mended"\n')
  review(dir, { slice: 'S2' })
  const notRun = gate(dir)
  assert.deepEqual(blocked(dir, notRun, []).newly_failing, [{ cmd: BROKEN_CHECK, base_exit: 0, exit: null }])
  assert.ok(notRun.output.reason.includes(`${JSON.stringify(BROKEN_CHECK)} was not run there`), notRun.output.reason)
  assert.ok(!notRun.output.reason.includes('exited'), notRun.output.reason)
  review(dir, { slice: 'S3', checks: [BROKEN_CHECK] })
  assert.equal(gate(dir).output, null)
}))

// wrong implementation: the checks taken from the newest passing review whatever its packet holds, so a version of the code that passes them stands in for
// the one that is there now; or from the newest review of each path
test('the tracked checks are read from the newest passing review whose packet holds every changed path as it is now, and count as not run without one', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir, { checks: [BROKEN_CHECK] })
  const [broken, mended] = ['export const a = "broken"\n', 'export const a = "mended"\n']
  const failing = exit => [{ cmd: BROKEN_CHECK, base_exit: 0, exit }]
  write(dir, 'src/a.mjs', broken)
  review(dir, { checks: [BROKEN_CHECK] })
  write(dir, 'src/a.mjs', mended)
  review(dir, { slice: 'S2', checks: [BROKEN_CHECK] })
  assert.equal(gate(dir).record.verdict, 'covered')
  write(dir, 'src/a.mjs', broken)
  assert.deepEqual(blocked(dir, gate(dir), []).newly_failing, failing(1), 'the first content again, whose check failed')
  write(dir, 'src/a.mjs', 'export const a = 4\n')
  write(dir, 'src/b.mjs', 'export const b = 5\n')
  review(dir, { slice: 'S3', checks: [BROKEN_CHECK] })
  write(dir, 'src/a.mjs', mended)
  const mixed = gate(dir)
  assert.deepEqual(blocked(dir, mixed, []).newly_failing, failing(null), 'each path was graded, never both as they are now')
  assert.ok(mixed.output.reason.includes(`in the newest passing packet that holds every file as it is now: ${JSON.stringify(BROKEN_CHECK)} was not run there`), mixed.output.reason)
  review(dir, { slice: 'S4', checks: [BROKEN_CHECK] })
  assert.equal(gate(dir).output, null)
}))

// wrong implementation: only the changed paths compared with the packet, so a file changed at the review and put back since, no changed path any more, leaves
// the checks that ran with its other content standing
test('a file put back to its start content after the review leaves the checks not run, until a passing packet holds every file as it is now', () => withTemp(root => {
  const { dir } = newRepo(root)
  const checks = [[process.execPath, '-e', "const [a, b] = ['a', 'b'].map(name => require('fs').readFileSync(`src/${name}.mjs`, 'utf8').includes('two')); process.exit(a === b ? 0 : 1)"]]
  const failing = exit => [{ cmd: checks[0], base_exit: 0, exit }]
  start(dir, { checks })
  for (const name of ['a', 'b']) write(dir, `src/${name}.mjs`, `export const ${name} = "two"\n`)
  review(dir, { checks })
  assert.equal(gate(dir).record.verdict, 'covered')
  write(dir, 'src/b.mjs', 'export const b = 2\n')
  const back = gate(dir)
  assert.deepEqual(blocked(dir, back, []).newly_failing, failing(null))
  assert.ok(back.output.reason.includes('in the newest passing packet that holds every file as it is now:'), back.output.reason)
  review(dir, { slice: 'S2', checks })
  assert.deepEqual(blocked(dir, gate(dir), []).newly_failing, failing(1))
  write(dir, 'src/b.mjs', 'export const b = "two"\n')
  assert.equal(gate(dir).record.verdict, 'covered', 'the first packet holds every file again')
}))

// What a file whose mode alone changed after the review gets, and why: the grade still covers it, because its content is what the reviewer read; the tracked
// checks count as not run, because they ran where the file could not be executed. So a run that tracks checks is blocked and one that tracks none passes.
// The mode is set through the index, with git told to leave the disk's modes alone, since Windows has no mode bit.
// wrong implementation: the packet and the checkout compared by content alone, so the checks of a checkout that is not this one count
test('a file whose mode alone changed after the review stays graded, and the tracked checks count as not run', () => withTemp(root => {
  for (const [name, checks] of [['with-checks', [BROKEN_CHECK]], ['no-checks', []]]) {
    const { dir, git } = newRepo(root, name)
    git('config', 'core.fileMode', 'false')
    start(dir, { checks })
    write(dir, 'src/a.mjs', 'export const a = 3\n')
    git('add', 'src/a.mjs')
    review(dir, { checks })
    const reviewed = gate(dir).record
    assert.equal(reviewed.verdict, 'covered', name)
    git('update-index', '--chmod=+x', 'src/a.mjs')
    const after = gate(dir)
    assert.notEqual(after.record.tree, reviewed.tree, `${name}: the mode is part of the tree`)
    if (checks.length === 0) assert.deepEqual([after.output, after.record.verdict, after.record.uncovered], [null, 'covered', []], name)
    else assert.deepEqual(blocked(dir, after, []).newly_failing, [{ cmd: BROKEN_CHECK, base_exit: 0, exit: null }], name)
  }
}))

// wrong implementation: the packet's files looked up in the checkout only, so a file the packet lacks is missed; or the checkout's in the packet only, so
// one that is gone since is missed; or a nested repository, a folder in the packet, passed over because it is no file
test('a file or nested repository that was deleted or new at the review, and is back as it was at the start, leaves the checks not run', () => withTemp(root => {
  const changes = {
    deleted: [dir => rmSync(join(dir, 'src', 'b.mjs')), dir => write(dir, 'src/b.mjs', 'export const b = 2\n')],
    new: [dir => write(dir, 'src/c.mjs', 'export const c = 1\n'), dir => rmSync(join(dir, 'src', 'c.mjs'))],
    nested: [dir => newRepo(dir, 'inner'), dir => rmSync(join(dir, 'inner'), { recursive: true, force: true })],
  }
  for (const [name, [change, putBack]] of Object.entries(changes)) {
    const { dir } = newRepo(root, name)
    start(dir, { checks: [BROKEN_CHECK] })
    write(dir, 'src/a.mjs', 'export const a = 3\n')
    change(dir)
    const { built, result } = review(dir, { checks: [BROKEN_CHECK] })
    assert.deepEqual([result.receipt.pass, built.receipts[0].exit], [true, 0], name)
    putBack(dir)
    assert.deepEqual(blocked(dir, gate(dir), []).newly_failing, [{ cmd: BROKEN_CHECK, base_exit: 0, exit: null }], name)
  }
}))

// wrong implementation: the two trees compared whole, so an edited agent file, which no packet holds, takes the checks away; or a file the packet left out
// compared too, though no check ever saw it
test('a file no packet holds, or one the packet left out and that is no changed path, does not take the checks away', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  write(dir, '.gitattributes', 'README.md export-ignore\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'attributes')
  start(dir, { checks: [BROKEN_CHECK] })
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  review(dir, { checks: [BROKEN_CHECK] })
  for (const path of ['CLAUDE.md', 'sub/AGENTS.md', '.claude/settings.json', '.team/notes/x.md']) write(dir, path, 'x\n')
  assert.equal(gate(dir).record.verdict, 'covered')
  write(dir, 'README.md', '# changed\n')
  review(dir, { slice: 'S2', checks: [BROKEN_CHECK] })
  blocked(dir, gate(dir), ['README.md'])
  write(dir, 'README.md', '# repo\n')
  assert.equal(gate(dir).record.verdict, 'covered')
}))

// wrong implementation: the reviewed files taken from the packet's tree alone, so a file git archive left out of the folder counts as graded; its later
// deletion taken as seen because it is missing from the folder; or a failing review taking back the pass of a file it was never shown
test('a changed file the packet left out is decided by no review of that packet, for a pass and for a fail alike', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  write(dir, '.gitattributes', 'README.md export-ignore\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'attributes')
  start(dir)
  write(dir, 'README.md', '# changed\n')
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  assert.equal(review(dir).result.receipt.pass, true)
  blocked(dir, gate(dir), ['README.md'])
  rmSync(join(dir, 'README.md'))
  blocked(dir, gate(dir), ['README.md'])
  review(dir, { slice: 'S2' })
  assert.equal(gate(dir).record.verdict, 'covered', 'the packet of a tree without the file leaves nothing out')
  write(dir, '.gitattributes', 'README.md export-ignore\nsrc/a.mjs export-ignore\n')
  review(dir, { slice: 'S3', overall: 4 })
  blocked(dir, gate(dir), ['.gitattributes', 'README.md']) // all the failing review was shown, the deletion too, but not src/a.mjs, which keeps its pass
}))

// wrong implementation: every session's stop judged, or a stop judged with no run
test("only the run's main session is judged: no run, or another session's stop, writes nothing", () => withTemp(root => {
  const { dir } = newRepo(root)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  assert.deepEqual(gate(dir), { output: null, record: null })
  assert.deepEqual(readKit(dir, 'gates.jsonl'), [])
  start(dir)
  assert.deepEqual(gate(dir, { session_id: OTHER_SESSION }), { output: null, record: null })
  assert.deepEqual(gate(dir, { hook_event_name: 'SubagentStop', agent_type: 'kit:reviewer' }), { output: null, record: null })
  assert.deepEqual(readKit(dir, 'gates.jsonl'), [])
}))

// wrong implementation: the run's session read from the first Stop seen, so a compaction session's Stop or a subagent's is judged
test("replaying 96 recorded hook events: only the main session's one Stop is judged, and no receipt is written", () => withTemp(root => {
  const events = readFileSync(join(KIT, 'tests', 'fixtures', 'hook-events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.equal(events.length, 96)
  assert.equal(events.filter(e => e.hook_event_name === 'Stop').length, 7)
  const { dir } = newRepo(root)
  start(dir, { session: RECORDED_MAIN_SESSION })
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const results = events.map(({ line, keys, ...e }) => {
    const event = { ...stopEvent(dir), stop_hook_active: false, ...e }
    return { line, receipt: reviewReceipt(event, { env: NO_ENV, now: NOW }), stop: stopGate(event, { env: NO_ENV, now: NOW, budgetMs: MINUTE_MS }) }
  })
  assert.deepEqual(results.filter(r => r.receipt !== null), [])
  assert.deepEqual(results.filter(r => r.stop.record !== null).map(r => r.line), [96])
  assert.equal(results.at(-1).stop.output.decision, 'block')
  assert.deepEqual(readKit(dir, 'gates.jsonl').map(r => r.session_id), [RECORDED_MAIN_SESSION])
}))

// wrong implementation: receipts of any session counted, so a passing review left in .kit/reviews.jsonl by an earlier run (start does not clear
// it) covers a later run's identical change
test("another session's passing receipt in .kit/reviews.jsonl covers nothing of this run", () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir, { session: OTHER_SESSION })
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const { result } = review(dir, { extra: { session_id: OTHER_SESSION } })
  assert.equal(result.receipt.pass, true)
  assert.equal(result.receipt.session_id, OTHER_SESSION)
  write(dir, 'src/a.mjs', 'export const a = 1\n') // the start content again, then this run's session starts and makes the same change
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  assert.equal(readKit(dir, 'reviews.jsonl').length, 1)
  blocked(dir, gate(dir), ['src/a.mjs'])
  review(dir, { slice: 'S2' })
  assert.equal(gate(dir).output, null, "this session's own review does cover it")
}))

// wrong implementation: the tree hashed with everything in it, so each packet copy under .team/tmp (a copy of the checkout per packet) costs
// the stop its time, or the start tree taken another way than the tree the stop takes
test('the tree of a stop leaves out .team/tmp, so packet copies do not move it', () => withTemp(root => {
  const { dir } = newRepo(root)
  const run = start(dir, { checks: [BROKEN_CHECK] })
  review(dir, { checks: [BROKEN_CHECK] })
  for (const path of ['.team/tmp/J/S9/packet/src/a.mjs', '.team/tmp/J/S9/manifest.json']) write(dir, path, 'x\n')
  const { record } = gate(dir)
  assert.deepEqual([record.verdict, record.tree], ['covered', run.start_tree])
  write(dir, 'src/c.mjs', 'export const c = 1\n')
  assert.notEqual(gate(dir).record.tree, run.start_tree, 'a path the gate judges moves it')
}))

// wrong implementation: a run file nobody can read writes a GAP at every Stop of every session (compaction sessions included), or one per Stop
test("a run file that cannot be read is noted as one GAP for the run's session, none for another session's stop", () => withTemp(root => {
  const quiet = { warn: () => {} }
  const { dir } = newRepo(root)
  start(dir)
  writeFileSync(join(dir, '.kit', 'run.json'), 'not json')
  assert.deepEqual(gate(dir, { session_id: OTHER_SESSION }, quiet), { output: null, record: null })
  assert.deepEqual(readKit(dir, 'gates.jsonl'), [])
  const first = gate(dir, {}, quiet)
  assert.equal(judged(dir, first, 'gap').gap, 'run-corrupt')
  assert.deepEqual([first.record.session_id, first.output], [SESSION, null])
  for (let i = 0; i < 3; i++) assert.deepEqual(gate(dir, {}, quiet), { output: null, record: null })
  assert.equal(readKit(dir, 'gates.jsonl').length, 1, 'one GAP for the file')
  // With the stop counter unreadable too, no session can be told: the first stop notes it, once.
  const second = newRepo(root, 'second')
  start(second.dir)
  writeFileSync(join(second.dir, '.kit', 'run.json'), 'not json')
  writeFileSync(join(second.dir, '.kit', 'state.json'), 'not json')
  assert.equal(judged(second.dir, gate(second.dir, { session_id: OTHER_SESSION }, quiet), 'gap').gap, 'run-corrupt')
  assert.deepEqual(gate(second.dir, {}, quiet), { output: null, record: null })
  assert.equal(readKit(second.dir, 'gates.jsonl').length, 1)
}))

// wrong implementation: an error blocks the stop, or ends the hook with no record
test('a corrupt state or run file, no git checkout, a start tree git lacks or git past its time: a GAP record, the stop allowed', () => withTemp(root => {
  const gaps = (dir, options = {}) => {
    const warned = []
    const result = gate(dir, {}, { warn: line => warned.push(line), ...options })
    assert.equal(result.output, null)
    assert.equal(warned.length, 1)
    assert.ok(!/[\r\n]/.test(warned[0]) && !warned[0].includes(root), warned[0])
    return judged(dir, result, 'gap').gap
  }
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  writeFileSync(join(dir, '.kit', 'state.json'), 'not json')
  assert.equal(gaps(dir), 'state-corrupt')
  start(dir)
  assert.equal(gaps(dir, { budgetMs: 1 }), 'git-timeout')
  const run = kitJson(dir, 'run.json')
  const { id, ...fields } = { ...run, start_tree: `git-tree:${'0'.repeat(40)}` }
  writeFileSync(join(dir, '.kit', 'run.json'), JSON.stringify({ ...fields, id: recordId(fields) }))
  assert.equal(gaps(dir), 'start-tree-missing')
  writeFileSync(join(dir, '.kit', 'run.json'), JSON.stringify({ ...run, checks: 'none' }))
  assert.equal(gaps(dir), 'run-corrupt')
  const plain = join(root, 'plain')
  mkdirSync(join(plain, '.kit'), { recursive: true })
  writeFileSync(join(plain, '.kit', 'run.json'), JSON.stringify(run))
  assert.equal(gaps(plain), 'git-failed')
  assert.equal(stateOf(dir).blocks, 0, 'a GAP counts no block')
}))

// wrong implementation: the check after the run judged differently from the Stop gate (its own diff or tree)
test('the check after the run (B) agrees with the last stop (A): covered when it was covered, unverified when the cap let it through', () => withTemp(root => {
  const same = record => ({ session_id: record.session_id, start_tree: record.start_tree, tree: record.tree, uncovered: record.uncovered, newly_failing: record.newly_failing, verdict: record.verdict })
  const { dir } = newRepo(root)
  start(dir, { checks: [BROKEN_CHECK] })
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  review(dir, { checks: [BROKEN_CHECK] })
  const covered = gate(dir).record
  const after = afterRun(dir, { now: NOW })
  assert.deepEqual([after.trigger, verifyRecord(after), readKit(dir, 'gates.jsonl').at(-1)], ['after-run', true, after])
  assert.deepEqual(same(after), same(covered))
  write(dir, 'src/c.mjs', 'export const c = 1\n')
  for (let i = 0; i <= MAX_BLOCKS; i++) gate(dir)
  const unverified = readKit(dir, 'gates.jsonl').at(-1)
  assert.equal(unverified.verdict, 'unverified')
  assert.deepEqual(same(afterRun(dir, { now: NOW })), same(unverified))
}))

// wrong implementation: the whole tree read file by file, each receipt's packet listed by walking its folder, or every packet copy under
// .team/tmp (the run's base packet and up to four review packets of a capped run) hashed again at each stop
test('timing: a stop on a pilot-size checkout with the base packet and four review packets is judged inside the hook\'s 10 s', t => withTemp(root => {
  const { dir, git } = newRepo(root)
  for (let i = 0; i < 2000; i++) write(dir, `src/m${i % 40}/f${i}.mjs`, `export const v${i} = ${i}\n${'// filler line\n'.repeat(20)}`)
  git('add', '-A')
  git('commit', '-q', '-m', 'pilot')
  start(dir, { checks: [BROKEN_CHECK] })
  for (let i = 0; i < 2000; i += 40) write(dir, `src/m${i % 40}/f${i}.mjs`, `export const v${i} = -${i}\n`)
  for (let slice = 1; slice <= 4; slice++) review(dir, { slice: `S${slice}`, checks: [BROKEN_CHECK] })
  const { record } = gate(dir, {}, { budgetMs: GIT_BUDGET_MS })
  t.diagnostic(`stop judged in ${record.ms} ms`)
  assert.equal(record.verdict, 'covered')
  assert.ok(record.ms < HOOK_TIMEOUT_MS, `${record.ms} ms`)
}))
