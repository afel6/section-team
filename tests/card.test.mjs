import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decisionOf } from './decision.mjs'
import { FINISHED, WORKING, writeSession } from './session-layout.mjs'
import { CARD_TEXT_MAX, CardError, cardDigest, cardFor, cardText, keepLine, makeCard, pruneCards, saveMade, shortId } from '../hooks/lib/card.mjs'
import { recordDigest, treeId, verifyRecord } from '../hooks/lib/digest.mjs'
import { PACKET_AREA_PATHSPEC } from '../hooks/lib/packet.mjs'
import { ADVISOR_IDS, BUILDER_IDS } from '../hooks/lib/report.mjs'
import { baseOf } from '../scripts/card.mjs'

// The job card store: made from a plan slice, named in the spawn prompt, bound to its head at SubagentStart through the head's
// reservation (lib/heads.mjs), sent again at SessionStart(compact) and named at PreCompact. The events carry the key sets Claude Code
// sends: SubagentStart has no prompt and no tool_use_id; PreCompact adds trigger and custom_instructions;
// SessionStart(compact) inside a subagent carries agent_id, agent_type and model; the main session's events carry no agent_id.

const { CLAUDE_PROJECT_DIR: _project, CLAUDE_CODE_EXECPATH: _cli, SECTION_TEAM_PLAN_FILE: _plan, ...HOOK_ENV } = process.env
const hookFile = name => fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url))
const CLI = fileURLToPath(new URL('../scripts/card.mjs', import.meta.url))
const MARKER = '[section-team supervisor]' // the first line of the supervisor's brief (brief/core.md)
const CONTEXT_CAP = 10000 // Claude Code's cut for hook context
const DAY_MS = 24 * 60 * 60 * 1000
const JOB = 'J-20261222T100000Z-c0ffee'
const SLICE = `${JOB}/S2`
const SESSION = 'sid-card'
const AGENT = 'a7be4f2200c78f5a1'
const BACKEND = 'section-team:backend'
const PLAN = `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S1 UI | frontend | \`src/ui/**\` | R1 |
| S2 API | backend | \`src/api/**\`, \`tests/api*.test.mjs\` | R4, R9 |
| S3 Review | plan-advisor | \`docs/**\` | R1 |

## Numbered requirements
| R | Requirement | Source | Tag | Risk |
|---|---|---|---|---|
| R1 | Survey of every module | U1 | local | low |
| R4 | One order write gate gives 413 | U3 | seam | high |
| R9 | Pool timeout gives 503 | U3 | seam | med |
`

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-card-')))
  made.push(dir)
  return dir
}

// Every file under dir, relative, with forward slashes, sorted.
const filesUnder = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => !entry.isDirectory())
  .map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/')).sort()
const cardsDir = home => join(home, '.claude', 'section-team', 'cards')
const boundFile = (home, agent = AGENT) => join(cardsDir(home), `${agent}.json`)
const heldFile = (home, type, session = SESSION) => join(home, '.claude', 'section-team', 'heads', `${session}.${type}.json`)
const gapsIn = dir => {
  const folder = join(dir, '.team', 'gaps', 'card')
  return existsSync(folder) ? readdirSync(folder).map(name => JSON.parse(readFileSync(join(folder, name), 'utf8'))) : []
}

const sessionDir = (heads = {}, session = SESSION, dir = tempDir()) => writeSession(dir, session, heads)

const where = (dir, session = SESSION) => ({ session_id: session, transcript_path: join(dir, `${session}.jsonl`), cwd: dir, scratchpad_dir: join(dir, 'scratchpad'), prompt_id: 'prompt-1' })
const agentCall = (dir, subagent_type, prompt, { id = 'toolu_card1', session } = {}) => ({
  ...where(dir, session), permission_mode: 'default', effort: 'high', hook_event_name: 'PreToolUse', tool_name: 'Agent',
  tool_input: { subagent_type, description: 'slice S2', prompt }, tool_use_id: id,
})
const startEvent = (dir, agent_type = BACKEND, { agent = AGENT, session } = {}) => ({ ...where(dir, session), agent_id: agent, agent_type, hook_event_name: 'SubagentStart' })
const preCompact = (dir, extra = {}) => ({ ...where(dir), agent_id: AGENT, agent_type: BACKEND, hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: '', ...extra })
const compactStart = (dir, extra = {}) => ({ ...where(dir), agent_id: AGENT, agent_type: BACKEND, model: 'claude-haiku-5-5', hook_event_name: 'SessionStart', source: 'compact', ...extra })

const run = (name, input, home, args = []) => spawnSync(process.execPath, [hookFile(name), ...args], {
  input: JSON.stringify(input), encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home }, timeout: 60_000,
})
const spawnAgent = (dir, home, card, options) => run('pre-tool-use', agentCall(dir, BACKEND, `Build slice S2.\n${cardText(card, 'spawn prompt').text}`, options), home, ['--fail-closed'])
const contextOf = result => JSON.parse(result.stdout).hookSpecificOutput.additionalContext
const hexOf = card => card.id.slice('jcs-sha256:'.length)

// A made card in home, claimed by a supervisor's Agent call and bound by its head's SubagentStart.
function boundCard(dir, home, options = {}) {
  const { card } = makeCard(PLAN, SLICE, options)
  saveMade(home, card)
  assert.equal(decisionOf(spawnAgent(dir, home, card)), 'allow')
  assert.equal(run('subagent-start', startEvent(dir), home).status, 0)
  return card
}

test('makeCard builds the allowlisted card of one slice: its own R text, every slice by ID only, and a digest id', () => {
  const { card, labels } = makeCard(PLAN, SLICE)
  const { id, ...body } = card
  assert.deepEqual(labels, [])
  assert.deepEqual(Object.keys(body).sort(), ['agent_type', 'base_tree', 'checks', 'job', 'kind', 'never_ship', 'plan', 'r', 'slice', 'slices', 'v'])
  assert.deepEqual({ ...body, plan: null }, {
    v: 1, kind: 'card', job: JOB, slice: SLICE, agent_type: BACKEND, base_tree: null, never_ship: [], checks: [], plan: null,
    r: [{ id: `${JOB}/R4`, text: 'One order write gate gives 413', tag: 'seam', risk: 'high' }, { id: `${JOB}/R9`, text: 'Pool timeout gives 503', tag: 'seam', risk: 'med' }],
    slices: [
      { id: `${JOB}/S1`, head: 'frontend', lease: ['src/ui/**'], r: [`${JOB}/R1`] },
      { id: SLICE, head: 'backend', lease: ['src/api/**', 'tests/api*.test.mjs'], r: [`${JOB}/R4`, `${JOB}/R9`] },
      { id: `${JOB}/S3`, head: 'plan-advisor', lease: ['docs/**'], r: [`${JOB}/R1`] },
    ],
  })
  assert.match(body.plan, /^jcs-sha256:[0-9a-f]{64}$/)
  assert.notEqual(makeCard(PLAN.replace('Survey of every module', 'Full survey'), SLICE).card.plan, body.plan, 'the plan digest covers the whole plan')
  assert.equal(id, recordDigest(body))
  assert.equal(shortId(card), `C-${hexOf(card).slice(0, 12)}`)
  const options = { baseTree: `git-tree:${'a'.repeat(40)}`, neverShip: ['a 500 on a full disk'], checks: ['npm test'] }
  assert.deepEqual(makeCard(PLAN, SLICE, options).card.never_ship, ['a 500 on a full disk'])
  assert.equal(makeCard(PLAN, SLICE, options).card.base_tree, options.baseTree)
  for (const bad of [`${JOB}/R4`, 'S2', `${JOB}/S9`]) assert.throws(() => makeCard(PLAN, bad), CardError, bad)
  assert.throws(() => makeCard(PLAN, SLICE, { baseTree: 'HEAD' }), CardError)
})

test('C8-1 a builder spawned with a JOB CARD gets it at SubagentStart and, after a compaction, in place of the brief; HOME holds no claim file but the heads reservation', () => {
  const home = tempDir()
  const dir = sessionDir()
  const { card } = makeCard(PLAN, SLICE)
  saveMade(home, card)
  // The claim inside the Agent entry gives no decision of its own (N14 R9): the call is allowed and the reservation names the card.
  assert.equal(decisionOf(spawnAgent(dir, home, card)), 'allow')
  assert.equal(JSON.parse(readFileSync(heldFile(home, 'backend'), 'utf8')).card, shortId(card))
  const started = run('subagent-start', startEvent(dir), home)
  assert.equal(started.status, 0, started.stderr)
  assert.deepEqual(JSON.parse(started.stdout), { hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: `JOB CARD ${shortId(card)} ${card.id}` } })
  const compacted = run('session-start', compactStart(dir), home)
  assert.equal(compacted.status, 0, compacted.stderr)
  const text = contextOf(compacted)
  assert.ok(text.startsWith(`JOB CARD ${shortId(card)} ${card.id}`), text)
  for (const part of [`${JOB}/R4`, 'One order write gate gives 413', `${JOB}/R9`, 'Pool timeout gives 503']) assert.ok(text.includes(part), part)
  assert.ok(!text.includes(MARKER), 'the brief came back')
  assert.ok(text.length <= CARD_TEXT_MAX)
  const kept = run('pre-compact', preCompact(dir), home)
  assert.equal(kept.stdout, `Keep verbatim in the summary: JOB CARD ${shortId(card)} jcs-sha256:${hexOf(card).slice(0, 12)}.\n`)
  // One live-head registry (heads.mjs): no pending or other claim file keyed by session and type.
  assert.deepEqual(filesUnder(home), [
    `.claude/section-team/cards/${AGENT}.json`, `.claude/section-team/cards/made/${shortId(card)}.json`, `.claude/section-team/heads/${SESSION}.backend.json`,
  ])
  assert.equal(cardDigest(home, compactStart(dir)), card.id)
})

test('C8-2 the main session\'s compaction still gets the brief, and no card', () => {
  const home = tempDir()
  const dir = sessionDir()
  const card = boundCard(dir, home)
  const main = run('session-start', { ...where(dir), hook_event_name: 'SessionStart', source: 'compact' }, home)
  assert.equal(main.status, 0, main.stderr)
  const text = contextOf(main)
  assert.ok(text.startsWith(MARKER), text.slice(0, 80))
  assert.ok(!text.includes(shortId(card)))
})

test('an Agent call whose prompt names no card, or a malformed one, is allowed and its head gets no card', () => {
  for (const prompt of ['Build slice S2.', 'JOB CARD C-12345', 'JOB CARD c-0123456789AB']) {
    const home = tempDir()
    const dir = sessionDir()
    assert.equal(decisionOf(run('pre-tool-use', agentCall(dir, BACKEND, prompt), home, ['--fail-closed'])), 'allow', prompt)
    assert.equal(JSON.parse(readFileSync(heldFile(home, 'backend'), 'utf8')).card, null, prompt)
    const started = run('subagent-start', startEvent(dir), home)
    assert.equal(started.status, 0)
    assert.equal(started.stdout, '', prompt)
    assert.equal(existsSync(boundFile(home)), false, prompt)
  }
})

test('C8-3 a card bound in one session is not sent to a compaction in another; that compaction writes a GAP record', () => {
  const home = tempDir()
  const dir = sessionDir()
  boundCard(dir, home)
  const other = run('session-start', compactStart(dir, { session_id: 'sid-other' }), home)
  assert.equal(other.status, 0, other.stderr)
  assert.equal(other.stdout, '')
  const gaps = gapsIn(dir)
  assert.equal(gaps.length, 1)
  assert.equal(gaps[0].code, 'no_card')
  assert.equal(gaps[0].agent_id, AGENT)
  assert.ok(verifyRecord(gaps[0]))
  assert.equal(cardFor(home, compactStart(dir, { session_id: 'sid-other' })), null)
  assert.equal(run('pre-compact', preCompact(dir, { session_id: 'sid-other' }), home).stdout, '')
})

test('C8-4 internal compaction noise touches no card: a main-session start and PreCompact, a SubagentStart and a SubagentStop with agent_type ""', () => {
  const home = tempDir()
  const dir = sessionDir()
  const card = boundCard(dir, home)
  // The card store and the reservations; a main-session start writes its own mode records beside them.
  const stores = [cardsDir(home), join(home, '.claude', 'section-team', 'heads')]
  const snapshot = () => stores.flatMap(root => filesUnder(root).map(file => [file, readFileSync(join(root, file), 'utf8')]))
  const before = snapshot()
  const internal = { ...where(dir, 'sid-internal') }
  const start = run('session-start', { ...internal, hook_event_name: 'SessionStart', source: 'startup' }, home)
  assert.equal(start.status, 0)
  assert.ok(!start.stdout.includes('JOB CARD'))
  const subStart = run('subagent-start', { ...where(dir), agent_id: 'ainternal1', agent_type: '', hook_event_name: 'SubagentStart' }, home)
  assert.equal(subStart.stdout, '')
  const subStop = run('subagent-stop', { ...where(dir), agent_id: 'ainternal1', agent_type: '', hook_event_name: 'SubagentStop', stop_hook_active: false }, home)
  assert.equal(subStop.status, 0)
  assert.equal(run('pre-compact', { ...where(dir), hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: '' }, home).stdout, '')
  assert.deepEqual(snapshot(), before)
  assert.deepEqual(gapsIn(dir), [])
  assert.equal(cardDigest(home, compactStart(dir)), card.id)
})

test('C8-5 SubagentStart binds the card claimed for its own session and type, not the newest claim of another', () => {
  const home = tempDir()
  const dir = sessionDir({}, SESSION, sessionDir({}, 'sid-two'))
  const cards = ['mine', 'frontend', 'other session'].map(note => makeCard(PLAN, note === 'frontend' ? `${JOB}/S1` : SLICE, { neverShip: [note] }).card)
  for (const card of cards) saveMade(home, card)
  const [mine, frontend, otherSession] = cards
  assert.equal(decisionOf(spawnAgent(dir, home, mine, { id: 'toolu_a' })), 'allow')
  const frontendCall = agentCall(dir, 'section-team:frontend', cardText(frontend, 'prompt').text, { id: 'toolu_b' })
  assert.equal(decisionOf(run('pre-tool-use', frontendCall, home, ['--fail-closed'])), 'allow')
  assert.equal(decisionOf(spawnAgent(dir, home, otherSession, { id: 'toolu_c', session: 'sid-two' })), 'allow')
  assert.equal(contextOf(run('subagent-start', startEvent(dir), home)), `JOB CARD ${shortId(mine)} ${mine.id}`)
  assert.equal(cardDigest(home, startEvent(dir)), mine.id)
  assert.equal(contextOf(run('subagent-start', startEvent(dir, 'section-team:frontend', { agent: 'afront1' }), home)), `JOB CARD ${shortId(frontend)} ${frontend.id}`)
})

test('a head whose meta file names another Agent call than the reservation gets no card from it', () => {
  // A finished backend head resumed while a new backend call holds the reservation: the card is the new call's, not the resumed head's.
  const home = tempDir()
  const dir = sessionDir({ [AGENT]: { type: BACKEND, toolUseId: 'toolu_old', rows: FINISHED } })
  const { card } = makeCard(PLAN, SLICE)
  saveMade(home, card)
  assert.equal(decisionOf(spawnAgent(dir, home, card, { id: 'toolu_new' })), 'allow')
  const resumed = run('subagent-start', startEvent(dir), home)
  assert.equal(resumed.status, 0)
  assert.equal(resumed.stdout, '')
  assert.equal(existsSync(boundFile(home)), false)
  // The head the call started, whose meta file names that call, gets it.
  writeFileSync(join(dir, SESSION, 'subagents', 'agent-anew1.meta.json'), JSON.stringify({ agentType: BACKEND, toolUseId: 'toolu_new' }))
  assert.equal(contextOf(run('subagent-start', startEvent(dir, BACKEND, { agent: 'anew1' }), home)), `JOB CARD ${shortId(card)} ${card.id}`)
})

test('C8-6 a second Agent call for the same session and type while the first holds is refused, and the first card stays the one bound', () => {
  const home = tempDir()
  const dir = sessionDir()
  const [first, second] = ['first', 'second'].map(note => makeCard(PLAN, SLICE, { neverShip: [note] }).card)
  for (const card of [first, second]) saveMade(home, card)
  assert.equal(decisionOf(spawnAgent(dir, home, first, { id: 'toolu_1' })), 'allow')
  assert.equal(decisionOf(spawnAgent(dir, home, second, { id: 'toolu_2' })), 'deny')
  assert.equal(JSON.parse(readFileSync(heldFile(home, 'backend'), 'utf8')).card, shortId(first))
  assert.equal(contextOf(run('subagent-start', startEvent(dir), home)), `JOB CARD ${shortId(first)} ${first.id}`)
})

test('C8-7 secrets in the plan text never reach a card file or a hook\'s output, at any depth; the card is labelled card_redacted', () => {
  const SECRETS = ['sk-ant-api03-abcdefghijklmnop1234', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'abc123xyz789'] // made up for the test
  const plan = PLAN
    .replace('One order write gate gives 413', `One order write gate gives 413 with ${SECRETS[0]}`)
    .replace('`tests/api*.test.mjs`', `\`tests/${SECRETS[1]}.mjs\``)
  const options = { neverShip: [`API_KEY=${SECRETS[2]} in a log`], checks: [`curl -H "x: ${SECRETS[0]}"`] }
  const { card, labels } = makeCard(plan, SLICE, options)
  assert.deepEqual(labels, ['card_redacted'])
  assert.deepEqual(makeCard(PLAN, SLICE).labels, [])
  const home = tempDir()
  const dir = sessionDir()
  saveMade(home, card)
  assert.equal(decisionOf(spawnAgent(dir, home, card)), 'allow')
  const outputs = [run('subagent-start', startEvent(dir), home), run('session-start', compactStart(dir), home), run('pre-compact', preCompact(dir), home)]
  const project = tempDir()
  mkdirSync(join(project, '.team', 'plans'), { recursive: true })
  writeFileSync(join(project, '.team', 'plans', `${JOB}.md`), plan)
  const cliHome = tempDir()
  const cli = spawnSync(process.execPath, [CLI, 'make', SLICE, project, '--never-ship', options.neverShip[0], '--check', options.checks[0]], { encoding: 'utf8', env: { ...HOOK_ENV, HOME: cliHome, USERPROFILE: cliHome }, timeout: 60_000 })
  assert.equal(cli.status, 0, cli.stderr)
  assert.deepEqual(JSON.parse(cli.stdout).labels.includes('card_redacted'), true)
  const texts = [...[home, cliHome].flatMap(root => filesUnder(root).map(file => readFileSync(join(root, file), 'utf8'))), ...[...outputs, cli].flatMap(r => [r.stdout, r.stderr])]
  for (const secret of SECRETS) for (const text of texts) assert.ok(!text.includes(secret), `${secret} leaked`)
  assert.ok(contextOf(outputs[1]).includes('One order write gate gives 413 with'))
})

test('C8-8 a plan whose slices or requirements table has a column a card does not know is refused, by makeCard and by the CLI', () => {
  const sliceColumn = PLAN.replace('| Slice | Head | Lease | R |\n|---|---|---|---|', '| Slice | Head | Lease | R | Expected answer |\n|---|---|---|---|---|')
    .replace('| R4, R9 |', '| R4, R9 | 413 with body {"error":"full"} |')
  const requirementColumn = PLAN.replace('| R | Requirement | Source | Tag | Risk |\n|---|---|---|---|---|', '| R | Requirement | Source | Tag | Risk | Notes |\n|---|---|---|---|---|---|')
  for (const plan of [sliceColumn, requirementColumn]) {
    assert.throws(() => makeCard(plan, SLICE), err => err instanceof CardError && err.code === 'card_refused')
    const project = tempDir()
    mkdirSync(join(project, '.team', 'plans'), { recursive: true })
    writeFileSync(join(project, '.team', 'plans', `${JOB}.md`), plan)
    const home = tempDir()
    const cli = spawnSync(process.execPath, [CLI, 'make', SLICE, project], { encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home }, timeout: 60_000 })
    assert.equal(cli.status, 1)
    assert.equal(cli.stdout, '')
    assert.equal(cli.stderr.trim().split('\n').length, 1, cli.stderr)
    assert.deepEqual(filesUnder(home), [])
  }
})

test('C8-9 PreCompact prints one plain line (no JSON, no decision) and exits 0 with a card; with none it prints nothing and exits 0', () => {
  const home = tempDir()
  const dir = sessionDir()
  const card = boundCard(dir, home)
  const kept = run('pre-compact', preCompact(dir), home)
  assert.equal(kept.status, 0)
  assert.equal(kept.stdout, `${keepLine(card)}\n`)
  assert.equal(keepLine(card), `Keep verbatim in the summary: JOB CARD ${shortId(card)} jcs-sha256:${hexOf(card).slice(0, 12)}.`)
  assert.ok(kept.stdout.length < CONTEXT_CAP)
  assert.ok(!kept.stdout.includes('"decision"'))
  assert.throws(() => JSON.parse(kept.stdout))
  for (const e of [preCompact(dir, { agent_id: 'aother1' }), preCompact(dir, { agent_id: undefined, agent_type: undefined })]) {
    const none = run('pre-compact', e, home)
    assert.equal(none.status, 0)
    assert.equal(none.stdout, '')
  }
  const notJson = spawnSync(process.execPath, [hookFile('pre-compact')], { input: 'not json', encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home } })
  assert.equal(notJson.status, 0)
  assert.equal(notJson.stdout, '')
})

test('C8-10 a card over 9,000 characters is sent as its ID, its R-IDs and its file, labelled card_truncated, never cut mid-ID', () => {
  const rids = Array.from({ length: 40 }, (_, i) => `R${i + 10}`)
  const long = PLAN.replace('| R4, R9 |', '| R10-R49 |') + rids.map(rid => `| ${rid} | ${'long requirement text '.repeat(15)} | U1 | local | low |`).join('\n') + '\n'
  const { card } = makeCard(long, SLICE)
  const { text, labels } = cardText(card, '~/.claude/section-team/cards/x.json')
  assert.deepEqual(labels, ['card_truncated'])
  assert.ok(text.length <= CARD_TEXT_MAX, String(text.length))
  assert.ok(text.startsWith(`JOB CARD ${shortId(card)} ${card.id}`))
  for (const rid of rids) assert.ok(text.includes(`${JOB}/${rid}`), rid)
  assert.ok(text.includes('~/.claude/section-team/cards/x.json'))
  assert.ok(!text.includes('long requirement text'))
  assert.deepEqual(cardText(makeCard(PLAN, SLICE).card, 'x').labels, [])
  // R-IDs that do not fit are left out whole and counted.
  const huge = makeCard(PLAN.replace('| R4, R9 |', '| R1-R1000 |'), SLICE).card
  const cut = cardText(huge, 'x').text
  assert.ok(cut.length <= CARD_TEXT_MAX, String(cut.length))
  const listed = cut.match(/J-20261222T100000Z-c0ffee\/R\d+/g)
  assert.deepEqual(listed, Array.from({ length: listed.length }, (_, i) => `${JOB}/R${i + 1}`))
  assert.match(cut, new RegExp(`and ${1000 - listed.length} more`))
  // Through the hook, the head gets the same short form.
  const home = tempDir()
  const dir = sessionDir()
  saveMade(home, card)
  assert.equal(decisionOf(spawnAgent(dir, home, card)), 'allow')
  run('subagent-start', startEvent(dir), home)
  const sent = contextOf(run('session-start', compactStart(dir), home))
  assert.ok(sent.length <= CARD_TEXT_MAX)
  assert.ok(sent.includes(`~/.claude/section-team/cards/${AGENT}.json`))
})

// wrong implementation: < in place of <=, so a card exactly at the cut is shortened too (or the cut moved to another length)
test('C8-10b a card of exactly 9,000 characters is sent whole; one character more is cut to the short form', () => {
  const { card } = makeCard(PLAN, SLICE)
  const base = cardText(card, 'x').text.length
  const atCut = cardText(card, 'x'.repeat(1 + CARD_TEXT_MAX - base))
  assert.equal(atCut.text.length, CARD_TEXT_MAX)
  assert.deepEqual(atCut.labels, [])
  assert.ok(atCut.text.includes('JOB CARD'), 'the whole card, not its short form')
  const over = cardText(card, 'x'.repeat(2 + CARD_TEXT_MAX - base))
  assert.deepEqual(over.labels, ['card_truncated'])
  assert.ok(over.text.includes('R-IDs: '), 'the short form')
})

test('C8-11 the card id is a canonical digest: reordered plan columns give the same id, and a card file with its keys reordered still reads', () => {
  const reordered = PLAN
    .replace('| Slice | Head | Lease | R |', '| R | Lease | Slice | Head |')
    .replace('| S1 UI | frontend | `src/ui/**` | R1 |', '| R1 | `src/ui/**` | S1 UI | frontend |')
    .replace('| S2 API | backend | `src/api/**`, `tests/api*.test.mjs` | R4, R9 |', '| R4, R9 | `src/api/**`, `tests/api*.test.mjs` | S2 API | backend |')
    .replace('| S3 Review | plan-advisor | `docs/**` | R1 |', '| R1 | `docs/**` | S3 Review | plan-advisor |')
    .replace('| R | Requirement | Source | Tag | Risk |', '| Risk | Tag | R | Requirement | Source |')
    .replace('| R1 | Survey of every module | U1 | local | low |', '| low | local | R1 | Survey of every module | U1 |')
    .replace('| R4 | One order write gate gives 413 | U3 | seam | high |', '| high | seam | R4 | One order write gate gives 413 | U3 |')
    .replace('| R9 | Pool timeout gives 503 | U3 | seam | med |', '| med | seam | R9 | Pool timeout gives 503 | U3 |')
  assert.notEqual(reordered, PLAN)
  assert.equal(makeCard(reordered, SLICE).card.id, makeCard(PLAN, SLICE).card.id)
  const home = tempDir()
  const dir = sessionDir()
  const card = boundCard(dir, home)
  const stored = JSON.parse(readFileSync(boundFile(home), 'utf8'))
  const backwards = Object.fromEntries(Object.entries(stored).reverse())
  writeFileSync(boundFile(home), JSON.stringify(backwards, null, 2))
  assert.equal(cardFor(home, compactStart(dir))?.id, card.id)
})

test('C8-12 an agent_id that could leave the cards folder (../x, a:b) binds nothing and reads nothing', () => {
  for (const bad of ['../x', 'a:b', '..\\x', '']) {
    const home = tempDir()
    const dir = sessionDir()
    const { card } = makeCard(PLAN, SLICE)
    saveMade(home, card)
    assert.equal(decisionOf(spawnAgent(dir, home, card)), 'allow')
    const started = run('subagent-start', startEvent(dir, BACKEND, { agent: bad }), home)
    assert.equal(started.status, 0)
    assert.equal(started.stdout, '', bad)
    assert.deepEqual(filesUnder(home), [`.claude/section-team/cards/made/${shortId(card)}.json`, `.claude/section-team/heads/${SESSION}.backend.json`], bad)
    // A card where ../x would lead from the cards folder is never read.
    writeFileSync(join(cardsDir(home), '..', 'x.json'), JSON.stringify({ ...card, agent_id: bad, session_id: SESSION, transcript_path: where(dir).transcript_path }))
    assert.equal(cardFor(home, compactStart(dir, { agent_id: bad })), null, bad)
    assert.equal(run('pre-compact', preCompact(dir, { agent_id: bad }), home).stdout, '', bad)
    // An empty agent_id is the main session's start, which gets the brief.
    if (bad !== '') assert.equal(run('session-start', compactStart(dir, { agent_id: bad }), home).stdout, '', bad)
  }
})

test('C8-13 a card file that is not JSON or does not match its id fails open: exit 0, one line, a GAP record, and nothing sent', () => {
  const home = tempDir()
  const dir = sessionDir()
  const card = boundCard(dir, home)
  const tampered = { ...JSON.parse(readFileSync(boundFile(home), 'utf8')), never_ship: ['changed after making'] }
  for (const text of ['{"v":1,"kind":"ca', JSON.stringify(tampered)]) {
    writeFileSync(boundFile(home), text)
    const compacted = run('session-start', compactStart(dir), home)
    assert.equal(compacted.status, 0)
    const out = JSON.parse(compacted.stdout)
    assert.equal(out.hookSpecificOutput, undefined)
    assert.match(out.systemMessage, /^section-team session-start: [^\n]*card_unreadable/)
    const pre = run('pre-compact', preCompact(dir), home)
    assert.equal(pre.status, 0)
    assert.equal(pre.stdout, '')
  }
  assert.deepEqual(gapsIn(dir).map(gap => gap.code), ['card_unreadable', 'card_unreadable'])
  // A made card that does not read is not bound; the start goes on with one line.
  writeFileSync(join(cardsDir(home), 'made', `${shortId(card)}.json`), 'not json')
  const started = run('subagent-start', startEvent(dir, BACKEND, { agent: 'asecond1' }), home)
  assert.equal(started.status, 0)
  const out = JSON.parse(started.stdout)
  assert.equal(out.hookSpecificOutput, undefined)
  assert.match(out.systemMessage, /^section-team subagent-start: [^\n]*card_unreadable/)
  assert.equal(existsSync(boundFile(home, 'asecond1')), false)
})

test('C8-14 cards older than 7 days are pruned, unless heads.mjs says their head still works; fresh ones are kept', () => {
  const home = tempDir()
  const dir = sessionDir({ alive1: { type: BACKEND, rows: WORKING }, done1: { type: BACKEND, rows: FINISHED } })
  const { card } = makeCard(PLAN, SLICE)
  const freshCard = makeCard(PLAN, SLICE, { neverShip: ['fresh'] }).card
  const madeOld = saveMade(home, card)
  const madeFresh = saveMade(home, freshCard)
  const bound = agent => {
    const file = boundFile(home, agent)
    writeFileSync(file, JSON.stringify({ ...card, agent_id: agent, session_id: SESSION, transcript_path: where(dir).transcript_path }))
    return file
  }
  const age = (file, days) => utimesSync(file, new Date(Date.now() - days * DAY_MS), new Date(Date.now() - days * DAY_MS))
  for (const [file, days] of [[bound('alive1'), 8], [bound('done1'), 8], [bound('gone1'), 8], [bound('fresh1'), 1], [madeOld, 8], [madeFresh, 1]]) age(file, days)
  // Every SubagentStart prunes, whatever its head.
  const started = run('subagent-start', startEvent(dir, 'Explore', { agent: 'aexplore1' }), home)
  assert.equal(started.status, 0)
  assert.equal(started.stdout, '')
  assert.deepEqual(filesUnder(cardsDir(home)), ['alive1.json', 'fresh1.json', `made/${shortId(freshCard)}.json`])
  pruneCards(home, Date.now() + 10 * DAY_MS)
  assert.deepEqual(filesUnder(cardsDir(home)), [], 'a head silent for ten days works no more')
})

// wrong implementation: the age cut at another length (a day, a fortnight), or a card at the cut dropped
test('C8-14b the 7-day cut: a bound or made card a second under it stays, one a second over it goes', () => {
  const home = tempDir()
  const dir = sessionDir()
  const now = Date.now()
  const { card } = makeCard(PLAN, SLICE)
  const freshCard = makeCard(PLAN, SLICE, { neverShip: ['fresh'] }).card
  const setAge = (file, ms) => utimesSync(file, new Date(now - ms), new Date(now - ms))
  const bound = (agent, ms) => {
    mkdirSync(cardsDir(home), { recursive: true })
    writeFileSync(boundFile(home, agent), JSON.stringify({ ...card, agent_id: agent, session_id: SESSION, transcript_path: where(dir).transcript_path }))
    setAge(boundFile(home, agent), ms)
  }
  bound('under1', 7 * DAY_MS - 1000)
  bound('over1', 7 * DAY_MS + 1000)
  setAge(saveMade(home, freshCard), 7 * DAY_MS - 1000)
  setAge(saveMade(home, card), 7 * DAY_MS + 1000)
  pruneCards(home, now)
  assert.deepEqual(filesUnder(cardsDir(home)), [`made/${shortId(freshCard)}.json`, 'under1.json'])
})

test('C8-15 cards are for builder sections only: no card for Explore or an advisor, and no GAP for their compaction', () => {
  assert.throws(() => makeCard(PLAN, `${JOB}/S3`), err => err instanceof CardError && err.code === 'not_builder')
  const home = tempDir()
  const dir = sessionDir()
  const { card } = makeCard(PLAN, SLICE)
  saveMade(home, card)
  for (const type of ['Explore', 'section-team:plan-advisor']) {
    assert.equal(decisionOf(run('pre-tool-use', agentCall(dir, type, cardText(card, 'x').text), home, ['--fail-closed'])), 'allow', type)
  }
  assert.equal(existsSync(join(home, '.claude', 'section-team', 'heads')), false, 'a non-builder call took a reservation')
  // Even with a reservation of their type naming the card, they get none.
  for (const id of ['plan-advisor', 'Explore']) {
    mkdirSync(join(home, '.claude', 'section-team', 'heads'), { recursive: true })
    writeFileSync(heldFile(home, id), JSON.stringify({ tool_use_id: 'toolu_x', at: Date.now(), card: shortId(card) }))
  }
  for (const type of ['Explore', 'section-team:plan-advisor']) {
    const started = run('subagent-start', startEvent(dir, type, { agent: 'anonbuilder1' }), home)
    assert.equal(started.stdout, '', type)
    const compacted = run('session-start', compactStart(dir, { agent_id: 'anonbuilder1', agent_type: type }), home)
    assert.equal(compacted.stdout, '', type)
  }
  assert.equal(existsSync(boundFile(home, 'anonbuilder1')), false)
  assert.deepEqual(gapsIn(dir), [])
})

const gitIn = dir => (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=card', '-c', 'user.email=card@local', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
// A project with the plan at its default place, in a repository with one commit; ignore is what its .gitignore holds.
function project(ignore = '.team/\n') {
  const dir = tempDir()
  const git = gitIn(dir)
  git('init', '-q')
  writeFileSync(join(dir, '.gitignore'), ignore)
  mkdirSync(join(dir, '.team', 'plans'), { recursive: true })
  writeFileSync(join(dir, '.team', 'plans', `${JOB}.md`), PLAN)
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  return dir
}
const cli = (dir, home, env = {}) => spawnSync(process.execPath, [CLI, 'make', SLICE, dir], { encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home, ...env }, timeout: 60_000 })
function madeBy(result) {
  assert.equal(result.status, 0, result.stderr)
  const printed = JSON.parse(result.stdout)
  return { ...printed, saved: JSON.parse(readFileSync(printed.file, 'utf8')) }
}

// wrong implementation: base_tree taken from HEAD, so work left uncommitted by an earlier head counts as the next head's
test('scripts/card.mjs make saves the card and prints its JOB CARD text; base_tree is the checkout\'s own tree, and a dirty checkout is labelled base_dirty', () => {
  const dir = project()
  const home = tempDir()
  const head = `git-tree:${gitIn(dir)('rev-parse', 'HEAD^{tree}')}`
  const clean = madeBy(cli(dir, home))
  assert.equal(clean.saved.base_tree, head)
  assert.deepEqual(clean.labels, [])
  assert.equal(clean.card, shortId(clean.saved))
  assert.equal(clean.id, clean.saved.id)
  assert.equal(clean.text, cardText(clean.saved, `~/.claude/section-team/cards/made/${clean.card}.json`).text)
  assert.ok(clean.text.startsWith(`JOB CARD ${clean.card} ${clean.id}`))
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'new.txt'), 'not committed\n')
  const dirty = madeBy(cli(join(dir, 'src'), home, { CLAUDE_PROJECT_DIR: dir }))
  assert.equal(dirty.saved.base_tree, treeId(dir))
  assert.notEqual(dirty.saved.base_tree, head)
  assert.deepEqual(dirty.labels, ['base_dirty'])
  const usage = spawnSync(process.execPath, [CLI, 'make'], { encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home } })
  assert.equal(usage.status, 1)
  assert.match(usage.stderr, /^usage: /)
})

// wrong implementation: the error code alone, so nobody sees which file was looked for; the folder the command was given named as the project, not the main
// checkout that its plans lie in; or the default place told when the setting names another
test('a plan file that is not there is told by its path in the project and by the folder taken as the project', () => {
  const [dir, home] = [project(), tempDir()]
  const worktree = join(tempDir(), 'linked')
  gitIn(dir)('worktree', 'add', '-q', '--detach', worktree)
  rmSync(join(dir, '.team'), { recursive: true })
  const told = path => `card: plan_unreadable: the plan file of ${JOB} could not be read (ENOENT): looked for ${path} in the project folder ${dir}\n`
  for (const [what, from, env, path] of [
    ['a linked worktree', worktree, {}, `.team/plans/${JOB}.md`],
    ['a setting of its own', dir, { SECTION_TEAM_PLAN_FILE: 'docs/plan-{job}.md' }, `docs/plan-${JOB}.md`],
  ]) {
    const { status, stdout, stderr } = cli(from, home, env)
    assert.deepEqual([status, stdout, stderr], [1, '', told(path)], what)
  }
  const outside = cli(dir, home, { SECTION_TEAM_PLAN_FILE: '../plan.md' })
  assert.equal(outside.stderr, `card: plan_unreadable: the plan file of ${JOB} could not be read (plan-path-outside-project)\n`)
})

// wrong implementation: the whole checkout hashed, so in a project that does not ignore .team/ each packet built changes the base tree
test('the packets under .team/tmp/ are not in the base tree, and do not make the checkout dirty', () => {
  const dir = project('')
  const home = tempDir()
  mkdirSync(join(dir, '.team', 'tmp', 'x', 'packet'), { recursive: true })
  writeFileSync(join(dir, '.team', 'tmp', 'x', 'packet', 'a.mjs'), 'a copy\n')
  const { saved, labels } = madeBy(cli(dir, home))
  assert.equal(saved.base_tree, treeId(dir, { exclude: [PACKET_AREA_PATHSPEC] }))
  assert.notEqual(saved.base_tree, treeId(dir))
  assert.deepEqual(labels, [])
})

// wrong implementation: the checkout put in the digested body, so one plan, slice and tree give another id in another folder; or dropped when the card is bound
test('the checkout a card was made for is kept beside the card, outside its id, and goes with it to its head', () => {
  const [one, two, home] = [project(), project(), tempDir()]
  mkdirSync(join(two, 'src'))
  const [first, second] = [madeBy(cli(one, home)), madeBy(cli(join(two, 'src'), home, { CLAUDE_PROJECT_DIR: two }))]
  assert.equal(first.id, second.id)
  assert.deepEqual([first.saved.checkout, second.saved.checkout], [one, two], 'the top folder, not the one given')
  const { id, checkout, ...body } = second.saved
  assert.equal(recordDigest(body), id)
  assert.ok(!second.text.includes('checkout') && !second.text.includes(two), 'the head is not sent the folder')
  const dir = sessionDir()
  assert.equal(decisionOf(spawnAgent(dir, home, second.saved)), 'allow')
  assert.equal(run('subagent-start', startEvent(dir), home).status, 0)
  assert.equal(cardFor(home, startEvent(dir)).checkout, two)
})

// wrong implementation: a folder outside a repository, or a repository before its first commit, refused as a git failure
test('outside a repository, and before its first commit, a card is made with no base tree, labelled no_base_tree', () => {
  const home = tempDir()
  const fresh = tempDir()
  mkdirSync(join(fresh, '.team', 'plans'), { recursive: true })
  writeFileSync(join(fresh, '.team', 'plans', `${JOB}.md`), PLAN)
  const outside = madeBy(cli(fresh, home))
  assert.deepEqual([outside.saved.base_tree, outside.saved.checkout, outside.labels], [null, null, ['no_base_tree']])
  gitIn(fresh)('init', '-q')
  const unborn = madeBy(cli(fresh, home))
  assert.deepEqual([unborn.saved.base_tree, unborn.saved.checkout, unborn.labels], [null, fresh, ['no_base_tree']])
})

// wrong implementation: the home folder's own repository taken for the project's, so a card records the tree of the whole home folder, which this damaged index
// makes fail; or the home folder itself, a checkout like any other, left out too
test('a card for a folder whose only repository is the home folder has no checkout and no base tree', () => {
  const home = project()
  const inner = join(home, 'notes')
  mkdirSync(inner)
  assert.deepEqual([madeBy(cli(home, home)).saved.checkout], [home])
  writeFileSync(join(home, '.git', 'index'), 'not an index\n')
  const { saved, labels } = madeBy(cli(inner, home))
  assert.deepEqual([saved.base_tree, saved.checkout, labels], [null, null, ['no_base_tree']])
  assert.equal(cli(inner, tempDir()).status, 1, 'the same folder with another home is in a checkout')
})

// wrong implementation: every git failure read as "no commit yet", so a card with no base tree is made when git could not be asked; or a line that says
// that git could not read the repository, and neither why nor which one
test('a git that is missing, cannot read the repository or runs out of time is an error: exit 1, one line, no card saved', t => {
  const noGit = Object.fromEntries(Object.keys(HOOK_ENV).filter(key => key.toUpperCase() === 'PATH').map(key => [key, tempDir()]))
  const lost = project() // HEAD names a commit the repository no longer holds
  writeFileSync(join(lost, '.git', 'HEAD'), `${'1'.repeat(40)}\n`)
  const unreadable = project()
  writeFileSync(join(unreadable, '.git', 'config'), 'not a config file\n')
  const shared = project()
  // another owner, with no safe.directory of this machine's own
  const otherOwner = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(shared, 'no-config') }
  const escaped = dir => dir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  const refused = (dir, reason) => `git gave no checkout for this folder, though ${escaped(dir)} holds a \\.git: ${reason}`
  for (const [code, dir, env, line = '[^\\n]+'] of [
    ['git_missing', project(), noGit], ['git_failed', lost, {}],
    ['git_failed', unreadable, {}, refused(unreadable, 'fatal: bad config line 1 [^\\n]+')],
    ['git_failed', shared, otherOwner, refused(shared, 'fatal: detected dubious ownership [^\\n]+')],
  ]) {
    const empty = tempDir()
    const result = cli(dir, empty, env)
    assert.deepEqual([result.status, result.stdout], [1, ''], `${code}: ${result.stdout}`)
    assert.match(result.stderr, new RegExp(`^card: ${code}: ${line}\\n$`))
    assert.equal(result.stderr.includes(dir), [unreadable, shared].includes(dir), 'a folder is named only where it is the one to repair')
    assert.deepEqual(filesUnder(empty), [], 'a card was saved')
  }
  const slow = project()
  const failed = err => err instanceof CardError && err.code === 'git_failed'
  assert.throws(() => baseOf(slow, 1), failed)
  const original = childProcess.spawnSync // the named import follows the stub
  const answers = {
    'out of time': { status: null, stdout: '', error: Object.assign(new Error('late'), { code: 'ETIMEDOUT' }) },
    'exit 128': { status: 128, stdout: '' },
  }
  // Each of the three calls in turn: the top folder, whether there is a commit, and HEAD's tree.
  for (const [name, answer] of Object.entries(answers)) for (const bad of [1, 2, 3]) {
    let calls = 0
    t.mock.method(childProcess, 'spawnSync', (...args) => (++calls === bad ? answer : original(...args)))
    syncBuiltinESMExports()
    try {
      assert.throws(() => baseOf(slow), failed, `call ${bad}: ${name}`)
      assert.equal(calls, bad, 'the failed call is the last')
    } finally {
      t.mock.restoreAll()
      syncBuiltinESMExports()
    }
  }
})

// wrong implementation: HEAD's tree taken when the checkout's own cannot be made, so uncommitted work is charged to the head the card is for; or an
// error that does not say why git could not make it
test('a checkout git answers for but cannot take a tree of is an error too: git_failed, no card saved', () => {
  const damaged = project()
  writeFileSync(join(damaged, '.git', 'index'), 'not an index\n')
  const git = gitIn(damaged)
  for (const args of [['--show-toplevel'], ['--verify', '--quiet', 'HEAD'], ['HEAD^{tree}']]) assert.notEqual(git('rev-parse', ...args), '', 'the questions before the tree are answered')
  const empty = tempDir()
  const result = cli(damaged, empty)
  assert.deepEqual([result.status, result.stdout], [1, ''])
  assert.match(result.stderr, /^card: git_failed: git could not record the checkout as a tree: (?:error|fatal): [^\n]+\n$/)
  assert.deepEqual(filesUnder(empty), [], 'a card was saved')
})

// wrong implementation: the card bound because its reservation names it, so a head works on, and after a compaction is sent, another section's slice
test('a card made for another section is not bound: the head starts without it, with one line', () => {
  const home = tempDir()
  const dir = sessionDir()
  const { card } = makeCard(PLAN, SLICE) // a backend card
  saveMade(home, card)
  assert.equal(decisionOf(run('pre-tool-use', agentCall(dir, 'section-team:frontend', cardText(card, 'x').text), home, ['--fail-closed'])), 'allow')
  const started = run('subagent-start', startEvent(dir, 'section-team:frontend'), home)
  assert.equal(started.status, 0, started.stderr)
  assert.deepEqual(JSON.parse(started.stdout), { systemMessage: 'section-team subagent-start: the job card was not bound (card_wrong_type); the head starts without it' })
  assert.equal(existsSync(boundFile(home)), false)
})

test('each builder agent file names its job card\'s saved path, and no advisor or helper file does', () => {
  const agentFile = id => readFileSync(new URL(`../agents/${id}.md`, import.meta.url), 'utf8')
  for (const id of BUILDER_IDS) assert.ok(agentFile(id).includes('`~/.claude/section-team/cards/made/C-<12 hex>.json`'), id)
  for (const id of [...ADVISOR_IDS, 'coder', 'reviewer', 'scout']) assert.ok(!agentFile(id).includes('JOB CARD'), id)
})
