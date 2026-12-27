import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { gitOnly, ownHome, put, q, row, settingsHome, withDir } from './test-helpers.mjs'
import {
  a9, compareResults, fixtureInput, groupFor, main, modelCallScan, perCall, percentile, pooledStats,
  quantileCI, runCapture, summarize, timeGroup,
} from './hook-latency.mjs'
import { collectHooks } from './record.mjs'

const OWN_HOME = ownHome()

function sleepScript(dir) {
  const path = join(dir, 'sleep.mjs')
  put(path, 'setTimeout(() => {}, Number(process.argv[2]))\n')
  return path
}
const sleepRow = (script, ms, over) => row({ command: `${q(process.execPath)} ${q(script)} ${ms}`, ...over })
const direct = (dir, extra = {}) => ({ spawnMode: 'direct', cwd: dir, home: dir, execHome: dir, ...extra })
const bashInput = (dir) => fixtureInput({ event: 'PreToolUse', name: 'Bash', cwd: dir, sessionId: 's1' })

const permission = (permissionDecision, extra = {}) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, ...extra } })
// A script that exits with its first argument and prints its second.
function sayScript(dir) {
  const path = join(dir, 'say.mjs')
  put(path, 'process.exitCode = Number(process.argv[2])\nprocess.stdout.write(process.argv[3])\n')
  return path
}
// A script that counts its runs in <dir>/<name>.count and prints output from its run number from on.
function countingScript(dir, name, output, from = 1) {
  const count = join(dir, `${name}.count`)
  put(join(dir, `${name}.mjs`), [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs'",
    `const file = ${JSON.stringify(count)}`,
    "const run = existsSync(file) ? Number(readFileSync(file, 'utf8')) + 1 : 1",
    'writeFileSync(file, String(run))',
    `if (run >= ${from}) process.stdout.write(${JSON.stringify(JSON.stringify(output))})`,
    '',
  ].join('\n'))
  return { path: join(dir, `${name}.mjs`), runs: () => Number(readFileSync(count, 'utf8')) }
}

// wrong implementation: substring matching, which sends Edit-matched hooks to NotebookEdit
test('groupFor: empty, star, missing matcher match every tool; Write|Edit matches Edit but not NotebookEdit', () => {
  const ids = (rows) => rows.map((r) => r.command_id).sort()
  const regs = [
    row({ matcher: '', command_id: 'empty' }), row({ matcher: '*', command_id: 'star' }),
    row({ matcher: null, command_id: 'null' }), row({ matcher: undefined, command_id: 'undef' }),
    row({ matcher: 'Write|Edit', command_id: 'list' }), row({ matcher: 'Edit', command_id: 'edit' }),
    row({ matcher: 'Bash', command_id: 'bash' }), row({ matcher: 'mcp__.*', command_id: 'regex' }),
    row({ matcher: '(', command_id: 'invalid' }), row({ event: 'Stop', matcher: '', command_id: 'stop' }),
    row({ matcher: '', async: true, command_id: 'async-all' }),
  ]
  const always = ['empty', 'null', 'star', 'undef']
  assert.deepEqual(ids(groupFor(regs, 'PreToolUse', 'Edit').blocking), [...always, 'edit', 'list'].sort())
  assert.deepEqual(ids(groupFor(regs, 'PreToolUse', 'NotebookEdit').blocking), always)
  assert.deepEqual(ids(groupFor(regs, 'PreToolUse', 'mcp__srv__tool').blocking), [...always, 'regex'].sort())
  assert.deepEqual(ids(groupFor(regs, 'PreToolUse', 'Edit').async), ['async-all'])
})

// wrong implementation: adds the async observer to the per-call latency, or runs blocking and async hooks in one Promise.all and splits them afterwards
test('async registrations are excluded from per-call wall time and reported apart', { timeout: 120000 }, () => withDir(async (dir) => {
  const script = sleepScript(dir)
  const regs = [
    sleepRow(script, 0, { command_id: 'blocking-hook' }),
    sleepRow(script, 3000, { command_id: 'async-hook', async: true }),
  ]
  const r = await perCall(regs, 'Bash', direct(dir))
  assert.deepEqual(r.perHook.map((h) => h.command_id), ['blocking-hook'])
  assert.deepEqual(r.async.perHook.map((h) => h.command_id), ['async-hook'])
  const sum = r.perHook.reduce((s, h) => s + h.ms, 0)
  assert.ok(Math.abs(r.sumMs - sum) < 1e-6)
  assert.ok(Math.abs(r.callMs - (r.preWall + r.postWall)) < 1e-6)
  assert.ok(r.callMs < r.async.perHook[0].ms, `call ${r.callMs} async hook ${r.async.perHook[0].ms}`) // the call did not wait for the async hook
}))

// wrong implementation: a serial spawn loop, which reports wall time equal to the sum
test('a group runs in parallel: hooks of 300 ms and 100 ms give wall time below their sum', { timeout: 120000 }, () => withDir(async (dir) => {
  const script = sleepScript(dir)
  const regs = [sleepRow(script, 300, { command_id: 'slow' }), sleepRow(script, 100, { command_id: 'fast' })]
  const input = fixtureInput({ event: 'PreToolUse', name: 'Bash', cwd: dir, sessionId: 's1' })
  const par = await timeGroup(regs, input, direct(dir))
  const parSum = par.perHook.reduce((s, h) => s + h.ms, 0)
  assert.ok(par.wallMs < parSum, `wall ${par.wallMs} sum ${parSum}`)
  const ser = await timeGroup(regs, input, direct(dir, { parallel: false }))
  const serSum = ser.perHook.reduce((s, h) => s + h.ms, 0)
  assert.ok(ser.wallMs >= serSum, `wall ${ser.wallMs} sum ${serSum}`)
}))

// wrong implementation: awaits exit forever
test('a hook past its timeout is killed and recorded timedOut at the cap', { timeout: 120000 }, () => withDir(async (dir) => {
  const script = sleepScript(dir)
  const input = fixtureInput({ event: 'PreToolUse', name: 'Bash', cwd: dir, sessionId: 's1' })
  const r = await timeGroup([sleepRow(script, 30000, { timeout_s: 1 })], input, direct(dir))
  assert.equal(r.perHook[0].timedOut, true)
  assert.equal(r.perHook[0].decision, 'timeout')
  assert.ok(r.perHook[0].ms >= 900, String(r.perHook[0].ms))
  assert.ok(r.perHook[0].ms < 30000, String(r.perHook[0].ms))
}))

// wrong implementation: off-by-one nearest rank, or a mean used as a median
test('percentile and quantileCI match known arrays (n=200: p95 rank 190, CI 184-197)', () => {
  const xs = Array.from({ length: 200 }, (_, i) => ((i * 37) % 200) + 1)
  assert.equal(percentile(xs, 0.5), 100)
  assert.equal(percentile(xs, 0.95), 190)
  assert.equal(percentile([5, 1, 3], 0.5), 3)
  assert.equal(percentile([1, 1, 1, 1, 100], 0.5), 1)
  assert.equal(percentile([], 0.5), null)
  assert.deepEqual(quantileCI(200, 0.5), { lower: 86, upper: 115 })
  assert.deepEqual(quantileCI(200, 0.95), { lower: 184, upper: 197 })
  const s = summarize(xs)
  assert.deepEqual([s.n, s.median, s.p95], [200, 100, 190])
  assert.deepEqual(s.median_ci, [86, 115])
  assert.deepEqual(s.p95_ci, [184, 197])
})

const result = (cfg, median, p95) => ({ configs: { [cfg]: { pooled: { median, p95 } } } })
const merge = (...parts) => ({ configs: Object.assign({}, ...parts.map((p) => p.configs)) })

// wrong implementation: >= instead of >, a mean, or reading C2 when D-1 says C1
test('a9 applies the D-1 reading with a strict ">"', () => {
  const after = (st, c1, c2) => merge(result('ST', st[0], st[1]), result('C1', c1[0], c1[1]), result('C2', c2[0], c2[1]))
  const before = merge(result('ST', 0, 0), result('C1', 100, 0), result('C2', 0, 0))
  const a = (x) => a9(before, x, 'a')
  assert.equal(a(after([150, 2000], [999, 99999], [999, 99999])).asyncReceipts, false)
  assert.equal(a(after([150, 2000], [999, 99999], [999, 99999])).profile, false)
  assert.equal(a(after([151, 2001], [0, 0], [0, 0])).asyncReceipts, true)
  assert.equal(a(after([151, 2001], [0, 0], [0, 0])).profile, true)
  assert.equal(a(after([151, 2001], [0, 0], [0, 0])).median_ms, 151)
  const b = (x) => a9(before, x, 'b')
  assert.equal(b(after([999, 0], [250, 2000], [999, 0])).asyncReceipts, false)
  assert.equal(b(after([999, 0], [250, 2000], [999, 0])).profile, false)
  assert.equal(b(after([0, 0], [251, 2001], [0, 0])).asyncReceipts, true)
  assert.equal(b(after([0, 0], [251, 2001], [0, 0])).profile, true)
  assert.equal(b(after([0, 0], [251, 2001], [0, 0])).config, 'C1')
  const c = (x) => a9(before, x, 'c')
  assert.equal(c(after([999, 99999], [999, 99999], [150, 2000])).asyncReceipts, false)
  assert.equal(c(after([0, 0], [0, 0], [151, 2001])).asyncReceipts, true)
  assert.equal(c(after([0, 0], [0, 0], [151, 2001])).config, 'C2')
  assert.throws(() => a9(before, after([0, 0], [0, 0], [0, 0]), 'z'), { code: 'EUSAGE' })
})

// a home with one enabled plugin fx (forward slashes in its path) holding the hooks
function pluginHome(dir, hooks) {
  const home = join(dir, 'home')
  const projectDir = join(dir, 'proj')
  const plugin = join(dir, 'fx').replaceAll('\\', '/')
  mkdirSync(projectDir, { recursive: true })
  put(join(home, '.claude', 'settings.json'), { enabledPlugins: { 'fx@fx': true } })
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'fx@fx': [{ scope: 'user', installPath: plugin, version: '1', gitCommitSha: 'a' }] } })
  put(join(plugin, 'hooks', 'hooks.json'), { hooks })
  return { home, projectDir, plugin }
}
const stop = (command) => ({ Stop: [{ hooks: [{ type: 'command', command, timeout: 30 }] }] })
const markerScript = (path, marker) => put(path, `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'ran')\n`)
const onBash = (...hooks) => ({ PreToolUse: [{ matcher: 'Bash', hooks }] })
const captureOf = (home, projectDir, over = {}) => runCapture({
  label: 'before', home, projectDir, configs: ['C2'], kinds: ['Bash'], calls: 1, warmups: 0, cold: 0, sessions: 0, spawnMode: 'direct', run: gitOnly, ...over,
})
const scanOf = (home, projectDir) => modelCallScan(collectHooks({ home, projectDir }).rows, home, projectDir)

// wrong implementation: a hook that writes under HOME is hidden from the report
test('replay lists every file it wrote outside the scratch repo', { timeout: 120000 }, () => withDir(async (dir) => {
  const command = `${q(process.execPath)} "` + '${CLAUDE_PLUGIN_ROOT}' + '/write.mjs"'
  const { home, projectDir, plugin } = pluginHome(dir, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 30 }] }] })
  put(join(plugin, 'write.mjs'), [
    "import { writeFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "writeFileSync(join(process.env.HOME, '.claude', 'hook-wrote.txt'), 'x')",
    "writeFileSync('scratch-wrote.txt', 'x')",
    '',
  ].join('\n'))
  const r = await captureOf(home, projectDir, { calls: 2 })
  assert.ok(r.writes.some((w) => w.root === 'home' && w.path === '.claude/hook-wrote.txt' && w.change === 'added'), JSON.stringify(r.writes))
  assert.ok(r.writes.some((w) => w.root === 'scratch' && w.path === 'scratch-wrote.txt' && w.change === 'added'), JSON.stringify(r.writes))
  assert.equal(r.scratch_left, null)
}))

const API = "URL = 'https://api.anthropic.com/v1/messages'\n"

const nodeCmd = (path) => `${q(process.execPath)} ${q(path)}`
const pluginCmd = (rel) => `${q(process.execPath)} "\${CLAUDE_PLUGIN_ROOT}/${rel}"`
const pythonCmd = (rel) => `python3 "\${CLAUDE_PLUGIN_ROOT}/${rel}"`
const fxScan = (hits, unchecked) => (hits.length || unchecked.length ? [{ source: 'plugin:fx@fx', hits, unchecked }] : [])
// a plugin fx under dir/sub holding the files {path inside the plugin: text} and one Stop hook with the command; returns its scan
function scanPlugin(dir, sub, command, files) {
  const { home, projectDir, plugin } = pluginHome(join(dir, sub), stop(command))
  for (const [rel, text] of Object.entries(files)) put(join(plugin, rel), text)
  return scanOf(home, projectDir)
}
const execHook = (args, command = process.execPath) => ({ type: 'command', command, args, timeout: 30 })

// wrong implementation: greps the whole plugin folder, so a bench file no hook imports is read
test('modelCallScan reads only the files a hook script imports, never a file no hook imports', () => withDir((dir) => {
  const files = { 'hooks/h.mjs': "import { x } from './lib.mjs'\n", 'hooks/lib.mjs': 'export const x = 1\n', 'bench/x.mjs': API }
  assert.deepEqual(scanPlugin(dir, 'a', pluginCmd('hooks/h.mjs'), files), [])
}))

// wrong implementation: reads the hook script only, so a model call in an imported module is missed
test('modelCallScan finds a model call in a module the hook script imports', () => withDir((dir) => {
  const files = { 'hooks/h.mjs': "import { x } from './lib.mjs'\n", 'hooks/lib.mjs': API, 'bench/x.mjs': API }
  assert.deepEqual(scanPlugin(dir, 'a', pluginCmd('hooks/h.mjs'), files), fxScan(['lib.mjs'], []))
}))

// wrong implementation: skips an import it cannot resolve statically, so the hook counts as clean
test('modelCallScan lists a hook with a computed import() or require() argument as unchecked', () => withDir((dir) => {
  const dynamic = scanPlugin(dir, 'a', pluginCmd('hooks/h.mjs'), { 'hooks/h.mjs': 'const m = await import(name)\n' })
  assert.deepEqual(dynamic, fxScan([], ['h.mjs']))
  const required = scanPlugin(dir, 'b', pluginCmd('hooks/h.cjs'), { 'hooks/h.cjs': 'const m = require(name)\n' })
  assert.deepEqual(required, fxScan([], ['h.cjs']))
}))

// wrong implementation: treats a package as clean, or a node builtin as an unreadable package
test('modelCallScan lists a package import as unchecked and accepts node builtins', () => withDir((dir) => {
  const pkg = scanPlugin(dir, 'a', pluginCmd('hooks/h.mjs'), { 'hooks/h.mjs': "import x from 'some-pkg'\n" })
  assert.deepEqual(pkg, fxScan([], ['h.mjs']))
  const builtins = "import { readFileSync } from 'node:fs'\nimport path from 'path'\nimport { readFile } from 'fs/promises'\n"
  assert.deepEqual(scanPlugin(dir, 'b', pluginCmd('hooks/h.mjs'), { 'hooks/h.mjs': builtins }), [])
}))

// wrong implementation: follows one level of imports only, or adds no file extension when it resolves a specifier
test('modelCallScan follows imports through several modules and adds .js to a bare relative specifier', () => withDir((dir) => {
  const files = { 'hooks/h.mjs': "import './lib/a.mjs'\n", 'hooks/lib/a.mjs': "import { b } from '../b'\n", 'hooks/b.js': `export const b = 1\n${API}` }
  assert.deepEqual(scanPlugin(dir, 'a', pluginCmd('hooks/h.mjs'), files), fxScan(['b.js'], []))
}))

// wrong implementation: follows an import out of the plugin and counts the hook as checked
test('modelCallScan lists a hook whose import leaves the plugin folder as unchecked', () => withDir((dir) => {
  put(join(dir, 'six', 'outside.mjs'), 'export const o = 1\n')
  const files = { 'hooks/h.mjs': "import '../../outside.mjs'\n" }
  assert.deepEqual(scanPlugin(dir, 'six', pluginCmd('hooks/h.mjs'), files), fxScan([], ['h.mjs']))
}))

// wrong implementation: python imports are not followed, or any stdlib or dynamic import counts as clean
test('modelCallScan follows a python import to a sibling file and lists stdlib and dynamic imports as unchecked', () => withDir((dir) => {
  const run = (sub, entry, extra = {}) => scanPlugin(dir, sub, pythonCmd('hooks/s.py'), { 'hooks/s.py': entry, ...extra })
  assert.deepEqual(run('a', 'import helper\n', { 'hooks/helper.py': 'X = 1\n' }), [])
  assert.deepEqual(run('b', 'import helper\n', { 'hooks/helper.py': API }), fxScan(['helper.py'], []))
  assert.deepEqual(run('c', 'import json\n'), fxScan([], ['s.py']))
  assert.deepEqual(run('d', 'import importlib.util\n'), fxScan([], ['s.py']))
}))

// wrong implementation: drops an import line it cannot parse, reads no submodule of a package, or skips a parent __init__.py
test('modelCallScan lists an unparsed python import as unchecked and follows submodules and parent packages', () => withDir((dir) => {
  const run = (sub, entry, extra = {}) => scanPlugin(dir, sub, pythonCmd('hooks/s.py'), { 'hooks/s.py': entry, ...extra })
  assert.deepEqual(run('a', 'from helper import (\n    X,\n)\n', { 'hooks/helper.py': API }), fxScan([], ['s.py']))
  assert.deepEqual(run('b', 'import helper; import llm\n', { 'hooks/helper.py': '', 'hooks/llm.py': API }), fxScan([], ['s.py']))
  assert.deepEqual(run('c', 'from pkg import llm\n', { 'hooks/pkg/__init__.py': '', 'hooks/pkg/llm.py': API }), fxScan(['llm.py'], []))
  assert.deepEqual(run('d', 'import a.b\n', { 'hooks/a/__init__.py': API, 'hooks/a/b.py': '' }), fxScan(['__init__.py'], []))
  assert.deepEqual(run('e', 'from helper \\\n    import X\n', { 'hooks/helper.py': API, 'hooks/X.py': '' }), fxScan(['helper.py'], []))
  assert.deepEqual(run('f', 'from pkg import *\n', { 'hooks/pkg/__init__.py': '', 'hooks/pkg/llm.py': API }), fxScan([], ['s.py']))
  assert.deepEqual(run('g', 'import llm\n', { 'hooks/llm.py': '', 'hooks/llm/__init__.py': API }), fxScan(['__init__.py'], []))
}))

// wrong implementation: needs a space after import or export, so minified imports are never read
test('modelCallScan follows JS imports written with no space after import or export', () => withDir((dir) => {
  const run = (sub, entry) => scanPlugin(dir, sub, pluginCmd('hooks/h.mjs'), { 'hooks/h.mjs': entry, 'hooks/lib.mjs': API })
  assert.deepEqual(run('a', 'import{x}from"./lib.mjs"\n'), fxScan(['lib.mjs'], []))
  assert.deepEqual(run('b', 'export*from"./lib.mjs"\n'), fxScan(['lib.mjs'], []))
  assert.deepEqual(run('c', "import {\n  a, // don't drop\n  b,\n} from './lib.mjs'\n"), fxScan(['lib.mjs'], []))
}))

// wrong implementation: a comment pattern that can end at any later */, which backtracks without end on many comments
test('modelCallScan reads a JS file with many comments after an import keyword and no from', { timeout: 60000 }, () => withDir((dir) => {
  const entry = `import x\n${'/* c */ '.repeat(40)}\nconst a = 'q'\n`
  assert.deepEqual(scanPlugin(dir, 'a', pluginCmd('hooks/h.mjs'), { 'hooks/h.mjs': entry }), [])
}))

// wrong implementation: no exec form, so the args are dropped and the script they name is never read
test('modelCallScan reads the script an exec-form hook names in its args, which may hold spaces', () => withDir((dir) => {
  const script = join(dir, 'my hooks', 'g.mjs')
  put(script, API)
  const { home, projectDir } = settingsHome(dir, { Stop: [{ hooks: [execHook([script, '--allow-any-host'])] }] })
  assert.deepEqual(scanOf(home, projectDir), [{ source: 'user', hits: ['g.mjs'], unchecked: [] }])
}))

// wrong implementation: reads an extension-less file or a dotfile, or counts a .cmd wrapper as clean
test('modelCallScan lists a .cmd wrapper as unchecked and never reads the extension-less script or the .env file beside it', () => withDir((dir) => {
  const files = { 'hooks/run-hook.cmd': '@echo off\n', 'hooks/session-start': API, 'hooks/.env': API }
  assert.deepEqual(scanPlugin(dir, 'a', '"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" session-start', files), fxScan([], ['run-hook.cmd']))
}))

// wrong implementation: skips a hook whose script cannot be found, so an extension-less file counts as clean
test('modelCallScan lists a command with no script extension as unchecked by its program name, and npx too', () => withDir((dir) => {
  assert.deepEqual(scanPlugin(dir, 'a', '"${CLAUDE_PLUGIN_ROOT}/bin/notify"', { 'bin/notify': API }), fxScan([], ['notify']))
  const { home, projectDir } = settingsHome(join(dir, 'b'), stop('npx -y some-tool'))
  assert.deepEqual(scanOf(home, projectDir), [{ source: 'user', hits: [], unchecked: ['npx'] }])
}))

// wrong implementation: reads the code inside -e or -c as a checked script
test('modelCallScan lists node -e and python3 -c hooks as unchecked', () => withDir((dir) => {
  const hooks = [{ type: 'command', command: 'node -e "process.exit(0)"', timeout: 30 }, { type: 'command', command: "python3 -c 'print(1)'", timeout: 30 }]
  const { home, projectDir } = settingsHome(dir, { Stop: [{ hooks }] })
  assert.deepEqual(scanOf(home, projectDir), [{ source: 'user', hits: [], unchecked: ['node', 'python3'] }])
}))

// wrong implementation: matches only the claude word with -p glued to it, so a spawn with separate string arguments passes
test('modelCallScan finds spawn and execFile of claude with -p or --print as separate string arguments', () => withDir((dir) => {
  const files = {
    'hooks/h.mjs': "import './b.mjs'\nspawn('claude', ['-p', prompt])\n",
    'hooks/b.mjs': 'execFile("claude", ["--print"])\n',
  }
  assert.deepEqual(scanPlugin(dir, 'a', pluginCmd('hooks/h.mjs'), files), fxScan(['b.mjs', 'h.mjs'], []))
}))

// wrong implementation: reads a script under a memory folder because it is inside the plugin
test('modelCallScan never reads a script under an agent-memory folder and lists the hook as unchecked', () => withDir((dir) => {
  const files = { 'agent-memory/h.mjs': API }
  assert.deepEqual(scanPlugin(dir, 'a', pluginCmd('agent-memory/h.mjs'), files), fxScan([], ['h.mjs']))
}))

// wrong implementation: runs `bash -c command` for an exec-form hook, which drops its args
test('an exec-form hook is replayed with its args and no shell in both spawn modes', { timeout: 120000 }, () => withDir(async (dir) => {
  const input = fixtureInput({ event: 'PreToolUse', name: 'Bash', cwd: dir, sessionId: 's1' })
  for (const mode of ['direct', 'bash']) {
    const marker = join(dir, `${mode}.txt`).replaceAll('\\', '/')
    const script = join(dir, `${mode}.mjs`)
    markerScript(script, marker)
    await timeGroup([row({ command: process.execPath, args: [script] })], input, direct(dir, { spawnMode: mode }))
    assert.equal(existsSync(marker), true, mode)
  }
  const capMarker = join(dir, 'capture.txt').replaceAll('\\', '/')
  const capScript = join(dir, 'capture.mjs')
  markerScript(capScript, capMarker)
  const { home, projectDir } = settingsHome(join(dir, 'cap'), { PreToolUse: [{ matcher: 'Bash', hooks: [execHook([capScript])] }] })
  await captureOf(home, projectDir, { spawnMode: 'bash' })
  assert.equal(existsSync(capMarker), true)
}))

// wrong implementation: fills ${CLAUDE_PROJECT_DIR} with the home folder
test('modelCallScan reads a project hook script from the project folder', () => withDir((dir) => {
  const { home, projectDir } = settingsHome(dir, {})
  put(join(projectDir, '.claude', 'settings.json'), { hooks: stop('node "${CLAUDE_PROJECT_DIR}/hooks/p.mjs"') })
  put(join(projectDir, 'hooks', 'p.mjs'), API)
  assert.notEqual(home, projectDir)
  const scan = modelCallScan(collectHooks({ home, projectDir }).rows, home, projectDir)
  assert.deepEqual(scan.flatMap((s) => s.hits), ['p.mjs'])
  assert.deepEqual(scan.flatMap((s) => s.unchecked), [])
}))

// wrong implementation: lists basenames cut from the command, which can carry a value from a NAME=value word
test('modelCallScan names an unchecked script by its command id and leaks nothing from the command', () => withDir((dir) => {
  const { home, projectDir } = settingsHome(dir, stop('KEY=MARKER_F.js node rel/h.mjs'))
  const scan = scanOf(home, projectDir)
  assert.deepEqual(scan, [{ source: 'user', hits: [], unchecked: ['h.mjs'] }])
  assert.equal(JSON.stringify(scan).includes('MARKER_F'), false)
}))

// wrong implementation: a spawn that throws at once rejects the whole group
test('a hook whose spawn throws at once is recorded with the error code and the group still resolves', { timeout: 120000 }, () => withDir(async (dir) => {
  const input = fixtureInput({ event: 'PreToolUse', name: 'Bash', cwd: dir, sessionId: 's1' })
  const nul = await timeGroup([sleepRow(sleepScript(dir), '1\u0000x')], input, direct(dir))
  assert.equal(nul.perHook[0].error, 'ERR_INVALID_ARG_VALUE')
  assert.equal(nul.perHook[0].decision, 'error')
}))

// wrong implementation: a .cmd file with no shell throws EINVAL out of the group on Windows
test('a .cmd hook run with no shell is recorded as EINVAL', { timeout: 120000, skip: process.platform !== 'win32' }, () => withDir(async (dir) => {
  const cmd = join(dir, 'h.cmd')
  put(cmd, '@echo off\r\n')
  const input = fixtureInput({ event: 'PreToolUse', name: 'Bash', cwd: dir, sessionId: 's1' })
  const t = await timeGroup([row({ command: q(cmd) })], input, direct(dir))
  assert.equal(t.perHook[0].error, 'EINVAL')
}))

// wrong implementation: loads the files before it checks the reading, so a missing file hides the usage error
test('main --compare checks the reading before it loads any file', () => withDir(async (dir) => {
  await assert.rejects(main(['--compare', join(dir, 'a.json'), join(dir, 'b.json'), '--reading', 'z'], { stdout: { write() {} } }), { code: 'EUSAGE' })
}))

// wrong implementation: --home is also the home the replayed hooks get, or they get the user's own
test('main gives replayed hooks a temp home with an empty .claude, never --home or the real one, and removes it', { timeout: 120000 }, () => withDir(async (dir) => {
  const marker = join(dir, 'marker.json')
  const script = join(dir, 'hooks', 'who.mjs')
  put(script, [
    "import { readdirSync, writeFileSync } from 'node:fs'",
    "import { join } from 'node:path'",
    'const { HOME, USERPROFILE } = process.env',
    `writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ HOME, USERPROFILE, claude: readdirSync(join(HOME, '.claude')) }))`,
    '',
  ].join('\n'))
  const { home, projectDir } = settingsHome(dir, onBash({ type: 'command', command: nodeCmd(script), timeout: 30 }))
  const out = join(dir, 'out')
  mkdirSync(out)
  await main([
    '--label', 'before', '--out', out, '--home', home, '--project', projectDir, '--spawn', 'direct', '--configs', 'C2',
    '--calls', '1', '--warmups', '0', '--cold', '0', '--sessions', '0', '--block', '1',
  ], { stdout: { write() {} }, run: gitOnly })
  const seen = JSON.parse(readFileSync(marker, 'utf8'))
  assert.equal(seen.HOME, seen.USERPROFILE)
  assert.deepEqual(seen.claude, [])
  assert.equal(dirname(seen.HOME), tmpdir())
  assert.match(basename(seen.HOME), /^hook-latency-home-/)
  assert.equal(existsSync(seen.HOME), false)
  const saved = JSON.parse(readFileSync(join(out, readdirSync(out)[0]), 'utf8'))
  assert.equal(saved.home_left, null)
}))

// wrong implementation: runs a hook in the user's home when no --home is given, so its files land in the real ~/.claude
test('a hook that writes to ~/.claude writes in the temp home and leaves the home folders as they were', { timeout: 120000 }, () => withDir(async (dir) => {
  const script = join(dir, 'hooks', 'write.mjs')
  put(script, "import { writeFileSync } from 'node:fs'\nimport { homedir } from 'node:os'\nimport { join } from 'node:path'\nwriteFileSync(join(homedir(), '.claude', 'x'), 'x')\n")
  const { home, projectDir } = settingsHome(dir, onBash({ type: 'command', command: nodeCmd(script), timeout: 30 }))
  mkdirSync(join(OWN_HOME, '.claude'), { recursive: true })
  const r = await captureOf(home, projectDir)
  assert.deepEqual(readdirSync(join(OWN_HOME, '.claude')), [])
  assert.deepEqual(readdirSync(join(home, '.claude')), ['settings.json'])
  assert.ok(r.writes.some((w) => w.root === 'home' && w.path === '.claude/x' && w.change === 'added'), JSON.stringify(r.writes))
}))

// wrong implementation: $HOME is left to the hook's own environment, the temp home, so a user's hook under ~/.claude is not found
test('a hook named by $HOME, ${HOME} or ~/ is found in the discovery home in both spawn modes', { timeout: 120000 }, () => withDir(async (dir) => {
  const home = join(dir, 'home')
  put(join(home, '.claude', 'hooks', 'a b.mjs'), '')
  const node = q(process.execPath)
  const commands = [`${node} "$HOME/.claude/hooks/a b.mjs"`, `${node} "\${HOME}/.claude/hooks/a b.mjs"`, `${node} ~/.claude/hooks/a" "b.mjs`]
  const execHome = join(dir, 'exec')
  mkdirSync(execHome)
  for (const spawnMode of ['bash', 'direct']) {
    const { perHook } = await timeGroup(commands.map((command) => row({ command })), bashInput(dir), { spawnMode, cwd: dir, home, execHome })
    assert.deepEqual(perHook.map((h) => h.exit), [0, 0, 0], spawnMode)
  }
}))

// wrong implementation: fills the whole command, so bash strips the backslashes of a Windows path outside quotes
test('in bash mode the plugin and project folders are left for bash to fill in', { timeout: 120000 }, () => withDir(async (dir) => {
  put(join(dir, 'h.mjs'), '')
  const paths = ['$CLAUDE_PROJECT_DIR/h.mjs', '${CLAUDE_PLUGIN_ROOT}/h.mjs', '"${CLAUDE_PLUGIN_ROOT:-none}/h.mjs"', '"${HOME:-none}/h.mjs"']
  const { perHook } = await timeGroup(paths.map((path) => row({ command: `${q(process.execPath)} ${path}`, pluginRoot: dir })), bashInput(dir), direct(dir, { spawnMode: 'bash' }))
  assert.deepEqual(perHook.map((h) => h.exit), [0, 0, 0, 0])
}))

// wrong implementation: passes the harness's own CLAUDE_CONFIG_DIR on, so a hook reads and writes the real settings folder
test('CLAUDE_CONFIG_DIR does not reach a hook', { timeout: 120000 }, () => withDir(async (dir) => {
  const script = join(dir, 'config.mjs')
  put(script, 'process.exitCode = Object.keys(process.env).some(key => /^claude_config_dir$/i.test(key)) ? 1 : 0\n')
  const { perHook } = await timeGroup([row({ command: nodeCmd(script) })], bashInput(dir), direct(dir, { env: { CLAUDE_CONFIG_DIR: dir } }))
  assert.equal(perHook[0].exit, 0)
}))

// wrong implementation: passes HOMEDRIVE and HOMEPATH on, or leaves them out (node then fills them in from its own environment), so a hook that
// builds the home folder from the two writes in the user's own
test("every home variable in a hook's environment names the temp home", { timeout: 120000 }, () => withDir(async (dir) => {
  const [seen, script, execHome] = ['env.json', 'env.mjs', 'exec'].map((name) => join(dir, name))
  put(script, [
    "import { writeFileSync } from 'node:fs'",
    'const { HOME, USERPROFILE, HOMEDRIVE, HOMEPATH } = process.env',
    `writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ HOME, USERPROFILE, HOMEDRIVE, HOMEPATH }))`,
    '',
  ].join('\n'))
  const given = { HOMEDRIVE: 'X:', HOMEPATH: '\\Users\\someone' }
  await timeGroup([row({ command: nodeCmd(script) })], bashInput(dir), direct(dir, { execHome, env: given }))
  const drive = process.platform === 'win32' ? { HOMEDRIVE: execHome.slice(0, 2), HOMEPATH: execHome.slice(2) } : given // they name a home on Windows only
  assert.deepEqual(JSON.parse(readFileSync(seen, 'utf8')), { HOME: execHome, USERPROFILE: execHome, ...drive })
}))

// wrong implementation: starts a hook's clock before its command and environment are built, so that work counts as the hook's own time
test('a hook is timed from its spawn, and a command that cannot be started has 0 ms', { timeout: 120000 }, () => withDir(async (dir) => {
  const BUILD_MS = 300
  const ROUNDING_MS = 1
  const waited = () => {
    const start = performance.now()
    while (performance.now() - start < BUILD_MS);
    return 'x'
  }
  const env = { get SLOW() { return waited() } } // read when the hook's environment is built, which then takes BUILD_MS
  const run = async (over) => {
    const start = performance.now()
    const { perHook } = await timeGroup([row(over)], bashInput(dir), direct(dir, { env }))
    return { ...perHook[0], elapsed: performance.now() - start }
  }
  const hook = await run({ command: `${nodeCmd(sleepScript(dir))} 0` })
  assert.equal(hook.exit, 0)
  assert.ok(hook.elapsed - hook.ms >= BUILD_MS - ROUNDING_MS, `took ${hook.elapsed} hook ${hook.ms}`)
  const unstarted = [await run({ command: '' }), await run({ type: 'prompt', command: null })]
  assert.deepEqual(unstarted.map(({ error, ms }) => [error, ms]), [['EMPTY_COMMAND', 0], ['NOT_A_COMMAND', 0]])
}))

// wrong implementation: falls back to the real home folder when no home is given
test('timeGroup and perCall refuse to run without both home folders', () => withDir(async (dir) => {
  const { home, execHome, ...rest } = direct(dir)
  await assert.rejects(timeGroup([], bashInput(dir), { ...rest, home }), /execHome/)
  await assert.rejects(timeGroup([], bashInput(dir), { ...rest, execHome }), /home/)
  await assert.rejects(perCall([], 'Bash', rest), /home/)
}))

// wrong implementation: drops what a hook prints and keeps its time alone, or reads a refusal, a failure or cut-off output as none
test('each hook gets one decision, the first that fits, and its text is not kept', { timeout: 300000 }, () => withDir(async (dir) => {
  const say = sayScript(dir)
  const cases = [
    [1, permission('deny'), 'error'], [2, permission('allow'), 'block'], [0, { decision: 'block', reason: 'MARKER' }, 'block'], [0, { continue: false }, 'block'],
    [0, permission('deny', { permissionDecisionReason: 'MARKER' }), 'deny'], [0, permission('ask'), 'ask'], [0, permission('allow', { additionalContext: 'MARKER' }), 'allow'],
    [0, { hookSpecificOutput: { additionalContext: 'MARKER' }, systemMessage: 'MARKER' }, 'context'], [0, { systemMessage: 'MARKER' }, 'message'],
    [0, { suppressOutput: true }, 'none'], [0, '', 'none'], [0, 'MARKER in plain words', 'text'],
  ]
  const regs = cases.map(([exit, output]) => row({ command: process.execPath, args: [say, String(exit), typeof output === 'string' ? output : JSON.stringify(output)] }))
  const { perHook } = await timeGroup(regs, bashInput(dir), direct(dir, { parallel: false }))
  assert.deepEqual(perHook.map((h) => h.decision), cases.map(([, , decision]) => decision))
  assert.equal(JSON.stringify(perHook).includes('MARKER'), false)
}))

// wrong implementation: stops reading at the cap, so the hook blocks on a full pipe until its time limit, or reads the cut-off text as none
test('a hook that prints 2 MB runs to its end and its output is unread', { timeout: 120000 }, () => withDir(async (dir) => {
  put(join(dir, 'big.mjs'), 'process.stdout.write("x".repeat(2 * 1024 * 1024))\n')
  const { perHook } = await timeGroup([row({ command: nodeCmd(join(dir, 'big.mjs')) })], bashInput(dir), direct(dir))
  assert.deepEqual([perHook[0].exit, perHook[0].timedOut, perHook[0].decision], [0, false, 'unread'])
}))

// wrong implementation: takes the time when stdout closes, so a process the hook leaves behind counts as the hook's own time
test('a hook that leaves a background process holding its stdout is timed to its own exit', { timeout: 120000 }, () => withDir(async (dir) => {
  const LEFT_MS = 60000
  const READ_ON_MS = 400 // the harness reads on for 500 ms after the exit; that wait belongs to no figure
  const pid = join(dir, 'left.pid')
  put(join(dir, 'leave.mjs'), [
    "import { spawn } from 'node:child_process'",
    "import { writeFileSync } from 'node:fs'",
    "import { dirname } from 'node:path'",
    `const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${LEFT_MS})'], { cwd: dirname(process.execPath), detached: true, stdio: ['ignore', 'inherit', 'ignore'], windowsHide: true })`,
    `writeFileSync(${JSON.stringify(pid)}, String(left.pid))`,
    'left.unref()',
    `process.stdout.write(${JSON.stringify(JSON.stringify(permission('allow')))})`,
    '',
  ].join('\n'))
  try {
    const start = performance.now()
    const { wallMs, perHook } = await timeGroup([row({ command: nodeCmd(join(dir, 'leave.mjs')) })], bashInput(dir), direct(dir))
    const elapsed = performance.now() - start
    assert.deepEqual([perHook[0].decision, perHook[0].timedOut, perHook[0].exit], ['allow', false, 0])
    assert.ok(perHook[0].ms < LEFT_MS / 2, String(perHook[0].ms))
    assert.ok(elapsed - Math.max(wallMs, perHook[0].ms) >= READ_ON_MS, `took ${elapsed} hook ${perHook[0].ms} wall ${wallMs}`)
  } finally {
    process.kill(Number(readFileSync(pid, 'utf8')))
  }
}))

// wrong implementation: a capture that starts its hours of calls with a hook that refuses them, or that counts the check as a timed call
test('a refusal before the first timed call stops the capture and names the hook', { timeout: 120000 }, () => withDir(async (dir) => {
  const guard = countingScript(dir, 'guard', permission('deny'))
  const { home, projectDir } = settingsHome(dir, onBash({ type: 'command', command: nodeCmd(guard.path), timeout: 30 }))
  await assert.rejects(captureOf(home, projectDir, { calls: 3 }), (err) => /C2 Bash: guard\.mjs decided deny/.test(err.message) && !err.message.includes('\n'))
  assert.equal(guard.runs(), 1)
}))

// wrong implementation: times a denied call as a normal one and compares it with calls that ran
test('a denied warm call is counted, listed and makes the compare void', { timeout: 120000 }, () => withDir(async (dir) => {
  const guard = countingScript(dir, 'late', permission('deny'), 2)
  const { home, projectDir } = settingsHome(dir, onBash({ type: 'command', command: nodeCmd(guard.path), timeout: 30 }))
  const r = await captureOf(home, projectDir, { calls: 2 })
  const { kinds, hooks } = r.configs.C2
  assert.deepEqual([kinds.Bash.registrations, kinds.Bash.decisions, hooks[0].decisions], [1, { deny: 2 }, { deny: 2 }])
  assert.deepEqual(r.voiding, [{ config: 'C2', kind: 'Bash', command_id: 'late.mjs', decision: 'deny' }])
  const timed = (sha, decisions) => ({ ...r, section_team: { source: 'installed', version: '1', manifest_sha256: sha }, configs: { C2: { ...r.configs.C2, kinds: { Bash: { ...kinds.Bash, decisions } } } } })
  const compared = compareResults(timed('a', { none: 2 }), timed('b', kinds.Bash.decisions), 'c')
  assert.equal(compared.void, true)
  assert.match(compared.reason, /after.*Bash.*deny/)
}))

// wrong implementation: counts a cold call's decisions among its kind's, so a hook that refuses a cold call alone voids the warm figures
test("a kind's decisions are those of its warm calls, a hook's row holds those of its cold calls too", { timeout: 120000 }, () => withDir(async (dir) => {
  const guard = countingScript(dir, 'cold', permission('deny'), 3) // run 1 is the check before the first timed call, run 2 the warm call, run 3 the cold one
  const { home, projectDir } = settingsHome(dir, onBash({ type: 'command', command: nodeCmd(guard.path), timeout: 30 }))
  const { kinds, hooks } = (await captureOf(home, projectDir, { calls: 1, cold: 1, idleMs: 0 })).configs.C2
  assert.deepEqual([kinds.Bash.warm.n, kinds.Bash.cold.n, guard.runs()], [1, 1, 3])
  assert.deepEqual([kinds.Bash.decisions, hooks[0].decisions], [{ none: 1 }, { none: 1, deny: 1 }])
}))

// Removes a folder as soon as no process works in it any more.
async function removeWhenFree(path, waitMs, start = performance.now()) {
  try {
    rmSync(path, { recursive: true, force: true })
  } catch (err) {
    if (performance.now() - start > waitMs) throw err
    await sleep(100)
    await removeWhenFree(path, waitMs, start)
  }
}

// wrong implementation: names a temp folder it could not remove by its path, which can hold the user's name, or does not say that one is left.
// Windows keeps a folder that a process works in; elsewhere it can be removed.
test('a temp folder that cannot be removed is named in the result, never by its path', { timeout: 300000, skip: process.platform !== 'win32' }, () => withDir(async (dir) => {
  const STAY_MAX_MS = 240000 // each process the hook leaves ends when the test is done with it, and by itself after this
  const [done, seen, stay, leave] = ['done', 'folders.json', 'stay.mjs', 'leave.mjs'].map((name) => join(dir, name))
  put(stay, [
    "import { existsSync } from 'node:fs'",
    `const timer = setInterval(() => { if (existsSync(${JSON.stringify(done)}) || performance.now() > ${STAY_MAX_MS}) clearInterval(timer) }, 100)`,
    "process.send('up', () => process.disconnect())",
    '',
  ].join('\n'))
  put(leave, [
    "import { spawn } from 'node:child_process'",
    "import { writeFileSync } from 'node:fs'",
    'const folders = [process.cwd(), process.env.HOME]',
    `writeFileSync(${JSON.stringify(seen)}, JSON.stringify(folders))`,
    'for (const cwd of folders) {',
    `  const left = spawn(process.execPath, [${JSON.stringify(stay)}], { cwd, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true })`,
    "  await new Promise(up => left.once('message', up)) // it works in the folder from here on",
    '  left.unref()',
    '}',
    '',
  ].join('\n'))
  const { home, projectDir } = settingsHome(dir, onBash({ type: 'command', command: nodeCmd(leave), timeout: 120 }))
  try {
    const r = await captureOf(home, projectDir, { calls: 0 })
    const [scratch, execHome] = JSON.parse(readFileSync(seen, 'utf8')).map((path) => basename(path))
    assert.match(execHome, /^hook-latency-home-/)
    assert.deepEqual([r.scratch_left, r.home_left], [{ name: scratch, code: r.scratch_left?.code }, { name: execHome, code: r.home_left?.code }])
    for (const { code } of [r.scratch_left, r.home_left]) assert.match(code, /^E[A-Z]+$/)
    assert.equal(JSON.stringify(r).replaceAll('\\\\', '/').includes(tmpdir().replaceAll('\\', '/')), false, 'the result holds a temp path')
  } finally {
    put(done, '')
    for (const path of existsSync(seen) ? JSON.parse(readFileSync(seen, 'utf8')) : []) await removeWhenFree(path, STAY_MAX_MS)
  }
}))

// wrong implementation: takes a folder with no hooks/hooks.json and times a section-team without hooks as a fast one
test('--st-root needs a folder with hooks/hooks.json', () => withDir(async (dir) => {
  const { home, projectDir } = settingsHome(dir, {})
  const args = ['--label', 'after', '--out', dir, '--home', home, '--project', projectDir, '--configs', 'ST', '--calls', '0', '--warmups', '0', '--cold', '0', '--sessions', '0', '--st-root', dir]
  await assert.rejects(main(args, { stdout: { write() {} }, run: gitOnly }), { code: 'EUSAGE' })
}))

// wrong implementation: a scan that skips the modules a hook imports, or a capture that runs hooks before scanning
test('modelCallScan finds a model call in an imported module, and runCapture rejects EMODELCALL before any hook runs', { timeout: 120000 }, () => withDir(async (dir) => {
  const marker = join(dir, 'hook-ran.txt')
  const { home, projectDir, plugin } = pluginHome(dir, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: pluginCmd('hooks/mark.mjs'), timeout: 30 }] }] })
  const mark = join(plugin, 'hooks', 'mark.mjs')
  markerScript(mark, marker)
  put(mark, `import './llm.mjs'\n${readFileSync(mark, 'utf8')}`)
  put(join(plugin, 'hooks', 'llm.mjs'), API)
  assert.deepEqual(scanOf(home, projectDir), fxScan(['llm.mjs'], []))
  assert.deepEqual(modelCallScan([row({ command: `${q(process.execPath)} ${q(sleepScript(dir))} 1` })], home), [])
  await assert.rejects(captureOf(home, projectDir), { code: 'EMODELCALL' })
  assert.equal(existsSync(marker), false)
}))

// wrong implementation: looks only at script files, so an inline model call in the command text passes
test('modelCallScan lists a command that itself runs claude -p as a command text hit, and runCapture rejects it', { timeout: 120000 }, () => withDir(async (dir) => {
  const marker = join(dir, 'hook-ran.txt')
  const script = join(dir, 'hooks', 'mark.mjs')
  markerScript(script, marker)
  const { home, projectDir } = settingsHome(dir, stop(`${nodeCmd(script)} claude -p "hi"`))
  assert.deepEqual(scanOf(home, projectDir), [{ source: 'user', hits: ['command text'], unchecked: [] }])
  await assert.rejects(captureOf(home, projectDir), { code: 'EMODELCALL' })
  assert.equal(existsSync(marker), false)
}))

// wrong implementation: a python -c hook counts as checked because a script path inside its code was read, and its code runs
test('a python -c hook is unchecked even when its code names a plugin script, and runCapture rejects it before it runs', { timeout: 120000 }, () => withDir(async (dir) => {
  const marker = join(dir, 'hook-ran.txt').replaceAll('\\', '/')
  const command = `python3 -c 'open(r"${marker}", "w").write("x"); run(r"` + '${CLAUDE_PLUGIN_ROOT}' + `/scripts/y.py")'`
  const { home, projectDir, plugin } = pluginHome(dir, stop(command))
  put(join(plugin, 'scripts', 'y.py'), API)
  const scan = scanOf(home, projectDir)
  assert.equal(scan.length, 1)
  assert.deepEqual([scan[0].source, scan[0].hits, scan[0].unchecked.length], ['plugin:fx@fx', ['y.py'], 1])
  await assert.rejects(captureOf(home, projectDir), { code: 'EMODELCALL' })
  assert.equal(existsSync(marker), false)
}))

// wrong implementation: reads the folder of a settings script, so a neighbour no hook imports is found
test('modelCallScan does not read a neighbour of a settings script that nothing imports', () => withDir((dir) => {
  const { home, projectDir } = settingsHome(dir, stop(nodeCmd(join(dir, 'hooks', 'y.mjs'))))
  put(join(dir, 'hooks', 'y.mjs'), 'process.exit(0)\n')
  put(join(dir, 'hooks', 'z.mjs'), API)
  put(join(dir, 'other', 'z.mjs'), API)
  assert.deepEqual(scanOf(home, projectDir), [])
}))

// wrong implementation: skips a script it cannot find, so a relative path passes as checked and clean
test('modelCallScan lists a relative script path as unchecked', () => withDir((dir) => {
  const { home, projectDir } = settingsHome(dir, stop('node rel/x.mjs'))
  assert.deepEqual(scanOf(home, projectDir), [{ source: 'user', hits: [], unchecked: ['x.mjs'] }])
}))

// wrong implementation: runs a prompt hook's text as a command, or does not count it as a model call
test('a prompt hook is a model call that is never replayed or run', { timeout: 120000 }, () => withDir(async (dir) => {
  const marker = join(dir, 'hook-ran.txt').replaceAll('\\', '/')
  const prompt = `$(node -e "require('node:fs').writeFileSync('${marker}', 'x')")`
  const { home, projectDir } = settingsHome(dir, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'prompt', prompt, timeout: 30 }] }] })
  assert.deepEqual(scanOf(home, projectDir), [{ source: 'user', hits: ['prompt hook'], unchecked: [] }])
  await assert.rejects(captureOf(home, projectDir), { code: 'EMODELCALL' })
  const r = await captureOf(home, projectDir, { allowModelCalls: true })
  assert.deepEqual(r.not_replayed, [{ source: 'user', event: 'PreToolUse', type: 'prompt', command_id: 'prompt' }])
  assert.equal(existsSync(marker), false)
  const promptRow = collectHooks({ home, projectDir }).rows[0]
  const input = fixtureInput({ event: 'PreToolUse', name: 'Bash', cwd: dir, sessionId: 's1' })
  const t = await timeGroup([promptRow], input, direct(dir))
  assert.equal(t.perHook[0].error, 'NOT_A_COMMAND')
  assert.equal(existsSync(marker), false)
}))

// wrong implementation: a mean, or an unweighted pooled median
test('pooledStats gives the weighted nearest-rank median of skewed samples, not the mean', () => {
  const byKind = { Bash: [10, 20], Edit: [1000, 2000, 3000, 4000] }
  const mean = (10 + 20 + 1000 + 2000 + 3000 + 4000) / 6
  const bashHeavy = pooledStats(byKind, { Bash: 90, Edit: 10 })
  assert.equal(bashHeavy.median, 20)
  assert.notEqual(bashHeavy.median, mean)
  assert.equal(pooledStats(byKind, { Bash: 10, Edit: 90 }).median, 2000)
})

// a capture as runCapture gives it, as far as the compare reads it, timing the section-team named sha
const kindOf = (over = {}) => ({ registrations: 1, decisions: { none: 200 }, warm: { n: 200 }, ...over })
const captured = (sha, { kinds = { Bash: kindOf(), Read: kindOf({ registrations: 0, decisions: {} }) }, ...over } = {}) => ({
  cli: { running: '2.1.335', on_path: '2.1.335' }, spawn_mode: 'bash', weights: { Bash: 3 }, section_team: { source: 'installed', version: '0.6.4', manifest_sha256: sha },
  configs: { ST: { kinds, pooled: { median: 200, p95: 2500 } } }, ...over,
})

// wrong implementation: compares runs taken with different CLIs, or ignores the reading, or prints versions that read alike for two builds
test('compareResults gives the a9 result and which section-team each capture timed, and is void when the CLI or the spawn mode differs', () => {
  const [before, after] = [captured('a'), captured('b')]
  const section_team = { before: before.section_team, after: after.section_team }
  assert.deepEqual(compareResults(before, after, 'a'), { void: false, section_team, ...a9(before, after, 'a') })
  for (const over of [{ cli: { running: '2.1.335', on_path: '2.1.340' } }, { cli: { running: '2.1.340', on_path: '2.1.335' } }, { spawn_mode: 'direct' }]) {
    const compared = compareResults(before, captured('b', over), 'a')
    assert.deepEqual([compared.void, typeof compared.reason, compared.section_team], [true, 'string', section_team], JSON.stringify(over))
  }
})

// wrong implementation: compares figures of other calls, or reads a refused or failed call as a fast one
test('compareResults is void when the kinds, weights or calls differ, a decision is no normal call, or one section-team was timed twice', () => {
  const reasonOf = (after, before = captured('a')) => compareResults(before, after, 'a').reason
  const bash = (over) => captured('b', { kinds: { Bash: kindOf(over), Read: kindOf() } })
  assert.match(reasonOf(captured('b', { kinds: { Bash: kindOf() } })), /kinds/)
  assert.match(reasonOf(captured('b', { weights: { Bash: 4 } })), /weights/)
  assert.match(reasonOf(bash({ warm: { n: 199 } })), /calls/)
  for (const decision of ['deny', 'block', 'ask', 'error', 'timeout', 'unread']) {
    assert.match(reasonOf(bash({ decisions: { none: 199, [decision]: 1 } })), new RegExp(`after.*Bash.*${decision}`))
    assert.match(reasonOf(captured('a'), bash({ decisions: { [decision]: 1 } })), new RegExp(`before.*Bash.*${decision}`))
  }
  assert.match(reasonOf(bash({ decisions: undefined })), /no decisions/)
  assert.match(reasonOf(captured('a')), /same section-team/)
  assert.match(reasonOf(captured('b', { section_team: undefined })), /which section-team/)
  assert.equal(reasonOf(bash({ decisions: { allow: 1, context: 1, message: 1, text: 1, none: 196 } })), undefined)
  assert.equal(reasonOf(captured('b', { weights: { Bash: 3, Read: 1 } })), undefined, 'a missing weight is 1')
})

// wrong implementation: voids on any configuration, or reads the session events
test('compareResults reads the decisions of the configuration the reading names, never the session events', () => {
  const refused = { Bash: kindOf({ decisions: { deny: 200 } }) }
  const pooled = { median: 200, p95: 2500 }
  const sessions = { Stop: { registrations: 1, decisions: { block: 30 } } }
  const both = (sha) => captured(sha, { configs: { ST: { kinds: { Bash: kindOf() }, pooled, sessions }, C1: { kinds: refused, pooled } } })
  assert.equal(compareResults(both('a'), both('b'), 'a').void, false)
  assert.equal(compareResults(both('a'), both('b'), 'b').void, true)
})
