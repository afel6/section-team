import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { modeRecordDir, modeRecordFile } from '../hooks/lib/mode-record.mjs'
import { check } from '../hooks/pre-tool-use.mjs'
import { startContext } from '../hooks/session-start.mjs'
import {
  FAIL_CLOSED, MINUTE_MS, REVIEWER, SCRIPT, SESSION, STOP_SCRIPT, UNCITED, gradeAsk, hookEnv, inputOf, packetRepo, reviewFrom, runHook, sessionWith, spawnIn,
  stopOf, tempDir, verdict, worktreePacket,
} from './agent-calls.mjs'
import { decisionOf } from './decision.mjs'
import { FINISHED, WORKING } from './session-layout.mjs'

// The Agent entry of hooks.json: its own fail-closed run of pre-tool-use.mjs, and its rule of one working head per builder type in a session.

const RESERVATION_TTL_MS = 120 * 1000 // the spec's time to live for a reservation no head took up
const CONCURRENT_SPAWNS = 6
const BUDGET_RUNS = 20
const BUDGET_MEDIAN_MS = 1500 // the bound the job sets for the Agent entry's median, under its 5 s limit

// The same run, not waiting: two of them in flight at once are two Agent calls of one message.
function runHookLater(input, home) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, FAIL_CLOSED], { env: hookEnv(home) })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, stdout, stderr }))
    child.stdin.end(inputOf(input))
  })
}

const HANDED_BACK = [
  { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_h', name: 'SubagentHandback', input: { message: 'done' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_h', content: 'ok' }] } },
]

const headsFolder = home => join(home, '.claude', 'section-team', 'heads')
const reservationFile = (home, type) => join(headsFolder(home), `${SESSION}.${type}.json`)
// A reservation an earlier Agent call left, as the spec names it: { tool_use_id, at }.
function reserve(home, type, at, tool_use_id = 'toolu_old') {
  mkdirSync(headsFolder(home), { recursive: true })
  writeFileSync(reservationFile(home, type), JSON.stringify({ tool_use_id, at }))
}

const LIVE_ID = 'a7f3c9e1'

// What both one-per-type refusals tell the caller to do. wrong implementation: this job sent to the working head, which has one of its own
const nextJob = id => `Wait for that section's hand-back, then start a new Agent call for this job; SendMessage ${id} only to continue the job it has.`

// wrong implementation: no one-per-type rule, one keyed on the caller's agent_type instead of tool_input, or one after the early return that skips the supervisor
test('a second head of a builder type already working in the session is refused for any caller, and the reason names the working head', () => {
  const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: WORKING } })
  for (const caller of [undefined, 'section-team:backend', 'section-team:testing']) {
    const v = verdict(spawnIn(where, 'section-team:docs', { caller }))
    assert.equal(decisionOf(v), 'deny', String(caller))
    assert.equal(v.reason, `section-team: a docs section is already working in this session (agent id ${LIVE_ID}), so a second one was not started. ${nextJob(LIVE_ID)} If that head was killed, a new one can start in 60 minutes.`)
  }
  const run = runHook(spawnIn(where, 'section-team:docs'), tempDir())
  assert.equal(decisionOf(run), 'deny')
  assert.ok(JSON.parse(run.stdout).hookSpecificOutput.permissionDecisionReason.includes(LIVE_ID), run.stdout)
})

// wrong implementation: a head whose transcript is not written yet, or cannot be read, counts as finished
test('a head of the type whose transcript is not there yet counts as working', () => {
  const where = sessionWith({ b2c4: { type: 'section-team:docs' } })
  assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs'))), 'deny')
})

// wrong implementation: denies on any meta file of the type, finished or not
test('a finished head of the same type does not block a new one, whether it ended on text or on an accepted hand-back', () => {
  for (const rows of [FINISHED, HANDED_BACK]) {
    const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows } })
    assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs'))), 'allow')
  }
})

// wrong implementation: one working head in all, whatever its type
test('builder heads of different types run side by side', () => {
  const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: WORKING } })
  for (const type of ['section-team:backend', 'section-team:frontend']) assert.equal(decisionOf(verdict(spawnIn(where, type))), 'allow', type)
})

// wrong implementation: the meta-file scan alone, which two spawns in one message both pass before either head exists
test('two spawns of one builder type in one message: exactly one is allowed', { timeout: 5 * MINUTE_MS }, async () => {
  const where = sessionWith()
  const home = tempDir()
  const runs = await Promise.all(['toolu_a', 'toolu_b'].map(id => runHookLater(spawnIn(where, 'section-team:docs', { id }), home)))
  assert.deepEqual(runs.map(decisionOf).sort(), ['allow', 'deny'])
})

// wrong implementation: an expired reservation taken over without the type's lock, so a caller that moved a newer reservation away
// puts it back over the one a third caller made meanwhile, and two heads of the type start
test(`${CONCURRENT_SPAWNS} spawns of one builder type at once over an expired reservation: exactly one is allowed`, { timeout: 5 * MINUTE_MS }, async () => {
  const where = sessionWith()
  const home = tempDir()
  reserve(home, 'docs', Date.now() - RESERVATION_TTL_MS - MINUTE_MS / 2)
  const ids = Array.from({ length: CONCURRENT_SPAWNS }, (_, i) => `toolu_${i}`)
  const runs = await Promise.all(ids.map(id => runHookLater(spawnIn(where, 'section-team:docs', { id }), home)))
  assert.deepEqual(runs.map(decisionOf).sort(), ['allow', ...Array(CONCURRENT_SPAWNS - 1).fill('deny')])
})

// A lock file on a type's reservation, as a run leaves it while it reads and changes the reservation; ageMs back from now.
function lockFor(home, ageMs, suffix = '.lock') {
  mkdirSync(headsFolder(home), { recursive: true })
  const file = `${reservationFile(home, 'docs')}${suffix}`
  writeFileSync(file, '')
  const then = (Date.now() - ageMs) / 1000
  utimesSync(file, then, then)
  return file
}

// wrong implementation: a lock a stopped run left is never given up (nor the lock on giving one up), so the type stays blocked for the
// session; or a lock a run holds now is broken, so two runs change one reservation at once
test("a reservation's lock that a stopped run left is given up; one a run holds now refuses the spawn", { timeout: 5 * MINUTE_MS }, () => {
  const where = sessionWith()
  const left = tempDir()
  const lock = lockFor(left, MINUTE_MS)
  assert.equal(decisionOf(runHook(spawnIn(where, 'section-team:docs'), left)), 'allow')
  assert.equal(existsSync(lock), false)
  const breaking = tempDir()
  lockFor(breaking, MINUTE_MS)
  lockFor(breaking, MINUTE_MS, '.lock.break')
  assert.equal(decisionOf(runHook(spawnIn(where, 'section-team:docs'), breaking)), 'allow')
  const held = tempDir()
  lockFor(held, 0)
  assert.equal(decisionOf(runHook(spawnIn(where, 'section-team:docs'), held)), 'deny')
  assert.equal(existsSync(reservationFile(held, 'docs')), false)
})

// wrong implementation: the reservation looked at before its lock is taken and not again under it, so the spawn that waited takes the type over from
// the one that held the lock (or breaks on its file), which two spawns at once show only when their runs happen to meet
test('a spawn that waited for the lock looks at the reservation again under it: one made meanwhile refuses it and stays', t => {
  const where = sessionWith()
  const home = tempDir()
  const lock = lockFor(home, 0)
  const wait = t.mock.method(Atomics, 'wait', () => { // the pause between two tries at the lock: in the first, the run that holds it finishes
    if (wait.mock.callCount() > 0) return 'timed-out'
    reserve(home, 'docs', Date.now(), 'toolu_first')
    rmSync(lock)
    return 'timed-out'
  })
  const v = verdict(spawnIn(where, 'section-team:docs'), home)
  assert.equal(wait.mock.callCount(), 1, 'the spawn waited once')
  assert.equal(decisionOf(v), 'deny')
  assert.match(v.reason, /^section-team: another docs section is being started in this session, so a second one was not\. .* try again in \d+ s\.$/)
  assert.equal(JSON.parse(readFileSync(reservationFile(home, 'docs'), 'utf8')).tool_use_id, 'toolu_first')
  assert.equal(existsSync(lock), false)
})

// wrong implementation: an event whose transcript path is not absolute is not checked, so its spawn takes no reservation
test('an Agent call whose transcript path is relative still reserves its builder type', () => {
  const where = { session_id: SESSION, transcript_path: `${SESSION}.jsonl`, cwd: tempDir() }
  const home = tempDir()
  assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs'), home)), 'allow')
  assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs', { id: 'toolu_second' }), home)), 'deny')
})

// wrong implementation: no expiry, so a spawn that never started (refused by another hook, cancelled) blocks its type for the session;
// or an expired reservation is let through without being taken, so a third spawn passes too
test('a reservation older than 120 s with no head behind it lets one new head start; a younger one does not', () => {
  const where = sessionWith()
  const stale = tempDir()
  reserve(stale, 'docs', Date.now() - RESERVATION_TTL_MS - MINUTE_MS / 2)
  assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs'), stale)), 'allow')
  assert.equal(JSON.parse(readFileSync(reservationFile(stale, 'docs'), 'utf8')).tool_use_id, 'toolu_new')
  assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs', { id: 'toolu_third' }), stale)), 'deny')
  const young = tempDir()
  reserve(young, 'docs', Date.now() - MINUTE_MS)
  assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs'), young)), 'deny')
})

// What the refusal for a reservation says, with this many seconds left of it.
const startingReason = seconds => [
  'section-team: another docs section is being started in this session, so a second one was not.', nextJob('its agent id (that Agent call returns it)'),
  `If that start did not go through, try again in ${seconds} s.`,
].join(' ')

// wrong implementation: no way out named for a start that never happened, so the caller waits for a hand-back that never comes; or the seconds rounded down,
// or counted from now, so a caller tries too early or too late
test('the refusal for a reservation says in how many seconds a new head can start if that start did not go through', t => {
  const where = sessionWith()
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const [age, seconds] of [[0, 120], [45_500, 75], [60_000, 60], [RESERVATION_TTL_MS - 1, 1]]) {
    const home = tempDir()
    reserve(home, 'docs', now - age)
    assert.equal(verdict(spawnIn(where, 'section-team:docs'), home).reason, startingReason(seconds))
  }
})

// wrong implementation: a reservation blocks until it expires even when the head it was taken for has finished
test('a young reservation whose head has finished lets a new head start', () => {
  const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: FINISHED, toolUseId: 'toolu_old' } })
  const home = tempDir()
  reserve(home, 'docs', Date.now(), 'toolu_old')
  assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs'), home)), 'allow')
})

// wrong implementation: the Agent entry fails open on its own error, like the other tools
test('on the Agent entry, live-head state that cannot be read refuses the call', () => {
  // A file where the subagents folder goes cannot be listed (a missing folder is a session with no subagent yet).
  const unlisted = sessionWith()
  rmSync(join(unlisted.cwd, SESSION, 'subagents'), { recursive: true })
  writeFileSync(join(unlisted.cwd, SESSION, 'subagents'), 'not a folder')
  assert.equal(decisionOf(runHook(spawnIn(unlisted, 'section-team:docs'), tempDir())), 'deny')
  const blocked = tempDir()
  mkdirSync(join(blocked, '.claude', 'section-team'), { recursive: true })
  writeFileSync(headsFolder(blocked), 'not a folder')
  assert.equal(decisionOf(runHook(spawnIn(sessionWith(), 'section-team:docs'), blocked)), 'deny')
})

// wrong implementation: the call let through with no reservation, so two spawns in one message both pass; or a refusal that names neither the folder nor
// what to do about it, so no builder starts and nobody knows why. A file where a folder goes stands for one that cannot be written.
test('a heads folder that cannot be written refuses the call, and the reason names the folder, the error and what to do', () => {
  const [inPlace, above] = [tempDir(), tempDir()]
  mkdirSync(join(inPlace, '.claude', 'section-team'), { recursive: true })
  writeFileSync(headsFolder(inPlace), 'not a folder')
  mkdirSync(join(above, '.claude'))
  writeFileSync(join(above, '.claude', 'section-team'), 'not a folder')
  for (const home of [inPlace, above]) {
    const run = runHook(spawnIn(sessionWith(), 'section-team:docs'), home)
    assert.equal(decisionOf(run), 'deny')
    const [start, end] = JSON.parse(run.stdout).hookSpecificOutput.permissionDecisionReason.split(headsFolder(home))
    assert.equal(start, 'section-team: the docs section was not started: no reservation can be kept in ')
    assert.match(end, /^ \((?:EEXIST|ENOTDIR|ENOENT)\)\. /)
    assert.ok(end.endsWith('). Make that folder writable (or, while it is not there, the one above it), then start the section again.'), end)
  }
})

// wrong implementation: a meta file that is written half, or cannot be read, is skipped, so its head is not known to be working
test('on the Agent entry, a meta file written half, or one that cannot be read, beside a working transcript refuses the call', () => {
  const where = sessionWith({ aa: { type: 'section-team:docs', rows: WORKING } })
  const meta = join(where.cwd, SESSION, 'subagents', 'agent-aa.meta.json')
  writeFileSync(meta, '{"agentType":"section-team:do')
  assert.equal(decisionOf(runHook(spawnIn(where, 'section-team:docs'), tempDir())), 'deny')
  rmSync(meta)
  mkdirSync(meta)
  assert.equal(decisionOf(runHook(spawnIn(where, 'section-team:docs'), tempDir())), 'deny')
})

const inBackground = e => ({ ...e, tool_input: { ...e.tool_input, run_in_background: true } })

// wrong implementation: the section rules run first, so a section's backgrounded spawn is refused for running in the background and
// not told which head works; or the reservation is taken before them, so a call they refuse still holds its type
test("a section's backgrounded spawn of a working or reserved builder type is refused with the one-per-type reason; a call another rule refuses reserves nothing", () => {
  const caller = 'section-team:backend'
  const working = verdict(inBackground(spawnIn(sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: WORKING } }), 'section-team:docs', { caller })))
  assert.equal(decisionOf(working), 'deny')
  assert.ok(working.reason.includes(LIVE_ID), working.reason)
  const reserved = tempDir()
  reserve(reserved, 'docs', Date.now())
  const starting = verdict(inBackground(spawnIn(sessionWith(), 'section-team:docs', { caller })), reserved)
  assert.equal(decisionOf(starting), 'deny')
  assert.match(starting.reason, /^section-team: another docs section is being started in this session, /)
  const home = tempDir()
  const refused = verdict(inBackground(spawnIn(sessionWith(), 'section-team:docs', { caller })), home)
  assert.equal(decisionOf(refused), 'deny')
  assert.ok(refused.reason.includes('run_in_background: false'), refused.reason)
  assert.equal(existsSync(reservationFile(home, 'docs')), false)
})

// wrong implementation: input that is not a JSON object gets the fail-open line on the Agent entry too
test('on the Agent entry, input that is not a JSON object refuses the call', () => {
  for (const input of ['', 'not json', 'null', '5', '"text"', '[]', '[1]']) {
    const run = runHook(input, tempDir())
    assert.equal(decisionOf(run), 'deny', input)
    assert.equal(run.stderr, '', input)
  }
})

// wrong implementation: a broad rule that every spawn must name a section-team builder, or the one-per-type rule applied to helpers and other agents,
// or the reviewer counted as a builder type (its spawn then takes a reservation, or is refused while another reviewer works).
// The reviewer spawn is the same call with a VALID packet citation, from the packet's checkout but in the session where the head works.
test('Agent calls that start no builder head are never refused by the one-per-type rule and reserve nothing, while a head works', () => {
  const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: WORKING } })
  const { repo, line } = packetRepo()
  const spawn = (type, caller) => (type === REVIEWER ? { ...spawnIn(where, type, { caller }), cwd: repo, tool_input: { description: 'a job', prompt: gradeAsk(line), subagent_type: REVIEWER } } : spawnIn(where, type, { caller }))
  const home = tempDir()
  for (const caller of [undefined, 'section-team:coder', 'section-team:reviewer', 'section-team:scout', 'section-team:docs', 'Explore']) {
    for (const type of ['Explore', 'general-purpose', undefined, 'section-team:coder', REVIEWER, 'section-team:scout', 'docs', 'section-team:ai-engineer']) {
      assert.equal(decisionOf(verdict(spawn(type, caller), home)), 'allow', `${caller} -> ${type}`)
    }
  }
  assert.equal(existsSync(headsFolder(home)), false)
  for (const type of ['Explore', 'general-purpose', undefined, REVIEWER]) assert.equal(decisionOf(runHook(spawn(type), home)), 'allow', String(type))
  assert.equal(existsSync(headsFolder(home)), false)
})

// Every child process the hook starts is written to CT_CHILD_LOG: this preload swaps the child_process functions before the hook loads.
const WATCH_CHILDREN = `data:text/javascript,${encodeURIComponent([
  "import { syncBuiltinESMExports } from 'node:module'",
  "import { appendFileSync } from 'node:fs'",
  "const cp = process.getBuiltinModule('node:child_process')",
  "for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {",
  '  const real = cp[name]',
  "  cp[name] = (...args) => { appendFileSync(process.env.CT_CHILD_LOG, name + ' ' + String(args[0]) + '\\n'); return real(...args) }",
  '}',
  'syncBuiltinESMExports()',
].join('\n'))}`
const watched = (input, log, args) => runHook(input, tempDir(), { node: ['--import', WATCH_CHILDREN], env: { CT_CHILD_LOG: log }, args })
const GRADED_REPORT = 'notes\n## REPORT · backend · 2026-12-21 10:00\nStatus: done\nJob: api\nChanged: src/api.mjs\nQuality: 9/10 (reviewer, 0 fix rounds)\n'

// wrong implementation: the Agent entry still runs guardNotice and ensureScratch, or looks up the project root with git, or the reviewer
// check works out the checkout's tree again with git, or asks git for a checkout's common dir, or the mode is read with readMode
test('the Agent entry starts no process and makes no .team folder, for the supervisor, a section, a helper and a reviewer spawn', () => {
  // The watch works: a hand-back's gate looks up the project root with git on the other entry.
  const control = join(tempDir(), 'control.log')
  const handback = { agent_type: 'section-team:backend', tool_name: 'SubagentHandback', tool_input: { message: GRADED_REPORT }, cwd: tempDir() }
  watched(handback, control, [])
  assert.match(readFileSync(control, 'utf8'), /\S/)
  const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: FINISHED } })
  const log = join(tempDir(), 'agent.log')
  const { repo, line } = packetRepo()
  const { worktree, line: worktreeLine } = worktreePacket()
  const calls = [
    spawnIn(where, 'section-team:docs'), spawnIn(where, 'section-team:coder', { caller: 'section-team:backend' }), spawnIn(where, 'Explore', { caller: 'section-team:coder' }),
    reviewFrom(repo, gradeAsk(line)), reviewFrom(repo, gradeAsk(line), { caller: 'section-team:backend' }),
    // Across checkouts of one repository: the .git file and the commondir file are read, never git asked.
    reviewFrom(repo, gradeAsk(worktreeLine)), reviewFrom(worktree, gradeAsk(line)),
    // The project's mode is read from its file: git is asked neither for the project root nor whether it tracks a Max.
    reviewFrom(projectWith(OFF), UNCITED), { ...spawnIn(where, 'section-team:docs'), cwd: projectWith('{"mode":"max"}') },
  ]
  for (const [i, e] of calls.entries()) assert.equal(decisionOf(watched({ ...e, tool_use_id: `toolu_${i}` }, log, [FAIL_CLOSED])), 'allow', JSON.stringify(e.tool_input))
  assert.equal(existsSync(log), false, existsSync(log) ? readFileSync(log, 'utf8') : '')
  assert.equal(readdirSync(where.cwd).includes('.team'), false)
})

const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// wrong implementation: slow work left on the Agent entry (git calls, the memory guard's process listing)
test(`the Agent entry's median over ${BUDGET_RUNS} runs stays under ${BUDGET_MEDIAN_MS} ms`, { timeout: 10 * MINUTE_MS }, t => {
  const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: FINISHED } })
  const home = tempDir()
  const times = []
  for (let i = 0; i < BUDGET_RUNS; i++) {
    rmSync(join(home, '.claude'), { recursive: true, force: true })
    const start = performance.now()
    const run = runHook(spawnIn(where, 'section-team:docs', { id: `toolu_${i}` }), home)
    times.push(performance.now() - start)
    assert.equal(decisionOf(run), 'allow', `run ${i}`)
  }
  const ms = median(times)
  t.diagnostic(`Agent entry median ${ms.toFixed(0)} ms, slowest ${Math.max(...times).toFixed(0)} ms, over ${BUDGET_RUNS} runs`)
  assert.ok(ms < BUDGET_MEDIAN_MS, `median ${ms.toFixed(0)} ms`)
})

// wrong implementation: slow work on the reviewer check (git calls, reading the packet's files)
test(`a reviewer spawn on the Agent entry: the median over ${BUDGET_RUNS} runs stays under ${BUDGET_MEDIAN_MS} ms`, { timeout: 10 * MINUTE_MS }, t => {
  const { repo, line } = packetRepo()
  const home = tempDir()
  const times = []
  for (let i = 0; i < BUDGET_RUNS; i++) {
    const start = performance.now()
    const run = runHook(reviewFrom(repo, gradeAsk(line), { id: `toolu_${i}` }), home)
    times.push(performance.now() - start)
    assert.equal(decisionOf(run), 'allow', `run ${i}: ${run.stdout}`)
  }
  const ms = median(times)
  t.diagnostic(`reviewer spawn median ${ms.toFixed(0)} ms, slowest ${Math.max(...times).toFixed(0)} ms, over ${BUDGET_RUNS} runs`)
  assert.ok(ms < BUDGET_MEDIAN_MS, `median ${ms.toFixed(0)} ms`)
})

const GIT_USER = ['-c', 'user.name=packet', '-c', 'user.email=packet@local']
const gitIn = (dir, ...args) => execFileSync('git', ['-C', dir, ...GIT_USER, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
// A repository with one empty commit whose .team/mode.json holds this text; none when it is null.
function projectWith(modeText) {
  const repo = tempDir()
  gitIn(repo, 'init', '-q')
  gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'one')
  mkdirSync(join(repo, '.team'))
  if (modeText !== null) writeFileSync(join(repo, '.team', 'mode.json'), modeText)
  return repo
}
const OFF = '{"mode":"off"}'
const BOTH = { allowed: ['allow', 'allow'], refused: ['deny', 'deny'] }
// The decisions on the two calls the rules refuse, in a session of this project: a reviewer with no Packet line, and a second backend head beside a
// working one. started is the mode the session's record holds; none when the project was off as it started, or when home has the record already.
function bothRules(project, { caller, started, cwd = project, home = tempDir() } = {}) {
  mkdirSync(modeRecordDir(home), { recursive: true })
  if (started !== undefined) writeFileSync(modeRecordFile(home, SESSION), JSON.stringify({ mode: started }))
  const where = { ...sessionWith({ [LIVE_ID]: { type: 'section-team:backend', rows: WORKING } }), cwd }
  const decisions = [REVIEWER, 'section-team:backend'].map(type => decisionOf(check(spawnIn(where, type, { caller }), { CLAUDE_PROJECT_DIR: project }, home)))
  assert.equal(existsSync(headsFolder(home)), false, 'neither call reserves a builder type')
  return decisions
}

// wrong implementation: the rules skipped for every caller, or for one with no agent_type only
test('in a project that is off, a caller that is no section-team agent gets neither the packet rule nor the one-head rule; a section keeps both', () => {
  const off = projectWith(OFF)
  for (const caller of [undefined, 'general-purpose']) assert.deepEqual(bothRules(off, { caller }), BOTH.allowed, String(caller))
  for (const caller of ['section-team:backend', 'section-team:coder']) assert.deepEqual(bothRules(off, { caller }), BOTH.refused, caller)
})

// wrong implementation: a session with no mode record taken for one in a project that is off, or a file that cannot be read taken for off
test('the supervisor keeps both rules in a project that is on, has no mode file or one that cannot be read, or was switched off in mid-session', () => {
  for (const text of ['{"mode":"balanced"}', '{"mode":"max"}', null, '{"mode":"off"', '["off"]', '{"mode":"of"}']) {
    assert.deepEqual(bothRules(projectWith(text)), BOTH.refused, String(text))
  }
  const folder = projectWith(null)
  mkdirSync(join(folder, '.team', 'mode.json'))
  assert.deepEqual(bothRules(folder), BOTH.refused, 'a folder named mode.json')
  const off = projectWith(OFF)
  for (const started of ['balanced', 'max', 'lean', 'a record that is not valid']) {
    assert.deepEqual(bothRules(off, { started }), BOTH.refused, `started in ${started}`)
  }
})

// wrong implementation: the mode record kept by a session start in the off project, so the supervisor stays under both rules after /compact or a resume
test('a session switched off in mid-session keeps both rules until its next session start, and has them again as soon as it is switched back on', () => {
  for (const source of ['compact', 'resume']) {
    const project = projectWith('{"mode":"balanced"}')
    const home = tempDir()
    startContext(project, home, {}, SESSION, { source: 'startup' })
    writeFileSync(join(project, '.team', 'mode.json'), OFF)
    assert.deepEqual(bothRules(project, { home }), BOTH.refused, `off, before the ${source}`)
    startContext(project, home, {}, SESSION, { source })
    assert.deepEqual(bothRules(project, { home }), BOTH.allowed, `off, after the ${source}`)
    writeFileSync(join(project, '.team', 'mode.json'), '{"mode":"balanced"}')
    assert.deepEqual(bothRules(project, { home }), BOTH.refused, `on again after the ${source}`)
  }
})

// wrong implementation: the mode file looked for in the call's working folder, or beside the nearest .git entry alone, where a linked worktree has none
test("off is read from the mode file of the session's project, also from a folder below its top or a linked worktree, not from where the call is made", () => {
  const [off, on] = [projectWith(OFF), projectWith('{"mode":"balanced"}')]
  const below = join(off, 'src', 'deep')
  mkdirSync(below, { recursive: true })
  const worktree = join(tempDir(), 'linked')
  gitIn(off, 'worktree', 'add', '-q', '--detach', worktree)
  for (const project of [below, worktree]) assert.deepEqual(bothRules(project), BOTH.allowed, project)
  assert.deepEqual(bothRules(off, { cwd: on }), BOTH.allowed, 'called from a project that is on')
  assert.deepEqual(bothRules(on, { cwd: off }), BOTH.refused, 'called from a project that is off')
})

// wrong implementation: no release, so the next head of the type waits for the expiry; or a release by type alone, which can drop the
// reservation a newer spawn of that type took after this head finished
test("a builder head that stops gives up its own reservation; another head's stop and an internal stop with no type leave it", () => {
  const where = sessionWith({
    [LIVE_ID]: { type: 'section-team:docs', rows: FINISHED, toolUseId: 'toolu_mine' },
    d5e6: { type: 'section-team:docs', rows: FINISHED, toolUseId: 'toolu_other' },
  })
  const home = tempDir()
  reserve(home, 'docs', Date.now(), 'toolu_mine')
  for (const [agent, type] of [['d5e6', 'section-team:docs'], [LIVE_ID, '']]) {
    const run = stopOf(where, home, agent, type)
    assert.equal(run.status, 0)
    assert.equal(run.stdout, '')
    assert.equal(existsSync(reservationFile(home, 'docs')), true, `${agent} ${type}`)
  }
  const run = stopOf(where, home, LIVE_ID, 'section-team:docs')
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '')
  assert.equal(existsSync(reservationFile(home, 'docs')), false)
})

// wrong implementation: a stop that finds no meta file (a session that keeps no transcripts) gives up nothing, so the next head waits for the expiry; or
// it gives up another type's reservation
test('a builder head with no meta file gives up the reservation of its type when it stops, and no other', () => {
  const bare = sessionWith()
  rmSync(join(bare.cwd, SESSION), { recursive: true })
  for (const where of [sessionWith(), bare]) {
    const home = tempDir()
    for (const type of ['docs', 'backend']) reserve(home, type, Date.now())
    const run = stopOf(where, home, LIVE_ID, 'section-team:docs')
    assert.deepEqual([run.status, run.stdout], [0, ''])
    assert.deepEqual(['docs', 'backend'].map(type => existsSync(reservationFile(home, type))), [false, true])
    assert.equal(decisionOf(verdict(spawnIn(where, 'section-team:docs'), home)), 'allow')
  }
})

// The same stop, not waiting, so the test can hold the type's lock while it runs.
function stopLater(where, home, agent_id, agent_type) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [STOP_SCRIPT], { env: hookEnv(home) })
    let stdout = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, stdout }))
    child.stdin.end(JSON.stringify({ ...where, hook_event_name: 'SubagentStop', permission_mode: 'auto', agent_id, agent_type, stop_hook_active: false }))
  })
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// wrong implementation: release() tests the reservation and removes it with no lock (it removes while another run holds the lock), or tests it
// before taking the lock and removes it inside (it removes the reservation a newer spawn took while it waited)
test("a stopping head's release waits for the type's lock and tests the reservation again once it holds it", { timeout: 60 * 1000 }, async () => {
  const where = sessionWith({ [LIVE_ID]: { type: 'section-team:docs', rows: FINISHED, toolUseId: 'toolu_mine' } })
  const home = tempDir()
  reserve(home, 'docs', Date.now(), 'toolu_mine')
  const file = reservationFile(home, 'docs')
  const lock = `${file}.lock`
  writeFileSync(lock, '') // another run holds the lock
  let exited = false
  const stopping = stopLater(where, home, LIVE_ID, 'section-team:docs').then(run => { exited = true; return run })
  await sleep(1500) // far longer than a hook takes to start, and under the 2 s a run waits for a lock
  assert.equal(exited, false, 'the stop finished while another run held the lock')
  assert.equal(existsSync(file), true, 'the reservation was removed while another run held the lock')
  // Meanwhile a newer Agent call took the type: written as claim() writes it, under the lock this test holds.
  writeFileSync(file, JSON.stringify({ tool_use_id: 'toolu_new', at: Date.now() }))
  rmSync(lock)
  const run = await stopping
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).tool_use_id, 'toolu_new', "the newer call's reservation was removed")
  assert.equal(existsSync(lock), false)
})
