import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { recordId, verifyRecord } from '../hooks/lib/digest.mjs'
import { buildPacket } from '../hooks/lib/packet.mjs'
import { reviewReceipt } from '../hooks/review-receipt.mjs'
import { stopGate } from '../hooks/stop-gate.mjs'
import {
  JOB, KIT, KIT_REVIEWER, MINUTE_MS, NO_ENV, NOW, OTHER_SESSION, SESSION, askFor, gate, gradeText, newRepo, otherDigest, readKit, review, reviewerStop,
  reviewerTranscript, start, withTemp, write,
} from './helpers.mjs'

const RECEIPT_KEYS = ['agent_id', 'at', 'grade', 'id', 'kind', 'manifest', 'not_in_packet', 'packet', 'pass', 'reviewer_type', 'session_id', 'v']
const GAP_KEYS = ['agent_id', 'at', 'code', 'id', 'kind', 'session_id', 'source', 'v']

// The one receipt the hook wrote, checked against the file and its own id.
function onlyReceipt(dir, result) {
  const receipts = readKit(dir, 'reviews.jsonl')
  assert.equal(receipts.length, 1)
  assert.deepEqual(result.receipt, receipts[0])
  assert.ok(verifyRecord(receipts[0]))
  assert.deepEqual(Object.keys(receipts[0]).sort(), RECEIPT_KEYS)
  return receipts[0]
}

// wrong implementation: a receipt that records the grade but not the packet it graded
test('a kit reviewer that ends with a passing grade of its cited packet writes one passing receipt naming that packet', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const { built, result } = review(dir, { overall: 9, low: 8 })
  const receipt = onlyReceipt(dir, result)
  const { id, ...rest } = receipt
  assert.deepEqual(rest, {
    v: 1, kind: 'review', session_id: SESSION, agent_id: reviewerStop(dir, '').agent_id, reviewer_type: KIT_REVIEWER,
    packet: built.manifest.tree, manifest: built.id, not_in_packet: [], grade: { overall: 9, min_item: 8 }, pass: true, at: NOW.toISOString(),
  })
  assert.deepEqual(readKit(dir, 'gaps.jsonl'), [])
}))

// wrong implementation: a pass read from the overall grade alone, or with the bounds taken as strict
test('a grade passes at overall 8 or more with no item under 6', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  const cases = [[8, 6, true], [7.5, 9, false], [9, 5, false], [10, 5.5, false], [8, 9, true]]
  for (const [overall, low, pass] of cases) {
    const { result } = review(dir, { overall, low })
    assert.deepEqual([result.receipt.grade, result.receipt.pass], [{ overall, min_item: Math.min(low, 9) }, pass], `${overall} with an item at ${low}`)
  }
}))

// wrong implementation: an answer with no Overall line read as a pass, or as overall 0 with no GAP
test('an answer with no Overall line is no pass, and a GAP record notes it', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  const { result } = review(dir, { answer: 'Looks fine to me; nothing to fix.' })
  const receipt = onlyReceipt(dir, result)
  assert.deepEqual([receipt.grade, receipt.pass], [{ overall: null, min_item: null }, false])
  const gaps = readKit(dir, 'gaps.jsonl')
  assert.equal(gaps.length, 1)
  assert.ok(verifyRecord(gaps[0]))
  assert.deepEqual(Object.keys(gaps[0]).sort(), GAP_KEYS)
  const { id, ...rest } = gaps[0]
  assert.deepEqual(rest, { v: 1, kind: 'gap', source: 'review', code: 'grade-unparseable', session_id: SESSION, agent_id: receipt.agent_id, at: NOW.toISOString() })
}))

// wrong implementation: the Packet line checked by its shape alone, never against the manifest beside the folder
test('a passing grade of a packet that fails the citation checks is no pass and names no packet', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  const copied = built => {
    const to = join(dirname(dirname(built.dir)), 'S7')
    cpSync(dirname(built.dir), to, { recursive: true })
    const file = join(to, 'manifest.json')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"slice":"S1"', '"slice":"S7"'))
    return `Packet: ${join(to, 'packet')} ${built.packet}`
  }
  const cites = {
    'no Packet line': () => 'Grade src/a.mjs.',
    'the slice folder, not the packet folder': built => `Packet: ${dirname(built.dir)} ${built.packet}`,
    'another manifest id': built => `Packet: ${built.dir} ${built.manifest.tree} ${otherDigest(built.id)}`,
    'another tree': built => `Packet: ${built.dir} ${otherDigest(built.manifest.tree)} ${built.id}`,
    'a manifest edited after it was built': copied,
  }
  for (const [what, cite] of Object.entries(cites)) {
    const { result } = review(dir, { cite })
    assert.deepEqual([result.receipt.pass, result.receipt.packet, result.receipt.manifest], [false, null, null], what)
    assert.deepEqual(result.receipt.grade, { overall: 9, min_item: 9 }, what)
    assert.equal(readKit(dir, 'gaps.jsonl').at(-1).code, 'packet-unverified', what)
  }
  assert.equal(readKit(dir, 'gaps.jsonl').length, Object.keys(cites).length)
}))

const lineOf = built => `Packet: ${built.dir} ${built.packet}`

// wrong implementation: every packet that passes the citation checks taken for one of this run, so a failing review of another repository, whose tree this one
// does not hold, counts against every file the run changed; or a packet of another checkout of this repository, whose trees it does hold, left out
test("a review of another repository's packet is unverified and takes back no pass; one of another checkout of this repository counts", () => withTemp(root => {
  const { dir, git } = newRepo(root)
  const linked = join(root, 'linked')
  git('worktree', 'add', '-q', '--detach', linked)
  const { dir: other } = newRepo(root, 'other')
  start(dir)
  for (const checkout of [dir, linked]) write(checkout, 'src/a.mjs', 'export const a = 3\n')
  write(other, 'src/b.mjs', 'export const b = 3\n')
  review(dir)
  assert.equal(gate(dir).record.verdict, 'covered')
  const foreign = buildPacket(other, { job: JOB })
  const { receipt, gaps } = review(dir, { overall: 3, slice: 'S2', cite: () => lineOf(foreign) }).result
  assert.deepEqual([receipt.packet, receipt.manifest, receipt.pass, gaps.map(gap => gap.code)], [null, null, false, ['packet-unverified']])
  assert.equal(gate(dir).record.verdict, 'covered')
  const second = buildPacket(linked, { job: JOB })
  assert.equal(review(dir, { overall: 3, slice: 'S3', cite: () => lineOf(second) }).result.receipt.packet, second.manifest.tree)
  assert.equal(gate(dir).record.verdict, 'uncovered')
}))

// wrong implementation: the GAP record of a build that failed taken for a packet, so a grade of files nobody can name covers the run
test('a review whose build gave no packet counts for nothing: its receipt names no packet, and the run stays uncovered', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const body = { v: 1, kind: 'gap', source: 'packet', action: 'build', code: 'git_failed', job: null, at: new Date().toISOString() }
  const id = recordId(body)
  const file = join('.team', 'gaps', 'packet', `${id.split(':')[1]}.json`)
  write(dir, file, JSON.stringify({ ...body, id }))
  const { receipt, gaps } = review(dir, { cite: () => `Packet: none ${join(dir, file)} ${id}` }).result
  assert.deepEqual([receipt.packet, receipt.manifest, receipt.not_in_packet, receipt.pass], [null, null, null, false])
  assert.deepEqual(gaps.map(gap => gap.code), ['packet-unverified'])
  assert.equal(gate(dir).record.verdict, 'uncovered')
}))

// wrong implementation: only the manifest checked, which cannot tell that git archive left a file out of the folder the reviewer read
test("the receipt lists the files the packet left out, read from build.json; a packet whose build.json is missing or not its own is no pass", () => withTemp(root => {
  const { dir, git } = newRepo(root)
  write(dir, '.gitattributes', 'README.md export-ignore\nwin.txt eol=crlf\n')
  write(dir, 'win.txt', 'w\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'attributes')
  start(dir)
  const { built, result } = review(dir)
  assert.deepEqual(built.labels.map(l => l.label), ['packet_bytes_mismatch', 'packet_file_missing'])
  assert.deepEqual([result.receipt.pass, result.receipt.not_in_packet], [true, ['README.md']], 'a file whose bytes differ was still read')
  const file = join(dirname(built.dir), 'build.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  const { id, ...body } = record
  const sealed = fields => JSON.stringify({ ...fields, id: recordId(fields) })
  const bad = {
    missing: null, 'no JSON': 'not json', 'no record': 'null', edited: JSON.stringify({ ...record, labels: [] }), 'of another manifest': sealed({ ...body, packet: otherDigest(built.id) }),
    'of another tree': sealed({ ...body, tree: otherDigest(built.manifest.tree) }), 'another kind': sealed({ ...body, kind: 'packet' }), 'with no label list': sealed({ ...body, labels: null }),
  }
  const transcript = reviewerTranscript(dir, askFor(`Packet: ${built.dir} ${built.packet}`), gradeText(9))
  const stopped = () => reviewReceipt(reviewerStop(dir, transcript), { env: NO_ENV, now: NOW })
  for (const [what, text] of Object.entries(bad)) {
    if (text === null) rmSync(file)
    else writeFileSync(file, text)
    const { receipt, gaps } = stopped()
    assert.deepEqual([receipt.pass, receipt.packet, receipt.manifest, receipt.not_in_packet], [false, null, null, null], what)
    assert.deepEqual(gaps.map(gap => gap.code), ['packet-unverified'], what)
  }
  writeFileSync(file, JSON.stringify(record))
  assert.equal(stopped().receipt.pass, true)
}))

// wrong implementation: the Packet line and grade taken from the reviewer's first job after it was asked again
test("the Packet line and the grade come from the reviewer's current job, and its hand-back message is its answer", () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  const { built } = review(dir)
  const line = `Packet: ${built.dir} ${built.packet}`
  const resumed = reviewerTranscript(dir, askFor(line), gradeText(9), { later: [['Grade it once more.', gradeText(9)]] })
  assert.equal(reviewReceipt(reviewerStop(dir, resumed), { env: NO_ENV, now: NOW }).receipt.pass, false)
  const handedBack = reviewerTranscript(dir, askFor(line), gradeText(7), { handback: true })
  assert.deepEqual(reviewReceipt(reviewerStop(dir, handedBack), { env: NO_ENV, now: NOW }).receipt.grade, { overall: 7, min_item: 9 })
  const said = reviewReceipt(reviewerStop(dir, handedBack, { last_assistant_message: gradeText(9, 6) }), { env: NO_ENV, now: NOW })
  assert.deepEqual([said.receipt.grade, said.receipt.pass], [{ overall: 9, min_item: 6 }, true])
}))

// wrong implementation: only kit:reviewer taken, so a run whose section heads run their own gate can never be covered; every receipt written as
// kit:reviewer; or the stop gate still reading kit:reviewer receipts alone
test("a section head's section-team:reviewer counts like the kit's own, at the same pass mark, and its receipt keeps the real type", () => withTemp(root => {
  for (const [name, agent_type] of [['head', 'section-team:reviewer'], ['kit', KIT_REVIEWER]]) {
    const { dir } = newRepo(root, name)
    start(dir)
    write(dir, 'src/a.mjs', 'export const a = 3\n')
    const gradedAt = (overall, slice) => review(dir, { overall, slice, extra: { agent_type } }).result.receipt
    const verdict = () => gate(dir).record.verdict
    const low = gradedAt(7, 'S1')
    assert.deepEqual([low.reviewer_type, low.pass, verdict()], [agent_type, false, 'uncovered'])
    const good = gradedAt(8, 'S2')
    assert.deepEqual([good.reviewer_type, good.pass, verdict()], [agent_type, true, 'covered'])
  }
}))

// wrong implementation: the newest user row taken as the reviewer's prompt, so a background task's notice or the summary a compaction leaves hides its
// Packet line and a passing grade covers nothing
test("a task notification or a compaction summary in the reviewer's transcript does not hide its Packet line", () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  const { built } = review(dir)
  const notices = {
    'a task notification': { type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: '<task-notification>\n<task-id>t1</task-id>\n</task-notification>' } },
    'a compaction summary': { type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from an earlier conversation.' } },
  }
  for (const [what, notice] of Object.entries(notices)) {
    const transcript = reviewerTranscript(dir, askFor(`Packet: ${built.dir} ${built.packet}`), gradeText(9), { midJob: [notice] })
    const { receipt, gaps } = reviewReceipt(reviewerStop(dir, transcript), { env: NO_ENV, now: NOW })
    assert.deepEqual([receipt.packet, receipt.pass, gaps], [built.manifest.tree, true, []], what)
  }
}))

// wrong implementation: a receipt for every SubagentStop, or for a reviewer of any session
test("only a reviewer's SubagentStop in the run's session writes a receipt", () => withTemp(root => {
  const { dir } = newRepo(root)
  const { built } = review(dir) // before the run starts: there is no run to record it for
  assert.equal(existsSync(join(dir, '.kit')), false)
  start(dir)
  const transcript = reviewerTranscript(dir, askFor(`Packet: ${built.dir} ${built.packet}`), gradeText(9))
  const others = [
    { agent_type: 'section-team:coder' }, { agent_type: 'kit:reviewer2' }, { agent_type: '' }, { agent_type: undefined },
    { session_id: OTHER_SESSION }, { hook_event_name: 'Stop' }, { hook_event_name: 'PostToolUse' },
  ]
  for (const extra of others) assert.equal(reviewReceipt(reviewerStop(dir, transcript, extra), { env: NO_ENV, now: NOW }), null, JSON.stringify(extra))
  assert.deepEqual([readKit(dir, 'reviews.jsonl'), readKit(dir, 'gaps.jsonl')], [[], []])
}))

// wrong implementation: a receipt taken from PostToolUse on Agent, whose -p tool_response is only the async launch
test("an async Agent tool_response writes nothing: no receipt and no gate record", () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  const { built } = review(dir, { extra: { session_id: OTHER_SESSION } })
  const launched = {
    session_id: SESSION, transcript_path: join(root, 'main.jsonl'), cwd: dir, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1',
    tool_input: { subagent_type: KIT_REVIEWER, description: 'grade', prompt: askFor(`Packet: ${built.dir} ${built.packet}`) },
    tool_response: { isAsync: true, status: 'async_launched', agentId: 'a1', description: 'grade', resolvedModel: 'opus', prompt: 'grade', outputFile: join(root, 'out.txt'), canReadOutputFile: true, canContinueAgent: true },
  }
  assert.equal(reviewReceipt(launched, { env: NO_ENV, now: NOW }), null)
  assert.deepEqual(stopGate(launched, { env: NO_ENV, now: NOW }), { output: null, record: null })
  assert.deepEqual([readKit(dir, 'reviews.jsonl'), readKit(dir, 'gates.jsonl'), readKit(dir, 'gaps.jsonl')], [[], [], []])
}))

const RECEIPT_HOOK = join(KIT, 'hooks', 'review-receipt.mjs')
const PLUGIN_STOP = join(KIT, '..', 'hooks', 'subagent-stop.mjs') // section-team's own SubagentStop hook, which empties the packet too
// Runs a SubagentStop hook on this event as Claude Code does: a process of its own, with home as the user's folder and no project folder named.
function runStop(script, event, home) {
  const { CLAUDE_PROJECT_DIR, ...rest } = process.env
  const env = { ...rest, HOME: home, USERPROFILE: home }
  const run = spawnSync(process.execPath, [script], { input: JSON.stringify(event), encoding: 'utf8', env, timeout: MINUTE_MS })
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, '', ''], script)
}
// A packet of the checkout, not graded yet, with the stop of the reviewer that cites it.
function readyToStop(dir, { slice = 'S1', ...extra } = {}) {
  const built = buildPacket(dir, { job: JOB, slice })
  const transcript = reviewerTranscript(dir, askFor(`Packet: ${built.dir} ${built.packet}`), gradeText(9))
  return { built, event: reviewerStop(dir, transcript, extra) }
}
const filesIn = built => [readdirSync(built.dir).length, existsSync(join(dirname(built.dir), 'cleared'))]

// wrong implementation: the manifest or build.json removed with the files, or a packet with no files left refused by the receipt's own citation check, so
// the hook that runs second writes a receipt that covers nothing
test("a head's reviewer stops: the kit's hook and section-team's empty its packet, and the receipt passes in either order", () => withTemp(root => {
  for (const [name, hooks] of Object.entries({ kitFirst: [RECEIPT_HOOK, PLUGIN_STOP], kitLast: [PLUGIN_STOP, RECEIPT_HOOK] })) {
    const { dir } = newRepo(root, name)
    start(dir)
    write(dir, 'src/a.mjs', 'export const a = 3\n')
    const { built, event } = readyToStop(dir, { agent_type: 'section-team:reviewer' })
    for (const hook of hooks) {
      runStop(hook, event, root)
      assert.deepEqual(filesIn(built), [0, true], `${name}: ${hook}`)
    }
    const receipts = readKit(dir, 'reviews.jsonl')
    assert.deepEqual(receipts.map(r => [r.pass, r.packet, r.manifest]), [[true, built.manifest.tree, built.id]], name)
    assert.deepEqual([readKit(dir, 'gaps.jsonl'), gate(dir).record.verdict], [[], 'covered'], name)
  }
}))

// wrong implementation: the emptying tied to the receipt, so with no run in the checkout, a run of another session or a receipt that cannot be written the
// copy stays; or every agent's stop and every Packet line taken
test("the kit's hook empties the packet its reviewer cites with a run or with none, and nothing for a wrong citation or another agent", () => withTemp(root => {
  const { dir } = newRepo(root)
  const none = readyToStop(dir, { slice: 'S1' })
  runStop(RECEIPT_HOOK, none.event, root)
  assert.deepEqual([filesIn(none.built), existsSync(join(dir, '.kit'))], [[0, true], false], 'no run')
  start(dir)
  const other = readyToStop(dir, { slice: 'S2', session_id: OTHER_SESSION })
  runStop(RECEIPT_HOOK, other.event, root)
  assert.deepEqual([filesIn(other.built), readKit(dir, 'reviews.jsonl')], [[0, true], []], "another session's run")
  const { built, event } = readyToStop(dir, { slice: 'S3' })
  const wrong = reviewerTranscript(dir, askFor(`Packet: ${built.dir} ${built.manifest.tree} ${otherDigest(built.id)}`), gradeText(9))
  runStop(RECEIPT_HOOK, { ...event, agent_transcript_path: wrong }, root)
  runStop(RECEIPT_HOOK, { ...event, agent_type: 'section-team:coder' }, root)
  assert.deepEqual(filesIn(built), [2, false])
}))
