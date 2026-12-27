import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check } from '../hooks/pre-tool-use.mjs'
import { gateReasons } from '../hooks/lib/handback-gate.mjs'
import { GATES } from '../hooks/lib/mode.mjs'
import { writeSession } from './session-layout.mjs'

// Claude Code offers the SubagentHandback tool in auto mode only. In the other permission modes a section's closing text is its hand-back, so the stop
// hook judges it by the gate that judges the tool call, and sends the section back when that gate refuses.

// The tests pick the project through each event's cwd, save where one names it in CLAUDE_PROJECT_DIR, and the plan file at its default place.
const { CLAUDE_PROJECT_DIR: _project, SECTION_TEAM_PLAN_FILE: _plan, ...HOOK_ENV } = process.env

const SCRIPT = fileURLToPath(new URL('../hooks/subagent-stop.mjs', import.meta.url))
const MINUTE_MS = 60_000
const SESSION = 'sid-stop'
const HEAD = 'a5709b1c2d3e'
const BACKEND = 'section-team:backend'
const MAX_SEND_BACKS = 3

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-stop-')))
  made.push(dir)
  return dir
}

const report = ({ status = 'done', changed = 'src/api.mjs', quality = '9/10 (reviewer, 0 fix rounds)', more = '' } = {}) =>
  `Short notes.\n\n## REPORT · backend · 2026-12-27 12:00\nStatus: ${status}\nJob: login api\nChanged: ${changed}\nQuality: ${quality}\n${more}`
const NINE = report()

const JOB = { type: 'user', message: { content: 'Build the login api.' } }
const call = (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id, content, extra = {}) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] } })
const readOnly = [JOB, call('toolu_1', 'Read', { file_path: 'src/api.mjs' }), result('toolu_1', 'the file')]
const reviewed = (overall, structure = 9) => [
  ...readOnly, call('toolu_2', 'Agent', { subagent_type: 'section-team:reviewer', prompt: 'Grade the changed files.' }),
  result('toolu_2', `## GRADE\nOverall: ${overall}/10\nstructure: ${structure}\nFixes:\n- none\n`),
]
const byTool = (message, extra) => [call('toolu_3', 'SubagentHandback', { message }), result('toolu_3', 'the answer to the call', extra)]
// How a section hands back that a workflow started with an output schema.
const byOutput = (extra, id = 'toolu_5') => [call(id, 'StructuredOutput', { status: 'done' }), result(id, 'Structured output provided successfully', extra)]

// A section that stops with text as its closing text: its event, in a project of its own. rows is its transcript, null when the session keeps none.
function stopping(rows, text = NINE, extra = {}) {
  const cwd = tempDir()
  const logs = tempDir()
  if (rows !== null) writeSession(logs, SESSION, { [HEAD]: { type: BACKEND, rows, toolUseId: 'toolu_head' } })
  return {
    session_id: SESSION, transcript_path: join(logs, `${SESSION}.jsonl`), cwd, hook_event_name: 'SubagentStop', permission_mode: 'default',
    stop_hook_active: false, agent_id: HEAD, agent_type: BACKEND, agent_transcript_path: join(logs, SESSION, 'subagents', `agent-${HEAD}.jsonl`),
    last_assistant_message: text, ...extra,
  }
}
const without = (e, ...keys) => Object.fromEntries(Object.entries(e).filter(([key]) => !keys.includes(key)))

// What the hook answers this event, as an object; null when it prints nothing. project is what CLAUDE_PROJECT_DIR names, when it is set.
function answerOf(e, home, node = [], project = null) {
  const env = { ...HOOK_ENV, HOME: home, USERPROFILE: home, ...(project === null ? {} : { CLAUDE_PROJECT_DIR: project }) }
  const run = spawnSync(process.execPath, [...node, SCRIPT], { input: JSON.stringify(e), encoding: 'utf8', env, timeout: MINUTE_MS })
  assert.deepEqual([run.error, run.status, run.stderr], [undefined, 0, ''])
  return run.stdout === '' ? null : JSON.parse(run.stdout)
}
const sentBack = reason => ({ decision: 'block', reason })
const WENT_THROUGH = "section-team: the backend section's hand-back went through without a backed grade"
const goneThrough = (why, reason) => ({ systemMessage: `${WENT_THROUGH} (${why}). The refusal was: ${reason.replace(/^section-team: /, '')}` })
// The refusal the same text gets as a SubagentHandback call, or null.
const onTheCall = (e, home) =>
  check({ ...e, hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', tool_input: { message: e.last_assistant_message } }, {}, home).reason

// The files of this section that a stop leaves or removes, in its project and in the home folder.
const filesIn = dir => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length : 0)
const modesDir = home => join(home, '.claude', 'section-team', 'modes')
const countFile = home => join(modesDir(home), `${SESSION}.${HEAD}.refused.json`)
const reservationFile = home => join(home, '.claude', 'section-team', 'heads', `${SESSION}.backend.json`)
const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const traces = (e, home) => ({
  reports: filesIn(join(e.cwd, '.team', 'reports')), records: filesIn(join(e.cwd, '.team', 'records')), gaps: filesIn(join(e.cwd, '.team', 'gaps')),
  stopped: existsSync(join(modesDir(home), `${SESSION}.${HEAD}.stopped.json`)), reserved: existsSync(reservationFile(home)),
})

const NO_TRANSCRIPT = 'section-team: your REPORT says 9/10, but your transcript is missing or cannot be read, so the grade cannot be checked.'
  + ' Try the hand-back once more. If it is refused again, hand back with `Status: ungraded` and say why: the supervisor has the work graded.'
const NO_REVIEWER = 'section-team: your REPORT gives a grade, but no reviewer call is in your transcript. Run section-team:reviewer on your changed files.'
const LOWER = "section-team: your REPORT says 9/10, but the reviewer said 6/10. Report the reviewer's grade."
const NO_REPORT = 'section-team: your hand-back has no `## REPORT` block, so it cannot be handed back yet.'
  + ' End with your REPORT block (Status: done, partial, blocked or ungraded) and nothing after it.'

// wrong implementation: the gate only on the tool call, so in every mode but auto a made-up grade reaches the supervisor
for (const [what, rows, text, reason] of [
  ['a made-up 9 with no transcript', null, NINE, NO_TRANSCRIPT],
  ['a made-up 9 when the transcript shows no reviewer', readOnly, NINE, NO_REVIEWER],
  ['a 9 when the reviewer said 6', reviewed(6), NINE, LOWER],
  ['a 9 when the reviewer said 9', reviewed(9), NINE, null],
  ['an ungraded REPORT with no transcript', null, report({ status: 'ungraded', quality: 'n/a (the reviewer could not run)' }), null],
]) {
  test(`a section that stops in default mode: ${what} ${reason === null ? 'goes through in silence' : 'is sent back'}`, () => {
    const [e, home] = [stopping(rows, text), tempDir()]
    assert.equal(onTheCall(e, home), reason, 'the tool call is judged the same way')
    assert.deepEqual(answerOf(e, home), reason === null ? null : sentBack(reason))
  })
}

// wrong implementation: the modes that are judged listed, with one left out; or auto mode judged a second time at the stop
test('a made-up grade is sent back in every mode but auto, and when the event names no mode', () => {
  for (const permission_mode of ['acceptEdits', 'plan', 'dontAsk', 'bypassPermissions', undefined]) {
    assert.deepEqual(answerOf(stopping(null, NINE, { permission_mode }), tempDir()), sentBack(NO_TRANSCRIPT), String(permission_mode))
  }
  const [auto, home] = [stopping(null, NINE, { permission_mode: 'auto' }), tempDir()]
  assert.equal(answerOf(auto, home), null)
  assert.deepEqual(traces(auto, home), { reports: 1, records: 1, gaps: 0, stopped: true, reserved: false })
})

// wrong implementation: only the grade compared at the stop, so the gate's other refusals stay with the tool call; or words of its own for them
test('every other refusal of the gate holds at the stop too, in the same words', () => {
  const { ungraded, failing } = gateReasons(GATES.balanced)
  for (const [text, reason] of [
    ['All done, the login api works.', NO_REPORT],
    [report({ quality: 'n/a (small change)' }), ungraded],
    [report({ quality: '7/10 (reviewer, 2 fix rounds)' }), failing],
    [`${'x'.repeat(1201)}\n${NINE}`, /^section-team: your hand-back has more than 1200 characters above its REPORT block\./],
  ]) {
    const [e, home] = [stopping(reviewed(9), text), tempDir()]
    const answer = answerOf(e, home)
    assert.deepEqual(answer, sentBack(onTheCall(e, home)), text.slice(0, 40))
    if (typeof reason === 'string') assert.equal(answer.reason, reason)
    else assert.match(answer.reason, reason)
  }
})

// wrong implementation: Balanced's marks at every stop
test("in a project on Max a stop is held to Max's marks", () => {
  const { failing } = gateReasons(GATES.max)
  for (const [rows, quality, reason] of [
    [reviewed(8), '8/10 (reviewer, 0 fix rounds)', failing],
    [reviewed(9, 6), '9/10 (reviewer, 0 fix rounds)', /^section-team: the reviewer scored structure 6\/10, under the 7\/10 minimum for an item\./],
  ]) {
    const [max, balanced] = [stopping(rows, report({ quality })), stopping(rows, report({ quality }))]
    put(join(max.cwd, '.team', 'mode.json'), '{"mode": "max"}')
    const answer = answerOf(max, tempDir())
    assert.equal(answer?.decision, 'block', quality)
    if (typeof reason === 'string') assert.equal(answer.reason, reason)
    else assert.match(answer.reason, reason)
    assert.equal(answerOf(balanced, tempDir()), null, `${quality} passes in Balanced`)
  }
})

// wrong implementation: the project taken from the event's cwd alone, so a section that stops in another folder is held to that folder's marks
test('a stop is judged by the project that CLAUDE_PROJECT_DIR names, not by the folder the section stopped in', () => {
  const eight = () => stopping(reviewed(8), report({ quality: '8/10 (reviewer, 0 fix rounds)' }))
  const [max, balanced] = [tempDir(), tempDir()]
  put(join(max, '.team', 'mode.json'), '{"mode": "max"}')
  assert.deepEqual(answerOf(eight(), tempDir(), [], max), sentBack(gateReasons(GATES.max).failing))
  assert.equal(answerOf({ ...eight(), cwd: max }, tempDir(), [], balanced), null)
})

// wrong implementation: the event's own text read alone, so a section whose REPORT only its transcript holds is sent back for having none
test('a stop whose event has no closing text is judged by the last text of its transcript', () => {
  const said = text => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
  const ungraded = report({ status: 'ungraded', quality: 'n/a (the reviewer could not run)' })
  for (const [what, rows, answer] of [
    ['an ungraded REPORT', [...readOnly, said(ungraded)], null],
    ['a 9 when the reviewer said 9', [...reviewed(9), said(NINE)], null],
    ['a made-up 9', [...readOnly, said(NINE)], sentBack(NO_REVIEWER)],
  ]) {
    const [e, home] = [without(stopping(rows), 'last_assistant_message'), tempDir()]
    assert.deepEqual(answerOf(e, home), answer, what)
    assert.equal(traces(e, home).reports, answer === null ? 1 : 0, what)
  }
})

// wrong implementation: every section-team agent judged, so an advisor or a helper, which has no reviewer to run, is sent back for a grade
test('an advisor, a helper, the reviewer and an internal stop are not judged', () => {
  for (const name of ['ai-engineer', 'data-scientist', 'plan-advisor', 'coder', 'scout', 'reviewer']) {
    assert.equal(answerOf(stopping(null, 'All done.', { agent_type: `section-team:${name}` }), tempDir()), null, name)
  }
  for (const agent_type of ['reviewer', 'general-purpose', '']) assert.equal(answerOf(stopping(null, 'All done.', { agent_type }), tempDir()), null, agent_type)
})

// wrong implementation: the mode of the event asked alone, so a section that handed back by the tool in auto mode is sent back when the user leaves that mode;
// or its closing text handed on as a second hand-back, so the requirement check runs again and writes a GAP for it
test('a section that handed back by the tool in its current job is not judged again at its stop', () => {
  const [e, home] = [stopping([...readOnly, ...byTool(NINE)], 'Handed back.'), tempDir()]
  assert.equal(answerOf(e, home), null)
  assert.deepEqual([traces(e, home).stopped, existsSync(countFile(home))], [true, false])
  assert.equal(traces(e, home).gaps, 0)
})

// wrong implementation: the SubagentHandback tool alone taken for a hand-back, so each section of a workflow that wants its output in a schema is sent back 3
// times for a REPORT nobody reads; a failed call held against a good one before or after it; or its hand-back record left out with the check
test('a section of a workflow that handed back by the StructuredOutput tool is not judged at its stop', () => {
  const rows = [...readOnly, ...byOutput({ is_error: true }), ...byOutput({}, 'toolu_6'), ...byOutput({ is_error: true }, 'toolu_7')]
  for (const text of [undefined, 'All done, the login api works.', NINE]) {
    const [e, home] = [stopping(null, text), tempDir()]
    const file = join(dirname(e.agent_transcript_path), 'workflows', 'wf_1a2b3c4d-5e6', `agent-${HEAD}.jsonl`)
    put(file, rows.map(row => `${JSON.stringify(row)}\n`).join(''))
    assert.equal(answerOf({ ...e, agent_transcript_path: file, last_assistant_message: text }, home), null, String(text))
    assert.deepEqual(traces(e, home), { reports: text === NINE ? 1 : 0, records: 1, gaps: 0, stopped: true, reserved: false }, String(text))
    assert.equal(existsSync(countFile(home)), false, String(text))
  }
})

// wrong implementation: any hand-back call taken as delivered: one the gate refused, or one of an earlier job of the same head
test('a hand-back call that ended in an error, or was made in an earlier job, does not stand for the closing text', () => {
  const secondJob = [{ type: 'user', message: { content: 'Now the logout api.' } }, call('toolu_4', 'Read', { file_path: 'src/api.mjs' })]
  for (const [what, rows] of Object.entries({
    refused: byTool(NINE, { is_error: true }), 'an earlier job': [...byTool(report({ status: 'partial' })), ...secondJob],
    'output refused': byOutput({ is_error: true }), 'output of an earlier job': [...byOutput(), ...secondJob],
  })) assert.deepEqual(answerOf(stopping([...readOnly, ...rows]), tempDir()), sentBack(NO_REVIEWER), what)
})

// wrong implementation: the REPORT saved, the stop noted, the reservation freed, the record or the GAP written, and then the section sent back: it works
// on while its type counts as free, and the next stop of the head adds no record
test('a stop that is sent back leaves no trace, and the one that goes through leaves each of them once', () => {
  const [e, home] = [stopping(readOnly), tempDir()]
  put(reservationFile(home), JSON.stringify({ tool_use_id: 'toolu_head', at: Date.now() }))
  assert.deepEqual(answerOf(e, home), sentBack(NO_REVIEWER))
  assert.deepEqual(traces(e, home), { reports: 0, records: 0, gaps: 0, stopped: false, reserved: true })
  const honest = { ...e, stop_hook_active: true, last_assistant_message: report({ status: 'ungraded', quality: 'n/a (the reviewer could not run)' }) }
  assert.equal(answerOf(honest, home), null)
  assert.deepEqual(traces(e, home), { reports: 1, records: 1, gaps: 1, stopped: true, reserved: false })
  assert.equal(existsSync(countFile(home)), false, 'the count ends with the hand-back')
})

// wrong implementation: no limit, so a section that cannot get a grade never ends; the stop let through with nothing said; a count kept in the transcript,
// which some sessions do not have; or a count that is left behind, so the head's next job has no send-backs
test('a section is sent back 3 times for one hand-back; the next stop goes through with one line, and its next job is judged afresh', () => {
  for (const rows of [readOnly, null]) {
    const [e, home, reason] = [stopping(rows), tempDir(), rows === null ? NO_TRANSCRIPT : NO_REVIEWER]
    for (const job of [1, 2]) {
      for (let n = 1; n <= MAX_SEND_BACKS; n++) assert.deepEqual(answerOf(e, home), sentBack(reason), `job ${job}, stop ${n}`)
      assert.deepEqual(answerOf(e, home), goneThrough('already sent back 3 times', reason), `job ${job}`)
      assert.deepEqual([traces(e, home).stopped, existsSync(countFile(home))], [true, false], `job ${job}`)
    }
    assert.equal(traces(e, home).records, 1)
  }
})

// The transcript of this event's section, written again with these rows, and rows dated well after any stop the test has made so far.
const rewrite = (e, rows) => writeSession(dirname(e.transcript_path), SESSION, { [HEAD]: { type: BACKEND, rows, toolUseId: 'toolu_head' } })
const later = rows => rows.map(row => ({ ...row, timestamp: new Date(Date.now() + MINUTE_MS).toISOString() }))

// wrong implementation: one count for the head whatever job it is on, so the refusals of a job the user interrupted use up the next job's; or a count that
// starts again at every refusal of the new job, so that job is sent back for ever
test('the refusals of an interrupted job are not counted for the next one', () => {
  const nextJob = [
    { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
    { type: 'user', isMeta: true, origin: { kind: 'coordinator' }, message: { content: 'Now the logout api.' } },
    call('toolu_4', 'Read', { file_path: 'src/api.mjs' }),
  ]
  for (const refusals of [1, MAX_SEND_BACKS]) {
    const [e, home] = [stopping(readOnly), tempDir()]
    for (let n = 1; n <= refusals; n++) assert.deepEqual(answerOf(e, home), sentBack(NO_REVIEWER), `first job, stop ${n}`)
    rewrite(e, [...readOnly, ...later(nextJob)])
    for (let n = 1; n <= MAX_SEND_BACKS; n++) assert.deepEqual(answerOf(e, home), sentBack(NO_REVIEWER), `after ${refusals}, next job, stop ${n}`)
    assert.deepEqual(answerOf(e, home), goneThrough('already sent back 3 times', NO_REVIEWER), `after ${refusals}`)
  }
})

// wrong implementation: any later row, such as the refusal itself, or a job row with no time taken for the start of a new job, so the count never ends
test('the count goes on while the transcript shows no new job, and when it does not say when the job began', () => {
  const feedback = { type: 'user', isMeta: true, message: { content: `Stop hook feedback:\n${NO_REVIEWER}` } }
  const undated = { type: 'user', message: { content: 'Now the logout api.' } }
  for (const [what, row] of Object.entries({ feedback: later([feedback])[0], undated })) {
    const [e, home] = [stopping(readOnly), tempDir()]
    for (let n = 1; n <= MAX_SEND_BACKS; n++) {
      assert.deepEqual(answerOf({ ...e, stop_hook_active: n > 1 }, home), sentBack(NO_REVIEWER), `${what}, stop ${n}`)
      rewrite(e, [...readOnly, ...Array.from({ length: n }, () => row)])
    }
    assert.deepEqual(answerOf({ ...e, stop_hook_active: true }, home), goneThrough('already sent back 3 times', NO_REVIEWER), what)
  }
})

// wrong implementation: one count for the session, so the refusals of one section use up another's
test("another section's refusals are not counted for this one", () => {
  const [e, home] = [stopping(null), tempDir()]
  for (let n = 1; n <= MAX_SEND_BACKS; n++) assert.deepEqual(answerOf({ ...e, agent_id: 'a5709b1c2d3f' }, home), sentBack(NO_TRANSCRIPT))
  assert.deepEqual(answerOf(e, home), sentBack(NO_TRANSCRIPT))
})

// wrong implementation: a count that cannot be used read as 0, so the section is sent back for ever; or the hand-back let through with nothing said
test('a refused stop whose count cannot be read or written goes through with the line', () => {
  for (const [what, spoil, why] of [
    ['no JSON', home => put(countFile(home), '{'), 'its refusals cannot be counted: the count is damaged'],
    ['no number', home => put(countFile(home), '{"count": "2"}'), 'its refusals cannot be counted: the count is damaged'],
    ['less than none', home => put(countFile(home), '{"count": -9}'), 'its refusals cannot be counted: the count is damaged'],
    ['nothing', home => put(countFile(home), ''), 'its refusals cannot be counted: the count is damaged'],
  ]) {
    const [e, home] = [stopping(readOnly), tempDir()]
    spoil(home)
    assert.deepEqual(answerOf(e, home), goneThrough(why, NO_REVIEWER), what)
    assert.deepEqual([traces(e, home).reports, existsSync(countFile(home))], [1, false], what)
  }
  const noFolder = tempDir()
  put(modesDir(noFolder), 'a file where the folder goes')
  const { systemMessage } = answerOf(stopping(readOnly), noFolder)
  assert.ok(systemMessage.startsWith(WENT_THROUGH), systemMessage)
  assert.match(systemMessage, / \(its refusals cannot be counted: E[A-Z]+\)\. The refusal was: your REPORT gives a grade, but no reviewer call/)
  assert.ok(!systemMessage.includes(noFolder), systemMessage)
  const unreadable = tempDir()
  mkdirSync(countFile(unreadable), { recursive: true })
  assert.match(answerOf(stopping(readOnly), unreadable).systemMessage, /went through without a backed grade \(its refusals cannot be counted: E[A-Z]+\)/)
})

// wrong implementation: a count that could not be written passed over in silence, so the section is sent back for ever
test('a refused stop whose count can be read but not written goes through with the line', t => {
  if (process.getuid?.() === 0) return t.skip('root writes a read-only file too')
  const home = tempDir()
  put(countFile(home), '{"count":1}')
  chmodSync(countFile(home), 0o444)
  const { systemMessage } = answerOf(stopping(readOnly), home)
  assert.match(systemMessage, /without a backed grade \(its refusals cannot be counted: E(?:PERM|ACCES)\)\. The refusal was: your REPORT gives a grade/)
})

// wrong implementation: ids that make no file name left out of the count in silence, so such a section is sent back for ever or passes unseen
test('a refused stop of an event with no usable session or agent id goes through with the line', () => {
  for (const extra of [{ session_id: '../x' }, { agent_id: '../x' }, { agent_id: undefined }]) {
    const { systemMessage } = answerOf({ ...stopping(null), ...extra }, tempDir())
    const line = goneThrough('its refusals cannot be counted: no usable session or agent id', NO_TRANSCRIPT).systemMessage
    assert.ok(systemMessage.startsWith(line), systemMessage)
  }
})

// Reading transcript_path throws (a getter planted by --import), as any fault of the check would.
const PLANTED = "Object.defineProperty(Object.prototype,'transcript_path',{get(){throw Object.assign(new Error('planted'),{code:'EPLANTED'})}})"
const PLANT = ['--import', `data:text/javascript,${PLANTED}`]

// wrong implementation: an error of the check lets a made-up grade through, or sends the section back without end; or an error stops the REPORT's save
test('a check that breaks refuses a done REPORT with a grade, within the limit, and lets any other through with one line', () => {
  const [graded, home] = [without(stopping(null), 'transcript_path'), tempDir()]
  const reason = 'section-team: your REPORT says 9/10, but the grade check failed (EPLANTED), so the grade cannot be checked. Try the hand-back once more.'
    + ' If it is refused again, hand back with `Status: ungraded` and say why: the supervisor has the work graded.'
  for (let n = 1; n <= MAX_SEND_BACKS; n++) assert.deepEqual(answerOf(graded, home, PLANT), sentBack(reason), `stop ${n}`)
  assert.ok(answerOf(graded, home, PLANT).systemMessage.startsWith(goneThrough('already sent back 3 times', reason).systemMessage))
  for (const status of ['partial', 'ungraded']) {
    const other = without(stopping(null, report({ status })), 'transcript_path')
    assert.match(answerOf(other, tempDir(), PLANT).systemMessage, /^section-team subagent-stop: no rule was checked: EPLANTED\b/, status)
    assert.equal(filesIn(join(other.cwd, '.team', 'reports')), 1, status)
  }
})

const PLAN_JOB = 'J-20261227T120000Z-a1b2c3'
const PLAN = '## Area slices\n| Slice | Head | Lease | R |\n|---|---|---|---|\n| S2 API | backend | `src/**` | R4, R9 |\n'
const gapFile = e => join(e.cwd, '.team', 'gaps', PLAN_JOB, `${HEAD}.S2.json`)

// wrong implementation: the requirement check left on the tool call alone, or run at each stop that is sent back; or a miss that refuses the stop
test("a stop that goes through has its REPORT's requirement lines checked once: a miss is kept as a GAP and refuses nothing", () => {
  const answered = 'R4: `node --test tests/api.test.mjs` exit 0\n'
  const lines = `Slice: ${PLAN_JOB}/S2\n${answered}`
  const [e, home] = [stopping(reviewed(9), report({ quality: 'n/a (no code)', more: lines })), tempDir()]
  put(join(e.cwd, '.team', 'plans', `${PLAN_JOB}.md`), PLAN)
  assert.equal(answerOf(e, home)?.decision, 'block')
  assert.equal(traces(e, home).gaps, 0)
  assert.equal(answerOf({ ...e, last_assistant_message: report({ more: lines }) }, home), null)
  const { check: name, slice, missing, reason, agent_id, agent_type } = JSON.parse(readFileSync(gapFile(e), 'utf8'))
  assert.deepEqual([name, slice, missing, reason, agent_id, agent_type], ['handback-schema', `${PLAN_JOB}/S2`, ['R9'], 'no-evidence', HEAD, BACKEND])
  assert.equal(answerOf({ ...e, last_assistant_message: report({ more: `${lines}R9: src/api/pool.mjs:42\n` }) }, home), null)
  assert.equal(existsSync(gapFile(e)), false, 'a later complete hand-back removes it')
})

// wrong implementation: a save that fails takes the place of what was said before it, so a hand-back that was let through is not seen
test('the line about a hand-back that went through is kept when the REPORT cannot be saved', () => {
  const [e, home] = [stopping(readOnly), tempDir()]
  put(countFile(home), '{"count": 3}')
  put(join(e.cwd, '.team', 'reports'), 'a file where the folder goes')
  const { systemMessage } = answerOf(e, home)
  assert.ok(systemMessage.startsWith(goneThrough('already sent back 3 times', NO_REVIEWER).systemMessage), systemMessage)
  assert.match(systemMessage, / section-team subagent-stop: the REPORT was not saved: E[A-Z]+$/)
})
