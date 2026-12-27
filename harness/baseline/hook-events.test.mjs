import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitOnly, ownHome, pluginFolder, put, q, settingsHome, withDir } from './test-helpers.mjs'
import { recordHandback } from '../../hooks/lib/handback-diff.mjs'
import { SESSION_EVENTS, makeScratchProject, newRun, sessionInput } from './hook-events.mjs'
import { runCapture } from './hook-latency.mjs'
import { manifestOf } from './record.mjs'

const OWN_HOME = ownHome()
// This repository, whose own hooks the builder events are replayed on.
const REPO = fileURLToPath(new URL('../..', import.meta.url))
const DOC = 'docs/page-01.md'
const HANDBACK = 'PostToolUse:SubagentHandback:builder'
const NO_RECORD = 'SubagentStop:builder:no-record'
const RECORD = 'SubagentStop:builder:record'
const RECORD_FILE = '.team/records/*/handback-*.json'
const GIT_BUDGET_MS = 600_000 // for a record made in this process: far above what git takes on a busy computer

const captureOf = (home, projectDir, over = {}) => runCapture({
  label: 'after', home, projectDir, configs: ['ST'], kinds: [], calls: 0, warmups: 0, cold: 0, sessions: 2, spawnMode: 'direct', run: gitOnly, ...over,
})

// A script that adds one line to <dir>/seen.jsonl for each run: the event it got, and what it finds in its cwd (the scratch project), so a
// test can read a project that is gone when the capture ends.
function witness(dir, extra = '') {
  return [
    "import { execFileSync } from 'node:child_process'",
    "import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'",
    "import { join } from 'node:path'",
    "const e = JSON.parse(readFileSync(0, 'utf8'))",
    "const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()",
    "const under = path => existsSync(path) ? readdirSync(path, { recursive: true, withFileTypes: true }).filter(d => d.isFile()).map(d => join(d.parentPath, d.name)) : []",
    "const json = path => JSON.parse(readFileSync(path, 'utf8'))",
    "const team = under('.team').map(path => path.replaceAll('\\\\', '/'))",
    "const seen = { e, home: process.env.HOME, team, records: team.filter(p => p.includes('/records/')).map(json) }",
    extra,
    `appendFileSync(${JSON.stringify(join(dir, 'seen.jsonl'))}, JSON.stringify(seen) + '\\n')`,
    '',
  ].join('\n')
}
// What a hand-back hook adds to a witness: it writes the record's file.
const WRITER = [
  "import { mkdirSync, writeFileSync } from 'node:fs'",
  'const folder = `.team/records/${e.session_id}`',
  'mkdirSync(folder, { recursive: true })',
  "writeFileSync(`${folder}/handback-${e.agent_id}.json`, '{}')",
  '',
].join('\n')
const seenIn = (dir) => readFileSync(join(dir, 'seen.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
const nodeHook = (path) => ({ type: 'command', command: `${q(process.execPath)} ${q(path)}`, timeout: 60 })
const glob = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}$`)
const written = (r, pattern) => r.writes.filter((w) => glob(pattern).test(w.path))

// wrong implementation: 0 ms for an event nothing is registered for, which reads as the fastest hook of all
test('an event with no hook has no figures, and a tool call with no hook keeps its 0 ms; both show no registration', { timeout: 300000 }, () => withDir(async (dir) => {
  const { home, projectDir } = settingsHome(dir, {})
  const stRoot = pluginFolder(join(dir, 'st'), { hooks: { Stop: [{ script: 'none.mjs' }], SubagentStop: [{ script: 'none.mjs' }] }, scripts: { 'none.mjs': '' } })
  const { sessions, kinds } = (await captureOf(home, projectDir, { stRoot, kinds: ['Bash'], calls: 2, sessions: 1 })).configs.ST
  const { registrations, decisions, n, median, p95 } = sessions.PreCompact
  assert.deepEqual({ registrations, decisions, n, median, p95 }, { registrations: 0, decisions: {}, n: 0, median: null, p95: null })
  assert.deepEqual([sessions.Stop.registrations, sessions.Stop.n, sessions.Stop.decisions], [1, 1, { none: 1 }])
  assert.deepEqual([NO_RECORD, RECORD].map((key) => [sessions[key].registrations, sessions[key].n, sessions[key].median === null]), [[1, 1, false], [1, 0, true]], 'no hand-back hook to write the record')
  assert.deepEqual([kinds.Bash.registrations, kinds.Bash.decisions, kinds.Bash.warm.samples], [0, {}, [0, 0]])
  assert.deepEqual(Object.keys(sessions), [
    'SessionStart:startup', 'SessionStart:compact', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'SubagentStart', 'PreCompact', HANDBACK, NO_RECORD, RECORD,
  ])
}))

// wrong implementation: tags a hook's rows with the bare event, so the runs of three entries become one row; or a hand-back with no REPORT, or
// a transcript in the project, or a setup's own files among the hooks' writes
test('each session entry sends its own agent and keeps its own rows', { timeout: 300000 }, () => withDir(async (dir) => {
  const { home, projectDir } = settingsHome(dir, {})
  const script = 'see.mjs'
  const rows = [{ script }]
  const hooks = { SubagentStop: rows, SubagentStart: rows, PreCompact: rows, PostToolUse: [{ matcher: 'SubagentHandback', script: 'write.mjs' }] }
  const stRoot = pluginFolder(join(dir, 'st'), { hooks, scripts: { [script]: witness(dir), 'write.mjs': witness(dir, WRITER) } })
  const r = await captureOf(home, projectDir, { stRoot })
  const stops = r.configs.ST.hooks.filter((h) => h.event.startsWith('SubagentStop')).map((h) => [h.event, h.n])
  assert.deepEqual(stops, [['SubagentStop', 2], [NO_RECORD, 2], [RECORD, 2]])
  const events = seenIn(dir).map((s) => s.e)
  const of = (event, type) => events.filter((e) => e.hook_event_name === event && e.agent_type === type)
  assert.deepEqual(of('SubagentStop', undefined).map((e) => e.agent_id), [undefined, undefined])
  assert.ok(of('SubagentStart', 'general-purpose').every((e) => typeof e.agent_id === 'string'))
  assert.deepEqual(of('PreCompact', 'general-purpose').map((e) => [typeof e.agent_id, e.trigger, e.custom_instructions]), [['string', 'auto', ''], ['string', 'auto', '']])
  const builder = of('SubagentStop', 'section-team:docs')
  assert.equal(builder.length, 4)
  assert.equal(new Set(builder.flatMap((e) => [e.session_id, e.agent_id])).size, 8, 'two runs share no id')
  for (const e of builder) {
    assert.match(`${e.session_id}${e.agent_id}`, /^[A-Za-z0-9_-]+$/)
    assert.ok(e.agent_transcript_path.replaceAll('\\', '/').endsWith(`/${e.session_id}/subagents/agent-${e.agent_id}.jsonl`), e.agent_transcript_path)
    assert.equal([e.transcript_path, e.agent_transcript_path].some((path) => path.startsWith(e.cwd)), false, 'a transcript is not in the project')
  }
  const handbacks = of('PostToolUse', 'section-team:docs')
  assert.deepEqual(handbacks.map((e) => [e.tool_name, /^## REPORT · docs[^]*\nChanged: +docs\/page-01\.md\n/.test(e.tool_input.message)]), Array(4).fill(['SubagentHandback', true]))
  const listed = r.writes.map((w) => w.path).filter((path) => glob(RECORD_FILE).test(path) || /\.jsonl$|\.meta\.json$/.test(path)).sort()
  assert.deepEqual(listed, handbacks.slice(0, 2).map((e) => `.team/records/${e.session_id}/handback-${e.agent_id}.json`).sort(), 'files the setups made are not listed')
}))

// wrong implementation: a setup with no card, or a card with no base tree (the record then holds no diff), or a REPORT that does not name the page
// changed. The record is made in this process, where git may take as long as it needs: a hook gives it 7 s in all.
test("a builder's hand-back record has its trees and its diff, with no gap", { timeout: 900000 }, () => withDir(async (dir) => {
  const [cwd, execHome] = ['project', 'home'].map((name) => join(dir, name))
  for (const path of [cwd, execHome]) mkdirSync(path)
  const entry = SESSION_EVENTS.find(({ key }) => key === HANDBACK)
  const baseTree = makeScratchProject(cwd, execHome, gitOnly)
  const run = newRun(entry, { cwd, execHome, sessionId: 'not-used' })
  await entry.setup(run, { stRoot: REPO, baseTree })
  const event = sessionInput(entry, run)
  const { record } = recordHandback(event, { trigger: 'handback', report: event.tool_input.message, home: execHome, root: cwd, gitBudgetMs: GIT_BUDGET_MS })
  assert.deepEqual(record.gaps, []) // says why a tree or a diff is missing
  assert.equal(record.trees.start, baseTree)
  assert.match(record.trees.end, /^git-tree:/)
  assert.notEqual(record.trees.end, baseTree)
  assert.deepEqual(record.changed.filter((change) => change.class !== 'team').map((change) => [change.path, change.class]), [[DOC, 'own']])
  assert.deepEqual([record.unclaimed, record.claimed_unchanged], [[], []], 'the REPORT names the changed page')
}))

// wrong implementation: a setup whose card the hooks do not find, or an event without the REPORT, or a transcript in the project.
// A very busy computer can still fail this test: a hook of section-team that its own 10 s limit ends writes no record or no REPORT, and the
// capture then stops at the record entry, or a file is missing below. What git's 7 s limit in those hooks can cut short is in the test above.
test("the builder events run this repository's hooks on a job with a card and a REPORT", { timeout: 900000 }, () => withDir(async (dir) => {
  const script = join(dir, 'see.mjs')
  put(script, witness(dir, 'seen.status = git("status", "--porcelain", "-uall")'))
  const see = [{ hooks: [nodeHook(script)] }]
  // the witness runs beside section-team's hook, so what it sees of run n was written by run n-1 or by run n's setup
  const { home, projectDir } = settingsHome(dir, { SubagentStop: see })
  const r = await captureOf(home, projectDir, { stRoot: REPO, configs: ['C1'] })
  const { sessions } = r.configs.C1
  assert.deepEqual([HANDBACK, NO_RECORD, RECORD].map((key) => [sessions[key].registrations, sessions[key].n]), [[1, 2], [2, 2], [2, 2]])
  const builder = seenIn(dir).filter((s) => s.e.agent_type === 'section-team:docs')
  assert.equal(new Set(builder.flatMap((s) => [s.e.session_id, s.e.agent_id])).size, 8, 'no two runs share an id')

  const last = builder.at(-1)
  const own = (s) => s.records.filter((record) => record.session_id === s.e.session_id && record.trigger === 'handback')
  assert.deepEqual(builder.slice(-2).map((s) => own(s).length), [1, 1], 'a record run finds its record')
  assert.equal(own(builder[0]).length, 0, 'a no-record run finds none')
  assert.ok(last.records.some((record) => record.session_id === builder[0].e.session_id && record.trigger === 'stop'), 'a no-record run writes one')
  assert.ok(last.team.some((path) => /^\.team\/reports\/[\d-]+\/\d+-docs(?:-\d+)?\.md$/.test(path)), 'the stop saved the REPORT of the transcript')
  assert.equal(last.status.includes('.jsonl'), false, last.status)
  assert.ok(last.home.includes('hook-latency-home-'))
  assert.deepEqual(readdirSync(OWN_HOME), [], "nothing is written in the test's own home")

  const seeded = builder.slice(-2).map((s) => `.team/records/${s.e.session_id}/handback-${s.e.agent_id}.json`)
  assert.equal(written(r, RECORD_FILE).length, 4) // the hand-back runs and the no-record runs
  assert.deepEqual(r.writes.filter((w) => seeded.includes(w.path) || /\.jsonl$|\.meta\.json$|\/plans\/|\/cards\//.test(w.path)), [], 'files the setups made are not listed')

  const [record] = own(last)
  assert.deepEqual([record.slice.id, record.slice.source, record.plan.changed], ['J-20260101T000000Z-0000aa/S1', 'card', false])
}))

// wrong implementation: trusts the writer's exit code, so the record run is timed with no record to find, or does not say how the writer ended
test('a hand-back hook that writes no record stops the capture and names the entry', { timeout: 300000 }, () => withDir(async (dir) => {
  const { home, projectDir } = settingsHome(dir, {})
  const hooks = { PostToolUse: [{ matcher: 'SubagentHandback', script: 'none.mjs' }], SubagentStop: [{ script: 'none.mjs' }] }
  const stRoot = pluginFolder(join(dir, 'st'), { hooks, scripts: { 'none.mjs': '' } })
  await assert.rejects(captureOf(home, projectDir, { stRoot }), (err) => err.message.includes(RECORD) && err.message.includes('none.mjs decided none') && !err.message.includes('\n'))
}))

// wrong implementation: adds the folder's hooks to the installed plugin's, or drops the other plugins' and the user's hooks with them
test("--st-root replaces only section-team's hooks and names what was timed", { timeout: 300000 }, () => withDir(async (dir) => {
  const mark = (name) => `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(join(dir, 'ran.txt'))}, '${name} ')\n`
  const bash = (script) => ({ PreToolUse: [{ matcher: 'Bash', script }] })
  put(join(dir, 'user.mjs'), mark('user'))
  const { home, projectDir } = settingsHome(dir, {})
  const plugin = (name, version) => pluginFolder(join(dir, name), { version, hooks: bash('h.mjs'), scripts: { 'h.mjs': mark(name) } })
  const roots = { 'section-team@section-team': plugin('installed', '1.0.0'), 'fx@fx': plugin('fx', '1.0.0') }
  put(join(home, '.claude', 'settings.json'), {
    enabledPlugins: Object.fromEntries(Object.keys(roots).map((key) => [key, true])),
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [nodeHook(join(dir, 'user.mjs'))] }] },
  })
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: Object.fromEntries(Object.entries(roots).map(([key, installPath]) => [key, [{ scope: 'user', installPath }]])) })
  const ranOf = async (over) => {
    put(join(dir, 'ran.txt'), '')
    const r = await captureOf(home, projectDir, { configs: ['C2'], kinds: ['Bash'], calls: 0, sessions: 0, ...over })
    return { ran: readFileSync(join(dir, 'ran.txt'), 'utf8').trim().split(' ').sort(), section_team: r.section_team }
  }
  const stRoot = plugin('build', '2.0.0')
  const shaOf = (root) => manifestOf(join(root, 'hooks')).sha256
  assert.deepEqual(await ranOf({}), { ran: ['fx', 'installed', 'user'], section_team: { source: 'installed', version: '1.0.0', manifest_sha256: shaOf(roots['section-team@section-team']) } })
  assert.deepEqual(await ranOf({ stRoot }), { ran: ['build', 'fx', 'user'], section_team: { source: 'st-root', version: '2.0.0', manifest_sha256: shaOf(stRoot) } })
}))

// wrong implementation: digests the whole folder, so a checkout's .git, .env and .team make one plugin read as two
test('the manifest names the hooks alone, whatever else the folder holds', { timeout: 300000 }, () => withDir(async (dir) => {
  const { home, projectDir } = settingsHome(dir, {})
  const plain = pluginFolder(join(dir, 'plain'), { hooks: { Stop: [{ script: 'none.mjs' }] }, scripts: { 'none.mjs': '' } })
  const checkout = join(dir, 'checkout')
  cpSync(plain, checkout, { recursive: true })
  for (const path of ['.git/HEAD', '.env', '.team/x']) put(join(checkout, path), 'NAME=value\n')
  const refOf = async (stRoot) => (await captureOf(home, projectDir, { stRoot, sessions: 0 })).section_team
  const [a, b] = [await refOf(plain), await refOf(checkout)]
  assert.match(a.manifest_sha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(b, a)
  put(join(checkout, 'hooks', 'none.mjs'), '// another build\n')
  assert.notEqual((await refOf(checkout)).manifest_sha256, a.manifest_sha256)
  assert.deepEqual((await captureOf(home, projectDir, { sessions: 0 })).section_team, { source: 'installed', version: null, manifest_sha256: null })
}))

// wrong implementation: git commit --date, which leaves the committer's date, name and signing to the machine, or the time limit of a version
// lookup on git, which ends a capture on a busy computer before its first call
test('the scratch project is one commit of 50 files with the same id in every capture, whatever the global git config says', { timeout: 300000 }, () => withDir(async (dir) => {
  const { home, projectDir } = settingsHome(dir, {})
  const extra = "Object.assign(seen, { head: git('rev-parse', 'HEAD'), files: git('ls-files').split('\\n').length, changed: git('diff', '--name-only') })"
  const stRoot = pluginFolder(join(dir, 'st'), { hooks: { Stop: [{ script: 'see.mjs' }] }, scripts: { 'see.mjs': witness(dir, extra) } })
  const limits = []
  const run = (file, args, options) => {
    if (file === 'git') limits.push(options.timeout)
    return gitOnly(file, args, options)
  }
  await captureOf(home, projectDir, { stRoot, sessions: 1, run })
  assert.ok(limits.length > 0 && limits.every((ms) => ms >= 60000), String(limits))
  const config = join(dir, 'gitconfig')
  put(config, '[commit]\n\tgpgsign = true\n[user]\n\tname = Someone Else\n\temail = else@example.invalid\n[core]\n\tautocrlf = true\n')
  process.env.GIT_CONFIG_GLOBAL = config
  try {
    await captureOf(home, projectDir, { stRoot, sessions: 1 })
  } finally {
    delete process.env.GIT_CONFIG_GLOBAL
  }
  const [first, second] = seenIn(dir)
  assert.match(first.head, /^[0-9a-f]{40}$/)
  assert.equal(second.head, first.head)
  assert.deepEqual([first.files, first.changed], [50, DOC])
  assert.equal(existsSync(first.e.cwd), false)
}))
