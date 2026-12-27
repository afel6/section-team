// Shared fixtures for the kit's tests: temporary repositories with core.autocrlf=true, a started run, packets as the packet script
// builds them, reviewer transcripts and the hook events Claude Code sends.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPacket } from '../hooks/lib/packet.mjs'
import { reviewReceipt } from '../hooks/review-receipt.mjs'
import { stopGate } from '../hooks/stop-gate.mjs'
import { startRun } from '../scripts/run.mjs'

export const KIT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const SESSION = '0c6f6c1e-5b8e-4d55-9a3e-2f1d7c9b8a10'
export const OTHER_SESSION = '7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
export const NOW = new Date('2026-12-22T10:00:00.000Z')
export const JOB = 'J-20261222T100000Z-abc123'
export const MINUTE_MS = 60_000
export const KIT_REVIEWER = 'kit:reviewer'
// No CLAUDE_PROJECT_DIR: these tests run inside a Claude Code session, whose own project must not stand in for the fixture's.
export const NO_ENV = Object.freeze({})
// A tracked check that fails once src/a.mjs holds the word broken, run in the packet folder as the packet script runs checks.
export const BROKEN_CHECK = [process.execPath, '-e', "process.exit(require('fs').readFileSync('src/a.mjs', 'utf8').includes('broken') ? 1 : 0)"]
export const FAILING_CHECK = [process.execPath, '-e', 'process.exit(1)']

// A temp folder for one test, removed when it ends.
export function withTemp(fn) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'kit-test-')))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const write = (dir, rel, data) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true })
  writeFileSync(join(dir, rel), data)
}

// A repository with core.autocrlf=true in its own config and on each fixture git command, one commit of two modules and a README.
// Nothing is git-ignored: the plain arm has no section-team to exclude .team/.
export function newRepo(root, name = 'repo') {
  const dir = join(root, name)
  mkdirSync(dir)
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=true', '-c', 'core.safecrlf=false', '-c', 'user.name=kit', '-c', 'user.email=kit@local', ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  git('config', 'core.autocrlf', 'true')
  git('config', 'core.safecrlf', 'false') // a system safecrlf=true would refuse some of the files these tests add
  write(dir, 'src/a.mjs', 'export const a = 1\n')
  write(dir, 'src/b.mjs', 'export const b = 2\n')
  write(dir, 'README.md', '# repo\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  return { dir, git }
}

export const start = (dir, { session = SESSION, checks = [] } = {}) => startRun(dir, { sessionId: session, checks, now: NOW })

let agents = 0
// A reviewer's own transcript beside the repository: hook rows, the spawn prompt, a tool turn, then its final answer as text or as a
// SubagentHandback message. midJob rows come before each final answer; more jobs (a resumed reviewer) follow as [prompt, answer] pairs.
export function reviewerTranscript(dir, prompt, answer, { handback = false, midJob = [], later = [] } = {}) {
  const file = join(dirname(dir), `agent-${++agents}.jsonl`)
  const ending = text => (handback
    ? { type: 'assistant', message: { content: [{ type: 'tool_use', id: `hb${agents}`, name: 'SubagentHandback', input: { message: text } }], stop_reason: 'tool_use' } }
    : { type: 'assistant', message: { content: [{ type: 'text', text }], stop_reason: 'end_turn' } })
  const job = (ask, text) => [
    { type: 'user', message: { content: ask } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'reading' }, { type: 'tool_use', id: `r${agents}`, name: 'Read', input: { file_path: 'src/a.mjs' } }], stop_reason: 'tool_use' } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `r${agents}`, content: 'ok' }] } },
    ...midJob,
    ending(text),
  ]
  const rows = [{ type: 'attachment', attachment: { type: 'hook_additional_context', content: 'context' } }, ...job(prompt, answer), ...later.flatMap(([ask, text]) => job(ask, text))]
  writeFileSync(file, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  return file
}

// The GRADE block the reviewer ends with: Overall, then the eight items, the first at low and the rest at 9.
export const gradeText = (overall, low = 9) => [
  'The changes hold up.', '', '## GRADE', `Overall: ${overall}/10`, `Verdict: ${overall >= 8 ? 'pass' : 'fail'}`,
  `structure: ${low} — small helpers`, ...['naming', 'duplication', 'size', 'errors', 'tests', 'security', 'leftovers'].map(item => `${item}: 9 — fine`),
  'Fixes:', '- none', '',
].join('\n')

export const reviewerStop = (dir, transcript, extra = {}) => ({
  session_id: SESSION, transcript_path: join(dirname(dir), 'main.jsonl'), cwd: dir, prompt_id: 'p1', permission_mode: 'default',
  agent_id: `a${String(agents).padStart(16, '0')}`, agent_type: KIT_REVIEWER, effort: 'high', hook_event_name: 'SubagentStop', stop_hook_active: false,
  agent_transcript_path: transcript, background_tasks: [], session_crons: [], ...extra,
})

export const askFor = line => `Grade the changed files against the spec.\n${line}\nEnd with your GRADE block.`

// Builds the checkout's packet as the packet script does, has a kit reviewer grade it and runs the receipt hook on its SubagentStop.
// cite gives the Packet line (the packet's own by default); extra goes into the SubagentStop event.
export function review(dir, { overall = 9, low = 9, slice = 'S1', checks = [], cite = built => `Packet: ${built.dir} ${built.packet}`, extra = {}, answer } = {}) {
  const built = buildPacket(dir, { job: JOB, slice, checks: checks.map(([cmd, ...args]) => ({ cmd, args })) })
  const transcript = reviewerTranscript(dir, askFor(cite(built)), answer ?? gradeText(overall, low))
  const result = reviewReceipt(reviewerStop(dir, transcript, extra), { env: NO_ENV, now: NOW })
  return { built, result }
}

export const stopEvent = (dir, extra = {}) => ({
  session_id: SESSION, transcript_path: join(dirname(dir), 'main.jsonl'), cwd: dir, prompt_id: 'p1', permission_mode: 'default', effort: 'high',
  hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Done.', background_tasks: [], session_crons: [], ...extra,
})

// A stop of the checkout's session with a minute for git, so that a busy machine does not turn a verdict into a git-timeout; budgetMs in options sets another.
export const gate = (dir, extra = {}, options = {}) => stopGate(stopEvent(dir, extra), { env: NO_ENV, now: NOW, budgetMs: MINUTE_MS, ...options })

// A digest that is not this one: its last character changed.
export const otherDigest = digest => digest.replace(/.$/, last => (last === '0' ? '1' : '0'))

// A .kit/ file that holds one JSON record (run.json, state.json), parsed.
export const kitJson = (dir, name) => JSON.parse(readFileSync(join(dir, '.kit', name), 'utf8'))

// The records of one .kit/ file, oldest first; none when the file is not there.
export function readKit(dir, name) {
  const file = join(dir, '.kit', name)
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
}
