// Agent calls as Claude Code hands them to the hooks, for the tests of the Agent entry: a session, a call in it, a reviewer's packet, and a run of
// each hook in a temp home. The temp folders made here go when the test file that imports this module is done.
import { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check } from '../hooks/pre-tool-use.mjs'
import { writeSession } from './session-layout.mjs'

// Each event names its own folders; a spawned hook must not pick up the session's project either.
delete process.env.CLAUDE_PROJECT_DIR

export const SCRIPT = fileURLToPath(new URL('../hooks/pre-tool-use.mjs', import.meta.url))
export const STOP_SCRIPT = fileURLToPath(new URL('../hooks/subagent-stop.mjs', import.meta.url))
export const FAIL_CLOSED = '--fail-closed'
export const SESSION = 'sid-c6'
export const MINUTE_MS = 60 * 1000

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
export const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-spawn-')))
  made.push(dir)
  return dir
}
// Spawned hooks get a temp home, so no reservation of the machine's own sessions is read or written.
export const hookEnv = home => ({ ...process.env, HOME: home, USERPROFILE: home })
export const inputOf = input => (typeof input === 'string' ? input : JSON.stringify(input))
export const runHook = (input, home, { args = [FAIL_CLOSED], node = [], env = {} } = {}) =>
  spawnSync(process.execPath, [...node, SCRIPT, ...args], { input: inputOf(input), encoding: 'utf8', env: { ...hookEnv(home), ...env } })
// A stop in auto mode, where the hand-back was judged on its call.
export const stopOf = (where, home, agent_id, agent_type) => spawnSync(process.execPath, [STOP_SCRIPT], {
  input: JSON.stringify({ ...where, hook_event_name: 'SubagentStop', permission_mode: 'auto', agent_id, agent_type, stop_hook_active: false }),
  encoding: 'utf8', env: hookEnv(home),
})

// The event fields of a session laid out by writeSession (session-layout.mjs) in a new temp folder.
export function sessionWith(heads = {}) {
  const dir = writeSession(tempDir(), SESSION, heads)
  return { session_id: SESSION, transcript_path: join(dir, `${SESSION}.jsonl`), cwd: dir }
}

// An Agent call in that session, by the supervisor (no agent_type) unless a caller is given.
export const spawnIn = (where, subagent_type, { caller, id = 'toolu_new' } = {}) => ({
  ...where,
  ...(caller === undefined ? {} : { agent_type: caller, agent_id: 'caller1' }),
  hook_event_name: 'PreToolUse',
  tool_name: 'Agent',
  tool_input: { description: 'a job', prompt: 'Do the job.', ...(subagent_type === undefined ? {} : { subagent_type }) },
  tool_use_id: id,
})
export const verdict = (e, home = tempDir()) => check(e, {}, home)

// The reviewer's packet citation (K1): one prompt line `Packet: <packet folder> git-tree:<hex> jcs-sha256:<hex>`, the dir and packet
// that scripts/packet.mjs build prints, checked on every section-team:reviewer spawn by any caller.
export const REVIEWER = 'section-team:reviewer'
export const PACKET_CLI = fileURLToPath(new URL('../scripts/packet.mjs', import.meta.url))
export const JOB = 'J-20261221T120000Z-abc123'

// A git checkout with one commit and the packet of it that scripts/packet.mjs builds, as a section builds one: { repo, area, dir, tree,
// id, line }. Built once: a test that changes a packet works on a copy under another slice name. The checkout's folder name is long, so
// a volume that makes 8.3 names gives it one.
let builtPacket = null
export function packetRepo() {
  if (builtPacket !== null) return builtPacket
  const repo = join(tempDir(), 'long-repository-name')
  mkdirSync(join(repo, 'src'), { recursive: true })
  writeFileSync(join(repo, 'src', 'a.mjs'), 'export const a = 1\n')
  const git = (...args) => execFileSync('git', [
    '-C', repo, '-c', 'core.autocrlf=false', '-c', 'user.name=packet', '-c', 'user.email=packet@local', ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  appendFileSync(join(repo, '.git', 'info', 'exclude'), '\n.team/\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
  const run = spawnSync(process.execPath, [PACKET_CLI, 'build', repo, '--job', JOB, '--slice', 'S1'], { encoding: 'utf8', timeout: 5 * MINUTE_MS })
  assert.equal(run.status, 0, run.stderr)
  const { dir, packet } = JSON.parse(run.stdout)
  const [tree, id] = packet.split(' ')
  builtPacket = { repo, area: join(repo, '.team', 'tmp'), dir, tree, id, line: `Packet: ${dir} ${packet}` }
  return builtPacket
}

// A reviewer spawn made from cwd with this prompt, by the supervisor unless a caller is given.
export const reviewFrom = (cwd, prompt, { caller, id = 'toolu_review' } = {}) => ({
  session_id: SESSION,
  transcript_path: join(cwd, `${SESSION}.jsonl`),
  cwd,
  ...(caller === undefined ? {} : { agent_type: caller, agent_id: 'caller1' }),
  hook_event_name: 'PreToolUse',
  tool_name: 'Agent',
  tool_input: { description: 'grade the job', prompt, subagent_type: REVIEWER },
  tool_use_id: id,
})
export const UNCITED = 'Grade notes.md against the spec.'
export const gradeAsk = line => `Grade the changed files against the spec.\n${line}\nEnd with your GRADE block.`

// A new linked worktree (git worktree add) of packetRepo()'s repository, with no packet of its own; gives its folder.
export function linkedWorktree() {
  const worktree = join(tempDir(), 'linked-worktree')
  execFileSync('git', ['-C', packetRepo().repo, 'worktree', 'add', '-q', '--detach', worktree], { stdio: ['ignore', 'pipe', 'pipe'] })
  return worktree
}

// A linked worktree of packetRepo()'s repository and the packet of it that scripts/packet.mjs builds there: { worktree, area, dir, tree,
// id, line }, as packetRepo() gives them. Built once.
let builtWorktree = null
export function worktreePacket() {
  if (builtWorktree !== null) return builtWorktree
  const worktree = linkedWorktree()
  const run = spawnSync(process.execPath, [PACKET_CLI, 'build', worktree, '--job', JOB, '--slice', 'S2'], { encoding: 'utf8', timeout: 5 * MINUTE_MS })
  assert.equal(run.status, 0, run.stderr)
  const { dir, packet } = JSON.parse(run.stdout)
  const [tree, id] = packet.split(' ')
  builtWorktree = { worktree, area: join(worktree, '.team', 'tmp'), dir, tree, id, line: `Packet: ${dir} ${packet}` }
  return builtWorktree
}
