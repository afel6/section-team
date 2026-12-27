import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import {
  LABELS, canonicalJson, cliVersions, collectHooks, describeError, listFiles, loadRecord, loadSettings, manifestOf, pluginHookRows, pluginJson, pluginRoots,
  readJson, runCommand, usage, writeRecord,
} from './record.mjs'
import { isMainModule } from '../../hooks/lib/paths.mjs'
import { KINDS, SESSION_EVENTS, ST_SOURCE, fixtureInput, makeScratchProject, newRun, sessionInput } from './hook-events.mjs'
import { VOIDING, groupFor, timeGroup } from './hook-run.mjs'
import { MEMORY_DIRS, modelCallScan } from './model-call-scan.mjs'

export { KINDS, fixtureInput, groupFor, modelCallScan, timeGroup }

// Replays hook registrations as Claude Code would run them for a tool call, a prompt or a session event, and times them (A9's before and after).
// A figure stands for the normal path only: what each hook decided is counted beside its time, a capture whose hooks refuse or fail its calls
// stops before its first timed call, and an event nothing is registered for has no figure. Hooks run with a temp folder as their home
// (hook-run.mjs), so a hook that reads its settings from the home folder finds none, in both captures alike.

const ASYNC_RECEIPTS_MEDIAN_MS = 150
const PROFILE_P95_MS = 2000
const MS_PER_S = 1000
const RANK_EPSILON = 1e-9
const A9_CONFIG = { a: 'ST', b: 'C1', c: 'C2' }
const CONFIGS = ['ST', 'C1', 'C2']
const SPAWN_MODES = ['bash', 'direct']
const SNAPSHOT_SKIP = new Set(MEMORY_DIRS)
const SETTINGS_SOURCES = new Set(['user', 'project', 'local'])

const sum = xs => xs.reduce((s, x) => s + x, 0)

// One tool call: the PreToolUse group, then the PostToolUse group; async hooks run afterwards and are timed apart.
export async function perCall(regs, name, opts) {
  const { cwd, sessionId = 'hook-latency' } = opts
  const pre = groupFor(regs, 'PreToolUse', name)
  const post = groupFor(regs, 'PostToolUse', name)
  const preInput = fixtureInput({ event: 'PreToolUse', name, cwd, sessionId })
  const postInput = fixtureInput({ event: 'PostToolUse', name, cwd, sessionId })
  const tag = (event, run) => run.perHook.map(h => ({ event, ...h }))
  const preRun = await timeGroup(pre.blocking, preInput, opts)
  const postRun = await timeGroup(post.blocking, postInput, opts)
  const preAsync = await timeGroup(pre.async, preInput, opts)
  const postAsync = await timeGroup(post.async, postInput, opts)
  const perHook = [...tag('PreToolUse', preRun), ...tag('PostToolUse', postRun)]
  return {
    preWall: preRun.wallMs,
    postWall: postRun.wallMs,
    callMs: preRun.wallMs + postRun.wallMs,
    sumMs: sum(perHook.map(h => h.ms)),
    perHook,
    async: { wallMs: preAsync.wallMs + postAsync.wallMs, perHook: [...tag('PreToolUse', preAsync), ...tag('PostToolUse', postAsync)] },
  }
}

// ceil(p*n) with the float error of p*n (0.95 * 200 is not exactly 190) taken off first.
const nearestRank = (p, n) => Math.min(n, Math.max(1, Math.ceil(p * n - RANK_EPSILON)))

export function percentile(xs, p) {
  if (xs.length === 0) return null
  return [...xs].sort((a, b) => a - b)[nearestRank(p, xs.length) - 1]
}

// Distribution-free interval for the p-quantile: order-statistic ranks from the exact binomial(n, p) distribution.
export function quantileCI(n, p, conf = 0.95) {
  const tail = (1 - conf) / 2
  const logOdds = Math.log(p / (1 - p))
  let logPmf = n * Math.log1p(-p)
  let cdf = 0
  let lower = null
  let upper = null
  for (let k = 0; k <= n && upper === null; k++) {
    if (k > 0) logPmf += Math.log((n - k + 1) / k) + logOdds
    cdf += Math.exp(logPmf)
    if (lower === null && cdf >= tail) lower = k
    if (cdf >= 1 - tail) upper = k + 1
  }
  const clamp = r => Math.min(n, Math.max(1, r))
  return { lower: clamp(lower ?? 1), upper: clamp(upper ?? n) }
}

export function summarize(xs) {
  if (xs.length === 0) return { n: 0, median: null, median_ci: null, p95: null, p95_ci: null, samples: [] }
  const sorted = [...xs].sort((a, b) => a - b)
  const ci = p => {
    const { lower, upper } = quantileCI(sorted.length, p)
    return [sorted[lower - 1], sorted[upper - 1]]
  }
  return { n: xs.length, median: percentile(sorted, 0.5), median_ci: ci(0.5), p95: percentile(sorted, 0.95), p95_ci: ci(0.95), samples: xs }
}

// Weighted nearest rank over all kinds: a sample of kind k weighs weights[k] / (samples of k); a missing weight is 1.
export function pooledStats(byKind, weights = {}) {
  const items = Object.entries(byKind).flatMap(([kind, xs]) => xs.map(ms => ({ ms, w: (weights[kind] ?? 1) / xs.length }))).sort((a, b) => a.ms - b.ms)
  const total = sum(items.map(i => i.w))
  if (total === 0) return { median: null, p95: null }
  const at = p => {
    let cum = 0
    return (items.find(i => (cum += i.w) >= p * total - RANK_EPSILON * total) ?? items.at(-1)).ms
  }
  return { median: at(0.5), p95: at(0.95) }
}

function checkReading(reading) {
  if (!Object.hasOwn(A9_CONFIG, reading)) throw usage('--reading must be a, b or c')
}

// A9's stop rule on the configuration D-1's reading names: receipts go async over 150 ms median, profile over 2 s p95 (strictly greater).
export function a9(before, after, reading) {
  checkReading(reading)
  const config = A9_CONFIG[reading]
  const pooledOf = (result, which) => {
    const pooled = result?.configs?.[config]?.pooled
    if (typeof pooled?.median !== 'number' || typeof pooled?.p95 !== 'number') throw usage(`the ${which} result has no ${config} figures`)
    return pooled
  }
  const afterFigures = pooledOf(after, 'after')
  const median_ms = reading === 'b' ? afterFigures.median - pooledOf(before, 'before').median : afterFigures.median
  return { reading, config, asyncReceipts: median_ms > ASYNC_RECEIPTS_MEDIAN_MS, profile: afterFigures.p95 > PROFILE_P95_MS, median_ms, p95_ms: afterFigures.p95 }
}

function configOf(result, which, config) {
  const figures = result?.configs?.[config]
  if (figures?.kinds === undefined) throw usage(`the ${which} result has no ${config} figures`)
  return figures
}

// Why the calls of the two captures cannot be held against each other, or null: other calls, or a warm call that was no normal one.
function callsDiffer(before, after, config) {
  const captures = Object.entries({ before, after }).map(([which, result]) => ({ which, weights: result?.weights ?? {}, kinds: configOf(result, which, config).kinds }))
  const [was, is] = captures
  const kinds = Object.keys(was.kinds).sort()
  if (canonicalJson(kinds) !== canonicalJson(Object.keys(is.kinds).sort())) return 'the captures timed different kinds of tool call'
  for (const { which, kinds: timed } of captures) {
    if (kinds.some(kind => timed[kind].decisions === undefined)) return `the ${which} capture has no decisions (an older harness took it), so a refused call may read as a fast one; repeat it`
  }
  if (kinds.some(kind => (was.weights[kind] ?? 1) !== (is.weights[kind] ?? 1))) return 'the captures used different weights'
  if (kinds.some(kind => was.kinds[kind].warm.n !== is.kinds[kind].warm.n)) return 'the captures timed different numbers of calls'
  for (const { which, kinds: timed } of captures) for (const kind of kinds) {
    const decision = Object.keys(timed[kind].decisions).find(name => VOIDING.has(name))
    if (decision !== undefined) return `in the ${which} capture a warm ${kind} call got the decision ${decision}, so its time is not that of a normal call`
  }
  return null
}

// Why two captures cannot answer A9, in words, or null.
function voidReason(before, after, config) {
  for (const field of ['running', 'on_path']) {
    const was = before?.cli?.[field]
    const is = after?.cli?.[field]
    if (was !== is) return `the CLI (${field}) changed between captures (${was} to ${is}); repeat both on one pinned CLI`
  }
  if (before?.spawn_mode !== after?.spawn_mode) return 'the captures used different spawn modes; repeat both with one mode'
  const calls = callsDiffer(before, after, config)
  if (calls !== null) return calls
  const [was, is] = [before, after].map(result => result.section_team?.manifest_sha256 ?? null)
  if (was === null || is === null) return `the ${was === null ? 'before' : 'after'} capture does not say which section-team it timed`
  return was === is ? 'both captures timed the same section-team' : null
}

// A9's answer, or void with the reason. It names both section-teams, by version and by the manifest of their hooks, since two builds can carry
// one version. The session events are never read.
export function compareResults(before, after, reading) {
  checkReading(reading)
  const section_team = { before: before?.section_team ?? null, after: after?.section_team ?? null }
  const reason = voidReason(before, after, A9_CONFIG[reading])
  return reason === null ? { void: false, section_team, ...a9(before, after, reading) } : { void: true, section_team, reason }
}

// ST: section-team alone. C1: as the bench arms run (section-team plus settings hooks). C2: every hook not off.
export function selectConfig(rows, name) {
  if (name === 'ST') return rows.filter(r => r.source === ST_SOURCE)
  if (name === 'C1') return rows.filter(r => r.source === ST_SOURCE || (SETTINGS_SOURCES.has(r.source) && r.active !== 'off'))
  if (name === 'C2') return rows.filter(r => r.active !== 'off')
  throw usage(`unknown configuration ${name}; use ST, C1 or C2`)
}

export function snapshot(root) {
  return new Map(listFiles(root, SNAPSHOT_SKIP).flatMap(path => {
    try {
      const info = statSync(join(root, path))
      return [[path, `${info.size}:${info.mtimeMs}`]]
    } catch (err) {
      if (err.code === 'ENOENT') return [] // removed between the listing and the stat
      throw err
    }
  }))
}

export function diffSnapshots(before, after) {
  const added = [...after.keys()].filter(p => !before.has(p)).map(path => ({ path, change: 'added' }))
  const changed = [...after.keys()].filter(p => before.has(p) && before.get(p) !== after.get(p)).map(path => ({ path, change: 'changed' }))
  const removed = [...before.keys()].filter(p => !after.has(p)).map(path => ({ path, change: 'removed' }))
  return [...added, ...changed, ...removed].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

const countDecisions = (counts, perHook) => perHook.reduce((all, h) => ({ ...all, [h.decision]: (all[h.decision] ?? 0) + 1 }), counts)

// registrations counts the blocking hooks, the ones a figure is made of.
function newTally(rows, kinds) {
  const registered = kind => ['PreToolUse', 'PostToolUse'].flatMap(event => groupFor(rows, event, kind).blocking).length
  return { kinds: Object.fromEntries(kinds.map(k => [k, { registrations: registered(k), decisions: {}, warm: [], cold: [], sum: [], async: [] }])), sessions: {}, hooks: new Map() }
}

function addHooks(tally, perHook) {
  for (const h of perHook) {
    const key = `${h.event}|${h.command_sha256}`
    const entry = tally.hooks.get(key) ?? { event: h.event, command_id: h.command_id, command_sha256: h.command_sha256, ms: [], timed_out: 0, errors: 0, decisions: {} }
    tally.hooks.set(key, {
      ...entry, ms: [...entry.ms, h.ms], timed_out: entry.timed_out + (h.timedOut ? 1 : 0), errors: entry.errors + (h.error ? 1 : 0), decisions: countDecisions(entry.decisions, [h]),
    })
  }
}

function addCall(tally, kind, slot, call) {
  const row = tally.kinds[kind]
  row[slot].push(call.callMs)
  if (slot === 'warm') {
    row.sum.push(call.sumMs)
    row.async.push(call.async.wallMs)
    row.decisions = countDecisions(row.decisions, call.perHook)
  }
  addHooks(tally, call.perHook)
}

function report(tally, kinds, weights) {
  const hooks = [...tally.hooks.values()].map(({ ms, ...h }) => {
    const { samples, ...stats } = summarize(ms)
    return { ...h, ...stats }
  })
  const kindsOut = Object.fromEntries(kinds.map(k => {
    const { registrations, decisions, ...slots } = tally.kinds[k]
    return [k, { registrations, decisions, ...Object.fromEntries(Object.entries(slots).map(([slot, xs]) => [slot, summarize(xs)])) }]
  }))
  const sessions = Object.fromEntries(Object.entries(tally.sessions).map(([key, { wall, ...entry }]) => [key, { ...entry, ...summarize(wall) }]))
  return { kinds: kindsOut, pooled: pooledStats(Object.fromEntries(kinds.map(k => [k, tally.kinds[k].warm])), weights), sessions, hooks }
}

const voidingOf = (config, kind, call) => call.perHook.filter(h => VOIDING.has(h.decision)).map(({ command_id, decision }) => ({ config, kind, command_id, decision }))

// The calls before the first timed one, at least one of each: they warm the hooks up, and show a hook that would void every figure before
// hours of calls are spent on it.
async function warmUp(selected, { kinds, warmups, opts }) {
  for (const [name, rows] of Object.entries(selected)) for (const kind of kinds) for (let i = 0; i < Math.max(1, warmups); i++) {
    const [found] = voidingOf(name, kind, await perCall(rows, kind, opts))
    if (found) throw new Error(`${name} ${kind}: ${found.command_id} decided ${found.decision} before the first timed call, so no figure would be that of a normal call; leave ${name} out with --configs or make the hook pass`)
  }
}

// Times one session event's runs. An event nothing is registered for, or one its setup says the timed hooks do not have, keeps empty figures.
// Returns the files the setups wrote.
async function timeEntry(tally, entry, rows, { sessions, opts, stRoot, baseTree }) {
  const group = groupFor(rows, entry.event, entry.matcher).blocking
  const made = []
  const wall = []
  let decisions = {}
  for (let i = 0; i < sessions && group.length > 0; i++) {
    const run = newRun(entry, opts)
    const files = entry.setup === null ? [] : await entry.setup(run, { rows, opts, stRoot, baseTree })
    if (files === null) break
    made.push(...files)
    const { wallMs, perHook } = await timeGroup(group, sessionInput(entry, run), opts)
    wall.push(wallMs)
    decisions = countDecisions(decisions, perHook)
    addHooks(tally, perHook.map(h => ({ event: entry.key, ...h })))
  }
  tally.sessions[entry.key] = { registrations: group.length, decisions, wall }
  return made
}

// Warm-ups, then interleaved blocks across configurations, then cold calls after idleMs, then the per-session events.
async function measure(selected, { kinds, calls, warmups, block, cold, idleMs, sessions, opts, stRoot, baseTree }) {
  const names = Object.keys(selected)
  const tallies = Object.fromEntries(names.map(n => [n, newTally(selected[n], kinds)]))
  const voiding = []
  const made = []
  await warmUp(selected, { kinds, warmups, opts })
  for (let done = 0; done < calls; done += block) {
    for (const name of names) for (const kind of kinds) for (let i = 0; i < Math.min(block, calls - done); i++) {
      const call = await perCall(selected[name], kind, opts)
      addCall(tallies[name], kind, 'warm', call)
      voiding.push(...voidingOf(name, kind, call))
    }
  }
  for (let i = 0; i < cold; i++) {
    for (const name of names) for (const kind of kinds) {
      await sleep(idleMs)
      addCall(tallies[name], kind, 'cold', await perCall(selected[name], kind, opts))
    }
  }
  for (const name of names) for (const entry of SESSION_EVENTS) made.push(...await timeEntry(tallies[name], entry, selected[name], { sessions, opts, stRoot, baseTree }))
  return { tallies, made, voiding: [...new Map(voiding.map(v => [canonicalJson(v), v])).values()] }
}

async function replay(selected, { label, home, execHome, cwd, spawnMode, env, run, ...plan }) {
  const baseTree = makeScratchProject(cwd, execHome, run)
  const claudeDir = join(execHome, '.claude')
  mkdirSync(claudeDir)
  const homeBefore = snapshot(claudeDir)
  const scratchBefore = snapshot(cwd)
  const opts = { spawnMode, cwd, home, execHome, env, sessionId: `hook-latency-${label}` }
  const { tallies, made, voiding } = await measure(selected, { ...plan, opts, baseTree })
  const setupFiles = new Set(made.map(path => resolve(path)))
  const written = (dir, before) => diffSnapshots(before, snapshot(dir)).filter(w => !setupFiles.has(resolve(dir, w.path)))
  const writes = [
    ...written(claudeDir, homeBefore).map(w => ({ root: 'home', ...w, path: `.claude/${w.path}` })),
    ...written(cwd, scratchBefore).map(w => ({ root: 'scratch', ...w })),
  ]
  return { tallies, voiding, writes }
}

// Every hook registration, with section-team's own taken from stRoot when it is given, and which section-team that is. The manifest covers
// the hooks folder alone, so a checkout's .git, .team or .env never reads as another build; it is not the whole-folder manifest of a
// baseline record (record.mjs). No path is kept in section_team.
function hooksToTime({ home, projectDir, stRoot }) {
  if (stRoot !== null && readJson(join(stRoot, 'hooks', 'hooks.json')) === null) throw usage('--st-root needs a section-team folder, one with hooks/hooks.json')
  const settings = loadSettings(home, projectDir)
  const { rows } = collectHooks({ home, projectDir, settings })
  const root = stRoot ?? pluginRoots(home, projectDir, settings).find(p => p.source === ST_SOURCE)?.root ?? null
  const version = root === null ? null : pluginJson(join(root, '.claude-plugin', 'plugin.json')).data?.version
  const section_team = {
    source: stRoot === null ? 'installed' : 'st-root', version: typeof version === 'string' ? version : null, manifest_sha256: root === null ? null : manifestOf(join(root, 'hooks')).sha256,
  }
  if (stRoot === null) return { rows, root, section_team }
  const active = settings.merged.disableAllHooks === true ? 'off' : 'on'
  const timed = pluginHookRows(stRoot, { source: ST_SOURCE, active, pluginRoot: stRoot }).rows
  return { rows: [...rows.filter(r => r.source !== ST_SOURCE), ...timed], root, section_team }
}

// Removes a temp folder: null, or what the result says of one that could not be removed, as when a process a hook left works in it: the error
// code and the folder's own name, never its path, which can hold the user's name.
function removeTemp(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 })
    return null
  } catch (err) {
    return { name: basename(path), code: err.code ?? 'unknown' }
  }
}

export async function runCapture({
  label, home, projectDir, stRoot = null, configs = CONFIGS, kinds = KINDS, calls = 200, warmups = 5, block = 20, cold = 20, idleMs = 60_000, sessions = 30,
  spawnMode = 'bash', env = {}, weights = {}, allowModelCalls = false, now = new Date(), run = runCommand,
}) {
  if (!Number.isInteger(block) || block < 1) throw usage('the block size must be 1 or more')
  const { rows, root, section_team } = hooksToTime({ home, projectDir, stRoot })
  const chosen = Object.fromEntries(configs.map(name => [name, selectConfig(rows, name)]))
  const all = [...new Set(Object.values(chosen).flat())]
  const scan = modelCallScan(all, home, projectDir)
  if (scan.length > 0 && !allowModelCalls) {
    throw Object.assign(new Error(`hooks that may call a model or could not be checked: ${scan.map(s => s.source).join(', ')}; rerun with --allow-model-calls only after a paid yes`), { code: 'EMODELCALL' })
  }
  // Only command hooks are replayed; prompt, agent and http hooks are listed, never run.
  const selected = Object.fromEntries(Object.entries(chosen).map(([name, rs]) => [name, rs.filter(r => r.type === 'command')]))
  const notReplayed = all.filter(r => r.type !== 'command').map(({ source, event, type, command_id }) => ({ source, event, type, command_id }))
  const cwd = mkdtempSync(join(tmpdir(), 'hook-latency-'))
  const execHome = mkdtempSync(join(tmpdir(), 'hook-latency-home-'))
  let replayed
  try {
    replayed = await replay(selected, { label, home, execHome, cwd, stRoot: root, spawnMode, env, run, kinds, calls, warmups, block, cold, idleMs, sessions })
  } catch (err) {
    for (const folder of [cwd, execHome]) removeTemp(folder) // the replay's own error is the one reported
    throw err
  }
  const { running, on_path } = cliVersions({ env: process.env, run })
  const configsOut = Object.fromEntries(Object.entries(replayed.tallies).map(([name, tally]) => [name, { registrations: selected[name].length, ...report(tally, kinds, weights) }]))
  const [scratch_left, home_left] = [cwd, execHome].map(removeTemp)
  return {
    schema: 'hook-latency/v0', label, taken_at: now.toISOString(), spawn_mode: spawnMode, cli: { running, on_path }, section_team, weights, configs: configsOut,
    voiding: replayed.voiding, model_call_scan: scan, not_replayed: notReplayed, writes: replayed.writes, scratch_left, home_left,
  }
}

const count = (value, flag, fallback) => {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) throw usage(`${flag} must be a whole number of 0 or more`)
  return n
}

function parseWeights(text) {
  if (text === undefined) return {}
  return Object.fromEntries(text.split(',').map(pair => {
    const [kind, value] = pair.split('=')
    const w = Number(value)
    if (!KINDS.includes(kind) || !Number.isFinite(w) || w < 0) throw usage(`--weights takes Kind=number pairs for ${KINDS.join(', ')}`)
    return [kind, w]
  }))
}

function isFolder(path) {
  try {
    return statSync(path).isDirectory()
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false
    throw err
  }
}

const OPTIONS = {
  label: { type: 'string' }, out: { type: 'string' }, configs: { type: 'string' }, calls: { type: 'string' }, warmups: { type: 'string' }, block: { type: 'string' },
  cold: { type: 'string' }, 'idle-s': { type: 'string' }, sessions: { type: 'string' }, spawn: { type: 'string' }, weights: { type: 'string' }, home: { type: 'string' },
  project: { type: 'string' }, 'allow-model-calls': { type: 'boolean' }, compare: { type: 'boolean' }, reading: { type: 'string' },
  'st-root': { type: 'string' },
}

export async function main(argv, { stdout = process.stdout, run = runCommand } = {}) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true })
  if (values.compare) {
    if (positionals.length !== 2) throw usage('--compare needs <before.json> <after.json>')
    checkReading(values.reading)
    const [before, after] = positionals.map(p => loadRecord(resolve(p)))
    stdout.write(`${canonicalJson(compareResults(before, after, values.reading))}\n`)
    return
  }
  if (!LABELS.includes(values.label)) throw usage('--label must be before or after')
  if (!values.out) throw usage('--out <folder> is required')
  const out = resolve(values.out)
  if (!isFolder(out)) throw Object.assign(new Error(`no output folder: ${out}`), { code: 'ENOOUT', path: out }) // before hours of replay, not after
  const spawnMode = values.spawn ?? 'bash'
  if (!SPAWN_MODES.includes(spawnMode)) throw usage('--spawn must be bash or direct')
  const result = await runCapture({
    label: values.label,
    home: resolve(values.home ?? homedir()), // where settings and plugins are read; no hook runs there
    projectDir: resolve(values.project ?? process.cwd()),
    stRoot: values['st-root'] === undefined ? null : resolve(values['st-root']),
    configs: (values.configs ?? CONFIGS.join(',')).split(','),
    calls: count(values.calls, '--calls', 200),
    warmups: count(values.warmups, '--warmups', 5),
    block: count(values.block, '--block', 20),
    cold: count(values.cold, '--cold', 20),
    idleMs: count(values['idle-s'], '--idle-s', 60) * MS_PER_S,
    sessions: count(values.sessions, '--sessions', 30),
    spawnMode,
    weights: parseWeights(values.weights),
    allowModelCalls: values['allow-model-calls'] === true,
    run,
  })
  stdout.write(`${writeRecord(out, result, 'hook-latency')}\n`)
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).catch(err => {
    process.stderr.write(`${describeError(err)}\n`)
    process.exitCode = 1
  })
}
