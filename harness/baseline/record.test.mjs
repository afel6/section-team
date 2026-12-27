import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { put, withDir } from './test-helpers.mjs'
import {
  ST_KEY, agentToolFlags, canonicalJson, cliVersions, companionOptOuts, describeError,
  buildRecord, collectHooks, loadRecord, mcpServerNames, modeCensus, registrations, sectionTeamRef, sha256, writeRecord,
} from './record.mjs'

const recordPath = fileURLToPath(new URL('./record.mjs', import.meta.url))
const HOOK = (command, extra = {}) => ({ type: 'command', command, ...extra })

// a home and a project folder under dir, with user settings and installed plugins {key: root}
function fixture(dir, { settings = {}, plugins = {}, projectSettings, localSettings } = {}) {
  const home = join(dir, 'home')
  const projectDir = join(dir, 'proj')
  mkdirSync(projectDir, { recursive: true })
  put(join(home, '.claude', 'settings.json'), settings)
  if (projectSettings) put(join(projectDir, '.claude', 'settings.json'), projectSettings)
  if (localSettings) put(join(projectDir, '.claude', 'settings.local.json'), localSettings)
  const installed = Object.fromEntries(Object.entries(plugins).map(([key, root]) => [key, [{ scope: 'user', installPath: root, version: '1.0.0', gitCommitSha: 'a'.repeat(40) }]]))
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: installed })
  return { home, projectDir }
}
const rowOf = (rows, source, commandId) => rows.find((r) => r.source === source && r.command_id === commandId)

function hermeticEnv(emptyPathDir) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(path|claude_code_execpath)$/i.test(k)) env[k] = v
  env.PATH = emptyPathDir
  return env
}
function runCli(dir, args) {
  const emptyPath = join(dir, 'empty-path')
  mkdirSync(emptyPath, { recursive: true })
  return spawnSync(process.execPath, [recordPath, ...args], { env: hermeticEnv(emptyPath), encoding: 'utf8', timeout: 120000 })
}
const oneLine = (text) => text.trim() !== '' && !text.trim().includes('\n') && !text.includes('    at ')
function goodRun(dir, home, projectDir) {
  const out = join(dir, 'out')
  mkdirSync(out, { recursive: true })
  const r = runCli(dir, ['--label', 'before', '--out', out, '--home', home, '--project', projectDir])
  assert.equal(r.status, 0, r.stderr)
  return readFileSync(r.stdout.trim(), 'utf8')
}

// wrong implementation: reads only hooks/hooks.json
test('registrations lists hooks from hooks.json, plugin.json inline hooks and a custom hooks path', () => withDir((dir) => {
  const a = join(dir, 'a'); const b = join(dir, 'b'); const c = join(dir, 'c'); const d = join(dir, 'd')
  put(join(a, 'hooks', 'hooks.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [HOOK('node a.mjs', { timeout: 5 })] }] } })
  put(join(b, '.claude-plugin', 'plugin.json'), { name: 'b', hooks: { Stop: [{ hooks: [HOOK('node b-inline.mjs', { timeout: 5 })] }] } })
  put(join(c, '.claude-plugin', 'plugin.json'), { name: 'c', hooks: './custom/h.json' })
  put(join(c, 'custom', 'h.json'), { hooks: { SessionStart: [{ hooks: [HOOK('node c.mjs', { timeout: 5 })] }] } })
  put(join(d, '.claude-plugin', 'plugin.json'), { name: 'd', hooks: './hooks/hooks.json' })
  put(join(d, 'hooks', 'hooks.json'), { hooks: { Stop: [{ hooks: [HOOK('node d.mjs', { timeout: 5 })] }] } })
  const enabled = { 'a@mkt': true, 'b@mkt': true, 'c@mkt': true, 'd@mkt': true }
  const { home, projectDir } = fixture(dir, {
    settings: { enabledPlugins: enabled, hooks: { Stop: [{ hooks: [HOOK('node u.mjs', { timeout: 5 })] }] } },
    plugins: { 'a@mkt': a, 'b@mkt': b, 'c@mkt': c, 'd@mkt': d },
  })
  const { rows } = registrations({ home, projectDir })
  assert.ok(rowOf(rows, 'user', 'u.mjs'))
  assert.equal(rowOf(rows, 'plugin:a@mkt', 'a.mjs').matcher, 'Bash')
  assert.equal(rowOf(rows, 'plugin:b@mkt', 'b-inline.mjs').event, 'Stop')
  assert.equal(rowOf(rows, 'plugin:c@mkt', 'c.mjs').event, 'SessionStart')
  assert.equal(rows.filter((r) => r.source === 'plugin:d@mkt').length, 1)
}))

// wrong implementation: lists every installed plugin as active
test('a disabled plugin\'s hooks are recorded active:"off"', () => withDir((dir) => {
  const on = join(dir, 'on'); const off = join(dir, 'off'); const none = join(dir, 'none')
  for (const [root, name] of [[on, 'on'], [off, 'off'], [none, 'none']]) put(join(root, 'hooks', 'hooks.json'), { hooks: { Stop: [{ hooks: [HOOK(`node ${name}.mjs`, { timeout: 5 })] }] } })
  const plugins = { 'on@m': on, 'off@m': off, 'none@m': none }
  const settings = { enabledPlugins: { 'on@m': true, 'off@m': false } }
  const f = fixture(dir, { settings, plugins })
  const { rows } = registrations(f)
  assert.equal(rowOf(rows, 'plugin:on@m', 'on.mjs').active, 'on')
  assert.equal(rowOf(rows, 'plugin:off@m', 'off.mjs').active, 'off')
  assert.equal(rowOf(rows, 'plugin:none@m', 'none.mjs').active, 'unknown')
  const all = fixture(join(dir, 'x'), { settings: { ...settings, disableAllHooks: true }, plugins })
  assert.ok(registrations(all).rows.every((r) => r.active === 'off'))
}))

// wrong implementation: treats a synced plugin missing from enabledPlugins (or false) as off
test('synced plugins with hooks are recorded active:"unknown" unless sync is off', () => withDir((dir) => {
  const root = (home) => join(home, '.claude', 'plugins', 'synced', 'acct', 'sec-dir')
  const build = (sub, settings) => {
    const f = fixture(join(dir, sub), { settings })
    put(join(root(f.home), '.claude-plugin', 'plugin.json'), { name: 'security-guidance' })
    put(join(root(f.home), 'hooks', 'hooks.json'), { hooks: { Stop: [{ hooks: [HOOK('node guard.mjs', { timeout: 5 })] }] } })
    return rowOf(registrations(f).rows, 'synced:security-guidance', 'guard.mjs')
  }
  assert.equal(build('absent', {}).active, 'unknown')
  assert.equal(build('false', { enabledPlugins: { 'security-guidance@x': false } }).active, 'unknown')
  assert.equal(build('sync-off', { syncClaudeAiPlugins: false }).active, 'off')
}))

// wrong implementation: copies settings.env or a raw `FOO=bar node ...` command into the record, or names a hook by a word holding a value
test('the record holds no env values, no raw hook commands and no value in a command_id', () => withDir((dir) => {
  const rawCommand = 'SECRET=MARKER_CMD_9a1 node x.mjs'
  const planted = [
    ['KEY=MARKER_A.js node h.mjs', 'h.mjs'],
    ['bash -c "KEY=MARKER_B node h.mjs"', 'bash'],
    ['TOKEN="Bearer MARKER_C" curl x', 'curl'],
    ['"C:/Program Files/x/notify.exe" MARKER_E', 'notify.exe'],
  ]
  const http = { type: 'http', url: 'https://hooks.example.com/T0/MARKER_D' }
  const f = fixture(dir, { settings: { env: { TOKEN: 'MARKER_ENV_VALUE_7f3' }, hooks: { Stop: [{ hooks: [HOOK(rawCommand, { timeout: 5 }), ...planted.map(([c]) => HOOK(c, { timeout: 5 })), http] }] } } })
  const { rows } = registrations(f)
  const row = rowOf(rows, 'user', 'x.mjs')
  assert.equal(row.command_sha256, sha256(rawCommand))
  assert.equal('command' in row, false)
  assert.deepEqual(rows.map((r) => r.command_id).sort(), ['bash', 'curl', 'h.mjs', 'http', 'notify.exe', 'x.mjs'])
  for (const [command, id] of planted) assert.equal(rows.find((r) => r.command_sha256 === sha256(command)).command_id, id)
  const text = goodRun(dir, f.home, f.projectDir)
  const record = JSON.parse(text)
  for (const marker of ['MARKER_ENV_VALUE_7f3', 'MARKER_CMD_9a1', 'MARKER_A', 'MARKER_B', 'MARKER_C', 'MARKER_D', 'MARKER_E']) {
    assert.equal(text.includes(marker), false, marker)
    assert.equal(canonicalJson(record).includes(marker), false, marker)
  }
}))

// wrong implementation: drops the args of an exec-form hook, hashes only the command, or lets the args reach the record
test('an exec-form hook keeps its args on the collected row, is named by its script and hashed with its args, and its args never reach the record', () => withDir((dir) => {
  const script = join(dir, 'hooks', 'g.mjs').replaceAll('\\', '/')
  const args = [script, '--token=MARKER_G']
  const f = fixture(dir, { settings: { hooks: { Stop: [{ hooks: [HOOK(process.execPath, { args, timeout: 5 })] }] } } })
  const [collected] = collectHooks(f).rows
  assert.deepEqual(collected.args, args)
  assert.equal(collected.command_id, 'g.mjs')
  assert.equal(collected.command_sha256, sha256(JSON.stringify([process.execPath, ...args])))
  assert.notEqual(collected.command_sha256, sha256(process.execPath))
  const { rows } = registrations(f)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].command_id, 'g.mjs')
  assert.equal('args' in rows[0] || 'command' in rows[0], false)
  const record = buildRecord({ label: 'before', home: f.home, projectDir: f.projectDir, env: {}, run: () => { throw new Error('no') } })
  assert.equal(JSON.stringify(rows).includes('MARKER_G'), false)
  assert.equal(JSON.stringify(record).includes('MARKER_G'), false)
}))

// wrong implementation: runs only `claude --version` (2.1.335) and ignores the running binary
test('cli: running version from CLAUDE_CODE_EXECPATH, PATH version separately, mismatch flagged', () => {
  const env = { CLAUDE_CODE_EXECPATH: '/x/claude-code/2.1.353/abc/claude.exe' }
  const run = () => '2.1.335 (Claude Code)\n'
  const r = cliVersions({ env, run, settings: { autoUpdatesChannel: 'stable' } })
  assert.equal(r.running, '2.1.353')
  assert.equal(r.running_source, 'CLAUDE_CODE_EXECPATH')
  assert.equal(r.on_path, '2.1.335')
  assert.deepEqual(r.tested_range, ['2.1.318', '2.1.345'])
  assert.equal(r.in_range, false)
  assert.equal(r.on_path_in_range, true)
  assert.equal(r.auto_updates_channel, 'stable')
  assert.deepEqual(r.flags, [{ kind: 'cli_mismatch', running: '2.1.353', on_path: '2.1.335' }])
  const same = cliVersions({ env, run: () => '2.1.353\n', settings: {} })
  assert.deepEqual(same.flags, [])
  const throwing = cliVersions({ env, run: () => { throw new Error('no claude') }, settings: {} })
  assert.equal(throwing.on_path, null)
  assert.deepEqual(throwing.flags, [])
})

// wrong implementation: reads only installed_plugins.json
test('section-team ref: installed SHA and marketplace ref both read; a mismatch is flagged', () => withDir((dir) => {
  const root = join(dir, 'st')
  put(join(root, 'b.txt'), 'bee'); put(join(root, 'sub', 'a.txt'), 'ay'); put(join(root, '.in_use', 'lock'), 'skip')
  const installed = { version: 2, plugins: { [ST_KEY]: [{ scope: 'user', installPath: root, version: '0.6.4', gitCommitSha: 'aaa111' }] } }
  const marketplaces = (ref) => ({ 'section-team': { source: { source: 'github', repo: 'o/r', ref } } })
  const r = sectionTeamRef({ installed, marketplaces: marketplaces('bbb222') })
  assert.equal(r.commit, 'aaa111')
  assert.equal(r.version, '0.6.4')
  assert.equal(r.marketplace_ref, 'bbb222')
  assert.equal(r.refs_agree, false)
  assert.equal(r.files, 2)
  const h = (s) => createHash('sha256').update(s).digest('hex')
  const lines = [`${h('ay')}  sub/a.txt\n`, `${h('bee')}  b.txt\n`]
  assert.equal(r.manifest_sha256, h(lines.sort((x, y) => (x.split('  ')[1] < y.split('  ')[1] ? -1 : 1)).join('')))
  assert.equal(sectionTeamRef({ installed, marketplaces: marketplaces('aaa111') }).refs_agree, true)
  assert.equal(sectionTeamRef({ installed, marketplaces: {} }).refs_agree, null)
}))

// wrong implementation: counts every *.json, every non-brief *.json, or the .brief.json files
test('modeCensus counts mode records only', () => withDir((dir) => {
  const modes = join(dir, 'home', '.claude', 'section-team', 'modes')
  put(join(modes, 'a.json'), { mode: 'balanced' }); put(join(modes, 'b.json'), { mode: 'fast' }); put(join(modes, 'c.json'), { mode: 'balanced' })
  put(join(modes, 'a.brief.json'), { brief: 'ab12' })
  put(join(modes, 'other.json'), {}); put(join(modes, 'broken.json'), '{not json')
  put(join(modes, 'cli-notice.txt'), 'x')
  const project = join(dir, 'proj')
  mkdirSync(project, { recursive: true })
  const c = modeCensus(join(dir, 'home'), project)
  assert.equal(c.window_days, 7)
  assert.equal(c.records, 3)
  assert.deepEqual(c.by_mode, { balanced: 2, fast: 1 })
  assert.equal(c.non_mode_records, 2)
  assert.equal(c.brief_records, 1)
  assert.equal(c.project_mode_file, 'absent')
  put(join(project, '.team', 'mode.json'), { mode: 'fast' })
  assert.equal(modeCensus(join(dir, 'home'), project).project_mode_file, 'fast')
  put(join(project, '.team', 'mode.json'), '{not json')
  assert.equal(modeCensus(join(dir, 'home'), project).project_mode_file, 'invalid')
}))

// wrong implementation: prints values, or reads only settings and misses the process env
test('companion opt-outs record key presence, not values', () => {
  const r = companionOptOuts({ settingsEnv: { PONYTAIL_SUBAGENT_MATCHER: 'MARKER_OPT_VALUE' }, processEnv: { ECC_SKIP_OBSERVE: '' } })
  assert.deepEqual(r, {
    PONYTAIL_SUBAGENT_MATCHER: { inSettings: true, inProcess: false },
    ECC_SKIP_OBSERVE: { inSettings: false, inProcess: true },
  })
  assert.equal(JSON.stringify(r).includes('MARKER_OPT_VALUE'), false)
})

// wrong implementation: overwrites an earlier record, or digests non-canonical JSON
test('writeRecord refuses to overwrite and its digest recomputes', () => withDir((dir) => {
  assert.equal(canonicalJson({ b: 1, a: { d: 1, c: [{ z: 1, y: 2 }] } }), '{"a":{"c":[{"y":2,"z":1}],"d":1},"b":1}')
  const record = { schema: 'baseline-record/v0', label: 'before', taken_at: '2026-12-20T10:11:12.345Z', z: { b: 1, a: 2 }, a: 1 }
  const path = writeRecord(dir, record)
  assert.equal(basename(path), 'baseline-before-2026-12-20T10-11-12-345Z.json')
  const text = readFileSync(path, 'utf8')
  const parsed = JSON.parse(text)
  const { digest, ...rest } = parsed
  assert.equal(digest, sha256(canonicalJson(rest)))
  assert.equal(text, canonicalJson(parsed) + '\n')
  assert.throws(() => writeRecord(dir, { ...record, z: 'later' }), { code: 'EEXIST' })
  assert.equal(readFileSync(path, 'utf8'), text)
  assert.throws(() => writeRecord(join(dir, 'missing'), record), { code: 'ENOOUT', path: join(dir, 'missing') })
}))

// wrong implementation: writing the docs' default (600) into timeout_s, or flagging only section-team's entries
test('an entry without timeout records timeout_s null and a no_timeout flag, for user, project, plugin and synced sources', () => withDir((dir) => {
  const plug = join(dir, 'plug')
  put(join(plug, 'hooks', 'hooks.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [HOOK('node p-none.mjs'), HOOK('node p-has.mjs', { timeout: 5 })] }] } })
  const mk = (name) => ({ PreToolUse: [{ matcher: 'Bash', hooks: [HOOK(`node ${name}.mjs`)] }] })
  const f = fixture(dir, {
    settings: { enabledPlugins: { 'p@m': true }, hooks: mk('user-none') },
    projectSettings: { hooks: mk('proj-none') },
    localSettings: { hooks: mk('local-none') },
    plugins: { 'p@m': plug },
  })
  const synced = join(f.home, '.claude', 'plugins', 'synced', 'acct', 'sdir')
  put(join(synced, '.claude-plugin', 'plugin.json'), { name: 'sp' })
  put(join(synced, 'hooks', 'hooks.json'), { hooks: mk('synced-none') })
  const { rows, flags } = registrations(f)
  const cases = [['user', 'user-none.mjs'], ['project', 'proj-none.mjs'], ['local', 'local-none.mjs'], ['plugin:p@m', 'p-none.mjs'], ['synced:sp', 'synced-none.mjs']]
  for (const [source, id] of cases) {
    assert.equal(rowOf(rows, source, id).timeout_s, null, source)
    assert.deepEqual(flags.find((x) => x.kind === 'no_timeout' && x.source === source), { kind: 'no_timeout', source, event: 'PreToolUse', matcher: 'Bash', command_id: id })
  }
  assert.equal(rowOf(rows, 'plugin:p@m', 'p-has.mjs').timeout_s, 5)
  assert.equal(flags.some((x) => x.command_id === 'p-has.mjs'), false)
}))

const agentFile = (root, name, tools) => put(join(root, 'agents', `${name}.md`), `---\nname: ${name}\ntools: ${tools}\n---\nbody\n`)

// wrong implementation: substring matching, or reading user settings only (misses plugin .mcp.json servers)
test('agent tool prefixes with no configured server are flagged; plugin .mcp.json servers count', () => withDir((dir) => {
  const agents = join(dir, 'agents-plugin'); const cfg = join(dir, 'cfg'); const bare = join(dir, 'bare')
  for (const n of ['ai-llm', 'frontend', 'testing', 'uiux']) agentFile(agents, n, 'Read, mcp__playwright__browser_click')
  put(join(cfg, '.mcp.json'), { mcpServers: { 'cfg-plug': { command: 'node' } } })
  agentFile(cfg, 'uses-cfg', 'Read, mcp__cfg-plug__*')
  put(join(bare, '.mcp.json'), { 'bare-plug': { command: 'node' } })
  agentFile(bare, 'uses-bare', 'mcp__bare-plug__thing')
  const f = fixture(dir, { settings: {} })
  put(join(f.home, '.claude.json'), { mcpServers: { 'playwright-skill': { command: 'node' } }, projects: { [f.projectDir]: { mcpServers: { pd: {} } } } })
  put(join(f.projectDir, '.mcp.json'), { mcpServers: { proj: {} } })
  const pluginRoots = [{ source: 'plugin:agents@m', root: agents }, { source: 'plugin:cfg@m', root: cfg }, { source: 'plugin:bare@m', root: bare }]
  const serverNames = mcpServerNames({ ...f, pluginRoots })
  assert.deepEqual(serverNames, ['bare-plug', 'cfg-plug', 'pd', 'playwright-skill', 'proj'])
  const flags = agentToolFlags({ ...f, pluginRoots, serverNames })
  assert.deepEqual(flags.map((x) => x.agent).sort(), ['ai-llm', 'frontend', 'testing', 'uiux'])
  for (const x of flags) assert.deepEqual([x.kind, x.prefix, x.server_found], ['tool_without_server', 'mcp__playwright__', false])
}))

// wrong implementation: copies the whole server object (env, headers) into the record
test('values planted in a server env and headers are absent from the serialized record', () => withDir((dir) => {
  const plug = join(dir, 'plug')
  put(join(plug, '.mcp.json'), { mcpServers: { 'plug-srv': { command: 'node', env: { K: 'MARKER_MCP_ENV_5d2' }, headers: { Authorization: 'MARKER_MCP_HDR_44c' } } } })
  const f = fixture(dir, { settings: { enabledPlugins: { 'p@m': true } }, plugins: { 'p@m': plug } })
  put(join(f.home, '.claude.json'), { mcpServers: { 'user-srv': { command: 'node', env: { K: 'MARKER_MCP_ENV_5d2' }, headers: { Authorization: 'MARKER_MCP_HDR_44c' } } } })
  const text = goodRun(dir, f.home, f.projectDir)
  const record = JSON.parse(text)
  for (const marker of ['MARKER_MCP_ENV_5d2', 'MARKER_MCP_HDR_44c']) {
    assert.equal(text.includes(marker), false, marker)
    assert.equal(canonicalJson(record).includes(marker), false, marker)
  }
  assert.ok(record.mcp_server_names.includes('user-srv'))
}))

// wrong implementation: one generic message for every error code, or a message without the path
test('describeError gives one distinct line naming the path for each error code', () => {
  const codes = ['ENOENT', 'EISDIR', 'ENOTDIR', 'EACCES', 'EPERM', 'EEXIST', 'ENOSPC', 'EROFS', 'EBUSY', 'ENOOUT', 'EBADJSON']
  const lines = codes.map((code) => describeError(Object.assign(new Error(`${code} failed\n    at x`), { code, path: '/some/PATH_MARK' })))
  for (const line of lines) {
    assert.ok(line.includes('/some/PATH_MARK'), line)
    assert.equal(line.includes('\n'), false, line)
  }
  assert.equal(new Set(lines).size, codes.length)
})

// wrong implementation: prints the stack or the whole multi-line message for an unknown error
test('describeError: an unknown error becomes cannot finish with its first line only', () => {
  const line = describeError(new Error('first line\nsecond line\n    at somewhere (file.js:1:1)'))
  assert.equal(line, 'cannot finish: first line')
})

// wrong implementation: lets a missing --out folder surface a stack trace or create the folder
test('cli: --out a missing folder exits 1 with one line naming it', () => withDir((dir) => {
  const f = fixture(dir)
  const out = join(dir, 'no-such-folder')
  const r = runCli(dir, ['--label', 'before', '--out', out, '--home', f.home, '--project', f.projectDir])
  assert.equal(r.status, 1)
  assert.ok(oneLine(r.stderr), r.stderr)
  assert.ok(r.stderr.includes('no-such-folder'), r.stderr)
  assert.equal(existsSync(out), false)
}))

// wrong implementation: treats an existing file as an output folder
test('cli: --out an existing file exits 1 with one line', () => withDir((dir) => {
  const f = fixture(dir)
  const out = join(dir, 'a-file.txt')
  writeFileSync(out, 'x')
  const r = runCli(dir, ['--label', 'before', '--out', out, '--home', f.home, '--project', f.projectDir])
  assert.equal(r.status, 1)
  assert.ok(oneLine(r.stderr), r.stderr)
}))

// wrong implementation: swallows an unreadable settings file or leaks its stack
test('cli: a settings.json that is a folder exits 1 with one line naming settings.json', () => withDir((dir) => {
  const f = fixture(dir)
  rmSync(join(f.home, '.claude', 'settings.json'))
  mkdirSync(join(f.home, '.claude', 'settings.json'))
  const out = join(dir, 'out')
  mkdirSync(out)
  const r = runCli(dir, ['--label', 'before', '--out', out, '--home', f.home, '--project', f.projectDir])
  assert.equal(r.status, 1)
  assert.ok(oneLine(r.stderr), r.stderr)
  assert.ok(r.stderr.includes('settings.json'), r.stderr)
}))

// wrong implementation: accepts any label or prints usage over several lines
test('cli: --label bad exits 1 with one line', () => withDir((dir) => {
  const f = fixture(dir)
  const out = join(dir, 'out')
  mkdirSync(out)
  const r = runCli(dir, ['--label', 'bad', '--out', out, '--home', f.home, '--project', f.projectDir])
  assert.equal(r.status, 1)
  assert.ok(oneLine(r.stderr), r.stderr)
}))

// wrong implementation: prints more than the path, or writes a record whose digest does not recompute
test('cli: a good run prints one path to a record with schema, label and a digest that recomputes', () => withDir((dir) => {
  const f = fixture(dir)
  const out = join(dir, 'out')
  mkdirSync(out)
  const r = runCli(dir, ['--label', 'before', '--out', out, '--home', f.home, '--project', f.projectDir])
  assert.equal(r.status, 0, r.stderr)
  assert.ok(oneLine(r.stdout), r.stdout)
  const path = r.stdout.trim()
  assert.ok(existsSync(path))
  const { digest, ...rest } = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(rest.schema, 'baseline-record/v0')
  assert.equal(rest.label, 'before')
  assert.equal(digest, sha256(canonicalJson(rest)))
}))

// wrong implementation: one invalid plugin file stops the record, or goes unreported
test('an invalid hooks.json or plugin.json in a plugin is flagged bad_json and the other rows still come', () => withDir((dir) => {
  const good = join(dir, 'good'); const badHooks = join(dir, 'bad-hooks'); const badManifest = join(dir, 'bad-manifest')
  put(join(good, 'hooks', 'hooks.json'), { hooks: { Stop: [{ hooks: [HOOK('node good.mjs', { timeout: 5 })] }] } })
  put(join(badHooks, 'hooks', 'hooks.json'), '{not json')
  put(join(badManifest, '.claude-plugin', 'plugin.json'), '{not json')
  put(join(badManifest, 'hooks', 'hooks.json'), { hooks: { Stop: [{ hooks: [HOOK('node other.mjs', { timeout: 5 })] }] } })
  const f = fixture(dir, {
    settings: { enabledPlugins: { 'good@m': true, 'bh@m': true, 'bm@m': true } },
    plugins: { 'good@m': good, 'bh@m': badHooks, 'bm@m': badManifest },
  })
  const synced = join(f.home, '.claude', 'plugins', 'synced', 'acct', 'sdir')
  put(join(synced, 'hooks', 'hooks.json'), '{not json')
  const { rows, flags } = registrations(f)
  assert.ok(rowOf(rows, 'plugin:good@m', 'good.mjs'))
  assert.ok(rowOf(rows, 'plugin:bm@m', 'other.mjs'))
  const bad = flags.filter((x) => x.kind === 'bad_json')
  assert.deepEqual(bad.map((x) => [x.source, x.path]).sort(), [
    ['plugin:bh@m', 'hooks/hooks.json'], ['plugin:bm@m', '.claude-plugin/plugin.json'], ['synced:sdir', 'hooks/hooks.json'],
  ])
}))

// wrong implementation: an invalid .mcp.json stops the record, or goes unreported
test('buildRecord flags an invalid .mcp.json of the project and of a plugin and still builds the record', () => withDir((dir) => {
  const plug = join(dir, 'plug')
  put(join(plug, '.mcp.json'), '{not json')
  const f = fixture(dir, { settings: { enabledPlugins: { 'p@m': true } }, plugins: { 'p@m': plug } })
  put(join(f.projectDir, '.mcp.json'), '{not json')
  const record = buildRecord({ label: 'before', home: f.home, projectDir: f.projectDir, env: {}, run: () => { throw new Error('no') } })
  assert.equal(record.schema, 'baseline-record/v0')
  assert.deepEqual(record.flags.filter((x) => x.kind === 'bad_json').map((x) => [x.source, x.path]).sort(), [['plugin:p@m', '.mcp.json'], ['project', '.mcp.json']])
}))

// wrong implementation: loads without checking the digest, or reports a changed file as missing
test('loadRecord loads a written record, throws EDIGEST when one value changed and ENOENT when missing', () => withDir((dir) => {
  const path = writeRecord(dir, { schema: 'baseline-record/v0', label: 'before', taken_at: '2026-12-20T10:11:12.345Z', a: 1 })
  assert.equal(loadRecord(path).a, 1)
  const altered = join(dir, 'altered.json')
  writeFileSync(altered, readFileSync(path, 'utf8').replace('"a":1', '"a":2'))
  assert.throws(() => loadRecord(altered), { code: 'EDIGEST' })
  assert.throws(() => loadRecord(join(dir, 'nope.json')), { code: 'ENOENT' })
}))

// wrong implementation: the CLI trusts a latency file whose digest does not recompute
test('cli: --latency an altered file exits 1 with one line', () => withDir((dir) => {
  const f = fixture(dir)
  const out = join(dir, 'out')
  mkdirSync(out)
  const latency = writeRecord(out, { schema: 'hook-latency/v0', label: 'before', taken_at: '2026-12-20T10:11:12.345Z', a: 1 })
  writeFileSync(latency, readFileSync(latency, 'utf8').replace('"a":1', '"a":2'))
  const r = runCli(dir, ['--label', 'before', '--out', out, '--home', f.home, '--project', f.projectDir, '--latency', latency])
  assert.equal(r.status, 1)
  assert.ok(oneLine(r.stderr), r.stderr)
}))
