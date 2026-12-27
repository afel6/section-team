import { after } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runCommand } from './record.mjs'

// Runs fn(dir) with a fresh temp folder that is removed afterwards, also when fn returns a promise or throws.
export function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'st-baseline-'))
  const done = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  let result
  try { result = fn(dir) } catch (e) { done(); throw e }
  if (result && typeof result.then === 'function') return result.finally(done)
  done()
  return result
}

// Writes text, or a value as JSON, creating its folders.
export function put(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
}

// Gives this test process a temp folder as its home and returns it, so a hook that a test replays never reaches the real one.
export function ownHome() {
  const home = mkdtempSync(join(tmpdir(), 'st-baseline-home-'))
  after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  process.env.HOME = home
  process.env.USERPROFILE = home
  return home
}

// Runs git for real and answers for any other program, so no test starts the claude CLI.
export const gitOnly = (file, args, options) => (file === 'git' ? runCommand(file, args, options) : '2.1.335 (Claude Code)')

// forward slashes keep quote-aware splitting safe on Windows; quotes keep spaces in node's path
export const q = (p) => `"${p.replaceAll('\\', '/')}"`

// A hook registration as collectHooks gives it.
export const row = (over) => ({
  source: 'user', active: 'on', event: 'PreToolUse', matcher: 'Bash', type: 'command', timeout_s: 60, async: false,
  on_failure: null, command_id: 'x', command_sha256: 'x', command: '', pluginRoot: null, ...over,
})

// a home with user settings holding the hooks, no installed plugins
export function settingsHome(dir, hooks) {
  const home = join(dir, 'home')
  const projectDir = join(dir, 'proj')
  mkdirSync(projectDir, { recursive: true })
  put(join(home, '.claude', 'settings.json'), { hooks })
  return { home, projectDir }
}

// A plugin folder like section-team's: its version and its hooks, each event a list of { matcher, script }, the scripts written under hooks/.
export function pluginFolder(root, { version = '9.9.9', hooks = {}, scripts = {} } = {}) {
  const command = (script) => ({ type: 'command', command: `${q(process.execPath)} "\${CLAUDE_PLUGIN_ROOT}/hooks/${script}"`, timeout: 60 })
  const events = Object.entries(hooks).map(([event, rows]) => [event, rows.map(({ matcher = '', script }) => ({ matcher, hooks: [command(script)] }))])
  put(join(root, 'hooks', 'hooks.json'), { hooks: Object.fromEntries(events) })
  put(join(root, '.claude-plugin', 'plugin.json'), { name: 'section-team', version })
  for (const [name, text] of Object.entries(scripts)) put(join(root, 'hooks', name), text)
  return root
}
