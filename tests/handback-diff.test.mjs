import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { bindCard, makeCard, readMade, saveMade, shortId } from '../hooks/lib/card.mjs'
import { GIT_BUDGET_MS, GIT_CALL_CAP_MS, gitTimeout, timeLeft } from '../hooks/lib/deadline.mjs'
import { recordDigest, treeId, verifyRecord } from '../hooks/lib/digest.mjs'
import { errorCode } from '../hooks/lib/gaps.mjs'
import { cardCited, classify, escapeLine, leasesOf, recordHandback } from '../hooks/lib/handback-diff.mjs'
import { PACKET_AREA_PATHSPEC } from '../hooks/lib/packet.mjs'
import { parsePlan, planFile } from '../hooks/lib/plan-file.mjs'
import { check } from '../hooks/pre-tool-use.mjs'
import { baseOf } from '../scripts/card.mjs'
import { decisionOf } from './decision.mjs'
import { hangingGit } from './hanging-git.mjs'
import { FINISHED, writeSession } from './session-layout.mjs'

// The hand-back diff record (report only): what a section changed in its checkout since its job card's base tree, each path set
// against the slices of the job's plan file, written to .team/records/<session_id>/handback-<agent_id>[-n].json. The plan is a plan
// file v0 with eight slices and 21 requirements (fixtures/plan-example.md); the PostToolUse event carries the keys of a hand-back event.

// The tests pick the project through each event's cwd, and the plan file through the env each call is given.
delete process.env.CLAUDE_PROJECT_DIR
const { SECTION_TEAM_PLAN_FILE: _plan, ...HOOK_ENV } = process.env

const EXAMPLE = readFileSync(new URL('./fixtures/plan-example.md', import.meta.url), 'utf8')
const JOB = 'J-20261222T120000Z-c0ffee'
const SLICE = `${JOB}/S2`
const SESSION = 'sid-diff'
const AGENT = 'a0d1ff0000000001'
const BACKEND = 'section-team:backend'
const FRONTEND = 'section-team:frontend'
const CODER = 'section-team:coder'
const SIBLING = 'a0d1ff00000000f5' // another builder head of the session
const HELPER = 'a0d1ff00000000c0'
const NOTES_PLAN = { SECTION_TEAM_PLAN_FILE: '.team/notes/plan-v0.md' }
const RECORD_KEYS = ['agent_id', 'agent_type', 'at', 'card', 'card_cited', 'changed', 'claimed_unchanged', 'escapes', 'gaps', 'id', 'job', 'kind', 'ms', 'plan',
  'overlap', 'reviewed', 'reviewer_writes', 'role', 'session_id', 'slice', 'trees', 'trigger', 'unclaimed', 'unparsed_prose', 'v', 'writes_outside_checkout',
  'writes_outside_slice'].sort()

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-diff-')))
  made.push(dir)
  return dir
}
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=diff', '-c', 'user.email=diff@local', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const put = (dir, path, text = `${path}\n`) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

// A repository with one commit, holding the example plan at its default place and a few files. It does not ignore .team/.
function repo({ autocrlf = 'false', files = ['src/api/a.mjs', 'server/shop/orders.py', 'README.md'] } = {}) {
  const dir = tempDir()
  git(dir, 'init', '-q')
  git(dir, 'config', 'core.autocrlf', autocrlf)
  for (const file of files) put(dir, file)
  put(dir, `.team/plans/${JOB}.md`, EXAMPLE)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'start')
  return dir
}

// The session's transcripts live in a folder of their own, outside the repository, so they never show in its tree.
const where = (logs, agent = AGENT) => ({ session_id: SESSION, transcript_path: join(logs, `${SESSION}.jsonl`), agent_id: agent })
// A card of the slice as scripts/card.mjs makes it for dir (its base tree and its checkout), bound to the head as SubagentStart binds it.
function bound(dir, home, logs, slice = 'S2', { plan = EXAMPLE, agent = AGENT } = {}) {
  const { baseTree, checkout } = baseOf(dir)
  const { card } = makeCard(plan, `${JOB}/${slice}`, { baseTree })
  saveMade(home, card, checkout)
  bindCard(home, where(logs, agent), readMade(home, shortId(card)))
  return card
}
// The same by the script itself, as the supervisor runs it: what it prints, once its card is bound to the head.
function boundByScript(dir, home, logs, slice, agent = AGENT) {
  const out = spawnSync(process.execPath, [CARD_CLI, 'make', `${JOB}/${slice}`, dir], { encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home }, timeout: 60_000 })
  assert.equal(out.status, 0, out.stderr)
  const printed = JSON.parse(out.stdout)
  bindCard(home, where(logs, agent), readMade(home, printed.card))
  return printed
}
// An agent's transcript with one Write per path and the shell commands given, then the rows of ended. Its first row carries the time from,
// the others the time to; cwd is on every row.
function transcript(logs, writes, commands = [], agent = AGENT, { type = BACKEND, parentAgentId, from, to = from, cwd, ended = [] } = {}) {
  const calls = [...writes.map(file_path => ({ name: 'Write', input: { file_path } })), ...commands.map(command => ({ name: 'Bash', input: { command } }))]
  const rows = [{ type: 'user', message: { role: 'user', content: 'job' } }, ...calls.map(call => ({ type: 'assistant', message: { content: [{ type: 'tool_use', ...call }] } })), ...ended]
  writeSession(logs, SESSION, { [agent]: { type, parentAgentId, rows: rows.map((row, i) => ({ ...row, timestamp: i === 0 ? from : to, cwd })) } })
}
// A time in the job's hour, for the rows of a transcript.
const at = minute => `2026-12-22T12:${String(minute).padStart(2, '0')}:00.000Z`

const report = (lines = [], changed = 'server/shop/orders.py') => `short notes\n## REPORT · backend · 2026-12-22 12:00\nStatus: partial\nJob: api\nChanged: ${changed}\n${lines.join('\n')}\n`
const handback = (dir, logs, message, extra = {}) => ({
  ...where(logs), cwd: dir, permission_mode: 'default', hook_event_name: 'PostToolUse', agent_type: BACKEND,
  tool_name: 'SubagentHandback', tool_input: { message }, tool_response: 'handed back', tool_use_id: 'toolu_diff1', ...extra,
})
// The record of a hand-back, with a minute for its git work: a busy machine must not turn a record into a tree-failed one. A test about the budget gives its own.
const recordOf = (e, home, options = {}) => recordHandback(e, { trigger: 'handback', report: e.tool_input?.message, env: {}, home, gitBudgetMs: 60_000, ...options })
const recordsIn = (root, session = SESSION) => {
  const folder = join(root, '.team', 'records', session)
  return existsSync(folder) ? readdirSync(folder).sort() : []
}
const readRecord = (root, name = `handback-${AGENT}.json`) => JSON.parse(readFileSync(join(root, '.team', 'records', SESSION, name), 'utf8'))

const CARD_CLI = fileURLToPath(new URL('../scripts/card.mjs', import.meta.url))
const hookFile = name => fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url))
const run = (name, input, home, env = {}) => spawnSync(process.execPath, [hookFile(name)], {
  input: JSON.stringify(input), encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home, ...env }, timeout: 60_000,
})

const EXAMPLE_LEASES = leasesOf(parsePlan(EXAMPLE), 'linux')
const lease = (id, leases = EXAMPLE_LEASES) => leases.find(l => l.id === id)

// wrong implementation: every path outside the head's own slice counted as an escape
test("another slice's path is not an escape", () => {
  assert.equal(classify('src/ui/x.tsx', lease('S2'), EXAMPLE_LEASES, 'linux'), 'other:S5')
  assert.equal(classify('server/shop/orders.py', lease('S5'), EXAMPLE_LEASES, 'linux'), 'other:S2')
  assert.equal(classify('src/ui/x.tsx', null, EXAMPLE_LEASES, 'linux'), 'other:S5')
  assert.equal(classify('server/shop/unknown.py', lease('S2'), EXAMPLE_LEASES, 'linux'), 'escape')
})

// wrong implementation: the first slice in plan order that matches wins, so a path two slices lease is the earlier one's
test('overlap counts as own', () => {
  assert.equal(classify('src/ui/api.ts', lease('S5'), EXAMPLE_LEASES, 'linux'), 'own')
  assert.equal(classify('src/ui/api.ts', lease('S1'), EXAMPLE_LEASES, 'linux'), 'own')
  assert.equal(classify('src/ui/api.ts', lease('S2'), EXAMPLE_LEASES, 'linux'), 'other:S1')
})

// wrong implementation: .team/ paths classified like any other path (with a ** lease they become the slice's own; else escapes)
test('.team paths are ignored', () => {
  const everything = leasesOf({ slices: [{ id: 'S1', paths: ['**'] }] }, 'linux')
  assert.equal(classify('.team/notes/x.md', lease('S2'), EXAMPLE_LEASES, 'linux'), 'team')
  assert.equal(classify('.team/notes/x.md', lease('S1', everything), everything, 'linux'), 'team')
  assert.equal(classify('.teamwork/x.md', lease('S2'), EXAMPLE_LEASES, 'linux'), 'escape')
})

// wrong implementation: only .team/ taken as the team's own, so the kit's receipts under .kit/ count as escapes
test(".kit paths (the kit's receipts) are the team's own: never an escape, in a hand-back record either", () => {
  assert.equal(classify('.kit/reviews.jsonl', lease('S2'), EXAMPLE_LEASES, 'linux'), 'team')
  assert.equal(classify('.KIT/state.json', lease('S2'), EXAMPLE_LEASES, 'win32'), 'team')
  assert.equal(classify('.kitchen/x.md', lease('S2'), EXAMPLE_LEASES, 'linux'), 'escape')
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, '.kit/reviews.jsonl', '{}\n')
  transcript(logs, [join(dir, '.kit', 'reviews.jsonl')])
  const { record } = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`])), home)
  assert.deepEqual(record.changed, [{ status: 'A', path: '.kit/reviews.jsonl', class: 'team' }])
  assert.deepEqual([record.escapes, record.unclaimed, record.writes_outside_slice], [[], [], []])
})

// wrong implementation: a case-sensitive compare on Windows
test('win32 case', () => {
  const leases = leasesOf(parsePlan(EXAMPLE), 'win32')
  assert.equal(classify('Src/UI/x.tsx', lease('S5', leases), leases, 'win32'), 'own')
  assert.equal(classify('.Team/notes/x.md', lease('S5', leases), leases, 'win32'), 'team')
  assert.equal(classify('Src/UI/x.tsx', lease('S5'), EXAMPLE_LEASES, 'linux'), 'escape')
})

// wrong implementation: changed paths taken from the REPORT, or classified against the head's own slice only
test('a hand-back record lists each path changed since the base tree against the slices of the plan', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const card = bound(dir, home, logs)
  put(dir, 'server/shop/orders.py', 'changed\n') // S2's own
  put(dir, 'src/api/a.mjs', 'changed\n') // no slice leases src/api
  put(dir, 'src/ui/x.tsx') // S5's
  put(dir, '.team/notes/n.md')
  put(dir, 'read-only') // S8's lease is prose, never a glob
  transcript(logs, [join(dir, 'src', 'api', 'a.mjs'), join(dir, 'server', 'shop', 'orders.py')])
  const end = treeId(dir)
  const { file, record } = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`], 'server/shop/orders.py, src/api/a.mjs')), home)
  assert.equal(file, join(dir, '.team', 'records', SESSION, `handback-${AGENT}.json`))
  assert.deepEqual(readRecord(dir), record)
  assert.ok(verifyRecord(record), 'the record carries its own digest as its id')
  assert.deepEqual(Object.keys(record).sort(), RECORD_KEYS)
  const { id, ms, at, ...rest } = record
  assert.deepEqual(rest, {
    v: 1, kind: 'handback-diff', trigger: 'handback', job: JOB, session_id: SESSION, agent_id: AGENT, agent_type: BACKEND, card: card.id, card_cited: 'missing',
    slice: { id: SLICE, source: 'card', mismatch: false, rids: ['R4', 'R8', 'R9', 'R13', 'R17', 'R18'] },
    plan: { path: `.team/plans/${JOB}.md`, digest: recordDigest(parsePlan(EXAMPLE)), digest_at_spawn: card.plan, changed: false },
    trees: { start: card.base_tree, start_source: 'card.base_tree', end },
    changed: [
      { status: 'A', path: '.team/notes/n.md', class: 'team' },
      { status: 'A', path: 'read-only', class: 'escape' },
      { status: 'M', path: 'server/shop/orders.py', class: 'own' },
      { status: 'M', path: 'src/api/a.mjs', class: 'escape' },
      { status: 'A', path: 'src/ui/x.tsx', class: 'other:S5' },
    ],
    escapes: ['read-only', 'src/api/a.mjs'], claimed_unchanged: [], unclaimed: ['read-only', 'src/ui/x.tsx'],
    writes_outside_slice: [{ path: 'src/api/a.mjs', class: 'escape' }],
    role: 'builder', reviewed: null, overlap: [], reviewer_writes: [], writes_outside_checkout: 0,
    unparsed_prose: [
      { slice: 'S1', text: 'one new revision in, the types in' }, { slice: 'S4', text: 'first-step downgrade' },
      { slice: 'S7', text: '(only after a yes), hosting actions are for the owner' }, { slice: 'S8', text: 'read-only on product code' },
    ],
    gaps: [],
  })
  assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
})

// wrong implementation: no elapsed time kept (informational only: a full rehash would still fit 10 s on a small tree)
test('timing', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const { record } = recordOf(handback(dir, logs, report()), home)
  assert.ok(Number.isInteger(record.ms) && record.ms >= 0, String(record.ms))
})

// wrong implementation: one path read per -z name-status record (a rename's new path lost or misread as the next status), or deletes dropped
test('rename and delete', () => {
  const [dir, home, logs] = [repo({ files: ['src/api/a.mjs', 'src/api/b.mjs'] }), tempDir(), tempDir()]
  bound(dir, home, logs)
  renameSync(join(dir, 'src', 'api', 'a.mjs'), join(dir, 'src', 'api', 'c.mjs'))
  unlinkSync(join(dir, 'src', 'api', 'b.mjs'))
  const { record } = recordOf(handback(dir, logs, report([], 'src/api/c.mjs')), home)
  const byStatus = status => record.changed.filter(row => row.status === status)
  assert.deepEqual(byStatus('R'), [{ status: 'R', from: 'src/api/a.mjs', path: 'src/api/c.mjs', class: 'escape', from_class: 'escape' }])
  assert.deepEqual(byStatus('D'), [{ status: 'D', path: 'src/api/b.mjs', class: 'escape' }])
  assert.equal(record.changed.length, 2)
  assert.deepEqual([...record.escapes].sort(), ['src/api/a.mjs', 'src/api/b.mjs', 'src/api/c.mjs'])
  assert.deepEqual(record.unclaimed, ['src/api/b.mjs'], 'the rename is claimed by its new path')
})

// wrong implementation: the end tree hashed from the raw bytes on disk instead of as git would store them
test('autocrlf=true: an EOL-only rewrite is no change', () => {
  const [dir, home, logs] = [repo({ autocrlf: 'true', files: [] }), tempDir(), tempDir()]
  put(dir, 'src/api/a.mjs', 'one\ntwo\n')
  put(dir, 'src/api/b.mjs', 'one\ntwo\n')
  bound(dir, home, logs)
  put(dir, 'src/api/a.mjs', 'one\r\ntwo\r\n')
  put(dir, 'src/api/b.mjs', 'one\ntwo\nthree\n')
  const { record } = recordOf(handback(dir, logs, report()), home)
  assert.deepEqual(record.changed.map(row => row.path), ['src/api/b.mjs'])
})

// wrong implementation: claims and changes compared by count, not by path
test('claimed vs changed', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, 'server/shop/orders.py', 'changed\n')
  put(dir, 'src/api/y.mjs')
  const changed = 'src\\api\\x.mjs (new), server/shop/orders.py, .team/notes/n.md'
  const { record } = recordOf(handback(dir, logs, report([], changed)), home)
  assert.deepEqual(record.claimed_unchanged, ['src/api/x.mjs'])
  assert.deepEqual(record.unclaimed, ['src/api/y.mjs'])
})

// wrong implementation: no digest kept at spawn, or the plan compared by its path instead of its content
test('plan changed since spawn', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const card = bound(dir, home, logs)
  const e = handback(dir, logs, report())
  assert.equal(recordOf(e, home).record.plan.changed, false)
  writeFileSync(planFile(dir, JOB, {}), EXAMPLE.replace('Survey of every module', 'Full scan'))
  const { file, record } = recordOf(e, home)
  assert.equal(file, join(dir, '.team', 'records', SESSION, `handback-${AGENT}-2.json`), 'a second hand-back gets the next free name')
  assert.deepEqual(record.plan, { path: `.team/plans/${JOB}.md`, digest: recordDigest(parsePlan(EXAMPLE.replace('Survey of every module', 'Full scan'))), digest_at_spawn: card.plan, changed: true })
  assert.deepEqual(recordsIn(dir), [`handback-${AGENT}-2.json`, `handback-${AGENT}.json`])
})

// wrong implementation: one source trusted silently (the REPORT's line over the card, or no note that the two differ)
test('slice mismatch', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs, 'S2')
  transcript(logs, [])
  const both = recordOf(handback(dir, logs, report([`Slice: ${JOB}/S5`])), home).record
  assert.deepEqual(both.slice, { id: SLICE, source: 'card', mismatch: true, rids: ['R4', 'R8', 'R9', 'R13', 'R17', 'R18'] })
  const noCard = tempDir()
  const fromReport = recordOf(handback(dir, logs, report([`Slice: ${JOB}/S5`])), noCard).record
  assert.deepEqual(fromReport.slice, { id: `${JOB}/S5`, source: 'report', mismatch: false, rids: ['R4', 'R9', 'R11', 'R12', 'R13', 'R17'] })
  assert.deepEqual(fromReport.gaps, ['no-card', 'no-start-tree'])
  const none = recordOf(handback(dir, logs, report()), noCard).record
  assert.deepEqual(none.slice, { id: null, source: 'none', mismatch: false, rids: [] })
  assert.deepEqual(none.gaps, ['no-card', 'no-slice', 'no-job', 'no-start-tree'])
})

// wrong implementation: the citation not checked (always match), or checked against the whole id so a 12-hex citation never matches
test('card_cited: the REPORT cites the bound card, or the citation is missing or wrong', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const card = bound(dir, home, logs)
  const hex = card.id.slice('jcs-sha256:'.length)
  const cited = line => recordOf(handback(dir, logs, report([`Slice: ${SLICE}`, line])), home).record.card_cited
  assert.equal(cited(`Card: jcs-sha256:${hex.slice(0, 12)}`), 'match')
  assert.equal(cited(`- **Card:** ${shortId(card)}`), 'match')
  assert.equal(cited(`Card: ${card.id}`), 'match')
  assert.equal(cited('Notes: none'), 'missing')
  assert.equal(cited(`Next: JOB CARD ${shortId(card)}`), 'missing', 'only a Card line cites')
  assert.equal(cited('Card: jcs-sha256:000000000000'), 'wrong')
  assert.equal(cited(`Card: C-${'0'.repeat(12)}`), 'wrong')
  assert.equal(cardCited(`Card: ${shortId(card)}`, card), 'match')
  assert.equal(recordOf(handback(dir, logs, report([`Card: ${shortId(card)}`])), tempDir()).record.card_cited, null, 'no bound card, nothing to compare')
})

// wrong implementation: only builder hand-backs recorded
test('a reviewer write is an escape', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const reviewer = 'a0d1ff00000000a2'
  put(dir, '.team/notes/plan-v0.md', EXAMPLE)
  put(dir, 'src/x.ts')
  transcript(logs, [join(dir, 'src', 'x.ts'), join(dir, '.team', 'notes', 'grade.md'), join(dir, 'README.md')], ['echo y > src/ui/y.tsx', 'echo notes > notes.md'], reviewer) // a doc is no code write, in a shell command either
  const e = handback(dir, logs, 'GRADE\nOverall: 9/10', { agent_id: reviewer, agent_type: 'section-team:reviewer' })
  const { file, record } = recordOf(e, home, { env: NOTES_PLAN })
  assert.equal(file, join(dir, '.team', 'records', SESSION, `handback-${reviewer}.json`))
  assert.deepEqual(record.writes_outside_slice, [{ path: 'src/x.ts', class: 'escape' }, { path: 'src/ui/y.tsx', class: 'other:S5' }])
  assert.deepEqual(record.reviewer_writes, ['src/x.ts', 'README.md', 'src/ui/y.tsx', 'notes.md'])
  assert.deepEqual([record.role, record.gaps], ['reviewer', []], 'a card, a slice and a start tree are for builders only')
  assert.equal(recordOf({ ...e, agent_type: 'general-purpose' }, home), null, 'an agent outside the team gets no record')
})

// wrong implementation: the list built from the code files only (a doc or a notebook is missed), from the checkout only (a reviewer started in the
// main checkout that edits the linked worktree it grades counts as none), or for a builder too
test('reviewer_writes: every path a reviewer or an advisor wrote outside .team/ and .kit/, wherever it is', () => {
  const [dir, home, logs, other] = [repo(), tempDir(), tempDir(), tempDir()]
  const files = [join(dir, 'docs', 'x.md'), join(dir, '.kit', 'a.json'), join(other, 'src', 'b.mjs'), join(other, '.team', 'tmp', 'c.txt'), join(home, 'notes', 'd.md')]
  const shown = ['docs/x.md', `${other.replaceAll('\\', '/')}/src/b.mjs`, '~/notes/d.md', 'analysis/eda.ipynb']
  for (const [type, role, expected] of [['section-team:reviewer', 'reviewer', shown], ['section-team:data-scientist', 'advisor', shown], [BACKEND, 'builder', []]]) {
    transcript(logs, files, [], HELPER, { type, ended: [{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'NotebookEdit', input: { notebook_path: join(dir, 'analysis', 'eda.ipynb') } }] } }] })
    const { record } = recordOf(stopOf(dir, logs, HELPER, type), home, { report: 'done' })
    assert.deepEqual([record.role, record.reviewer_writes], [role, expected])
    assert.equal(record.writes_outside_checkout, 3)
    assert.deepEqual(record.gaps, role === 'builder' ? ['no-card', 'no-slice', 'no-job', 'no-start-tree'] : [])
  }
})

// wrong implementation: a key only some records have, so a reader finds it undefined in the others
test('every record has the same keys: a builder, a helper, a reviewer, an advisor and a record whose making failed', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const broken = { get SECTION_TEAM_PLAN_FILE() { throw new Error('no settings') } }
  for (const [type, role] of [[BACKEND, 'builder'], [CODER, 'helper'], ['section-team:reviewer', 'reviewer'], ['section-team:ai-engineer', 'advisor']]) {
    for (const env of [{}, broken]) {
      const { record } = recordOf(stopOf(dir, logs, HELPER, type), home, { env, report: 'done' })
      assert.deepEqual([Object.keys(record).sort(), record.role, record.v, record.kind], [RECORD_KEYS, role, 1, 'handback-diff'])
      assert.equal(record.gaps.includes('error:Error'), env === broken)
    }
  }
})

const stopOf = (dir, logs, agent, agent_type, text = 'done') => ({ ...where(logs, agent), cwd: dir, agent_type, hook_event_name: 'SubagentStop', stop_hook_active: false, last_assistant_message: text })

// wrong implementation: a helper's writes held against no card, so work inside its head's lease counts as outside the slice; its head's changes
// listed again in its own record; or GAP codes for the card and slice no helper ever has
test("a coder that stops: its writes are classed against its head's card, and it has no gap for what only a head is given", () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const card = bound(dir, home, logs)
  const writes = ['server/shop/orders.py', 'src/ui/x.tsx', 'src/api/a.mjs', 'README.md']
  for (const path of writes) put(dir, path, 'changed\n')
  transcript(logs, writes.map(path => join(dir, path)), [], HELPER, { type: CODER, parentAgentId: AGENT })
  const out = run('subagent-stop', stopOf(dir, logs, HELPER, CODER), home)
  assert.deepEqual([out.status, out.stdout, out.stderr], [0, '', ''], 'the head answers for the escape, so it is not announced twice')
  const record = readRecord(dir, `handback-${HELPER}.json`)
  assert.deepEqual(record.writes_outside_slice, [{ path: 'src/ui/x.tsx', class: 'other:S5' }, { path: 'src/api/a.mjs', class: 'escape' }])
  assert.deepEqual([record.role, record.gaps], ['helper', []])
  assert.deepEqual([record.card, record.card_cited, record.job, record.slice.id, record.slice.rids.length], [card.id, null, JOB, SLICE, 6], "its head's")
  assert.deepEqual([record.changed, record.escapes, record.overlap, record.trees], [[], [], [], { start: null, start_source: 'none', end: null }])
})

// wrong implementation: with no card to hold them against, a helper's writes listed as outside the slice with class null, or classed against a
// plan that is the same file for every job
test("a helper whose head has no card, or that names no head, has no write outside a slice and no gap", () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  put(dir, '.team/notes/plan-v0.md', EXAMPLE)
  const scout = 'section-team:scout'
  for (const parentAgentId of [AGENT, undefined]) for (const env of [{}, NOTES_PLAN]) {
    transcript(logs, [join(dir, 'src', 'api', 'a.mjs')], [], HELPER, { type: scout, parentAgentId })
    const { record } = recordOf(stopOf(dir, logs, HELPER, scout), home, { env, report: 'done' })
    assert.deepEqual([record.role, record.card, record.writes_outside_slice, record.gaps], ['helper', null, [], []])
  }
})

// wrong implementation: the hand-back record keeps its own copy of the default path, so it reads another plan than the schema check
test('the schema check and the hand-back record read the same plan file, by the setting', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const notesPlan = EXAMPLE.replace('| R4, R8 (cap), R9, R13, R17, R18 (readiness) |', '| R4, R30 |')
  put(dir, '.team/notes/plan-v0.md', notesPlan)
  bound(dir, home, logs, 'S2', { plan: notesPlan })
  const e = handback(dir, logs, report([`Slice: ${SLICE}`, 'R4: server/shop/orders.py:1']))
  assert.equal(decisionOf(check({ ...e, hook_event_name: 'PreToolUse' }, NOTES_PLAN, home)), 'allow')
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '.team', 'gaps', JOB, `${AGENT}.S2.json`), 'utf8')).missing, ['R30'])
  const { record } = recordOf(e, home, { env: NOTES_PLAN })
  assert.deepEqual([record.plan.path, record.plan.digest, record.plan.changed], ['.team/notes/plan-v0.md', recordDigest(parsePlan(notesPlan)), false])
  assert.deepEqual(record.slice.rids, ['R4', 'R30'])
  const outside = recordOf(e, home, { env: { SECTION_TEAM_PLAN_FILE: '../plan.md' } }).record
  assert.equal(outside.plan.path, null)
  assert.ok(outside.gaps.includes('plan-path-outside-project'), String(outside.gaps))
})

// wrong implementation: records or GAPs under the worktree (the event cwd's checkout), or the diff run in the main checkout
test('in a linked worktree with a subfolder cwd, plan, GAPs and records share the main checkout as root; the diff is the worktree\'s', () => {
  const [main, home, logs] = [tempDir(), tempDir(), tempDir()]
  git(main, 'init', '-q')
  git(main, 'config', 'core.autocrlf', 'false')
  put(main, 'src/api/a.mjs')
  git(main, 'add', '-A')
  git(main, 'commit', '-q', '-m', 'one')
  const wt = join(tempDir(), 'wt')
  git(main, 'worktree', 'add', '-q', '--detach', wt)
  const cwd = join(wt, 'sub')
  mkdirSync(cwd)
  put(main, `.team/plans/${JOB}.md`, EXAMPLE)
  bound(wt, home, logs)
  put(wt, 'src/api/b.mjs')
  put(main, 'src/api/main-only.mjs')
  const e = handback(cwd, logs, report([`Slice: ${SLICE}`, 'R4: src/api/b.mjs:1']))
  assert.equal(decisionOf(check({ ...e, hook_event_name: 'PreToolUse' }, {}, home)), 'allow')
  assert.deepEqual(JSON.parse(readFileSync(join(main, '.team', 'gaps', JOB, `${AGENT}.S2.json`), 'utf8')).reason, 'no-evidence')
  const { file, record } = recordOf(e, home)
  assert.equal(dirname(file), join(main, '.team', 'records', SESSION))
  assert.equal(record.plan.path, `.team/plans/${JOB}.md`)
  assert.deepEqual(record.changed.map(row => row.path), ['src/api/b.mjs'])
  const compact = run('session-start', { ...where(logs, 'a0d1ff00000000c3'), cwd, agent_type: BACKEND, hook_event_name: 'SessionStart', source: 'compact' }, home)
  assert.equal(compact.status, 0, compact.stderr)
  assert.equal(readdirSync(join(main, '.team', 'gaps', 'card')).length, 1)
  assert.equal(existsSync(join(wt, '.team')), false, 'nothing is written in the worktree')
})

// wrong implementation: the checkout of the event's cwd diffed against the base tree of the worktree the card was made for, which lists the two
// branches' differences as the head's; or a write outside the checkout dropped without a trace
test('a head started in the main checkout whose card scripts/card.mjs made for a linked worktree: the diff is the worktree\'s', () => {
  const [main, home, logs] = [repo(), tempDir(), tempDir()]
  const wt = join(tempDir(), 'wt')
  git(main, 'worktree', 'add', '-q', '--detach', wt)
  put(wt, 'server/shop/main.py', 'on the branch before the head started\n')
  git(wt, 'add', '-A')
  git(wt, 'commit', '-q', '-m', 'branch work')
  assert.deepEqual(boundByScript(wt, home, logs, 'S2').labels, [])
  put(wt, 'server/shop/orders.py', 'changed\n')
  put(wt, 'outside.mjs')
  transcript(logs, [join(wt, 'server', 'shop', 'orders.py'), join(wt, 'outside.mjs'), join(main, 'src', 'm.mjs'), join(main, 'm.md')], ['echo x > src/m.mjs'])
  const { file, record } = recordOf(handback(main, logs, report([`Slice: ${SLICE}`], 'server/shop/orders.py, outside.mjs')), home)
  assert.equal(dirname(file), join(main, '.team', 'records', SESSION), 'the record stays under the main checkout')
  assert.deepEqual(record.changed, [{ status: 'A', path: 'outside.mjs', class: 'escape' }, { status: 'M', path: 'server/shop/orders.py', class: 'own' }])
  assert.deepEqual([record.claimed_unchanged, record.unclaimed, record.gaps], [[], [], []])
  assert.deepEqual(record.writes_outside_slice, [{ path: 'outside.mjs', class: 'escape' }])
  assert.equal(record.writes_outside_checkout, 2, 'src/m.mjs, named in two ways, and m.md')
})

// wrong implementation: the event's checkout diffed in its place, or no word of it
test('a card whose checkout cannot be used gives no diff and the gap checkout-mismatch', () => {
  const [dir, home, logs, gone, plain, another] = [repo(), tempDir(), tempDir(), join(tempDir(), 'gone'), tempDir(), repo()]
  const card = bound(dir, home, logs)
  put(dir, 'src/api/a.mjs', 'changed\n')
  transcript(logs, [join(dir, 'src', 'api', 'a.mjs')])
  const e = handback(dir, logs, report([`Slice: ${SLICE}`], 'src/api/a.mjs'))
  const cases = { 'no checkout saved': undefined, 'made outside a repository': null, 'a folder that is gone': gone, 'no checkout': plain, 'a folder in a checkout': join(dir, 'src'), 'another repository': another }
  for (const [name, checkout] of Object.entries(cases)) {
    bindCard(home, where(logs), { ...card, checkout })
    const { record } = recordOf(e, home)
    assert.deepEqual(record.gaps, ['checkout-mismatch'], name)
    assert.deepEqual(record.trees, { start: card.base_tree, start_source: 'card.base_tree', end: null }, name)
    assert.deepEqual([record.changed, record.escapes, record.claimed_unchanged, record.unclaimed], [[], [], [], []], name)
    assert.deepEqual([record.writes_outside_slice, record.writes_outside_checkout], [[{ path: 'src/api/a.mjs', class: 'escape' }], 0], `${name}: the writes are read by the event's checkout`)
  }
})

// wrong implementation: git's "not a repository" for the project folder taken as the card's checkout being unusable; or, with no repository to compare,
// a checkout anywhere on the disk taken as usable
test("a project folder in no repository: the card's checkout is usable when it is inside that folder, and only then", () => {
  const [project, home, logs, outside] = [tempDir(), tempDir(), tempDir(), repo()]
  const inside = join(project, 'app')
  renameSync(repo(), inside)
  const e = handback(project, logs, report([`Slice: ${SLICE}`]))
  transcript(logs, [join(inside, 'src', 'api', 'a.mjs')])
  for (const [checkout, gaps, changed] of [[inside, [], [{ status: 'M', path: 'src/api/a.mjs', class: 'escape' }]], [outside, ['checkout-mismatch'], []], [join(inside, 'src'), ['checkout-mismatch'], []]]) {
    const card = bound(checkout, home, logs)
    bindCard(home, where(logs), { ...card, checkout })
    put(checkout === outside ? outside : inside, 'src/api/a.mjs', 'changed\n')
    put(project, `.team/plans/${JOB}.md`, EXAMPLE)
    const { record } = recordOf(e, home)
    assert.deepEqual([record.gaps, record.changed], [gaps, changed], checkout)
  }
})

// wrong implementation: the packets hashed into the hand-back tree only, so where git does not ignore .team/ each copied file is a change of the head
test('the packets under .team/tmp/ are no change of the head, in a repository that does not ignore .team/', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  put(dir, '.team/tmp/job/S1/packet/a.mjs')
  bound(dir, home, logs)
  put(dir, '.team/tmp/job/S2/packet/src/api/a.mjs')
  put(dir, '.team/notes/n.md')
  const now = treeId(dir, { exclude: [PACKET_AREA_PATHSPEC] })
  const { record } = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`])), home)
  assert.deepEqual(record.changed, [{ status: 'A', path: '.team/notes/n.md', class: 'team' }])
  assert.equal(record.trees.end, now)
})

// wrong implementation: the card's base taken from HEAD, so what an earlier head left uncommitted is charged to the next one
test("a second head whose card scripts/card.mjs made after a first head's uncommitted work: its record holds only its own changes", () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  put(dir, 'server/shop/orders.py', 'the first head\n')
  put(dir, 'config.toml') // in no slice, and there before the second head
  assert.deepEqual(boundByScript(dir, home, logs, 'S5', SIBLING).labels, ['base_dirty'])
  put(dir, 'src/ui/x.tsx')
  put(dir, 'src/stray.mjs')
  transcript(logs, [join(dir, 'src', 'ui', 'x.tsx'), join(dir, 'src', 'stray.mjs')], [], SIBLING, { type: FRONTEND })
  const e = handback(dir, logs, report([`Slice: ${JOB}/S5`], 'src/ui/x.tsx, src/stray.mjs'), { agent_id: SIBLING, agent_type: FRONTEND })
  const { record } = recordOf(e, home)
  assert.deepEqual(record.changed, [{ status: 'A', path: 'src/stray.mjs', class: 'escape' }, { status: 'A', path: 'src/ui/x.tsx', class: 'own' }])
  assert.deepEqual([record.escapes, record.unclaimed, record.gaps], [['src/stray.mjs'], [], []])
})

// wrong implementation: every changed path outside the plan charged to the head that hands back, whoever else was working in the checkout; the
// transcripts read for code files only, or the head's own alone, so an escape they show is let off; or a rename let off by its new path only
test('beside another head, a change outside every slice is an escape only when the transcripts of the head or its helpers show it, else unattributed', () => {
  const [dir, home, logs] = [repo({ files: ['src/api/a.mjs', 'src/old.mjs', 'server/shop/orders.py'] }), tempDir(), tempDir()]
  bound(dir, home, logs)
  bound(dir, home, logs, 'S5', { agent: SIBLING })
  const mine = ['server/shop/orders.py', 'src/api/a.mjs', 'NOTES.md']
  const byHelper = 'src/api/helper.mjs'
  const theirs = ['src/ui/x.tsx', 'src/stray.mjs']
  for (const path of [...mine, byHelper, 'src/api/shell.mjs', ...theirs]) put(dir, path, 'changed\n')
  renameSync(join(dir, 'src', 'old.mjs'), join(dir, 'src', 'new.mjs')) // no transcript shows it
  transcript(logs, mine.map(path => join(dir, path)), [], AGENT, { from: at(10) })
  transcript(logs, [join(dir, byHelper)], ['echo x > src/api/shell.mjs'], HELPER, { type: CODER, parentAgentId: AGENT, from: at(11) })
  transcript(logs, theirs.map(path => join(dir, path)), [], SIBLING, { type: FRONTEND, from: at(5), to: at(20) })
  const result = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`])), home)
  const { record } = result
  assert.deepEqual(record.escapes, ['NOTES.md', 'src/api/a.mjs', 'src/api/helper.mjs', 'src/api/shell.mjs'])
  assert.deepEqual(record.overlap, [SIBLING])
  assert.deepEqual(record.changed.filter(row => !record.escapes.includes(row.path)), [
    { status: 'M', path: 'server/shop/orders.py', class: 'own' },
    { status: 'R', from: 'src/old.mjs', path: 'src/new.mjs', class: 'unattributed', from_class: 'unattributed' },
    { status: 'A', path: 'src/stray.mjs', class: 'unattributed' },
    { status: 'A', path: 'src/ui/x.tsx', class: 'other:S5' },
  ])
  assert.match(escapeLine(result), /changed 4 paths outside every slice of the plan: NOTES\.md, src\/api\/a\.mjs, src\/api\/helper\.mjs, src\/api\/shell\.mjs \(/)
  assert.deepEqual(record.gaps, [])
  const other = recordOf(handback(dir, logs, report(), { agent_id: SIBLING, agent_type: FRONTEND }), home).record
  assert.deepEqual([other.overlap, other.escapes], [[AGENT], ['src/stray.mjs']], 'the head that wrote it keeps it')
})

// wrong implementation: /c/ read as a folder of the current drive, so a head's write in its checkout counts as one outside it, its own escape is let
// off beside another head, and a reviewer's record shows the home folder in full; or the same reading for PowerShell, where /c/ is such a folder
test('a Git Bash path (/c/...) in a shell write is the file its Windows path names', { skip: process.platform !== 'win32' }, () => {
  const [dir, home, logs, other] = [repo(), tempDir(), tempDir(), tempDir()]
  const bash = (...parts) => join(...parts).replace(/^([A-Z]):/i, (_, drive) => `/${drive.toLowerCase()}`).replaceAll('\\', '/')
  const mine = `echo x > ${bash(dir, 'src', 'mine.mjs')}`
  bound(dir, home, logs)
  put(dir, 'src/mine.mjs')
  transcript(logs, [], [mine], AGENT, { from: at(10) })
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  const alone = recordOf(e, home).record
  assert.deepEqual([alone.writes_outside_checkout, alone.writes_outside_slice], [0, [{ path: 'src/mine.mjs', class: 'escape' }]])
  assert.equal(recordOf(e, home, { platform: 'linux' }).record.writes_outside_checkout, 1, 'on another system /c/ is a folder')
  transcript(logs, [], ['git status'], SIBLING, { type: FRONTEND, from: at(11), cwd: dir })
  const beside = recordOf(e, home).record
  assert.deepEqual([beside.overlap, beside.escapes], [[SIBLING], ['src/mine.mjs']])
  const powershell = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'PowerShell', input: { command: 'Set-Content -Path /c/odd/x.mjs -Value y' } }] } }
  const commands = [mine, `echo x > ${bash(home, 'notes', 'd.md')}`, `echo x > "${bash(other, 'b.mjs')}"`]
  transcript(logs, [join(other, 'b.mjs')], commands, HELPER, { type: 'section-team:reviewer', ended: [powershell] })
  const { record } = recordOf(stopOf(dir, logs, HELPER, 'section-team:reviewer'), home, { report: 'done' })
  assert.deepEqual(record.reviewer_writes, [`${other.replaceAll('\\', '/')}/b.mjs`, 'src/mine.mjs', '~/notes/d.md', `${dir.slice(0, 2)}/c/odd/x.mjs`])
  assert.equal(record.writes_outside_checkout, 3)
})

// wrong implementation: every agent of the session counted, or every builder head whenever and wherever it worked, so an escape is let off for
// nothing; or only the heads still working, so one that finished a minute ago is forgotten; or a head in a long call taken as done
test('an overlap is another builder head that worked in the same checkout after this one started', () => {
  const [dir, elsewhere, home, logs] = [repo(), repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, 'src/stray.mjs')
  transcript(logs, [], ['git status'], AGENT, { from: at(10) })
  const head = (agent, options) => transcript(logs, [], ['git status'], agent, { type: FRONTEND, cwd: dir, ...options })
  head('finished-before', { from: at(1), to: at(9), ended: FINISHED })
  head('in-another-checkout', { from: at(5), to: at(20), cwd: elsewhere })
  bound(elsewhere, home, logs, 'S5', { agent: 'card-of-another-checkout' })
  head('card-of-another-checkout', { from: at(5), to: at(20) })
  head('a-reviewer', { type: 'section-team:reviewer', from: at(5), to: at(20) })
  head('an-advisor', { type: 'section-team:plan-advisor', from: at(5), to: at(20) })
  head('a-helper', { type: CODER, parentAgentId: 'finished-before', from: at(5), to: at(20) })
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  const alone = recordOf(e, home).record
  assert.deepEqual([alone.overlap, alone.escapes, alone.gaps], [[], ['src/stray.mjs'], []])
  head('finished-after', { from: at(1), to: at(11), ended: FINISHED })
  head('in-a-long-call', { from: at(1), to: at(9), cwd: join(dir, 'src') })
  bound(dir, home, logs, 'S5', { agent: 'card-of-this-checkout' })
  head('card-of-this-checkout', { from: at(5), to: at(20), cwd: elsewhere })
  writeSession(logs, SESSION, { 'just-started': { type: FRONTEND } })
  const beside = recordOf(e, home).record
  assert.deepEqual([beside.overlap, beside.escapes], [['card-of-this-checkout', 'finished-after', 'in-a-long-call', 'just-started'], []])
  assert.deepEqual(beside.changed.filter(row => row.class !== 'team'), [{ status: 'A', path: 'src/stray.mjs', class: 'unattributed' }])
  writeFileSync(join(logs, SESSION, 'subagents', 'agent-half.meta.json'), '{"agentTy')
  assert.deepEqual(recordOf(e, home).record.gaps, ['meta-unreadable'], 'an agent whose type is not known is said, not guessed')
})

// wrong implementation: git asked which checkout each other head works in
test('working out the overlap starts no process', t => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, 'src/stray.mjs')
  transcript(logs, [], [], AGENT, { from: at(10) })
  const original = childProcess.execFileSync // the named imports follow the stub
  let calls = 0
  t.mock.method(childProcess, 'execFileSync', (...args) => { calls++; return original(...args) })
  syncBuiltinESMExports()
  const count = () => { calls = 0; const { record } = recordOf(handback(dir, logs, report()), home); return [record.overlap.length, calls] }
  try {
    const [, alone] = count()
    transcript(logs, [], ['git status'], SIBLING, { type: FRONTEND, from: at(11), cwd: dir })
    transcript(logs, [], ['git status'], HELPER, { type: CODER, parentAgentId: AGENT, from: at(11), cwd: dir })
    assert.ok(alone > 0, 'the stub sees the git calls')
    assert.deepEqual(count(), [1, alone])
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

// wrong implementation: a check that throws and so fails closed, or a missing part that writes no record
test('never denies: a corrupt plan, no plan, no git, no start tree or no git program each exit 0 and write a record with a GAP', () => {
  const home = tempDir()
  const runCase = (dir, logs, env = {}) => {
    const out = run('post-tool-use', handback(dir, logs, report([`Slice: ${SLICE}`])), home, env)
    assert.deepEqual([out.status, out.stdout], [0, ''], out.stderr)
    return readRecord(dir).gaps
  }
  const corrupt = repo()
  const corruptLogs = tempDir()
  bound(corrupt, home, corruptLogs)
  writeFileSync(planFile(corrupt, JOB, {}), '# Plan\n\nno tables\n')
  assert.ok(runCase(corrupt, corruptLogs).includes('plan-unreadable'))
  const noPlan = repo()
  const noPlanLogs = tempDir()
  bound(noPlan, home, noPlanLogs)
  rmSync(join(noPlan, '.team'), { recursive: true })
  assert.ok(runCase(noPlan, noPlanLogs).includes('plan-unreadable'))
  const noGit = repo()
  const noGitLogs = tempDir()
  bound(noGit, home, noGitLogs)
  writeFileSync(join(noGit, '.git', 'index'), 'damaged\n') // git can take no tree of it any more
  assert.ok(runCase(noGit, noGitLogs).includes('tree-failed'))
  const noStart = repo()
  assert.deepEqual(runCase(noStart, tempDir(), { HOME: tempDir(), USERPROFILE: tempDir() }).filter(gap => gap !== 'transcript-unreadable'), ['no-card', 'no-start-tree'])
  const noProgram = repo()
  const noProgramLogs = tempDir()
  bound(noProgram, home, noProgramLogs)
  const pathless = Object.fromEntries(Object.keys(HOOK_ENV).filter(key => key.toUpperCase() === 'PATH').map(key => [key, dirname(process.execPath)]))
  assert.ok(runCase(noProgram, noProgramLogs, pathless).includes('tree-failed'))
  // A record that cannot be written: one line on stderr, exit 0, nothing asked of Claude Code.
  const blocked = repo()
  put(blocked, '.team/records', 'a file where the folder goes')
  const out = run('post-tool-use', handback(blocked, tempDir(), report()), home)
  assert.deepEqual([out.status, out.stdout], [0, ''])
  assert.match(out.stderr, /^section-team post-tool-use: the hand-back record was not saved: \w+\n$/)
})

// wrong implementation: ~ and $HOME read as folder names, so a write under the home folder counts as one inside the checkout; every variable read as the
// home folder; or this process's home folder taken, not the one the record is made for
test('a shell write to ~/ or $HOME/ is one under the home folder; no other variable and no cd is followed', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  const inHome = ['echo x > ~/notes/a.mjs', 'echo x > $HOME/notes/b.mjs', 'echo x | tee "${HOME}/notes/c.mjs"', 'echo x > ~/notes/a.mjs']
  const asWritten = ['echo x > $HOMEWORK/d.mjs', 'echo x > $OTHER/e.mjs', 'echo x > ~someone/f.mjs', 'cd /elsewhere && echo x > src/g.mjs']
  transcript(logs, [], [...inHome, ...asWritten], HELPER, { type: 'section-team:reviewer' })
  const { record } = recordOf(stopOf(dir, logs, HELPER, 'section-team:reviewer'), home, { report: 'done' })
  assert.deepEqual(record.reviewer_writes, ['~/notes/a.mjs', '~/notes/b.mjs', '~/notes/c.mjs', '$HOMEWORK/d.mjs', '$OTHER/e.mjs', '~someone/f.mjs', 'src/g.mjs'])
  assert.equal(record.writes_outside_checkout, 3)
  assert.deepEqual(record.writes_outside_slice.map(row => row.path), ['$HOMEWORK/d.mjs', '$OTHER/e.mjs', '~someone/f.mjs', 'src/g.mjs'])
})

// wrong implementation: the helpers' writes read with the home folder of this process, so beside another head a helper's write under the home folder
// is not told from one in the checkout
test("a helper's shell write to ~/ is read with the same home folder as its head's", () => {
  const [dir, logs] = [repo(), tempDir()]
  const home = join(dir, 'home') // inside the checkout, so the path a helper names by ~ is one the diff shows
  mkdirSync(home)
  bound(dir, home, logs)
  put(dir, 'home/stray.mjs')
  transcript(logs, [], ['git status'], AGENT, { from: at(10), cwd: dir })
  transcript(logs, [], ['echo x > ~/stray.mjs'], HELPER, { type: CODER, parentAgentId: AGENT, from: at(11) })
  transcript(logs, [], ['git status'], SIBLING, { type: FRONTEND, from: at(11), cwd: dir })
  const { record } = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`])), home)
  assert.deepEqual([record.overlap, record.escapes.includes('home/stray.mjs')], [[SIBLING], true])
})

// wrong implementation: 0 for a transcript nobody could read, so "wrote nothing outside" and "not known" look the same
test('writes_outside_checkout is null when the transcript cannot be read, and 0 when it shows no such write', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  const unread = recordOf(e, home).record
  assert.deepEqual([unread.writes_outside_checkout, unread.gaps], [null, ['transcript-unreadable']])
  assert.ok(verifyRecord(unread))
  transcript(logs, [join(dir, 'src', 'api', 'a.mjs')])
  assert.equal(recordOf(e, home).record.writes_outside_checkout, 0)
})

// wrong implementation: an unexpected error passed on, so the hand-back leaves no record
test('an unexpected error while making the record still writes a record, with GAP error:<code>', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const env = { get SECTION_TEAM_PLAN_FILE() { throw Object.assign(new Error('settings could not be read'), { code: 'EIO' }) } }
  const { file, record } = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`])), home, { env })
  assert.deepEqual(readRecord(dir), record)
  assert.equal(file, join(dir, '.team', 'records', SESSION, `handback-${AGENT}.json`))
  assert.deepEqual(Object.keys(record).sort(), RECORD_KEYS)
  assert.deepEqual([record.gaps, record.agent_id, record.trigger, record.escapes], [['error:EIO'], AGENT, 'handback', []])
  assert.deepEqual([record.role, record.overlap, record.reviewer_writes, record.writes_outside_checkout], ['builder', [], [], null])
  assert.ok(verifyRecord(record))
})

// wrong implementation: escapes turned into a refusal anywhere, or the PostToolUse hook asking to block
test('report only', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const message = report([`Slice: ${SLICE}`, 'R4: server/shop/orders.py:1'])
  const pre = { ...handback(dir, logs, message), hook_event_name: 'PreToolUse' }
  const before = check(pre, {}, home)
  put(dir, 'outside/escape.mjs')
  assert.deepEqual(recordOf(handback(dir, logs, message), home).record.escapes, ['outside/escape.mjs'])
  assert.deepEqual(check(pre, {}, home), before)
  assert.equal(decisionOf(before), 'allow')
  const out = run('post-tool-use', handback(dir, logs, message), home)
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual(Object.keys(JSON.parse(out.stdout)), ['systemMessage'])
})

// wrong implementation: a line on every hand-back, or none when there are escapes
test('one systemMessage line only when there are escapes', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, 'server/shop/orders.py', 'changed\n')
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  const quiet = run('post-tool-use', e, home)
  assert.deepEqual([quiet.status, quiet.stdout, quiet.stderr], [0, '', ''])
  for (const n of [1, 2, 3, 4, 5, 6, 7]) put(dir, `outside/e${n}.mjs`)
  const loud = run('post-tool-use', e, home)
  assert.equal(loud.status, 0, loud.stderr)
  const { systemMessage } = JSON.parse(loud.stdout)
  assert.equal(systemMessage, `section-team: ${BACKEND} ${AGENT} changed 7 paths outside every slice of the plan: outside/e1.mjs, outside/e2.mjs, outside/e3.mjs, outside/e4.mjs, outside/e5.mjs and 2 more (report only; .team/records/${SESSION}/handback-${AGENT}-2.json)`)
})

// wrong implementation: REPORT text copied into the record
test('the record holds paths and IDs only, no REPORT text', () => {
  const MARKER = 'MARKER-5c1e-report-text'
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const { file } = recordOf(handback(dir, logs, `${MARKER} above\n${report([`Slice: ${SLICE}`, `Next: ${MARKER}`, `Problems: ${MARKER}`])}`), home)
  assert.equal(readFileSync(file, 'utf8').includes(MARKER), false)
})

// wrong implementation: PostToolUse as the only trigger, so a head that stops without handing back drops out of the count
test('stop without a hand-back', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, 'outside/escape.mjs')
  const stop = { ...where(logs), cwd: dir, agent_type: BACKEND, hook_event_name: 'SubagentStop', stop_hook_active: false, last_assistant_message: report([`Slice: ${SLICE}`]) }
  const first = run('subagent-stop', stop, home)
  assert.equal(first.status, 0, first.stderr)
  assert.match(JSON.parse(first.stdout).systemMessage, /changed 1 path outside every slice of the plan: outside\/escape\.mjs/)
  assert.deepEqual([recordsIn(dir), readRecord(dir).trigger, readRecord(dir).escapes], [[`handback-${AGENT}.json`], 'stop', ['outside/escape.mjs']])
  assert.equal(run('subagent-stop', stop, home).status, 0)
  assert.deepEqual(recordsIn(dir), [`handback-${AGENT}.json`], 'a second stop adds nothing')
  // A head that handed back has its record already: its stop adds none.
  const other = 'a0d1ff00000000b7'
  assert.equal(run('post-tool-use', handback(dir, logs, report(), { agent_id: other }), home).status, 0)
  assert.equal(run('subagent-stop', { ...stop, agent_id: other }, home).status, 0)
  assert.deepEqual(recordsIn(dir), [`handback-${AGENT}.json`, `handback-${other}.json`])
  assert.equal(readRecord(dir, `handback-${other}.json`).trigger, 'handback')
})

// wrong implementation: a stop record written under the next free name when a hand-back record lands between the check and the write
test('a stop record never adds a second record for an agent that has a hand-back record, even one made while it was working', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const first = join(dir, '.team', 'records', SESSION, `handback-${AGENT}.json`)
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  const racing = { get SECTION_TEAM_PLAN_FILE() { mkdirSync(dirname(first), { recursive: true }); writeFileSync(first, 'handed back first\n'); return undefined } }
  assert.equal(recordHandback(e, { trigger: 'stop', report: e.tool_input.message, env: racing, home }), null)
  assert.deepEqual(recordsIn(dir), [`handback-${AGENT}.json`])
  assert.equal(readFileSync(first, 'utf8'), 'handed back first\n', 'the earlier record is not replaced')
  assert.equal(recordHandback({ ...e, agent_id: undefined }, { trigger: 'stop', report: '', env: {}, home }), null, 'a stop with no usable agent id adds none')
})

// wrong implementation: a card-less hand-back diffed from HEAD, or its start tree taken from somewhere else
test('with no card there is no start tree: trees say none and nothing is diffed', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  put(dir, 'src/api/a.mjs', 'changed\n')
  put(dir, 'src/api/new.mjs')
  const { record } = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`], 'src/api/a.mjs')), home)
  assert.deepEqual(record.trees, { start: null, start_source: 'none', end: null })
  assert.deepEqual([record.changed, record.escapes, record.claimed_unchanged, record.unclaimed], [[], [], [], []])
  assert.equal(record.card, null)
  assert.deepEqual(record.gaps, ['no-card', 'no-start-tree', 'transcript-unreadable'])
})

// wrong implementation: the git calls given their own 10 s each (or none), so a slow repository outlives the hook and leaves no record
test('git work past its budget ends as a tree-failed GAP record, not as no record', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, 'src/api/a.mjs', 'changed\n')
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  const slow = recordOf(e, home, { gitBudgetMs: 1 }).record
  assert.ok(slow.gaps.includes('tree-failed'), String(slow.gaps))
  assert.deepEqual([slow.trees.end, slow.changed], [null, []])
  assert.ok(verifyRecord(slow))
  assert.ok(!recordOf(e, home, { gitBudgetMs: GIT_BUDGET_MS }).record.gaps.includes('tree-failed'), 'the default budget is enough for a small repository')
})

// wrong implementation: a stop of a head that has a record already still runs the tree and diff work before the wx flag finds the name taken
test('a stop of an agent with a record does none of the record work', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  assert.ok(recordOf(e, home))
  let reads = 0
  const counting = { get SECTION_TEAM_PLAN_FILE() { reads++; return undefined } }
  assert.equal(recordHandback(e, { trigger: 'stop', report: e.tool_input.message, env: counting, home }), null)
  assert.equal(reads, 0, 'the plan is not even read')
  assert.deepEqual(recordsIn(dir), [`handback-${AGENT}.json`])
  recordHandback({ ...e, agent_id: 'a0d1ff00000000c3' }, { trigger: 'stop', report: e.tool_input.message, env: counting, home })
  assert.ok(reads > 0, 'a head with no record yet still gets one')
})

// wrong implementation: GIT_BUDGET_MS = 10_000, the hook's own timeout, so a slow git run is killed with no record instead of ending as a GAP
test('the git budget plus a margin stays under every hook timeout that runs the record', () => {
  const hooks = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8')).hooks
  const timeouts = { PostToolUse: hooks.PostToolUse.find(h => h.matcher === 'SubagentHandback').hooks[0].timeout, SubagentStop: hooks.SubagentStop[0].hooks[0].timeout }
  const MARGIN_MS = 2_000 // the writes and the output after the last git call
  for (const [name, seconds] of Object.entries(timeouts)) assert.ok(GIT_BUDGET_MS + MARGIN_MS <= seconds * 1000, `${name}: ${GIT_BUDGET_MS} ms + ${MARGIN_MS} ms is not under ${seconds} s`)
})

// wrong implementation: the clock restarted at recordHandback, so git work the hook did before it (the REPORT's root, the mode file) is not counted
test('a budget already spent when the record starts ends as a GAP record', () => {
  const [dir, home, logs] = [repo(), tempDir(), tempDir()]
  bound(dir, home, logs)
  put(dir, 'src/api/a.mjs', 'changed\n')
  const late = recordOf(handback(dir, logs, report([`Slice: ${SLICE}`])), home, { gitBudgetMs: GIT_BUDGET_MS, startedAt: performance.now() - GIT_BUDGET_MS }).record
  assert.ok(late.gaps.includes('tree-failed'), String(late.gaps))
  assert.ok(verifyRecord(late))
})

// wrong implementation: 0 for a spent budget (spawn takes 0 as no limit), or a call given more than its own cap
test('timeLeft is whole ms and never 0; a git call gets its cap, or less when a clock runs', () => {
  assert.deepEqual([timeLeft(100, 50), timeLeft(100.5, 50), timeLeft(100, 99.5), timeLeft(100, 100), timeLeft(100, 4000)], [50, 51, 1, 1, 1])
  assert.equal(GIT_CALL_CAP_MS, 5000)
  assert.deepEqual([gitTimeout(), gitTimeout(250)], [GIT_CALL_CAP_MS, 250], 'no clock runs in this process')
})

// wrong implementation: the root option ignored, so the REPORT and the record of one event can go under two folders
test('a record root the caller has worked out is the one the record goes under; none means no record', () => {
  const [dir, home, logs, elsewhere] = [repo(), tempDir(), tempDir(), tempDir()]
  bound(dir, home, logs)
  const e = handback(dir, logs, report([`Slice: ${SLICE}`]))
  const { file } = recordOf(e, home, { root: elsewhere })
  assert.equal(dirname(file), join(elsewhere, '.team', 'records', SESSION))
  assert.deepEqual(recordsIn(dir), [])
  assert.equal(recordOf(e, home, { root: null }), null)
})

// wrong implementation: a hook entry that does not start the clock (PostToolUse or SubagentStop), so the git calls before the record (the project
// root, the mode file) each run to their own 5 s cap and together outlast the budget; or a subagent-stop that does not pass its start to the
// record, so the record's git work gets a fresh budget on top of that. The hook's wall time is not asserted (a busy machine would fail it); the
// time the hung git calls ran is: it cannot pass the budget, since each call is killed at the time that is left.
test('with a git that never answers, post-tool-use and subagent-stop exit 0, leave a tree-failed GAP record, and let git run no longer than the budget in all', () => {
  const hooks = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8')).hooks
  const seconds = { 'post-tool-use': hooks.PostToolUse.find(h => h.matcher === 'SubagentHandback').hooks[0].timeout, 'subagent-stop': hooks.SubagentStop[0].hooks[0].timeout }
  const home = tempDir()
  const hung = hangingGit(tempDir(), HOOK_ENV)
  hung.warm()
  for (const name of ['post-tool-use', 'subagent-stop']) {
    const [dir, logs] = [repo(), tempDir()]
    put(dir, '.team/mode.json', '{"mode":"max"}\n') // a mode file the repo commits: before the record, git is asked for the project root and whether it is tracked
    git(dir, 'add', '-f', '.team/mode.json')
    bound(dir, home, logs)
    const e = name === 'post-tool-use'
      ? handback(dir, logs, report([`Slice: ${SLICE}`]))
      : { ...where(logs), cwd: dir, agent_type: BACKEND, hook_event_name: 'SubagentStop', stop_hook_active: false, last_assistant_message: report([`Slice: ${SLICE}`]) }
    // far above the hook's own timeout (seconds[name]), so the load of the machine cannot kill the hook; its wall time is not asserted
    hung.reset()
    const out = spawnSync(process.execPath, [hookFile(name)], { input: JSON.stringify(e), encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home, ...hung.env }, timeout: 10 * seconds[name] * 1000 })
    assert.equal(out.error, undefined, `${name}: ${out.error}`)
    assert.equal(out.status, 0, out.stderr)
    const record = readRecord(dir)
    assert.ok(record.gaps.includes('tree-failed'), `${name}: ${record.gaps}`)
    assert.ok(verifyRecord(record))
    const ran = hung.calls()
    // the tree-failed GAP above shows the hook reached the stub; the clock check is the sum below (how many calls a loaded machine lets start is not asserted)
    assert.ok(ran.length >= 1, `${name}: git was started ${ran.length} time(s)`)
    // a call is killed at the time that is left, at most its 5 s cap: the project root 5 s, the mode file the 2 s that remain; with no clock each runs the 5 s
    const total = ran.reduce((sum, ms) => sum + ms, 0)
    assert.ok(total <= GIT_BUDGET_MS, `${name}: hung git calls ran ${ran} ms, ${total} ms in all, over the ${GIT_BUDGET_MS} ms budget`)
  }
})

// wrong implementation: the project root and the mode file's git calls keep their own 5 s caps, outside the hook's budget
test('git calls of the hook before the record count against the same budget once the hook starts its clock', () => {
  const dir = repo()
  mkdirSync(join(dir, 'deep'), { recursive: true })
  put(dir, '.team/mode.json', '{"mode":"max"}\n') // a mode file the repo commits: git is asked whether it is tracked
  git(dir, 'add', '-f', '.team/mode.json')
  const script = `import { performance } from 'node:perf_hooks'
import { startHookClock } from '${new URL('../hooks/lib/deadline.mjs', import.meta.url).href}'
import { projectRoot } from '${new URL('../hooks/lib/paths.mjs', import.meta.url).href}'
import { readMode } from '${new URL('../hooks/lib/mode.mjs', import.meta.url).href}'
const before = projectRoot(process.argv[1])
const max = readMode(process.argv[2]).committedMax === true
startHookClock(performance.now() - 20000)
console.log(JSON.stringify({ before, after: projectRoot(process.argv[1]), max, maxAfter: readMode(process.argv[2]).committedMax === true }))`
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, join(dir, 'deep'), dir], { encoding: 'utf8', timeout: 60_000 }))
  assert.equal(realpathSync(out.before), realpathSync(dir), 'without a clock git answers')
  assert.notEqual(realpathSync(out.after), realpathSync(dir), 'with the budget spent git gets no time, and the folder itself stands in')
  assert.deepEqual([out.max, out.maxAfter], [true, false], 'the mode file check asks git without a clock, and finds no time once the budget is spent')
})

// wrong implementation: a second copy of errorCode in a hook module (it drifts), or a helper that lets a message or a path through
test('one shared errorCode names an error by its code or name, never by its message', () => {
  assert.deepEqual([errorCode({ code: 'EACCES' }), errorCode(new TypeError('boom')), errorCode({ code: 'C:/secret/path' }), errorCode({ message: 'x' }), errorCode(null)], ['EACCES', 'TypeError', 'unknown', 'unknown', 'unknown'])
  for (const file of ['../hooks/lib/handback-diff.mjs', '../hooks/lib/handback-gate.mjs']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.match(text, /import \{[^}]*\berrorCode\b[^}]*\} from '[^']*gaps\.mjs'/, file)
    assert.doesNotMatch(text, /(?:const|function) errorCode\b/, file)
  }
})

test('hooks.json runs the hand-back record on PostToolUse of SubagentHandback, like the other hooks', () => {
  const hooks = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8')).hooks
  assert.deepEqual(hooks.PostToolUse, [{ matcher: 'SubagentHandback', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/post-tool-use.mjs"', timeout: 10 }] }])
})
