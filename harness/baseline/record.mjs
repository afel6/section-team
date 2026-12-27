import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname, platform, release, totalmem } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { TESTED_MAX, TESTED_MIN, detectCliVersion, driftLine } from '../../hooks/lib/cli-version.mjs'
import { modeRecordDir } from '../../hooks/lib/mode-record.mjs'
import { PRUNE_MS, isMainModule } from '../../hooks/lib/paths.mjs'

// The baseline record: which section-team, CLI, hook registrations, modes and companion opt-outs a machine has at one capture.
// One JSON file per capture, created exclusively; commands are kept as a script name and a sha256, env as key names only.

export const ST_KEY = 'section-team@section-team'
export const OPT_OUT_NAMES = ['PONYTAIL_SUBAGENT_MATCHER', 'ECC_SKIP_OBSERVE']
export const LABELS = ['before', 'after']
export const SCRIPT_EXTS = ['mjs', 'cjs', 'js', 'ts', 'py', 'sh', 'cmd', 'ps1', 'bat']
export const SCRIPT_EXT = new RegExp(`\\.(?:${SCRIPT_EXTS.join('|')})$`, 'i')
export const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const SCHEMA = 'baseline-record/v0'
const ST_MARKETPLACE = 'section-team'
const ACCOUNT_KINDS = ['standard', 'admin']
const DAY_MS = 24 * 60 * 60 * 1000
const BYTES_PER_GB = 2 ** 30
const CLI_TIMEOUT_MS = 10_000
const COMMIT_SHA = /^[0-9a-f]{7,64}$/
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const objectOr = v => (isObject(v) ? v : {})
const keysOf = v => (isObject(v) ? Object.keys(v) : [])
const slashes = p => p.replaceAll('\\', '/')
const firstLine = text => String(text ?? '').split(/\r?\n/, 1)[0].trim()

export const sha256 = data => createHash('sha256').update(data).digest('hex')
export const usage = message => Object.assign(new Error(message), { code: 'EUSAGE' })

// Runs a program without a shell and returns its stdout; throws when it fails or runs past timeout (ms). env is the whole environment it
// gets (default: this process's own).
export const runCommand = (file, args, { env, timeout = CLI_TIMEOUT_MS } = {}) => execFileSync(file, args, { encoding: 'utf8', env, timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })

// JSON with object keys sorted at every level and no whitespace, so the same record always gives the same digest.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isObject(value)) {
    const keys = Object.keys(value).filter(k => value[k] !== undefined).sort()
    return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

const withoutDigest = ({ digest, ...rest }) => rest
export const recordDigest = record => sha256(canonicalJson(withoutDigest(record)))

// readFileSync that names the file on every error (a read of a folder fails with no path of its own).
export function readFile(file, encoding) {
  try {
    return readFileSync(file, encoding)
  } catch (err) {
    err.path ??= file
    throw err
  }
}

// The parsed JSON in file, or null when the file does not exist. Other read errors keep their code; bad JSON throws EBADJSON.
export function readJson(file) {
  let text
  try {
    text = readFile(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error(`not valid JSON: ${file}`), { code: 'EBADJSON', path: file })
  }
}

// Files under root as relative paths with '/', skipping folders named in skip. A folder that is missing or vanishes mid-walk lists nothing.
export function listFiles(root, skip = new Set()) {
  const out = []
  const walk = rel => {
    let entries
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true })
    } catch (err) {
      if (err.code === 'ENOENT') return
      throw err
    }
    for (const entry of entries) {
      const path = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) walk(path)
      } else if (entry.isFile()) out.push(path)
    }
  }
  walk('')
  return out
}

const subdirs = dir => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

// Command words as a shell splits them: quoted and unquoted pieces that touch make one word, and the quotes are removed.
export const splitCommand = text => (String(text).match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map(w => w.replace(/"([^"]*)"|'([^']*)'/g, (m, a, b) => a ?? b))

// Only a path-like word (no space, quote, '=' or '://') may name a hook, so no value can pass through the name.
const pathLike = word => !/[\s"'=]|:\/\//.test(word)

// The script a command hook runs (its file name only), else its program (the first word that is not NAME=value), never another
// argument; other hook types are named by their type.
function commandId(hook, raw, args) {
  if (hook.type !== 'command') return String(hook.type ?? 'unknown')
  const words = args === null ? splitCommand(raw) : [raw, ...args]
  const script = words.filter(pathLike).find(w => SCRIPT_EXT.test(w))
  const name = basename(slashes(script ?? words.find(w => !ENV_ASSIGNMENT.test(w)) ?? ''))
  return name !== '' && pathLike(name) ? name : 'command'
}

// A plugin's own JSON file, which another tool wrote: invalid JSON is reported as bad, never a reason to stop the record.
export function pluginJson(file) {
  try {
    return { data: readJson(file), bad: false }
  } catch (err) {
    if (err.code === 'EBADJSON') return { data: null, bad: true }
    throw err
  }
}

export function loadSettings(home, projectDir) {
  const user = objectOr(readJson(join(home, '.claude', 'settings.json')))
  const project = objectOr(readJson(join(projectDir, '.claude', 'settings.json')))
  const local = objectOr(readJson(join(projectDir, '.claude', 'settings.local.json')))
  const layers = [user, project, local]
  const merged = {
    ...Object.assign({}, ...layers),
    enabledPlugins: Object.assign({}, ...layers.map(l => objectOr(l.enabledPlugins))),
    env: Object.assign({}, ...layers.map(l => objectOr(l.env))),
  }
  return { user, project, local, merged }
}

const eventsOf = data => (isObject(data?.hooks) ? data.hooks : objectOr(data))

function hookRows(events, base) {
  return Object.entries(objectOr(events)).flatMap(([event, entries]) =>
    (Array.isArray(entries) ? entries : []).flatMap(entry =>
      (Array.isArray(entry?.hooks) ? entry.hooks : []).filter(isObject).map(hook => {
        const command = String(hook.command ?? hook.prompt ?? hook.url ?? '')
        const args = hook.type === 'command' && Array.isArray(hook.args) ? hook.args.map(String) : null // exec form: no shell
        return {
          ...base,
          event,
          matcher: typeof entry.matcher === 'string' ? entry.matcher : null,
          type: hook.type ?? null,
          timeout_s: typeof hook.timeout === 'number' ? hook.timeout : null,
          async: hook.async === true,
          on_failure: typeof hook.onFailure === 'string' ? hook.onFailure : null,
          command_id: commandId(hook, command, args),
          command_sha256: sha256(args === null ? command : JSON.stringify([command, ...args])),
          command,
          args,
        }
      })))
}

// A plugin's hooks: hooks/hooks.json, then each hooks path or inline map in plugin.json (one file is read once), with flags
// for a declared hooks file that is missing and for any of these files that is not valid JSON.
export function pluginHookRows(root, base) {
  const rows = []
  const flags = []
  const seen = new Set()
  const defaultFile = join(root, 'hooks', 'hooks.json')
  const fromFile = file => {
    if (seen.has(resolve(file))) return
    seen.add(resolve(file))
    const { data, bad } = pluginJson(file)
    const path = slashes(relative(root, file))
    if (bad) flags.push({ kind: 'bad_json', source: base.source, path })
    else if (data !== null) rows.push(...hookRows(eventsOf(data), base))
    else if (file !== defaultFile) flags.push({ kind: 'hooks_file_missing', source: base.source, path })
  }
  fromFile(defaultFile)
  const manifest = pluginJson(join(root, '.claude-plugin', 'plugin.json'))
  if (manifest.bad) flags.push({ kind: 'bad_json', source: base.source, path: '.claude-plugin/plugin.json' })
  for (const item of [manifest.data?.hooks].flat()) {
    if (typeof item === 'string') fromFile(resolve(root, item))
    else if (isObject(item)) rows.push(...hookRows(eventsOf(item), base))
  }
  return { rows, flags }
}

function installedRoots(home, projectDir, merged) {
  const plugins = objectOr(readJson(join(home, '.claude', 'plugins', 'installed_plugins.json'))?.plugins)
  return Object.entries(plugins).flatMap(([key, entries]) => {
    const entry = (Array.isArray(entries) ? entries : []).find(e => e?.scope === 'user' || (typeof e?.projectPath === 'string' && slashes(e.projectPath) === slashes(projectDir)))
    if (typeof entry?.installPath !== 'string') return []
    const state = merged.enabledPlugins[key]
    return [{ source: `plugin:${key}`, root: entry.installPath, active: state === true ? 'on' : state === false ? 'off' : 'unknown' }]
  })
}

// Synced plugins load outside enabledPlugins, so only syncClaudeAiPlugins: false shows them off.
function syncedRoots(home, merged) {
  const base = join(home, '.claude', 'plugins', 'synced')
  const active = merged.syncClaudeAiPlugins === false ? 'off' : 'unknown'
  return subdirs(base).flatMap(account => subdirs(join(base, account)).map(dir => {
    const root = join(base, account, dir)
    const name = pluginJson(join(root, '.claude-plugin', 'plugin.json')).data?.name
    return { source: `synced:${typeof name === 'string' ? name : dir}`, root, active }
  }))
}

export const pluginRoots = (home, projectDir, settings) => [...installedRoots(home, projectDir, settings.merged), ...syncedRoots(home, settings.merged)]

// Every hook registration with its raw command and plugin folder, for the latency harness only; records use registrations().
export function collectHooks({ home, projectDir, settings = loadSettings(home, projectDir) }) {
  const plugins = pluginRoots(home, projectDir, settings).map(p => pluginHookRows(p.root, { source: p.source, active: p.active, pluginRoot: p.root }))
  const rows = [
    ...['user', 'project', 'local'].flatMap(source => hookRows(settings[source].hooks, { source, active: 'on', pluginRoot: null })),
    ...plugins.flatMap(p => p.rows),
  ]
  return { rows: settings.merged.disableAllHooks === true ? rows.map(r => ({ ...r, active: 'off' })) : rows, flags: plugins.flatMap(p => p.flags) }
}

export function registrations({ home, projectDir, settings }) {
  const { rows, flags } = collectHooks({ home, projectDir, settings })
  const noTimeout = rows.filter(r => r.timeout_s === null).map(r => ({ kind: 'no_timeout', source: r.source, event: r.event, matcher: r.matcher, command_id: r.command_id }))
  return { rows: rows.map(({ command, args, pluginRoot, ...row }) => row), flags: [...noTimeout, ...flags] }
}

const mcpFileNames = file => {
  const { data } = pluginJson(file)
  return keysOf(isObject(data?.mcpServers) ? data.mcpServers : data)
}

// MCP server names (never their settings) from ~/.claude.json, the project's .mcp.json and each plugin's .mcp.json or plugin.json.
export function mcpServerNames({ home, projectDir, pluginRoots: roots }) {
  const claudeJson = objectOr(readJson(join(home, '.claude.json')))
  const projects = objectOr(claudeJson.projects)
  const project = projects[projectDir] ?? projects[slashes(projectDir)]
  const fromPlugin = ({ root }) => {
    const declared = pluginJson(join(root, '.claude-plugin', 'plugin.json')).data?.mcpServers
    return [...mcpFileNames(join(root, '.mcp.json')), ...(typeof declared === 'string' ? mcpFileNames(resolve(root, declared)) : keysOf(declared))]
  }
  const names = [...keysOf(claudeJson.mcpServers), ...keysOf(project?.mcpServers), ...mcpFileNames(join(projectDir, '.mcp.json')), ...roots.flatMap(fromPlugin)]
  return [...new Set(names)].sort()
}

function agentFrontmatter(text) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  const name = /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(head)?.[1] ?? null
  const inline = /^tools:[ \t]*(\S.*)$/m.exec(head)?.[1]
  const block = /^tools:\s*\r?\n((?:[ \t]*-.*(?:\r?\n|$))*)/m.exec(head)?.[1] ?? ''
  const list = inline !== undefined ? inline.replace(/^\[|\]$/g, '').split(',') : block.split('\n').map(l => l.replace(/^\s*-\s*/, ''))
  return { name, tools: list.map(t => t.trim().replace(/^["']|["']$/g, '')).filter(Boolean) }
}

// .mcp.json files that are not valid JSON (their servers count as not configured).
const badMcpFlags = roots => roots.filter(({ root }) => pluginJson(join(root, '.mcp.json')).bad).map(({ source }) => ({ kind: 'bad_json', source, path: '.mcp.json' }))

const mdFiles = dir => listFiles(dir).filter(f => !f.includes('/') && f.endsWith('.md')).sort()

// Agents whose tools name an MCP server (mcp__<server>__) that no configuration on disk names exactly.
export function agentToolFlags({ home, projectDir, pluginRoots: roots, serverNames }) {
  const found = new Set(serverNames)
  const dirs = [{ source: 'user', dir: join(home, '.claude', 'agents') }, { source: 'project', dir: join(projectDir, '.claude', 'agents') }, ...roots.map(p => ({ source: p.source, dir: join(p.root, 'agents') }))]
  return dirs.flatMap(({ source, dir }) => mdFiles(dir).flatMap(file => {
    const { name, tools } = agentFrontmatter(readFile(join(dir, file), 'utf8'))
    const servers = [...new Set(tools.map(t => /^mcp__(.+?)__/.exec(t)?.[1]).filter(Boolean))]
    return servers.filter(s => !found.has(s)).map(s => ({ kind: 'tool_without_server', agent: name ?? file.slice(0, -3), source, prefix: `mcp__${s}__`, server_found: false }))
  }))
}

// sha256 over one "<sha256>  <path>\n" line per file, sorted by path, .in_use/ left out.
export function manifestOf(root) {
  const paths = listFiles(root).filter(p => !p.startsWith('.in_use/')).sort()
  if (paths.length === 0) return { sha256: null, files: 0 }
  return { sha256: sha256(paths.map(p => `${sha256(readFile(join(root, p)))}  ${p}\n`).join('')), files: paths.length }
}

// The installed commit and the marketplace ref, both kept: a mismatch is reported, never resolved by picking one.
export function sectionTeamRef({ installed, marketplaces, key = ST_KEY, marketplace = ST_MARKETPLACE }) {
  const entries = installed?.plugins?.[key]
  const entry = Array.isArray(entries) ? entries.find(e => e?.scope === 'user') ?? entries[0] : null
  const commit = typeof entry?.gitCommitSha === 'string' ? entry.gitCommitSha : null
  const ref = marketplaces?.[marketplace]?.source?.ref
  const marketplace_ref = typeof ref === 'string' ? ref : null
  const manifest = typeof entry?.installPath === 'string' ? manifestOf(entry.installPath) : { sha256: null, files: 0 }
  const refs_agree = commit === null || marketplace_ref === null ? null : commit === marketplace_ref
  return { commit, version: typeof entry?.version === 'string' ? entry.version : null, marketplace_ref, refs_agree, manifest_sha256: manifest.sha256, files: manifest.files }
}

const versionOf = text => /\b(\d+\.\d+\.\d+)\b/.exec(text)?.[1] ?? null
const inRange = v => (v === null ? null : driftLine(v) === null)

// The running CLI (from CLAUDE_CODE_EXECPATH) and the one on PATH, both kept; a difference is flagged.
export function cliVersions({ env, run, settings = {} }) {
  const running = detectCliVersion(env, run)
  let on_path
  try {
    on_path = versionOf(String(run('claude', ['--version'])))
  } catch {
    on_path = null // no claude on PATH is recorded as null
  }
  return {
    running,
    running_source: running === null ? null : 'CLAUDE_CODE_EXECPATH',
    on_path,
    tested_range: [TESTED_MIN, TESTED_MAX],
    in_range: inRange(running),
    on_path_in_range: inRange(on_path),
    auto_updates_channel: typeof settings.autoUpdatesChannel === 'string' ? settings.autoUpdatesChannel : null,
    flags: running !== null && on_path !== null && running !== on_path ? [{ kind: 'cli_mismatch', running, on_path }] : [],
  }
}

function readIfThere(file) {
  try {
    return readFile(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null // pruned by a running session meanwhile, or never written
    throw err
  }
}

function parseOrNull(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null // counted as a record of another kind
  }
}

function projectModeFile(projectRoot) {
  const text = readIfThere(join(projectRoot, '.team', 'mode.json'))
  if (text === null) return 'absent'
  const mode = parseOrNull(text)?.mode
  return typeof mode === 'string' ? mode : 'invalid'
}

// Mode records only: a *.json holding a string "mode". Brief records and other *.json are counted apart.
export function modeCensus(home, projectRoot) {
  const dir = modeRecordDir(home)
  const names = listFiles(dir).filter(n => !n.includes('/') && n.endsWith('.json'))
  const modes = names.filter(n => !n.endsWith('.brief.json')).flatMap(name => {
    const text = readIfThere(join(dir, name))
    if (text === null) return []
    const mode = parseOrNull(text)?.mode
    if (typeof mode !== 'string') return [{ mode: null, at: null }]
    const info = statSync(join(dir, name), { throwIfNoEntry: false })
    return info ? [{ mode, at: info.mtime.toISOString() }] : [] // pruned between the read and the stat
  })
  const records = modes.filter(m => m.mode !== null)
  const times = records.map(m => m.at).sort()
  return {
    window_days: PRUNE_MS / DAY_MS,
    oldest: times[0] ?? null,
    newest: times.at(-1) ?? null,
    records: records.length,
    by_mode: records.reduce((acc, m) => ({ ...acc, [m.mode]: (acc[m.mode] ?? 0) + 1 }), {}),
    non_mode_records: modes.length - records.length,
    brief_records: names.filter(n => n.endsWith('.brief.json')).length,
    project_mode_file: projectModeFile(projectRoot),
  }
}

export function companionOptOuts({ settingsEnv = {}, processEnv = {}, names = OPT_OUT_NAMES }) {
  return Object.fromEntries(names.map(n => [n, { inSettings: Object.hasOwn(settingsEnv, n), inProcess: Object.hasOwn(processEnv, n) }]))
}

const hostInfo = () => ({ hostname: hostname(), os: `${platform()} ${release()}`, ram_gb: Math.round(totalmem() / BYTES_PER_GB) })

function treeId(commit, run) {
  if (commit === null || !COMMIT_SHA.test(commit)) return null
  try {
    return firstLine(run('git', ['-C', REPO_ROOT, 'rev-parse', '--verify', '--quiet', `${commit}^{tree}`])) || null
  } catch {
    return null // the commit is not in this clone
  }
}

export function buildRecord({ label, home, projectDir, env = process.env, run = runCommand, now = new Date(), accountKind = 'unknown', latency = null, host = hostInfo() }) {
  const settings = loadSettings(home, projectDir)
  const { merged } = settings
  const regs = registrations({ home, projectDir, settings })
  const roots = pluginRoots(home, projectDir, settings).filter(p => p.active !== 'off')
  const serverNames = mcpServerNames({ home, projectDir, pluginRoots: roots })
  const plugins = join(home, '.claude', 'plugins')
  const ref = sectionTeamRef({ installed: readJson(join(plugins, 'installed_plugins.json')), marketplaces: readJson(join(plugins, 'known_marketplaces.json')) })
  const { flags: cliFlags, ...cli } = cliVersions({ env, run, settings: merged })
  const refFlags = ref.refs_agree === false ? [{ kind: 'ref_mismatch', commit: ref.commit, marketplace_ref: ref.marketplace_ref }] : []
  return {
    schema: SCHEMA,
    label,
    taken_at: now.toISOString(),
    machine: { host_digest: sha256(host.hostname), account_kind: accountKind, os: host.os, ram_gb: host.ram_gb },
    section_team: { ...ref, tree_id: treeId(ref.commit, run) },
    cli,
    registrations: regs.rows,
    mcp_server_names: serverNames,
    modes: modeCensus(home, projectDir),
    companions: {
      enabled: Object.keys(merged.enabledPlugins).filter(k => merged.enabledPlugins[k] === true && k !== ST_KEY).sort(),
      opt_outs: companionOptOuts({ settingsEnv: merged.env, processEnv: env }),
    },
    latency,
    flags: [...regs.flags, ...badMcpFlags([{ source: 'project', root: projectDir }, ...roots]), ...cliFlags, ...refFlags, ...agentToolFlags({ home, projectDir, pluginRoots: roots, serverNames })],
  }
}

// Writes the record once (flag wx: an existing record is never overwritten) as sorted-key JSON with its digest.
export function writeRecord(dir, record, prefix = 'baseline') {
  if (!LABELS.includes(record.label)) throw usage('the record label must be before or after')
  const file = join(dir, `${prefix}-${record.label}-${String(record.taken_at).replace(/[:.]/g, '-')}.json`)
  try {
    writeFileSync(file, `${canonicalJson({ ...record, digest: recordDigest(record) })}\n`, { flag: 'wx' })
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw Object.assign(new Error(`no output folder: ${dir}`), { code: 'ENOOUT', path: dir })
    throw err
  }
  return file
}

const LINES = {
  ENOENT: p => `not found: ${p}`,
  EISDIR: p => `${p} is a folder where a file was expected`,
  ENOTDIR: p => `part of ${p} is a file where a folder was expected`,
  EACCES: p => `no permission to use ${p}`,
  EPERM: p => `the system refused the operation on ${p}`,
  EEXIST: p => `${p} already exists; a record is never overwritten`,
  ENOSPC: p => `no space left on the disk for ${p}`,
  EROFS: p => `${p} is on a read-only file system`,
  EBUSY: p => `${p} is busy or locked by another program`,
  ENOOUT: p => `the output folder does not exist or is not a folder: ${p}`,
  EBADJSON: p => `${p} is not valid JSON`,
}
const AS_GIVEN = new Set(['EUSAGE', 'EMODELCALL', 'EDIGEST'])

// One friendly line for any error, with no stack.
export function describeError(err) {
  const code = err?.code
  if (Object.hasOwn(LINES, code)) return LINES[code](err.path ?? 'the path')
  if (AS_GIVEN.has(code) || String(code).startsWith('ERR_PARSE_ARGS')) return firstLine(err.message)
  return `cannot finish: ${firstLine(err?.message ?? err)}`
}

// A written record or result whose digest recomputes: ENOENT when the file is missing, EDIGEST when it changed after it was written.
export function loadRecord(file) {
  const data = readJson(file)
  if (data === null) throw Object.assign(new Error(`not found: ${file}`), { code: 'ENOENT', path: file })
  if (!isObject(data) || data.digest !== recordDigest(data)) throw Object.assign(new Error(`${file} does not match its digest`), { code: 'EDIGEST' })
  return data
}

const latencyRef = file => ({ file: basename(file), digest: loadRecord(file).digest })

export function main(argv, { env = process.env, run = runCommand, stdout = process.stdout } = {}) {
  const options = { label: { type: 'string' }, out: { type: 'string' }, home: { type: 'string' }, project: { type: 'string' }, account: { type: 'string' }, latency: { type: 'string' } }
  const { values } = parseArgs({ args: argv, options, strict: true })
  if (!LABELS.includes(values.label)) throw usage('--label must be before or after')
  if (!values.out) throw usage('--out <folder> is required')
  if (values.account !== undefined && !ACCOUNT_KINDS.includes(values.account)) throw usage('--account must be standard or admin')
  const record = buildRecord({
    label: values.label,
    home: resolve(values.home ?? homedir()),
    projectDir: resolve(values.project ?? process.cwd()),
    env,
    run,
    accountKind: values.account ?? 'unknown',
    latency: values.latency === undefined ? null : latencyRef(resolve(values.latency)),
  })
  stdout.write(`${writeRecord(resolve(values.out), record)}\n`)
}

if (isMainModule(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(`${describeError(err)}\n`)
    process.exitCode = 1
  }
}
