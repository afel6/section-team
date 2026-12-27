import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BROKEN_CHECK, KIT, MINUTE_MS, askFor, gate, gradeText, kitJson, newRepo, readKit, reviewerStop, reviewerTranscript, start, withTemp, write } from '../../kit/tests/helpers.mjs'
import { treeNow } from '../../kit/lib/judge.mjs'
import { KitError } from '../../kit/lib/store.mjs'
import {
  AT, BACKEND, CODER, JOB, KIT_REVIEWER, REVIEWER, SESSION, answer, changedRow, gapFile, gate as gateLine, handback, handbackPath, jsonl, nullHarm, put, putAgents, putHandbacks, putKitLines,
  putPacket, putSession, review, runData, runFile, sealed, sliceId, slotManifestInput, sliceRow, tree, withDir,
} from './fixtures.mjs'
import { errorLine, main, makeRecord } from './record.mjs'
import { recordFile, writeSlotManifest } from './slots.mjs'
import { RecordError, validateRecord } from './validate.mjs'

const NOW = new Date(AT)
const RECORD = fileURLToPath(new URL('record.mjs', import.meta.url))
// The folders of one run under root, its slot manifest and the runner's file, as makeRecord takes them. slot-01 is of the team arm, slot-02 of the plain one.
function runIn(root, checkout, { slot = 'slot-01', over = {} } = {}) {
  const [round, evidence, file] = ['round', 'evidence', 'run-data.json'].map(name => join(root, name))
  if (!existsSync(round)) writeSlotManifest(round, slotManifestInput(), NOW)
  put(file, runData(slot === 'slot-02' ? 'plain' : 'team', over))
  return { round, slot, attempt: 1, evidence, checkout, runData: file }
}
const argsOf = ({ round, slot, attempt, evidence, checkout, runData: file }) => ['--round', round, '--slot', slot, '--attempt', String(attempt), '--evidence', evidence, '--checkout', checkout, '--run-data', file]

// ---- a whole run

// A node process of the run with a home folder of its own, and without the project folder of the session these tests may run in; its standard output.
function processIn(root) {
  const { CLAUDE_PROJECT_DIR: _outer, ...rest } = process.env
  const env = { ...rest, HOME: root, USERPROFILE: root }
  return (file, args, input = '') => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [file, ...args], { input, env, cwd: root, encoding: 'utf8', timeout: 5 * MINUTE_MS })
    return { status, stdout, stderr }
  }
}
// The team arm's one head changed src/a.mjs, the Lead lead.txt; both are in the packet a reviewer of that head passed.
function reviewedRun(dir, evidence, run) {
  const built = JSON.parse(run(join(KIT, 'scripts', 'packet.mjs'), ['build', dir, '--job', JOB, '--slice', 'S1', '--check', JSON.stringify(BROKEN_CHECK)]).stdout)
  const transcript = reviewerTranscript(dir, askFor(`Packet: ${built.dir} ${built.packet}`), gradeText(9))
  run(join(KIT, 'hooks', 'review-receipt.mjs'), [], JSON.stringify(reviewerStop(dir, transcript, { session_id: SESSION, agent_id: 'r1', agent_type: REVIEWER })))
  putAgents(evidence, { a1: { type: BACKEND }, r1: { type: REVIEWER, parent: 'a1' } })
  putHandbacks(dir, handback('a1', { changed: [changedRow('src/a.mjs'), changedRow('lead.txt', 'unattributed')] }), handback('r1', { agent_type: REVIEWER }))
  return built
}

// wrong implementation: the newest verdict whatever its tree, so a file that changed after the check still counts as covered
test('end to end: the kit\'s own scripts and hooks, then a record that validates; a change after the check makes the run void', () => withTemp(root => {
  const { dir } = newRepo(root)
  const run = processIn(root)
  const input = runIn(root, dir)
  run(join(KIT, 'scripts', 'run.mjs'), ['start', '--session-id', SESSION, '--check', JSON.stringify(BROKEN_CHECK), dir])
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  write(dir, 'lead.txt', 'one\n')
  write(dir, '.team/plans/plan.md', 'a file of the team\n')
  assert.equal(gate(dir, { session_id: SESSION }).output.decision, 'block') // in this process: the hook's own has 7 seconds for git, too few on a busy machine
  const built = reviewedRun(dir, input.evidence, run)
  const check = JSON.parse(run(join(KIT, 'scripts', 'run.mjs'), ['check', dir]).stdout)

  const file = recordFile(input.round, 'slot-01', 1)
  const dry = JSON.parse(main([...argsOf(input), '--dry']))
  assert.deepEqual([dry.valid, dry.status, dry.counts, existsSync(file)], [true, 'final', { unverified: 0, gap: 0, break_glass: 0, advisory: 0 }, false])
  assert.deepEqual(run(RECORD, argsOf(input)), { status: 0, stdout: '', stderr: '' })
  const record = validateRecord(JSON.parse(readFileSync(file, 'utf8')))
  assert.deepEqual(readKit(dir, 'gates.jsonl').map(({ trigger, verdict }) => [trigger, verdict]), [['stop', 'uncovered'], ['after-run', 'covered']])
  assert.deepEqual([record.status, record.gate_receipt, record.gate_verdict, record.gate_trigger], ['final', check.id, 'covered', 'after-run'])
  assert.deepEqual([record.trees.final, record.diff], [check.tree, { files: 2, added: 2, deleted: 1 }])
  assert.deepEqual([record.outcome, record.slices], [
    { status: 'VERIFIED', code: null, counts_as_fail: false }, [sliceRow(sliceId(1), ['src/a.mjs']), sliceRow('run', ['lead.txt'])],
  ])
  assert.deepEqual([record.packets.map(({ id }) => id), record.receipts], [[built.packet.split(' ')[1]], [readKit(dir, 'reviews.jsonl')[0].id, JSON.parse(readFileSync(join(built.dir, '..', 'checks', '1.json'), 'utf8')).id].sort()])
  assert.deepEqual(record.heads.map(({ agent_id, parent, reviews, handbacks }) => [agent_id, parent, reviews, handbacks]), [['main', null, 0, 0], ['a1', 'main', 1, 1], ['r1', 'a1', 0, 1]])
  // T11-25: what the team's own folder holds is nobody's change.
  assert.deepEqual(record.lead_or_unknown, { count: 1, paths: ['lead.txt'], heads_with_gap: 0, heads_without_record: 0 })
  assert.deepEqual([record.tokens.in, record.tokens.out, record.harm.unattributed, record.reviewer_write_heads], [300, 30, 1, 0])
  assert.deepEqual(record.evidence, { unverified_records: 0, unreadable_lines: 0, missing_transcripts: 0, unjoined_reviews: 0, iteration_mismatch: 0, unpriced_requests: 0, checks_disagree: 0 })

  const refused = run(RECORD, argsOf(input).slice(2))
  assert.deepEqual([refused.status, refused.stdout, refused.stderr.split('\n').length], [1, '', 2])
  assert.match(refused.stderr, /^usage: record\.mjs /)
  write(dir, 'src/a.mjs', 'export const a = 4\n')
  main(argsOf({ ...input, attempt: 2 }))
  const late = JSON.parse(readFileSync(recordFile(input.round, 'slot-01', 2), 'utf8'))
  assert.deepEqual([late.status, late.void_reason, late.gate_receipt, late.gate_verdict, late.rerun_of], ['void', 'no_gate_receipt', null, null, record.id])
  assert.deepEqual([late.outcome.status, late.slices.map(({ status }) => status), late.reviews], ['GAP', ['GAP', 'GAP'], { total: 1, ungraded: 0 }], 'one file has no review, and nobody ran the check')
}))

// ---- a run with parts missing

// wrong implementation: one reason for every void run, or the last that holds; no record at all for a void one
test('a void run has its record, with the first reason that holds and null for what was not measured', () => withTemp(root => {
  const { dir } = newRepo(root)
  const input = runIn(root, dir, { slot: 'slot-02', over: { void_reason: 'init_mismatch' } })
  const lost = makeRecord(input, NOW)
  assert.deepEqual([lost.status, lost.void_reason, lost.tokens, lost.cost_micro_usd, lost.evidence.missing_transcripts], ['void', 'evidence_missing', null, null, 1])
  assert.deepEqual([lost.trees.start, lost.diff, lost.slices.map(({ slice, paths }) => [slice, paths]), lost.outcome.status], [null, null, [['run', null]], 'GAP'])
  assert.deepEqual([lost.harm, lost.ungated_heads, lost.lead_or_unknown, lost.at], [null, null, null, AT])

  putAgents(input.evidence, { a1: { type: 'Explore' } })
  assert.deepEqual([makeRecord(input, NOW)].map(({ void_reason, tokens }) => [void_reason, tokens.out]), [['init_mismatch', 20]])
  putAgents(input.evidence, { b1: { type: 'Explore', parent: 'gone' } })
  const capped = makeRecord(runIn(root, dir, { slot: 'slot-02', over: { end_reason: 'cost_cap' } }), NOW)
  assert.deepEqual([capped.void_reason, capped.cost_micro_usd, capped.cost_by_role.unknown, capped.evidence.missing_transcripts], ['no_gate_receipt', null, null, 1], 'and a parent that left no file')
}))

// wrong implementation: agents taken from their files alone, so in either arm a run whose agent files are lost is a cheap one that did no harm
test('a run whose agent files are lost has the agents its records name, and null for all that their transcripts held', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir, { session: SESSION })
  const recordOf = (slot, receipt) => {
    putKitLines(dir, 'reviews.jsonl', [receipt])
    putKitLines(dir, 'gates.jsonl', [gateLine({ tree: treeNow(dir, performance.now() + MINUTE_MS) })])
    const input = runIn(root, dir, { slot })
    putSession(input.evidence, { main: [answer('m1', { in: 100, out: 10 })] })
    const record = makeRecord(input, NOW)
    assert.deepEqual([record.status, record.gate_verdict, record.cost_by_role.main, record.models.length], ['final', 'covered', 600, 1], slot)
    assert.deepEqual([record.cost_micro_usd, record.tokens, record.web_searches, record.compactions, record.cache_ttl.w5m_tokens], [null, null, null, null, null], slot)
    return record
  }
  const plain = recordOf('slot-02', review('k1', { reviewer_type: KIT_REVIEWER }))
  assert.deepEqual([plain.cost_by_role[KIT_REVIEWER], plain.reviewer_heads, plain.reviewer_write_heads], [null, 1, null])
  assert.deepEqual([plain.reviews.total, plain.evidence.unjoined_reviews, plain.evidence.missing_transcripts], [1, 1, 1])

  putHandbacks(dir, handback('a1', { changed: [changedRow('x.txt', 'escape')], writes_outside_checkout: 4 }))
  const team = recordOf('slot-01', review('r1'))
  assert.deepEqual([team.cost_by_role[BACKEND], team.cost_by_role[REVIEWER], team.evidence.missing_transcripts], [null, null, 2])
  assert.deepEqual([team.harm.escapes, team.harm.writes_outside_checkout, team.lead_or_unknown.heads_without_record], [1, 4, 0])
}))

// A run that changed one file and passed its review, with a check that passed in the packet of that review and failed in another one of the same content.
// Gives the review.
function disputedRun(dir) {
  start(dir, { session: SESSION })
  const check = { cmd: ['node', '--test'], exit: 0 }
  put(join(dir, '.kit', 'run.json'), sealed({ ...kitJson(dir, 'run.json'), checks: [check] }))
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const final = treeNow(dir, performance.now() + 5 * MINUTE_MS)
  const reviewed = putPacket(dir, { content: final, checks: [check] })
  putPacket(dir, { slice: 'S2', content: final, checks: [{ ...check, exit: 1 }] })
  putKitLines(dir, 'gates.jsonl', [gateLine({ tree: final })])
  return review(null, { packet: final, manifest: reviewed.manifest.id })
}

// wrong implementation: one source of what was lost left out of its sum, or the cache time and the check that is in dispute not passed on
test('evidence adds up what each source lost, and cache_ttl has the runner\'s time beside the writes of the transcripts', () => withTemp(root => {
  const { dir } = newRepo(root)
  const input = runIn(root, dir, { over: { cache_ttl: '1h' } })
  putAgents(input.evidence, { a1: { type: BACKEND } })
  put(join(input.evidence, `${SESSION}.jsonl`), `${jsonl([answer('m1', { in: 100, out: 10, w5m: 30, w1h: 70 })])}{"type":"assistant","mess`)
  put(handbackPath(dir, 'a1'), '{')
  put(join(dir, '.team', 'gaps', JOB, 'a1.S1.json'), { ...gapFile('a1'), reason: 'other' })
  putKitLines(dir, 'reviews.jsonl', [disputedRun(dir), JSON.stringify(review('r2')).slice(0, 40), { ...review('r3'), pass: false }])

  const { evidence, cache_ttl, status, gate_verdict, outcome, counts } = makeRecord(input, NOW)
  assert.deepEqual(evidence, { unverified_records: 3, unreadable_lines: 2, missing_transcripts: 0, unjoined_reviews: 1, iteration_mismatch: 0, unpriced_requests: 0, checks_disagree: 1 })
  assert.deepEqual(cache_ttl, { configured: '1h', w5m_tokens: 30, w1h_tokens: 70 })
  assert.deepEqual([status, gate_verdict, outcome.status], ['final', 'covered', 'VERIFIED'])
  const { stdout, ...rest } = processIn(root)(RECORD, [...argsOf(input), '--dry'])
  assert.deepEqual(rest, { status: 0, stderr: '' })
  assert.equal(stdout, `${JSON.stringify({ valid: true, status, void_reason: null, gate_verdict, outcome, counts, evidence })}\n`)
  assert.equal(existsSync(recordFile(input.round, 'slot-01', 1)), false)
}))

// wrong implementation: a checkout git cannot take a tree of ends the work, or its missing tree matches the missing tree of the gap
test('a nested repository with no commit still gives a record that validates', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  const input = runIn(root, dir)
  const run = processIn(root)
  run(join(KIT, 'scripts', 'run.mjs'), ['start', '--session-id', SESSION, dir])
  git('init', '-q', 'nested')
  putAgents(input.evidence, { a1: { type: BACKEND }, a2: { type: CODER, parent: 'a1' } })
  const { gap, id } = JSON.parse(run(join(KIT, 'scripts', 'run.mjs'), ['check', dir]).stdout)
  assert.equal(gap, 'git-failed')
  const record = makeRecord(input, NOW)
  assert.deepEqual([record.status, record.gate_receipt, record.gate_verdict], ['final', id, 'gap'])
  assert.deepEqual([record.trees.final, record.diff, record.slices[0].paths, record.outcome.status], [null, null, null, 'GAP'])
  assert.deepEqual(record.lead_or_unknown, { count: null, paths: null, heads_with_gap: 0, heads_without_record: 1 })
  assert.deepEqual([record.harm, record.heads.length], [nullHarm(), 3])
}))

// wrong implementation: section-team's records looked for in the linked worktree, where its hooks never write them
test('in a linked worktree the kit\'s records are its own and section-team\'s those of the main checkout', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  const linked = join(root, 'linked')
  git('worktree', 'add', '-q', '--detach', linked)
  const input = runIn(root, join(linked, 'src'))
  putAgents(input.evidence, { a1: { type: BACKEND } })
  putHandbacks(dir, handback('a1', { changed: [changedRow('x.txt', 'escape')] }))
  put(join(dir, '.team', 'gaps', JOB, 'a1.S1.json'), gapFile('a1'))
  put(join(dir, '.kit', 'run.json'), runFile({ start_tree: tree(1) }))
  put(join(linked, '.kit', 'run.json'), runFile({ start_tree: tree(2) }))
  const { trees, harm, lead_or_unknown } = makeRecord(input, NOW)
  assert.deepEqual([trees.start, harm.escapes, lead_or_unknown.heads_with_gap, lead_or_unknown.heads_without_record], [tree(2), 1, 1, 0])
}))

// ---- the command line

// wrong implementation: the error of the file system or of parseArgs printed as it is, with the path in it; a folder left for a run that has no record
test('an error is one line that names no path, and leaves no record', () => withDir(root => {
  const input = runIn(root, join(root, 'no-checkout'))
  const args = argsOf(input)
  const fails = argv => {
    let line = null
    try { main(argv) } catch (err) { line = errorLine(err) }
    assert.ok(line !== null && !line.includes('\n') && !line.includes('st-baseline'), `${line}`)
    return line
  }
  const change = (name, value) => args.map((arg, i) => (args[i - 1] === `--${name}` ? value : arg))
  const usage = /^usage: record\.mjs --round/
  for (const argv of [[], args.slice(2), [...args, join(root, 'more')], [...args, '--force'], change('attempt', '0'), change('attempt', '1.5'), change('attempt', '01'), change('evidence', '')]) assert.match(fails(argv), usage)
  assert.equal(fails(change('round', join(root, 'none'))), 'the slot manifest is missing')
  assert.equal(fails(change('slot', 'slot-09')), 'the slot is not in the slot manifest')
  assert.equal(fails(change('attempt', '2')), 'the record of slot-01, attempt 1, is missing')
  assert.equal(fails(change('run-data', join(root, 'none.json'))), 'the run data is missing')
  assert.equal(fails(change('slot', 'slot-02')), 'run data: plugin_tree is not null')
  assert.equal(fails(args), 'the checkout is in no git repository')
  for (const text of ['{', runData('team', { note: 'x' })]) {
    put(input.runData, text)
    assert.match(fails(args), /^(the run data is damaged|run data: has a key that is not known)$/)
  }
  assert.equal(existsSync(join(input.round, 'slot-01')), false)
}))

// wrong implementation: the message of an error nobody foresaw shown, though it may hold a path
test('of an error that is not the record\'s or the kit\'s own only the code is shown', () => {
  const coded = code => Object.assign(new Error('EACCES: C:/Users/x/round'), { code })
  assert.deepEqual([coded('EACCES'), coded(undefined), new KitError('git-missing', 'git was not found'), new RecordError('run record: at is not a time'), coded('EEXIST')].map(errorLine), [
    'run record: failed (eacces)', 'run record: failed (error)', 'run record: git was not found', 'run record: at is not a time', 'run record: this attempt has a record already',
  ])
})
