import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recordHandback } from '../hooks/lib/handback-diff.mjs'
import { isLive } from '../hooks/lib/heads.mjs'
import { check } from '../hooks/pre-tool-use.mjs'
import { startContext } from '../hooks/session-start.mjs'
import { releaseHead } from '../hooks/subagent-stop.mjs'
import { decisionOf } from './decision.mjs'
import { WORKING, writeSession } from './session-layout.mjs'

// When a builder head is over: it finished, the user interrupted it, SubagentStop saw it stop, or nothing it started has written for an hour.
// A head that is over no longer blocks a new one of its type (the Agent entry) and is no overlap of one that started after it.

delete process.env.CLAUDE_PROJECT_DIR

const STOP_SCRIPT = fileURLToPath(new URL('../hooks/subagent-stop.mjs', import.meta.url))
const SESSION = 'sid-dead'
const DOCS = 'section-team:docs'
const BACKEND = 'section-team:backend'
const HEAD = 'a7f3c9e1'
const HELPER = 'b2c4d6e8'
const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const TAIL_BYTES = 256 * 1024 // how much of a transcript's end is read

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-dead-')))
  made.push(dir)
  return dir
}

const stamp = ms => new Date(ms).toISOString()
const dated = (rows, ms) => rows.map(row => ({ ...row, timestamp: stamp(ms) }))
const said = text => ({ type: 'user', message: { role: 'user', content: text } })
const toolCall = (name, id = 'toolu_c') => ({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input: {} }] } })
const result = (id, is_error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'text', is_error }] } })
const IN_A_CALL = [said('the job'), toolCall('Bash')]

// The event fields of a session laid out in a new temp folder.
function sessionWith(heads) {
  const dir = writeSession(tempDir(), SESSION, heads)
  return { session_id: SESSION, transcript_path: join(dir, `${SESSION}.jsonl`), cwd: dir }
}
const transcriptOf = (where, id = HEAD) => join(where.cwd, SESSION, 'subagents', `agent-${id}.jsonl`)
const metaFileOf = (where, id = HEAD) => join(where.cwd, SESSION, 'subagents', `agent-${id}.meta.json`)
// Sets a file's time this far back from now. A case within a second or so of a limit passes its own now, and asks about that same moment.
const age = (file, ms, now = Date.now()) => {
  const then = (now - ms) / 1000
  utimesSync(file, then, then)
}
const spawnIn = (where, type = DOCS, id = 'toolu_new') => ({ ...where, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'a job', prompt: 'Do the job.', subagent_type: type }, tool_use_id: id })
const verdict = (where, home = tempDir(), type = DOCS) => check(spawnIn(where, type), {}, home)
const decided = (...args) => decisionOf(verdict(...args))
const stopOf = (where, id = HEAD, type = DOCS) => ({ ...where, hook_event_name: 'SubagentStop', agent_id: id, agent_type: type, stop_hook_active: false })
const modesDir = home => join(home, '.claude', 'section-team', 'modes')
const markFile = (home, id = HEAD) => join(modesDir(home), `${SESSION}.${id}.stopped.json`)
function mark(home, text, id = HEAD) {
  mkdirSync(modesDir(home), { recursive: true })
  writeFileSync(markFile(home, id), typeof text === 'number' ? JSON.stringify({ at: text }) : text)
}

// wrong implementation: silence alone (rule 4 without rule 2), so an interrupted head blocks its type for an hour; or the phrase found anywhere in the text
test('a head the user interrupted is over at once, with both texts Claude Code writes, until a newer row shows it works again', () => {
  const [plain, inTool] = ['[Request interrupted by user]', '[Request interrupted by user for tool use]']
  const attachment = { type: 'attachment', attachment: { type: 'hook_additional_context', content: 'context' } }
  const over = {
    'text part': [...IN_A_CALL, said([{ type: 'text', text: inTool }])],
    'text part, no tool': [said('the job'), said([{ type: 'text', text: plain }])],
    'plain string': [...IN_A_CALL, said(plain)],
    'a later row of another type': [...IN_A_CALL, said([{ type: 'text', text: inTool }]), attachment],
  }
  for (const [what, rows] of Object.entries(over)) assert.equal(decided(sessionWith({ [HEAD]: { type: DOCS, rows } })), 'allow', what)
  const working = {
    'a message after it': [...IN_A_CALL, said([{ type: 'text', text: inTool }]), said('go on with the job')],
    'the phrase inside a job': [said(`the log says ${inTool}`)],
    'the phrase in a tool result': [...IN_A_CALL, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_c', content: inTool }] } }],
  }
  for (const [what, rows] of Object.entries(working)) assert.equal(decided(sessionWith({ [HEAD]: { type: DOCS, rows } })), 'deny', what)
})

// wrong implementation: no limit on silence, so a killed head blocks its type for the rest of the session; or a limit under an hour, which ends a head in a long call
test('a head killed in a tool call blocks its type for an hour of silence and no longer', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL } })
  age(transcriptOf(where), 59 * MINUTE_MS)
  assert.equal(decided(where), 'deny')
  age(transcriptOf(where), 61 * MINUTE_MS)
  assert.equal(decided(where), 'allow')
})

// wrong implementation: the head's own transcript alone, so a head that waits on a long helper is taken as killed while the helper writes
test('a silent head still works while an agent it started writes, and is over an hour after the last of them did', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL }, [HELPER]: { type: 'section-team:coder', rows: WORKING, parentAgentId: HEAD }, other: { type: 'section-team:coder', rows: WORKING, parentAgentId: 'another-head' } })
  age(transcriptOf(where), 61 * MINUTE_MS)
  age(transcriptOf(where, HELPER), MINUTE_MS)
  assert.equal(decided(where), 'deny')
  age(transcriptOf(where, HELPER), 30 * MINUTE_MS + SECOND_MS)
  assert.match(verdict(where).reason, / in 30 minutes\.$/, 'counted from the newest of their times')
  age(transcriptOf(where, HELPER), 61 * MINUTE_MS)
  assert.equal(decided(where), 'allow', "another head's helper says nothing about this one")
})

// The ends that no last row shows: a hand-back refused three times, and a last text whose stop_reason is null.
const refusedHandback = n => [toolCall('SubagentHandback', `toolu_h${n}`), result(`toolu_h${n}`, true)]
const UNSHOWN_ENDS = {
  'three refused hand-backs': [said('the job'), ...[1, 2, 3].flatMap(refusedHandback)],
  'a null stop_reason': [said('the job'), { type: 'assistant', message: { stop_reason: null, content: [{ type: 'text', text: 'All done.' }] } }],
}

// wrong implementation: the rows alone asked, so a head that stopped without a clean last row blocks its type; or a stop that writes no mark
test('a head SubagentStop saw stop is over, whatever its last row says', () => {
  for (const [what, rows] of Object.entries(UNSHOWN_ENDS)) {
    const home = tempDir()
    const where = sessionWith({ [HEAD]: { type: DOCS, rows: dated(rows, Date.now() - MINUTE_MS) } })
    assert.equal(decided(where, home), 'deny', `${what}, before the stop`)
    const before = Date.now()
    assert.equal(releaseHead(stopOf(where), home), null, what)
    const { at, ...rest } = JSON.parse(readFileSync(markFile(home), 'utf8'))
    assert.ok(at >= before && at <= Date.now(), String(at))
    assert.deepEqual(rest, {})
    assert.equal(decided(where, home), 'allow', `${what}, after it`)
  }
})

// wrong implementation: the mark believed for ever, so a resumed head and a second one of its type work side by side; the file's size or time compared
// with the stop, so a row that says nothing about the head brings it back; or the first stop's time kept, so the second stop is not seen
test('a stopped head works again once a newer user or assistant row is there, not for a row of another type, and is over at its next stop', () => {
  const home = tempDir()
  const [start, stop] = [Date.now() - 10 * MINUTE_MS, Date.now() - 5 * MINUTE_MS]
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: dated(IN_A_CALL, start) } })
  const add = (row, ms) => appendFileSync(transcriptOf(where), `${JSON.stringify({ ...row, timestamp: stamp(ms) })}\n`)
  mark(home, stop)
  assert.equal(isLive(where, 'docs', home, Date.now()), null)
  add({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'x'.repeat(4096) } }, stop + MINUTE_MS)
  assert.equal(isLive(where, 'docs', home, Date.now()), null, 'an attachment after the stop')
  add(result('toolu_c'), stop + 2 * MINUTE_MS)
  assert.equal(isLive(where, 'docs', home, Date.now()), HEAD, 'a row newer than the stop')
  assert.equal(releaseHead(stopOf(where), home), null)
  assert.equal(isLive(where, 'docs', home, Date.now()), null, 'the second stop')
})

// wrong implementation: a stop mark believed when no row says whether the head worked on (no row is newer than the stop when there is none to read),
// so a resumed head in a long write is taken as over
test('a stop decides nothing while the last row cannot be read or dated: the head works until an hour of silence', () => {
  const stopped = Date.now() - 5 * MINUTE_MS
  const old = dated(IN_A_CALL, stopped - MINUTE_MS)
  const cases = {
    'a last row written half': where => appendFileSync(transcriptOf(where), '{"type":"assistant","message":{"con'),
    'a last row longer than the part that is read': where => appendFileSync(transcriptOf(where), `${JSON.stringify({ ...said('x'.repeat(TAIL_BYTES)), timestamp: stamp(Date.now()) })}\n`),
    'a last row with no time': where => appendFileSync(transcriptOf(where), `${JSON.stringify(said('go on'))}\n`),
    'a last row whose time is no date': where => appendFileSync(transcriptOf(where), `${JSON.stringify({ ...said('go on'), timestamp: 'soon' })}\n`),
  }
  for (const [what, change] of Object.entries(cases)) {
    const home = tempDir()
    const where = sessionWith({ [HEAD]: { type: DOCS, rows: old } })
    mark(home, stopped)
    assert.equal(decided(where, home), 'allow', `${what}: over before it`)
    rmSync(join(home, '.claude', 'section-team', 'heads'), { recursive: true, force: true }) // that spawn's own reservation
    change(where)
    assert.equal(decided(where, home), 'deny', what)
    age(transcriptOf(where), 59 * MINUTE_MS)
    assert.equal(decided(where, home), 'deny', `${what}, at 59 minutes`)
    age(transcriptOf(where), 61 * MINUTE_MS)
    assert.equal(decided(where, home), 'allow', `${what}, at 61 minutes`)
  }
})

// wrong implementation: a mark that is not JSON, or holds no time, thrown on or read as a stop
test('a damaged stop mark counts as none', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: dated(IN_A_CALL, Date.now() - MINUTE_MS) } })
  for (const text of ['', '{"at":17', 'null', '5', '{}', '{"at":null}', `{"at":"${Date.now()}"}`]) {
    const home = tempDir()
    mark(home, text)
    assert.equal(decided(where, home), 'deny', JSON.stringify(text))
  }
})

// wrong implementation: a head with no transcript counts as working for the whole session (or for the hour of a silent one)
test('a head that never wrote a transcript is over 120 s after its meta file', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS } })
  const [home, now] = [tempDir(), Date.now()]
  age(metaFileOf(where), 119 * SECOND_MS, now)
  assert.equal(isLive(where, 'docs', home, now), HEAD)
  age(metaFileOf(where), 121 * SECOND_MS, now)
  assert.equal(isLive(where, 'docs', home, now), null)
  assert.equal(decided(where), 'allow')
  age(metaFileOf(where), 70 * SECOND_MS)
  const young = verdict(where)
  assert.equal(decisionOf(young), 'deny')
  assert.match(young.reason, / in 1 minute\.$/)
})

// The session's own start, as Claude Code reports it: source, this far back from now.
const startSession = (where, home, source, ms = 0, id = SESSION) => startContext(where.cwd, home, {}, id, { source, now: Date.now() - ms })

// wrong implementation: no start noted, so a head cut off when the terminal closed blocks its type for an hour after the session is resumed; or one noted
// at a compaction or /clear too, where the heads work on, so a second head starts beside a silent one
test('a head last seen before its session was started or resumed is over; a compaction or /clear ends none', () => {
  for (const [source, after] of [['startup', 'allow'], ['resume', 'allow'], ['compact', 'deny'], ['clear', 'deny'], [undefined, 'deny']]) {
    const home = tempDir()
    const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL } })
    age(transcriptOf(where), MINUTE_MS)
    assert.equal(decided(where, home), 'deny', `${source}, before it`)
    startSession(where, home, source)
    assert.equal(decided(where, home), after, `${source}, after it`)
  }
})

// wrong implementation: the start asked about the head's own transcript alone, or believed for ever, or another session's start read
test('a head with a sign of life since its session started still works: a row of its own, one of an agent it started, or its meta file', () => {
  const home = tempDir()
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL }, [HELPER]: { type: 'section-team:coder', rows: WORKING, parentAgentId: HEAD }, c9: { type: BACKEND } })
  const seen = ms => [transcriptOf(where), transcriptOf(where, HELPER), metaFileOf(where, 'c9')].forEach(file => age(file, ms))
  const heads = () => ['docs', 'backend'].map(type => isLive(where, type, home, Date.now()))
  seen(MINUTE_MS)
  startSession(where, home, 'resume', 0, 'another-session')
  assert.deepEqual(heads(), [HEAD, 'c9'], "another session's start")
  startSession(where, home, 'resume', 2 * MINUTE_MS)
  assert.deepEqual(heads(), [HEAD, 'c9'], 'a start before their last sign of life')
  startSession(where, home, 'resume', 30 * SECOND_MS)
  assert.deepEqual(heads(), [null, null], 'a start after it')
  age(transcriptOf(where, HELPER), SECOND_MS)
  assert.deepEqual(heads(), [HEAD, null], 'its helper wrote since')
  seen(MINUTE_MS)
  age(transcriptOf(where), SECOND_MS)
  age(metaFileOf(where, 'c9'), SECOND_MS)
  assert.deepEqual(heads(), [HEAD, 'c9'], 'they were seen since')
})

// wrong implementation: a note that is not JSON, or holds no time, thrown on, so no builder starts, or read as a start
test("a damaged note of the session's start counts as none", () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL } })
  age(transcriptOf(where), MINUTE_MS)
  const home = tempDir()
  startSession(where, home, 'resume')
  assert.equal(isLive(where, 'docs', home, Date.now()), null)
  for (const text of ['', '{"at":17', 'null', '{}', `{"at":"${Date.now()}"}`]) {
    writeFileSync(join(modesDir(home), `${SESSION}.started.json`), text)
    assert.equal(isLive(where, 'docs', home, Date.now()), HEAD, JSON.stringify(text))
  }
})

// wrong implementation: only a finished head ends its reservation early, so the type stays reserved for two minutes behind an interrupted one
test('a young reservation whose head was interrupted lets a new head start', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, toolUseId: 'toolu_old', rows: [...IN_A_CALL, said('[Request interrupted by user]')] } })
  const home = tempDir()
  const folder = join(home, '.claude', 'section-team', 'heads')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, `${SESSION}.docs.json`), JSON.stringify({ tool_use_id: 'toolu_old', at: Date.now() }))
  assert.equal(decided(where, home), 'allow')
})

// wrong implementation: one dead head taken as the end of every head, or a mark of one read for another
test('a dead head of one type says nothing about a working head of another', () => {
  const home = tempDir()
  const rows = dated(IN_A_CALL, Date.now() - 2 * MINUTE_MS)
  const where = sessionWith({ [HEAD]: { type: DOCS, rows }, c9: { type: BACKEND, rows } })
  mark(home, Date.now() - MINUTE_MS)
  assert.equal(decided(where, home, DOCS), 'allow')
  const busy = verdict(where, home, BACKEND)
  assert.equal(decisionOf(busy), 'deny')
  assert.ok(busy.reason.includes('agent id c9'), busy.reason)
})

// wrong implementation: no way out named, or the minutes rounded down or to the nearest minute, so a caller tries too early
test('the refusal ends with when a new head can start if that one was killed, in whole minutes rounded up', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL } })
  const cases = [
    [0, '60 minutes'], [30 * MINUTE_MS + SECOND_MS, '30 minutes'], [58 * MINUTE_MS + SECOND_MS, '2 minutes'],
    [58 * MINUTE_MS + 35 * SECOND_MS, '2 minutes'], [59 * MINUTE_MS + SECOND_MS, '1 minute'],
  ]
  for (const [silent, left] of cases) {
    age(transcriptOf(where), silent)
    const { reason } = verdict(where)
    assert.ok(reason.endsWith(`SendMessage ${HEAD} only to continue the job it has. If that head was killed, a new one can start in ${left}.`), reason)
  }
})

const REPORT = '## REPORT · docs · 2026-12-23 10:00\nStatus: done\nJob: readme\n'
const runStop = (e, home) => spawnSync(process.execPath, [STOP_SCRIPT], { input: JSON.stringify(e), encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home }, timeout: MINUTE_MS })

// wrong implementation: the mark and the release in one try, so a mark that cannot be written leaves the type reserved; or a failure that stops the REPORT
test('a stop mark that cannot be written is said in one line, and the reservation is still given up and the REPORT saved', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL, toolUseId: 'toolu_docs' } })
  const home = tempDir()
  const heads = join(home, '.claude', 'section-team', 'heads')
  const reservation = join(heads, `${SESSION}.docs.json`)
  mkdirSync(heads, { recursive: true })
  writeFileSync(reservation, JSON.stringify({ tool_use_id: 'toolu_docs', at: Date.now() }))
  writeFileSync(modesDir(home), 'a file where the folder goes')
  const run = runStop({ ...stopOf(where), last_assistant_message: REPORT }, home)
  assert.deepEqual([run.status, run.stderr], [0, ''])
  assert.equal(existsSync(reservation), false)
  assert.equal(readdirSync(join(where.cwd, '.team', 'reports')).length, 1)
  assert.match(JSON.parse(run.stdout).systemMessage, /^section-team subagent-stop: the docs section's stop was not noted: [^\n;]+$/)
  assert.ok(!run.stdout.includes('\n') && !run.stdout.includes(home), run.stdout)
  writeFileSync(metaFileOf(where), '{"agentType":') // written half, so whose reservation it is cannot be told
  assert.match(releaseHead(stopOf(where), home), /^the docs section's stop was not noted: [^\n;]+; the docs section's reservation was not released: [^\n;]+$/)
})

// wrong implementation: a name part taken as it comes, so a mark lands outside the modes folder or under a name nobody reads
test('a stop that names no usable session or agent writes no mark and says nothing; one of an agent that is no builder writes none', () => {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: IN_A_CALL } })
  const home = tempDir()
  const events = [{ agent_id: '../x' }, { agent_id: undefined }, { agent_id: 5 }, { agent_id: '' }, { session_id: '../x' }, { session_id: undefined }, { agent_type: 'section-team:coder' }, { agent_type: '' }]
  for (const extra of events) assert.equal(releaseHead({ ...stopOf(where), ...extra }, home), null, JSON.stringify(extra))
  assert.equal(existsSync(modesDir(home)), false)
})

// A hand-back of HEAD, which started at since, made at now (a Date; the clock's when not given); heads lays out the others. Gives the record's overlap.
function overlapOf(since, heads, change = () => {}, now) {
  const where = sessionWith({ [HEAD]: { type: DOCS, rows: dated([said('the job'), toolCall('Bash')], since) }, ...heads })
  change(where)
  const e = { ...where, agent_id: HEAD, agent_type: DOCS, hook_event_name: 'PostToolUse', tool_name: 'SubagentHandback', tool_input: { message: REPORT } }
  return recordHandback(e, { trigger: 'handback', report: REPORT, env: {}, home: tempDir(), now }).record.overlap
}

// wrong implementation: a head that never finished counted as working beside every later one, or an ended head let off although it worked after the start
test('an overlap leaves out a head that was over before this one started, however it ended', () => {
  const since = Date.now() - 10 * MINUTE_MS
  const interrupted = [...IN_A_CALL, said('[Request interrupted by user for tool use]')]
  const other = (rows, ms) => ({ other: { type: BACKEND, rows: dated(rows, ms) } })
  const silent = ms => where => age(transcriptOf(where, 'other'), ms)
  assert.deepEqual(overlapOf(since, other(interrupted, since - MINUTE_MS)), [], 'interrupted before')
  assert.deepEqual(overlapOf(since, other(interrupted, since + MINUTE_MS)), ['other'], 'interrupted after this one started')
  assert.deepEqual(overlapOf(since, other(IN_A_CALL, since - 30 * MINUTE_MS), silent(40 * MINUTE_MS)), ['other'], 'in a long call')
  assert.deepEqual(overlapOf(since, other(IN_A_CALL, since - 60 * MINUTE_MS), silent(61 * MINUTE_MS)), [], 'silent for over an hour')
})

// wrong implementation: a head whose rows cannot be read or that has none always counted, or a file's time not asked when no row tells
test('an overlap goes by the time of the transcript when no row is dated, and a head with no transcript is one only while it may still start', () => {
  const now = Date.now()
  const since = now - 90 * MINUTE_MS
  const half = where => appendFileSync(transcriptOf(where, 'other'), '{"type":"assis')
  const other = { other: { type: BACKEND, rows: IN_A_CALL } }
  const at = ms => where => { half(where); age(transcriptOf(where, 'other'), ms) }
  assert.deepEqual(overlapOf(since, other, at(100 * MINUTE_MS)), [], 'last written before')
  assert.deepEqual(overlapOf(since, other, at(80 * MINUTE_MS)), ['other'], 'last written after this one started')
  const notStartedFor = ms => overlapOf(since, { other: { type: BACKEND } }, where => age(metaFileOf(where, 'other'), ms, now), new Date(now))
  assert.deepEqual(notStartedFor(119 * SECOND_MS), ['other'])
  assert.deepEqual(notStartedFor(121 * SECOND_MS), [])
})
