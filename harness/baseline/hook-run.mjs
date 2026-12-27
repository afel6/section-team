import { spawn, spawnSync } from 'node:child_process'
import { parse } from 'node:path'
import { ENV_ASSIGNMENT } from './record.mjs'
import { commandWords, fillVars } from './model-call-scan.mjs'

// Runs hook registrations as Claude Code would for one event, times them, and names what each hook decided.
// Two home folders: home is where the registrations were found, and what $HOME and ~/ in a registered command stand for; execHome is the
// temp folder every hook gets as its own home (homeEnv). So a hook that reads its settings from its home finds none, in both captures alike,
// and what it writes there stays in the temp folder. That holds only for a path the hook resolves through the variables homeEnv sets: HOME and
// USERPROFILE, and on Windows HOMEDRIVE and HOMEPATH. CLAUDE_CONFIG_DIR is left out and CLAUDE_PROJECT_DIR names cwd; a path from any other
// variable, such as APPDATA or LOCALAPPDATA on Windows, is the user's. So is a path that the registered command names under ~/ or $HOME, or a file
// beside the hook's own script: a hook that writes there changes the user's files, and the capture's writes do not list it.

// Claude Code's documented default limit for a command hook that sets no timeout.
export const DEFAULT_HOOK_TIMEOUT_S = 600
const STDOUT_MAX = 1024 * 1024
const DRAIN_MS = 500 // how long a hook's stdout is read after its exit, when a process it left behind still holds the pipe
const BLOCK_EXIT = 2
const MS_PER_S = 1000
const NS_PER_MS = 1e6
const IS_WINDOWS = process.platform === 'win32'
const HOME_VARS = new Set(['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', ...(IS_WINDOWS ? ['HOMEDRIVE', 'HOMEPATH'] : [])])
const PERMISSIONS = ['deny', 'ask', 'allow']
// The decisions that are no normal call: what a hook refused, held up or failed says nothing about what a call costs.
export const VOIDING = new Set(['deny', 'block', 'ask', 'error', 'timeout', 'unread'])

const msBetween = (start, end) => Math.round(Number(end - start) / NS_PER_MS * 100) / 100
const now = () => process.hrtime.bigint()

// '' / '*' / none match every name; letters, digits, _ and | are an exact list; anything else is an anchored regex (an invalid one matches nothing).
export function matcherMatches(matcher, name) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return matcher.split('|').includes(name)
  try {
    return new RegExp(`^(?:${matcher})$`).test(name)
  } catch {
    return false
  }
}

export function groupFor(regs, event, name) {
  const group = regs.filter(r => r.event === event && matcherMatches(r.matcher, name))
  return { blocking: group.filter(r => !r.async), async: group.filter(r => r.async) }
}

// What a hook's stdout says it decided, the first that fits.
function outputDecision(text) {
  if (text.trim() === '') return 'none'
  let said
  try {
    said = JSON.parse(text)
  } catch {
    return 'text'
  }
  if (said?.decision === 'block' || said?.continue === false) return 'block'
  const output = said?.hookSpecificOutput
  if (PERMISSIONS.includes(output?.permissionDecision)) return output.permissionDecision
  if (output?.additionalContext) return 'context'
  return said?.systemMessage ? 'message' : 'none'
}

function decisionOf({ exit, timedOut, error, output, cut }) {
  if (timedOut) return 'timeout'
  if (error !== null || (exit !== 0 && exit !== BLOCK_EXIT)) return 'error'
  if (exit === BLOCK_EXIT) return 'block'
  return cut ? 'unread' : outputDecision(output)
}

// The command as a program and its arguments with no shell, variables filled in: an exec-form hook's command and args as given,
// else the command split with NAME=value prefixes moved into env.
function directArgv(reg, vars) {
  const tokens = commandWords(reg, vars)
  if (Array.isArray(reg.args)) return { argv: tokens, env: {} }
  const lead = tokens.findIndex(t => !ENV_ASSIGNMENT.test(t))
  const assignments = tokens.slice(0, lead < 0 ? tokens.length : lead).map(t => [t.slice(0, t.indexOf('=')), t.slice(t.indexOf('=') + 1)])
  return { argv: lead < 0 ? [] : tokens.slice(lead), env: Object.fromEntries(assignments) }
}

// The command for bash with only the home folder filled in: bash itself fills the plugin and project folders from the hook's env, since a
// Windows path written into the command would lose its backslashes outside quotes.
const bashCommand = (reg, home) => fillVars(reg.command, { pluginRoot: '${CLAUDE_PLUGIN_ROOT}', cwd: '${CLAUDE_PROJECT_DIR}', home })

// The variables that name a program's home folder, all naming this one. On Windows HOMEDRIVE and HOMEPATH name it together; both are set, since
// node gives a child process its own two when they are left out.
function homeEnv(folder) {
  const own = { HOME: folder, USERPROFILE: folder }
  if (!IS_WINDOWS) return own
  const drive = parse(folder).root.slice(0, -1)
  return { ...own, HOMEDRIVE: drive, HOMEPATH: folder.slice(drive.length) }
}

// What to spawn for a registration: { file, args, env }. An exec-form hook never runs through a shell. The hook's env is the harness's own,
// then env, with the home folder replaced in any letter case (Windows reads Home as HOME) and no settings folder of its own.
function processOf(reg, { spawnMode, cwd, home, execHome, env }) {
  const found = home.replaceAll('\\', '/')
  const noShell = spawnMode === 'direct' || Array.isArray(reg.args)
  const direct = noShell ? directArgv(reg, { pluginRoot: reg.pluginRoot, cwd, home: found }) : { argv: ['bash', '-c', bashCommand(reg, found)], env: {} }
  const inherited = Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([key]) => !HOME_VARS.has(key.toUpperCase())))
  const own = { ...homeEnv(execHome), ...direct.env, CLAUDE_PROJECT_DIR: cwd, ...(reg.pluginRoot ? { CLAUDE_PLUGIN_ROOT: reg.pluginRoot } : {}) }
  const [file, ...args] = direct.argv
  return { file, args, env: { ...inherited, ...own } }
}

// Kills the hook and anything it started (Windows has no process groups, so taskkill /T by its pid).
function killTree(child) {
  const tree = IS_WINDOWS ? spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) : null
  if (tree?.status !== 0) child.kill('SIGKILL') // no taskkill, or it failed: at least the hook itself stops
}

// Reads a stream up to STDOUT_MAX bytes and drops the rest, so the hook never waits on a full pipe. Returns a function that gives what was read.
function collect(stream) {
  const chunks = []
  let size = 0
  let failed = false
  stream.on('data', chunk => {
    if (size < STDOUT_MAX) chunks.push(chunk.subarray(0, STDOUT_MAX - size))
    size += chunk.length
  })
  stream.on('error', () => { failed = true })
  return () => ({ output: Buffer.concat(chunks).toString('utf8'), cut: failed || size > STDOUT_MAX })
}

// Resolves when the stream is closed, which is forced after DRAIN_MS.
function closed(stream) {
  if (stream.closed) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => stream.destroy(), DRAIN_MS)
    stream.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

// One hook's run. ms goes from the spawn, after the hook's command and environment are built, to the hook's own exit (ended); its last output is
// read after that, in no figure. A registration with nothing to start, no command hook or an empty command, has 0 ms.
function runHook(reg, input, opts) {
  return new Promise(done => {
    const { file, args, env } = reg.type === 'command' ? processOf(reg, opts) : {}
    const start = now()
    const finish = (ended, { exit = null, timedOut = false, error = null, output = '', cut = false }) => done({
      command_id: reg.command_id, command_sha256: reg.command_sha256, ms: msBetween(start, ended), exit, timedOut, error, decision: decisionOf({ exit, timedOut, error, output, cut }), ended,
    })
    if (reg.type !== 'command') return finish(start, { error: 'NOT_A_COMMAND' })
    if (file === undefined) return finish(start, { error: 'EMPTY_COMMAND' })
    let timedOut = false
    let inputError = null
    let child
    try {
      child = spawn(file, args, { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    } catch (err) {
      return finish(now(), { error: err.code ?? err.message }) // thrown at once, e.g. EINVAL for a .cmd file with no shell
    }
    const read = collect(child.stdout)
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, (reg.timeout_s ?? DEFAULT_HOOK_TIMEOUT_S) * MS_PER_S)
    // EPIPE: the hook exited without reading its input, which Claude Code allows too.
    child.stdin.on('error', err => { if (err.code !== 'EPIPE' && err.code !== 'EOF') inputError = err.code ?? err.message })
    child.stdin.end(JSON.stringify(input))
    child.on('error', err => {
      clearTimeout(timer)
      finish(now(), { error: err.code ?? err.message })
    })
    child.on('exit', async code => {
      const ended = now()
      clearTimeout(timer)
      await closed(child.stdout)
      finish(ended, { exit: code, timedOut, error: inputError, ...read() })
    })
  })
}

async function inSeries(items, fn) {
  const out = []
  for (const item of items) out.push(await fn(item))
  return out
}

// One group's wall time, from its start to its last hook's exit (all hooks started together when parallel; 0 with no hook), and each hook's
// own time and decision. home and execHome are the two folders the module comment names; neither has a default, so no hook ever runs in the
// user's own home by mistake.
export async function timeGroup(regs, input, { spawnMode = 'bash', parallel = true, cwd, home, execHome, env = {} } = {}) {
  if (typeof home !== 'string') throw new TypeError('home, the folder the hooks were found under, is required')
  if (typeof execHome !== 'string') throw new TypeError('execHome, the folder the hooks run with as their home, is required')
  if (regs.length === 0) return { wallMs: 0, perHook: [] }
  const opts = { spawnMode, cwd, home, execHome, env }
  const start = now()
  const runs = parallel ? await Promise.all(regs.map(r => runHook(r, input, opts))) : await inSeries(regs, r => runHook(r, input, opts))
  const last = runs.map(r => r.ended).reduce((a, b) => (a > b ? a : b))
  return { wallMs: msBetween(start, last), perHook: runs.map(({ ended, ...hook }) => hook) }
}
