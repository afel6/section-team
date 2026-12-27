import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { saveFromEvent, finalAgentText, rootOf, skipNotice, pluginVersion } from '../hooks/subagent-stop.mjs'
import { parseReport } from '../hooks/lib/report.mjs'
import { currentJob } from '../hooks/lib/transcript.mjs'

// The tests pick the project through each event's cwd or an explicit env; this also keeps spawned hooks off the session's project.
delete process.env.CLAUDE_PROJECT_DIR

const SCRIPT = fileURLToPath(new URL('../hooks/subagent-stop.mjs', import.meta.url))
const tempDir = () => {
  const dir = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-'))), 'with space')
  mkdirSync(dir, { recursive: true })
  return dir
}
const NOW = new Date(2026, 9, 12, 14, 32, 5)
const REPORT = '## REPORT · backend · 2026-10-12 14:32\nStatus: done\nJob: login api\n'
const VERSION = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version
const stamped = (text, mode = 'balanced') => `${text}Plugin:       section-team ${VERSION}, mode ${mode}\n`

test('saves the REPORT of a team section', () => {
  const dir = tempDir()
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: `notes\n${REPORT}` }, NOW)
  assert.ok(file.endsWith(join('.team', 'reports', '2026-10-12', '143205-backend.md')))
  assert.equal(readFileSync(file, 'utf8'), stamped(REPORT))
})

test('ignores non-team agents, empty types and messages without a REPORT', () => {
  const dir = tempDir()
  assert.equal(saveFromEvent({ agent_type: 'general-purpose', cwd: dir, last_assistant_message: REPORT }, NOW), null)
  assert.equal(saveFromEvent({ agent_type: '', cwd: dir, last_assistant_message: REPORT }, NOW), null)
  assert.equal(saveFromEvent({ agent_type: 'security', cwd: dir, last_assistant_message: REPORT }, NOW), null)
  assert.equal(saveFromEvent({ agent_type: 'frontend', cwd: dir, last_assistant_message: REPORT }, NOW), null)
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: 'no report here' }, NOW), null)
  assert.equal(existsSync(join(dir, '.team')), false)
})

test('reads the SubagentHandback message from the transcript (no last_assistant_message)', () => {
  const dir = tempDir()
  const transcript = join(dir, 'agent.jsonl')
  writeFileSync(transcript, [
    JSON.stringify({ type: 'user', message: { content: 'job' } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'working notes' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'done' }, { type: 'tool_use', name: 'SubagentHandback', input: { message: `notes\n${REPORT}` } }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    '',
  ].join('\n'))
  assert.equal(finalAgentText(transcript), `notes\n${REPORT}`)
  assert.equal(finalAgentText(join(dir, 'missing.jsonl')), '')
  assert.equal(finalAgentText(undefined), '')
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, agent_transcript_path: transcript }, NOW)
  assert.equal(readFileSync(file, 'utf8'), stamped(REPORT))
})

test('without a handback, the last assistant text is used', () => {
  const dir = tempDir()
  const transcript = join(dir, 'agent.jsonl')
  writeFileSync(transcript, [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: REPORT }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } }),
    'not json',
  ].join('\n'))
  assert.equal(finalAgentText(transcript), REPORT)
})

const jsonl = (...rows) => rows.map(row => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') + '\n'
const user = content => ({ type: 'user', message: { content } })
const assistant = (...content) => ({ type: 'assistant', message: { content } })
const handback = message => ({ type: 'tool_use', name: 'SubagentHandback', input: { message } })
const toolResult = { type: 'tool_result', content: 'ok' }
const transcriptOf = (...rows) => {
  const file = join(tempDir(), 'agent.jsonl')
  writeFileSync(file, jsonl(...rows))
  return file
}

test('a reused agent does not hand back the previous job report', () => {
  const dir = tempDir()
  const transcript = transcriptOf(
    user('job 1'),
    assistant(handback(`notes\n${REPORT}`)),
    user([toolResult]),
    user('job 2 from the coordinator'),
    assistant({ type: 'text', text: 'job 2 answer, no report' }),
  )
  assert.equal(finalAgentText(transcript), 'job 2 answer, no report')
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, agent_transcript_path: transcript }, NOW), null)
  assert.equal(existsSync(join(dir, '.team')), false)
})

test('a user row with a text part starts a new job, tool results do not', () => {
  assert.equal(finalAgentText(transcriptOf(
    assistant(handback('old')), user([{ type: 'text', text: 'next job' }]), assistant({ type: 'text', text: 'fresh text' }),
  )), 'fresh text')
  assert.equal(finalAgentText(transcriptOf(
    user('job'), assistant(handback('mine')), user([toolResult, toolResult]), assistant({ type: 'text', text: 'wrapped up' }),
  )), 'mine')
  assert.equal(finalAgentText(transcriptOf(assistant(handback('old')), user('next job'))), '')
})

test('two handbacks in the same job: the last one wins', () => {
  assert.equal(finalAgentText(transcriptOf(
    user('job'), assistant(handback('first')), user([toolResult]), assistant(handback('second')), user([toolResult]),
  )), 'second')
})

const meta = content => ({ type: 'user', isMeta: true, message: { content } })
const coordinator = content => ({ type: 'user', isMeta: true, origin: { kind: 'coordinator' }, message: { content } })

test('a coordinator message starts a new job even though it is flagged isMeta', () => {
  const dir = tempDir()
  const transcript = transcriptOf(
    user('job 1'),
    assistant(handback(`notes\n${REPORT}`)),
    user([toolResult]),
    coordinator('The coordinator sent a message while you were working…'),
    assistant({ type: 'text', text: 'job 2 answer, no report' }),
  )
  assert.equal(finalAgentText(transcript), 'job 2 answer, no report')
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, agent_transcript_path: transcript }, NOW), null)
  assert.equal(finalAgentText(transcriptOf(assistant(handback('old')), { type: 'user', origin: { kind: 'coordinator' }, message: { content: [toolResult] } })), '')
})

test('hook feedback after a handback does not stop the scan (the report is still saved)', () => {
  const dir = tempDir()
  const transcript = transcriptOf(
    user('job'),
    assistant(handback(`notes\n${REPORT}`)),
    meta('[handback-send-enforce] You must hand your result back with SubagentHandback.'),
    assistant({ type: 'text', text: 'see above' }),
  )
  assert.equal(finalAgentText(transcript), `notes\n${REPORT}`)
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, agent_transcript_path: transcript }, NOW)
  assert.equal(readFileSync(file, 'utf8'), stamped(REPORT))
})

test('skill loads and system reminders mid-job are not job starts', () => {
  assert.equal(finalAgentText(transcriptOf(
    user('job'),
    assistant({ type: 'tool_use', name: 'Skill', input: {} }),
    user([toolResult]),
    meta([{ type: 'text', text: 'Base directory for this skill: C:\\skills\\x' }]),
    assistant(handback(`notes\n${REPORT}`)),
  )), `notes\n${REPORT}`)
  assert.equal(finalAgentText(transcriptOf(
    user('job'),
    assistant(handback('the handback')),
    user([toolResult]),
    meta('<system-reminder>be brief</system-reminder>'),
    meta([{ type: 'text', text: 'another reminder' }]),
  )), 'the handback')
  assert.equal(finalAgentText(transcriptOf(
    assistant(handback('job 1 handback')),
    user('job 2'),
    meta('<system-reminder>be brief</system-reminder>'),
    assistant({ type: 'text', text: 'job 2 text' }),
  )), 'job 2 text')
})

// wrong implementation: every user row that holds more than tool results taken as a job start, so what the harness puts in mid-job hides the job's own
// prompt; or every row with an origin left out, so a coordinator's message starts no job any more
test('a task notification or a compaction summary mid-job is not a job start: the prompt and the handback before it are still found', () => {
  const notices = {
    'a task notification': { type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: '<task-notification>\n<task-id>t1</task-id>\n</task-notification>' } },
    'a compaction summary': { type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from an earlier conversation.' } },
  }
  for (const [what, notice] of Object.entries(notices)) {
    const job = [user('job 1'), assistant({ type: 'text', text: 'job 1 text' }), user('job 2'), assistant({ type: 'text', text: 'reading' }), notice]
    assert.deepEqual(currentJob(transcriptOf(...job)), { prompt: 'job 2', final: 'reading' }, what)
    assert.deepEqual(currentJob(transcriptOf(...job, assistant({ type: 'text', text: 'graded' }))), { prompt: 'job 2', final: 'graded' }, what)
    assert.equal(finalAgentText(transcriptOf(user('job'), assistant(handback('mine')), user([toolResult]), notice, assistant({ type: 'text', text: 'noted' }))), 'mine', what)
    assert.equal(currentJob(transcriptOf(...job, coordinator('job 3'), notice)).prompt, 'job 3', what)
  }
})

test('null rows and null parts are skipped without throwing', () => {
  const transcript = transcriptOf(
    { type: 'user', message: null },
    'null',
    '42',
    { type: 'assistant', message: null },
    assistant(null, { type: 'text', text: 'before' }),
    assistant(null, { type: 'text', text: 'last words' }, undefined),
    { type: 'user', message: { content: [null, toolResult] } },
  )
  assert.doesNotThrow(() => finalAgentText(transcript))
  assert.equal(finalAgentText(transcript), 'last words')
})

const NOT_JSON_MESSAGE = 'section-team subagent-stop: skipped: the hook input is not JSON, so no REPORT was saved'
const noCwdMessage = id => `section-team subagent-stop: skipped: the hook input has no absolute cwd, so the ${id} REPORT was not saved`
const assertSystemMessage = (result, message, label = 'hook output') => {
  assert.equal(result.status, 0, label)
  assert.equal(result.stderr, '', label)
  assert.equal(result.stdout, JSON.stringify({ systemMessage: message }), label)
}

// The runs of the hook below are of sections in auto mode, whose hand-back was judged on its call: what a stop saves and says does not hang on the gate then.
// What the hook does with a hand-back that is made by the stop is in stop-handback.test.mjs.
const AUTO_STOP = { hook_event_name: 'SubagentStop', permission_mode: 'auto' }

test('hook end to end: a good run is silent, input that is not JSON gets one skipped line, a non-section event stays silent', () => {
  const dir = tempDir()
  const good = { ...AUTO_STOP, agent_type: 'section-team:docs', cwd: dir, last_assistant_message: '## REPORT · docs\nStatus: done\n' }
  const ok = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(good), encoding: 'utf8' })
  assert.equal(ok.status, 0)
  assert.equal(ok.stdout, '')
  assert.ok(existsSync(join(dir, '.team', 'reports')))
  for (const input of ['', 'not json']) {
    assertSystemMessage(spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' }), NOT_JSON_MESSAGE, JSON.stringify(input))
  }
  for (const input of ['{}', '{"agent_type":"general-purpose"}']) {
    const quiet = spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' })
    assert.equal(quiet.status, 0, input)
    assert.equal(quiet.stderr, '', input)
    assert.equal(quiet.stdout, '', input)
  }
})

test('a non-section event stays silent with or without a cwd, and saves nothing', () => {
  const dir = tempDir()
  for (const event of [{}, { agent_type: 'general-purpose' }, { agent_type: 'general-purpose', cwd: dir }, { cwd: dir }, { cwd: '.' }]) {
    const run = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify({ ...event, last_assistant_message: REPORT }), encoding: 'utf8' })
    assert.equal(run.status, 0, JSON.stringify(event))
    assert.equal(run.stderr, '', JSON.stringify(event))
    assert.equal(run.stdout, '', JSON.stringify(event))
  }
  assert.equal(existsSync(join(dir, '.team')), false)
})

test('a section event with no usable project dir prints one skipped line naming the section, and saves nothing', () => {
  const docsReport = '## REPORT · docs · 2026-10-12 14:32\nStatus: done\nJob: readme\n'
  const cases = [
    ['backend', { agent_type: 'section-team:backend', last_assistant_message: REPORT }],
    ['backend', { agent_type: 'section-team:backend', cwd: '', last_assistant_message: REPORT }],
    ['backend', { agent_type: 'section-team:backend', cwd: '.', last_assistant_message: REPORT }],
    ['docs', { agent_type: 'section-team:docs', last_assistant_message: docsReport }],
  ]
  for (const [id, event] of cases) {
    const input = JSON.stringify({ ...AUTO_STOP, ...event })
    assertSystemMessage(spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' }), noCwdMessage(id), input)
  }
})

test('a section event with a relative cwd writes nothing into the hook process folder', () => {
  const folder = tempDir()
  const input = JSON.stringify({ ...AUTO_STOP, agent_type: 'section-team:backend', cwd: '.', last_assistant_message: REPORT })
  const run = spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8', cwd: folder, env: process.env })
  assertSystemMessage(run, noCwdMessage('backend'))
  assert.deepEqual(readdirSync(folder), [], 'a REPORT was written into the hook process folder')
})


const UNGRADED = '## REPORT · backend · 2026-10-12 14:32\nStatus: done\nJob: login api\nChanged: src/api.mjs\nQuality: n/a (no code)\n'

test('in auto mode every section REPORT is saved, graded or not: the gate judged the hand-back on its call', () => {
  const dir = tempDir()
  const input = JSON.stringify({ ...AUTO_STOP, agent_type: 'section-team:backend', stop_hook_active: false, cwd: dir, last_assistant_message: UNGRADED })
  const run = spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' })
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '')
  assert.ok(existsSync(join(dir, '.team', 'reports')))
})

const UNGRADED_STATUS = '## REPORT · backend · 2026-10-12 14:32\nStatus: ungraded\nJob: login api\nChanged: src/api.mjs\nProblems: no Agent tool, so the reviewer gate could not run\n'
const runHook = event =>
  spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify({ ...AUTO_STOP, agent_type: 'section-team:backend', ...event }), encoding: 'utf8' })

test('a REPORT with Status: ungraded is saved, by the function and by the hook', () => {
  const dir = tempDir()
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: `notes\n${UNGRADED_STATUS}` }, NOW)
  assert.equal(readFileSync(file, 'utf8'), stamped(UNGRADED_STATUS))
  const dir2 = tempDir()
  const run = runHook({ cwd: dir2, last_assistant_message: UNGRADED_STATUS })
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '')
  const days = readdirSync(join(dir2, '.team', 'reports'))
  assert.equal(days.length, 1)
  const files = readdirSync(join(dir2, '.team', 'reports', days[0]))
  assert.equal(files.length, 1)
  assert.equal(readFileSync(join(dir2, '.team', 'reports', days[0], files[0]), 'utf8'), stamped(UNGRADED_STATUS))
})

test('a save that fails (the reports path is a file) prints one systemMessage line instead of failing silently', () => {
  const dir = tempDir()
  mkdirSync(join(dir, '.team'))
  writeFileSync(join(dir, '.team', 'reports'), 'a file where the reports folder should be')
  const run = runHook({ cwd: dir, last_assistant_message: REPORT })
  assert.equal(run.status, 0)
  assert.equal(run.stderr, '')
  assert.doesNotMatch(run.stdout, /\n/)
  const out = JSON.parse(run.stdout)
  assert.deepEqual(Object.keys(out), ['systemMessage'])
  assert.match(out.systemMessage, /^section-team subagent-stop: the REPORT was not saved: E[A-Z]+$/)
  assert.ok(!out.systemMessage.includes(dir), 'the message leaks the path')
})

// wrong implementation: the root worked out again in the REPORT's save, so it can differ from the record's when the git time shrinks between them
test('a project root the caller has worked out is the one the REPORT goes under; rootOf names none for other agents or no folder', () => {
  const [project, elsewhere] = [tempDir(), tempDir()]
  const e = { agent_type: 'section-team:backend', cwd: elsewhere, last_assistant_message: REPORT }
  assert.equal(saveFromEvent(e, NOW, {}, undefined, project), join(project, '.team', 'reports', '2026-10-12', '143205-backend.md'))
  assert.equal(existsSync(join(elsewhere, '.team')), false)
  assert.equal(saveFromEvent(e, NOW, {}, undefined, null), null)
  assert.deepEqual([rootOf({ agent_type: 'general-purpose', cwd: elsewhere }, {}), rootOf({ agent_type: 'section-team:backend' }, {}), rootOf(null, {})], [null, null, null])
  assert.equal(rootOf(e, {}), elsewhere)
})

test('CLAUDE_PROJECT_DIR picks where the REPORT is saved, not the event cwd', () => {
  const expected = project => join(project, '.team', 'reports', '2026-10-12', '143205-backend.md')
  const project = tempDir()
  const elsewhere = tempDir()
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: elsewhere, last_assistant_message: REPORT }, NOW, { CLAUDE_PROJECT_DIR: project })
  assert.equal(file, expected(project))
  assert.equal(existsSync(join(elsewhere, '.team')), false)
  const project2 = tempDir()
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', last_assistant_message: REPORT }, NOW, { CLAUDE_PROJECT_DIR: project2 }), expected(project2))
  const cwd = tempDir()
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', cwd, last_assistant_message: REPORT }, NOW, { CLAUDE_PROJECT_DIR: '' }), expected(cwd))
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', last_assistant_message: REPORT }, NOW, {}), null)
})

test('a relative or empty cwd saves nothing, never into the hook process folder', () => {
  // Run from a fresh folder, so a wrong save lands there and not in the repo that runs the tests.
  const original = process.cwd()
  const folder = tempDir()
  process.chdir(folder)
  try {
    const event = cwd => ({ agent_type: 'section-team:backend', cwd, last_assistant_message: REPORT })
    assert.equal(saveFromEvent(event(''), NOW, {}), null)
    assert.equal(saveFromEvent(event('.'), NOW, {}), null)
    assert.equal(saveFromEvent(event('.'), NOW, { CLAUDE_PROJECT_DIR: 'rel' }), null)
    assert.deepEqual(readdirSync(folder), [], 'a REPORT was written into the hook process folder')
  } finally {
    process.chdir(original)
  }
})

test('without CLAUDE_PROJECT_DIR a session in a repo subfolder saves at the repo root', () => {
  const root = tempDir()
  execFileSync('git', ['-C', root, 'init', '-q'])
  const sub = join(root, 'src')
  mkdirSync(sub)
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: sub, last_assistant_message: REPORT }, NOW, {})
  assert.equal(file, join(root, '.team', 'reports', '2026-10-12', '143205-backend.md'))
  assert.equal(existsSync(join(sub, '.team')), false)
})

test('with CLAUDE_PROJECT_DIR set, a section event without a cwd is not skipped: the hook saves the REPORT there', () => {
  const project = tempDir()
  const event = { permission_mode: 'auto', agent_type: 'section-team:backend', last_assistant_message: REPORT }
  assert.equal(skipNotice(event, { CLAUDE_PROJECT_DIR: project }), null)
  const run = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: project } })
  assert.equal(run.status, 0)
  assert.equal(run.stderr, '')
  assert.equal(run.stdout, '')
  assert.equal(readdirSync(join(project, '.team', 'reports')).length, 1)
})

const saveInMode = modeFileText => {
  const dir = tempDir()
  mkdirSync(join(dir, '.team'))
  writeFileSync(join(dir, '.team', 'mode.json'), modeFileText)
  return readFileSync(saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: REPORT }, NOW), 'utf8')
}

test('a saved REPORT names the mode of its project', () => {
  assert.equal(saveInMode('{"mode": "balanced"}'), stamped(REPORT, 'balanced'))
  assert.equal(saveInMode('{"mode": "max"}'), stamped(REPORT, 'max'))
  assert.equal(saveInMode('{"mode": "max", "autoInstallSkills": "yes"}'), stamped(REPORT, 'max'))
  assert.equal(saveInMode('{"mode": "lean"}'), stamped(REPORT, 'balanced'))
  // A section started by hand in a project switched off saves only where git ignores .team/ (a test below): the footer then says off.
})

test('a broken mode file still saves the REPORT, with the mode unknown', () => {
  assert.equal(saveInMode('{ not json'), stamped(REPORT, 'unknown'))
  assert.equal(saveInMode('{"mode": "turbo"}'), stamped(REPORT, 'unknown'))
})

test('a REPORT with no final line end keeps the stamp on its own line', () => {
  const dir = tempDir()
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: REPORT.trimEnd() }, NOW)
  assert.equal(readFileSync(file, 'utf8'), stamped(REPORT))
})

test('the stamp changes nothing a saved REPORT is parsed into', () => {
  assert.deepEqual(parseReport(stamped(REPORT)), parseReport(REPORT))
})

test('the plugin version is unknown when its file is missing, broken or names none', () => {
  const dir = tempDir()
  const broken = join(dir, 'plugin.json')
  const empty = join(dir, 'empty.json')
  writeFileSync(broken, '{ not json')
  writeFileSync(empty, '{}')
  assert.equal(pluginVersion(join(dir, 'missing.json')), 'unknown')
  assert.equal(pluginVersion(broken), 'unknown')
  assert.equal(pluginVersion(empty), 'unknown')
  assert.equal(pluginVersion(), VERSION)
})

// An off project whose .team/ git does not ignore: a saved REPORT would land in the user's tree, so nothing is written.
const OFF_UNIGNORED = 'section-team: this project is off and git does not ignore .team/, so no report was saved.'
const offRepo = ({ committed }) => {
  const dir = tempDir()
  execFileSync('git', ['-C', dir, 'init', '-q'])
  mkdirSync(join(dir, '.team'))
  writeFileSync(join(dir, '.team', 'mode.json'), '{"mode": "off"}')
  if (committed) {
    execFileSync('git', ['-C', dir, 'add', '-f', '.team/mode.json'])
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'team off'])
  } else {
    writeFileSync(join(dir, '.git', 'info', 'exclude'), '.team/\n')
  }
  return dir
}

test('an off project with a committed mode.json and no ignore for .team/ saves no REPORT and says so', () => {
  const dir = offRepo({ committed: true })
  const said = []
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: REPORT }, NOW, {}, line => said.push(line)), null)
  assert.deepEqual(said, [OFF_UNIGNORED])
  const input = JSON.stringify({ ...AUTO_STOP, agent_type: 'section-team:backend', cwd: dir, last_assistant_message: REPORT })
  assertSystemMessage(spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' }), OFF_UNIGNORED)
  assert.equal(existsSync(join(dir, '.team', 'reports')), false)
  assert.equal(execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }), '', 'the tree stays clean')
})

test('an off project whose .team/ git ignores still saves the REPORT with the off footer, and says nothing', () => {
  const dir = offRepo({ committed: false })
  const said = []
  const file = saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: REPORT }, NOW, {}, line => said.push(line))
  assert.equal(readFileSync(file, 'utf8'), stamped(REPORT, 'off'))
  assert.deepEqual(said, [])
})

test('an off project outside git counts as not ignored, so nothing is saved', () => {
  const dir = tempDir()
  mkdirSync(join(dir, '.team'))
  writeFileSync(join(dir, '.team', 'mode.json'), '{"mode": "off"}')
  const said = []
  assert.equal(saveFromEvent({ agent_type: 'section-team:backend', cwd: dir, last_assistant_message: REPORT }, NOW, {}, line => said.push(line)), null)
  assert.deepEqual(said, [OFF_UNIGNORED])
})
