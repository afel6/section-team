import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assembleBrief } from '../hooks/lib/brief.mjs'
import { GIT_BUDGET_MS } from '../hooks/lib/deadline.mjs'
import { readRecord } from '../hooks/lib/mode-record.mjs'
import { decisionOf } from './decision.mjs'
import { hangingGit } from './hanging-git.mjs'

// Session start, the pre-tool hook and the stop hook have 10 s, and ask git several questions in a row: all of them together, and every other process
// they wait for, get the time of one clock (deadline.mjs), so a git that does not answer costs an answer and never the hook. What they then say is judged
// here: session start still gives its brief, and a hand-back is still judged, on its call or at the stop.

const { CLAUDE_PROJECT_DIR: _project, CLAUDE_CODE_EXECPATH: _cli, SECTION_TEAM_PLAN_FILE: _plan, SECTION_TEAM_MEMORY_LIMIT_MB: _limit, ...HOOK_ENV } = process.env
const SESSION = 'sid-clock'
const MINUTE_MS = 60_000
const MAX_UNVERIFIED = 'git did not say in time whether this repo committed .team/mode.json, which asks for Max (about 10× usage), so this session starts in Balanced; it moves to Max at a later prompt if git shows the file is your own'

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-clock-')))
  made.push(dir)
  return dir
}
const put = (dir, path, text) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}
// A repository that commits a mode file asking for Max, with a plan and section memory git would have to vouch for.
function repo() {
  const dir = tempDir()
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=clock', '-c', 'user.email=clock@local', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  put(dir, '.team/mode.json', '{"mode":"max"}\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  put(dir, '.team/notes/plan.md', '# Plan\n')
  mkdirSync(join(dir, '.claude', 'agent-memory-local'), { recursive: true })
  return dir
}

const hookFile = name => fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url))
const TIMEOUT_MS = 10 * 10_000 // ten times the hooks' own limit: it only catches a hang, so a loaded machine cannot fail a test
const run = (name, event, home, env, node = []) =>
  spawnSync(process.execPath, [...node, hookFile(name)], { input: JSON.stringify(event), encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home, ...env }, timeout: TIMEOUT_MS })
const outputOf = result => {
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}
const startOf = cwd => ({ session_id: SESSION, cwd, hook_event_name: 'SessionStart', source: 'startup' })
const UNGRADED = '## REPORT · backend · 2026-12-23 12:00\nStatus: done\nJob: api\nChanged: src/api.mjs\n'
const callOf = (cwd, tool_name, tool_input) => ({
  session_id: SESSION, transcript_path: join(cwd, `${SESSION}.jsonl`), cwd, hook_event_name: 'PreToolUse', agent_id: 'aclock1', agent_type: 'section-team:backend',
  tool_name, tool_input, tool_use_id: 'toolu_clock',
})

// The time the hung calls ran, all of them together: each is killed at the time that is left, so it cannot pass the budget. The hook's own time is not
// asserted, since a loaded machine would fail it.
function assertWithinBudget(hung) {
  const ran = hung.calls()
  assert.ok(ran.length >= 1, 'the hook asked git')
  assert.ok(ran.reduce((sum, ms) => sum + ms, 0) <= GIT_BUDGET_MS, `hung git calls ran ${ran} ms, over the ${GIT_BUDGET_MS} ms budget`)
}

// wrong implementation: no clock, so each question to git runs to its own 5 s cap and the hook is killed with no brief; or a check that ran out of time
// read as "git tracks no mode file", so a Max that came with the repository runs, and is recorded, as the user's own choice
test('with a git that never answers, session start gives the Balanced brief, says why Max was not taken, and leaves out the plan git did not vouch for', { timeout: 5 * MINUTE_MS }, () => {
  const [dir, home] = [repo(), tempDir()]
  const hung = hangingGit(tempDir(), HOOK_ENV)
  hung.warm()
  const { systemMessage, hookSpecificOutput } = outputOf(run('session-start', startOf(dir), home, hung.env))
  const context = hookSpecificOutput.additionalContext
  assert.ok(context.startsWith(`${assembleBrief('balanced')}\n\n`), context.slice(0, 200))
  assert.ok(context.includes(`\n- ${MAX_UNVERIFIED}.\n`), 'the supervisor is told too')
  assert.ok(systemMessage.includes(MAX_UNVERIFIED), systemMessage)
  assert.ok(!context.includes('`.team/notes/plan.md` exists'), 'a plan git did not vouch for stays out')
  assert.equal(readRecord(home, SESSION), 'balanced')
  assertWithinBudget(hung)
})

// wrong implementation: no clock, so the hook is killed before the gate runs and the hand-back goes through; or a hand-back let through when git
// cannot say whether the mode file is the user's
test('with a git that never answers, a hand-back with no grade is still refused, by the stricter gate the mode file asks for', { timeout: 5 * MINUTE_MS }, () => {
  const [dir, home] = [repo(), tempDir()]
  const hung = hangingGit(tempDir(), HOOK_ENV)
  hung.warm()
  const result = run('pre-tool-use', callOf(dir, 'SubagentHandback', { message: UNGRADED }), home, hung.env)
  const { permissionDecision, permissionDecisionReason: reason } = outputOf(result).hookSpecificOutput
  assert.equal(permissionDecision, 'deny')
  assert.match(reason, /lists changed code but no reviewer grade.*Pass: overall at least 9\b/)
  assertWithinBudget(hung)
})

// wrong implementation: no clock, so each question to git runs to its own 5 s cap and the hook is killed before it answers. That the closing text is judged
// before anything is saved is held by 'a stop that is sent back leaves no trace' in stop-handback.test.mjs.
test('with a git that never answers, a stop with no grade is still sent back, by the stricter gate the mode file asks for', { timeout: 5 * MINUTE_MS }, () => {
  const [dir, home] = [repo(), tempDir()]
  const hung = hangingGit(tempDir(), HOOK_ENV)
  hung.warm()
  const { tool_name: _tool, tool_input: _input, ...where } = callOf(dir)
  const stop = { ...where, hook_event_name: 'SubagentStop', permission_mode: 'default', stop_hook_active: false, last_assistant_message: UNGRADED }
  const { decision, reason } = outputOf(run('subagent-stop', stop, home, hung.env))
  assert.equal(decision, 'block')
  assert.match(reason, /lists changed code but no reviewer grade.*Pass: overall at least 9\b/)
  assertWithinBudget(hung)
})

// Every process a hook waits for, as [program, time limit], written to CT_CHILD_LOG: this preload swaps the functions that wait before the hook loads. None
// starts: each uses up its whole limit on a clock that is moved on by that much, then fails as one that ran out of time does. So the test waits for nothing.
const TIME_OUT_CHILDREN = `data:text/javascript,${encodeURIComponent([
  "import { appendFileSync } from 'node:fs'",
  "import { syncBuiltinESMExports } from 'node:module'",
  "const cp = process.getBuiltinModule('node:child_process')",
  'const now = performance.now.bind(performance)',
  'let used = 0',
  'performance.now = () => now() + used',
  "for (const name of ['execFileSync', 'execSync', 'spawnSync']) cp[name] = (...args) => {",
  '  const timeout = args.at(-1)?.timeout ?? null',
  "  appendFileSync(process.env.CT_CHILD_LOG, JSON.stringify([String(args[0]), timeout]) + '\\n')",
  '  used += timeout ?? 0',
  "  throw Object.assign(new Error('out of time'), { code: 'ETIMEDOUT' })",
  '}',
  'syncBuiltinESMExports()',
].join('\n'))}`
function timedOut(name, event, home, env = {}) {
  const log = join(tempDir(), 'children.log')
  const result = run(name, event, home, { CT_CHILD_LOG: log, ...env }, ['--import', TIME_OUT_CHILDREN])
  return { result, children: readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) }
}
// Together the limits fit the budget; a call made once it is spent still gets the 1 ms that is the least a limit can be.
function assertOnOneClock(children) {
  const shown = JSON.stringify(children)
  assert.ok(children.every(([, limit]) => Number.isInteger(limit) && limit >= 1), `each has a limit: ${shown}`)
  assert.ok(children.reduce((sum, [, limit]) => sum + limit, 0) <= GIT_BUDGET_MS + children.length, shown)
}

// wrong implementation: a limit of its own left on one of the calls: 5 s for the settings check's top folder or for the files git tracks under .team/ and
// .claude/, 4 s for the memory guard's process list, which runs before the push guard; or the CLI's version asked before the clock starts
test('every process session start and the pre-tool hook wait for gets what is left of one budget, so neither is killed before it has judged', () => {
  const start = timedOut('session-start', startOf(repo()), tempDir(), { CLAUDE_CODE_EXECPATH: join(tempDir(), 'claude.exe') })
  assertOnOneClock(start.children)
  assert.equal(basename(start.children[0][0]), 'claude.exe')
  assert.ok(start.children.filter(([program]) => program === 'git').length >= 6, JSON.stringify(start.children))
  assert.ok(outputOf(start.result).hookSpecificOutput.additionalContext.startsWith(`${assembleBrief('balanced')}\n\n`))

  // In no repository, so the settings check vetoes nothing and the guard goes on to list the processes.
  const push = timedOut('pre-tool-use', callOf(tempDir(), 'Bash', { command: 'git push origin main' }), tempDir(), { SECTION_TEAM_MEMORY_LIMIT_MB: '4096' })
  assertOnOneClock(push.children)
  assert.ok(push.children.some(([program]) => program === 'git') && push.children.some(([program]) => program !== 'git'), JSON.stringify(push.children))
  assert.equal(decisionOf(push.result), 'deny', push.result.stdout)
})
