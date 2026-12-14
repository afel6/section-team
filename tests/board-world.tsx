import { mock } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'

// The world beneath the plugin the board tests run in, shared by board.test.tsx and mode-picker.test.tsx.

// The engine resolves $.fs paths as the OS does, so fixture roots carry a drive only on Windows ('C:/proj' is relative elsewhere).
export const DRIVE = /^file:\/\/\/[A-Za-z]:\//.test((import.meta as unknown as { url: string }).url) ? 'C:' : ''
export const PROJECT = `${DRIVE}/proj`
export const HOME = `${DRIVE}/Users/u`
// The status file the /chats dashboard reads: one JSON per session id, under the home folder.
export const STATUS_DIR = `${HOME}/.claude/section-team/sessions`
export const T0 = 1_700_000_000_000
export const MINUTE = 60 * 1000
export const slashes = (path: string) => path.replaceAll('\\', '/')

const FILE = { kind: 'file', size: 1, mtimeMs: 1, isLink: false } as const
const REPORT = '## REPORT · backend\nStatus: done\nJob: /api/login + JWT\nHelpers used: sonnet ×2\n'
export const START = { cwd: PROJECT, surface: 'terminal', isInteractive: true } as const
// The test kit's `$` types its inputs as the hook events carry them (every field the engine fills in), though a test may leave them out.
const SPAWN = { tool_use_id: 't1', provider: { plugin: 'test', tier: 'core' }, parentModel: 'opus', background: false, fork: false } as const
export const SECTION = { ...SPAWN, prompt: 'x', description: 'login form', subagentType: 'section-team:frontend' } as const
export const OTHER = { ...SPAWN, prompt: 'x', description: 'login form', subagentType: 'general-purpose' } as const
const ORIGIN = { kind: 'composer' } as const
// The rest of a typed prompt.submit and command.run input.
export const PROMPT = { wait: false, origin: ORIGIN } as const
export const COMMAND = { args: '', origin: ORIGIN, presentation: { isFullscreen: false, columns: 80 } } as const

// The agents a test lists, as much of an AgentInfo as the board reads; the rest is filled in.
export type Sketch = { id: string; type: string; status: AgentInfo['status']; description: string; parentId?: string }
const agent = (a: Sketch): AgentInfo => ({ kind: 'local_agent', taskStatus: 'running', label: a.description, startTime: 0, cwd: PROJECT, tokenCount: 0, tokenSamples: [], hasRow: true, ...a })

// Answers, beneath the plugin, everything the board's poll reaches for; `seen` records what it asked.
export function world(on: On, now = 0) {
  const clock = mock.clock(on, { now })
  const seen = { listed: '', opened: [] as string[], agentList: 0, runs: [] as { argv: readonly string[]; timeoutMs?: number }[], logs: [] as { text: string; to: string }[], denySpawn: false,
    writes: [] as { path: string; text: string }[], env: { OS: 'Windows_NT', USERPROFILE: HOME } as Record<string, string | undefined>, sessionId: 's1', denyWrite: undefined as string | undefined, registered: [] as string[],
    // The status folder the /chats pane reads: file texts by name (mtimes by name, T0 when not given), a refusal, and what was asked of it.
    chats: { files: {} as Record<string, string>, mtimes: {} as Record<string, number>, deny: undefined as string | undefined, lists: 0, reads: [] as string[] },
    agents: undefined as readonly Sketch[] | undefined, spawnAnswer: undefined as ((e: { subagentType: string; parentAgentId?: string }) => { model: string; agentId?: string }) | undefined, stepUsage: null as unknown,
    // Where the session is, whether git finds a repository there and its root, and the files on disk by path (a path holding text is a file,
    // the folders above it exist); denyModeRead refuses reading any mode.json, denyNamesRead any section-team/names.json.
    cwd: PROJECT, projectRoot: PROJECT, gitExit: 0, gitRoot: PROJECT, disk: {} as Record<string, string>, denyModeRead: undefined as string | undefined,
    // A git layout other than <repo>/.git (a git dir kept elsewhere, a submodule): the common dir git names, and the checkout's top folder.
    gitCommon: undefined as string | undefined, gitTop: undefined as string | undefined,
    denyNamesRead: undefined as string | undefined,
    holdModeRead: undefined as Promise<void> | undefined,
    descriptions: {} as Record<string, string | undefined>, toasts: [] as string[] }
  const under = (path: string, dir: string) => path.startsWith(`${dir}/`)
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('session.end', async (_$, e) => ({ sessionId: e.sessionId }))
  on('session.cwd', async () => ({ value: seen.cwd }))
  on('session.root', async () => ({ value: seen.projectRoot }))
  on('session.id', async () => ({ value: seen.sessionId }))
  on('env.get', async (_$, e) => ({ value: seen.env[e.name] }))
  on('fs.write', async (_$, e) => {
    if (seen.denyWrite) return { deny: seen.denyWrite }
    // The engine hands the path over as the OS spells it (backslashes on Windows).
    const path = slashes(e.path)
    // A file where a folder should be: Windows says ENOENT, not ENOTDIR.
    if (Object.keys(seen.disk).some(file => under(path, file))) return { deny: 'ENOENT: no such file or directory' }
    seen.writes.push({ path, text: e.text })
    seen.disk[path] = e.text
    return { value: undefined }
  })
  on('fs.exists', async (_$, e) => ({ value: Object.keys(seen.disk).some(file => file === slashes(e.path) || under(file, slashes(e.path))) }))
  on('fs.stat', async (_$, e) => {
    const path = slashes(e.path)
    const kind = path in seen.disk ? 'file' : Object.keys(seen.disk).some(file => under(file, path)) ? 'dir' : undefined
    return kind ? { value: { kind, size: 1, mtimeMs: 1, isLink: false } } : { deny: 'ENOENT: no such file or directory' }
  })
  on('ui.toast', async (_$, e) => { seen.toasts.push(e.text); return { value: undefined } })
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async (_$, e) => ({ text: e.answer }))
  on('process.run', async (_$, e) => {
    seen.runs.push({ argv: e.argv, timeoutMs: e.init?.timeoutMs })
    // --show-toplevel gives gitTop (else gitRoot); --git-common-dir gives gitCommon, else <gitRoot>/.git.
    const answer = e.argv.includes('--show-toplevel') ? seen.gitTop ?? seen.gitRoot : seen.gitCommon ?? `${seen.gitRoot}/.git`
    const stdout = seen.gitExit === 0 ? `${answer}\n` : ''
    return { value: { exitCode: seen.gitExit, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('command.register', async (_$, e) => {
    seen.registered.push(e.name)
    seen.descriptions[e.name] = e.description
    return { value: { command: e.name } }
  })
  on('agent.list', async () => {
    seen.agentList += 1
    return { value: (seen.agents ?? [{ id: '1', type: 'section-team:frontend', status: 'running', description: 'login form' }, { id: '2', type: 'section-team:backend', status: 'completed', description: 'api' }]).map(agent) }
  })
  on('fs.list', async (_$, e) => {
    if (slashes(e.path) === STATUS_DIR) {
      seen.chats.lists += 1
      if (seen.chats.deny) return { deny: seen.chats.deny }
      return { value: Object.keys(seen.chats.files).map(name => ({ name, ...FILE, mtimeMs: seen.chats.mtimes[name] ?? T0 })) }
    }
    seen.listed = e.path
    return { value: [{ name: '101500-backend.md', ...FILE }, { name: '140200-supervisor-summary.md', ...FILE }] }
  })
  on('fs.read', async (_$, e) => {
    const path = slashes(e.path)
    if (!path.startsWith(`${STATUS_DIR}/`)) {
      if (seen.denyModeRead && path.endsWith('/mode.json')) return { deny: seen.denyModeRead }
      if (seen.denyNamesRead && path.endsWith('/section-team/names.json')) return { deny: seen.denyNamesRead }
      const held = path.endsWith('/mode.json') ? seen.holdModeRead : undefined
      if (held) {
        // One mode read that answers late, with the text the file had when it was asked.
        seen.holdModeRead = undefined
        const text = seen.disk[path]
        await held
        return text === undefined ? { deny: 'ENOENT: no such file or directory' } : { value: text }
      }
      if (path in seen.disk) return { value: seen.disk[path] ?? '' }
      return path.endsWith('/mode.json') ? { deny: 'ENOENT: no such file or directory' } : { value: REPORT }
    }
    const name = path.slice(STATUS_DIR.length + 1)
    seen.chats.reads.push(name)
    return { value: seen.chats.files[name] ?? '' }
  })
  on('prompt.submit', async (_$, e) => ({ text: e.text }))
  on('agent.spawn', async (_$, e) => (seen.denySpawn ? { deny: 'guard says no' } : seen.spawnAnswer?.(e) ?? { model: 'sonnet' }))
  // The model's answer to a step, beneath the plugin: one text chunk, then a result carrying the usage the test set.
  on('turn.step', async function* (_$, e) {
    yield { kind: 'text', index: 0, text: 'ok' } as const
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: seen.stepUsage as never }
  })
  on('ui.open', async (_$, e) => {
    seen.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.log', async (_$, e) => { seen.logs.push({ text: e.text, to: e.to }); return { value: undefined } })
  return { clock, seen }
}

export const BAND = { hasSurvey: false, isWorking: true, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 9 }, view: {} }
export type Strip = {
  find: (q: { key: string }) => Promise<{ text: string; props: Record<string, unknown> } | undefined>
  press: (t: { key: string }) => Promise<unknown>
  select: (t: { key: string; value: string }) => Promise<unknown>
}
export const mountStrip = ($: { ui: { mount: (t: never) => Promise<Strip> } }, props: object = BAND, surface = 'terminal') =>
  $.ui.mount({ plugin: 'section-team', surface, component: 'AbovePrompt', props } as never)
