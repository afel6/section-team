import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { verifyRecord } from '../../hooks/lib/digest.mjs'
import { writeGap } from '../../hooks/lib/gaps.mjs'
import { recordHandback } from '../../hooks/lib/handback-diff.mjs'
import { check } from '../../hooks/pre-tool-use.mjs'
import { buildPacket } from '../../kit/hooks/lib/packet.mjs'
import { gate as kitGate, kitJson, newRepo, readKit, review as kitReview, start, withTemp, write } from '../../kit/tests/helpers.mjs'
import { BACKEND, JOB, SESSION, gapFile, gate, handback, putPacket, review, runFile, runRecord, withDir } from './fixtures.mjs'
import { validateRecord } from './validate.mjs'

const keysOf = value => Object.keys(value).sort()

// wrong implementation: builders written from memory, so every other test runs on records no writer makes
test('the kit writes the keys the builders have: run, review receipt and gate record', () => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir, { session: SESSION })
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  kitReview(dir, { extra: { session_id: SESSION, agent_id: 'a3' } })
  kitGate(dir, { session_id: SESSION })
  const [receipt] = readKit(dir, 'reviews.jsonl')
  const [verdict] = readKit(dir, 'gates.jsonl')
  assert.deepEqual(keysOf(runFile()), keysOf(kitJson(dir, 'run.json')))
  assert.deepEqual([keysOf(review('a3')), keysOf(review('a3').grade)], [keysOf(receipt), keysOf(receipt.grade)])
  assert.deepEqual(keysOf(gate()), keysOf(verdict))
  assert.deepEqual([receipt.agent_id, receipt.session_id, receipt.pass, verdict.verdict, verdict.trigger], ['a3', SESSION, true, 'covered', 'stop'])
}))

// wrong implementation: the build's time inside the manifest, so one content built twice has two ids
test('T11-28 a packet built twice keeps its id, and only build_ms differs, a whole number both times', () => withTemp(root => {
  const { dir } = newRepo(root)
  const built = step => {
    let now = 0
    const { id } = buildPacket(dir, { job: JOB, clock: () => (now += step) })
    const build = JSON.parse(readFileSync(join(dir, '.team', 'tmp', JOB, 'S1', 'build.json'), 'utf8'))
    assert.deepEqual([build.packet, Number.isInteger(build.build_ms)], [id, true])
    return { id, ms: build.build_ms }
  }
  const [slow, fast] = [built(420.7), built(3.2)]
  assert.equal(slow.id, fast.id)
  assert.notEqual(slow.ms, fast.ms)
}))

// wrong implementation: a packet folder written from memory, so the reader of packets is tested on files no packet script leaves
test('the packet script writes the files and keys the builder has', () => withTemp(root => {
  const { dir } = newRepo(root)
  const cmd = [process.execPath, '-e', '0']
  buildPacket(dir, { job: JOB, checks: [{ cmd: cmd[0], args: cmd.slice(1) }] })
  const made = putPacket(root, { checks: [{ cmd, exit: 0 }] })
  for (const [name, record] of [['manifest.json', made.manifest], ['build.json', made.build], ['checks/1.json', made.receipts[0]]]) {
    const real = JSON.parse(readFileSync(join(dir, '.team', 'tmp', JOB, 'S1', name), 'utf8'))
    assert.deepEqual([keysOf(record), record.kind], [keysOf(real), real.kind], name)
    assert.deepEqual(JSON.parse(readFileSync(join(made.dir, name), 'utf8')), record)
  }
  assert.deepEqual(keysOf(made.manifest.size), keysOf(JSON.parse(readFileSync(join(dir, '.team', 'tmp', JOB, 'S1', 'manifest.json'), 'utf8')).size))
}))

// wrong implementation: a hand-back record or a GAP file with a key the hooks do not write, or without one they do
test('the hooks write the keys the builders have: hand-back record and GAP file', () => withTemp(root => {
  const { dir } = newRepo(root)
  const home = join(root, 'home')
  const event = {
    session_id: SESSION, transcript_path: join(home, `${SESSION}.jsonl`), agent_id: 'a1', agent_type: BACKEND, cwd: dir, permission_mode: 'default',
    hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', tool_input: { message: '## REPORT\nStatus: done\n' }, tool_use_id: 'toolu_1',
  }
  const { record, file } = recordHandback(event, { trigger: 'handback', report: event.tool_input.message, env: {}, home })
  assert.equal(file, join(dir, '.team', 'records', SESSION, 'handback-a1.json'))
  assert.deepEqual(keysOf(handback('a1')), keysOf(record))
  for (const part of ['slice', 'plan', 'trees']) assert.deepEqual(keysOf(handback('a1')[part]), keysOf(record[part]), part)
  check(event, {}, home)
  const [name] = readdirSync(join(dir, '.team', 'gaps', 'no-job'))
  assert.equal(name, 'a1.json')
  assert.deepEqual(keysOf(gapFile('a1')), keysOf(JSON.parse(readFileSync(join(dir, '.team', 'gaps', 'no-job', name), 'utf8'))))
}))

// wrong implementation: a file name or an id of its own, which the reader of GAP files would then miss or drop
test('a GAP file is stored where and as the hand-back check stores it', () => withDir(dir => {
  for (const [record, name] of [[gapFile('a1'), `${JOB}/a1.S1.json`], [gapFile('a2', { slice: null, job: null }), 'no-job/a2.json']]) {
    const { id, ...fields } = record
    assert.equal(writeGap(dir, fields), join(dir, '.team', 'gaps', ...name.split('/')))
    assert.equal(JSON.parse(readFileSync(join(dir, '.team', 'gaps', name), 'utf8')).id, id)
  }
}))

// wrong implementation: a change made after the seal, or one builder's record shared by the next
test('every builder seals what it gives, with its changes in, and shares nothing', () => {
  for (const record of [handback('a1'), handback('a1', { gaps: ['no-card'] }), gapFile('a1'), runFile(), gate(), review('a1'), runRecord('team'), runRecord('plain', r => { r.attempt = 2 })]) assert.ok(verifyRecord(record), record.kind)
  runRecord('team', r => { r.heads[1].harm.escapes = 9; r.slices[0].paths.push('x'); r.cli.version = '0.0.1' })
  validateRecord(runRecord('team'))
})

// wrong implementation: a test helper that ships beside the harness as if a run needed it
test('no module of the harness imports the fixtures', () => {
  const folder = import.meta.dirname
  const modules = readdirSync(folder).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs') && name !== 'fixtures.mjs')
  assert.ok(existsSync(join(folder, 'fixtures.mjs')) && modules.length > 0)
  for (const name of modules) assert.doesNotMatch(readFileSync(join(folder, name), 'utf8'), /fixtures|\bbench\//, name)
})
