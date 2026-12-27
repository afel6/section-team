import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bindCard, cardText, makeCard, madePath, shortId } from '../hooks/lib/card.mjs'
import { recordHandback } from '../hooks/lib/handback-diff.mjs'
import { planFile } from '../hooks/lib/plan-file.mjs'
import { check } from '../hooks/pre-tool-use.mjs'
import { decisionOf } from './decision.mjs'
import { writeSession } from './session-layout.mjs'

// The slice a hand-back is about, as both of its readers see it: the schema check (its GAP names the slice it checked) and the hand-back
// record (slice.id and slice.source). The job card bound to the head comes first, then the REPORT's Slice line, then the prompt that started
// the head's current job, then its first prompt, unless a later job's prompt names a slice.

delete process.env.CLAUDE_PROJECT_DIR
delete process.env.SECTION_TEAM_PLAN_FILE

const JOB = 'J-20261222T100000Z-c0ffee'
const [S1, S2, S3] = ['S1', 'S2', 'S3'].map(id => `${JOB}/${id}`)
const SESSION = 'sid-slice'
const AGENT = 'a51ce00000000001'
const BACKEND = 'section-team:backend'
// Every slice asks for its own requirement, so an unanswered hand-back always leaves a GAP that names the slice it was checked against.
const PLAN = `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S1 UI | frontend | \`src/ui/**\` | R1 |
| S2 API | backend | \`src/api/**\` | R2 |
| S3 Data | database | \`db/**\` | R3 |
`
const TWO_SLICES = PLAN.replace(/^\| S3.*\n/m, '')

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-slice-')))
  made.push(dir)
  return dir
}
function project(plan = PLAN) {
  const dir = tempDir()
  mkdirSync(dirname(planFile(dir, JOB, {})), { recursive: true })
  writeFileSync(planFile(dir, JOB, {}), plan)
  return dir
}
const cardOf = slice => makeCard(PLAN, slice).card
const where = logs => ({ session_id: SESSION, transcript_path: join(logs, `${SESSION}.jsonl`), agent_id: AGENT, agent_type: BACKEND })

// Rows of a head's transcript: a job's first prompt, a later job sent by SendMessage, what the harness puts in mid-job, and the head's own turn.
const prompt = content => ({ type: 'user', message: { role: 'user', content } })
const later = content => ({ type: 'user', isMeta: true, origin: { kind: 'coordinator' }, message: { role: 'user', content } })
const skillLoad = content => ({ type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: content }] } })
const summary = content => ({ type: 'user', isCompactSummary: true, message: { role: 'user', content } })
const turn = { type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } }

// What the two readers take as the slice of one hand-back: { gap, id, source, mismatch, gaps }, gap being the slice the schema check's GAP names.
function slicesOf({ dir = project(), home = tempDir(), logs = tempDir(), rows = [], lines = [], agent_type = BACKEND } = {}) {
  writeSession(logs, SESSION, { [AGENT]: { type: agent_type, rows } })
  const message = `## REPORT · backend · 2026-12-22 10:00\nStatus: partial\nJob: api\nChanged: src/api/a.mjs\n${lines.join('\n')}\n`
  const e = { ...where(logs), agent_type, cwd: dir, tool_name: 'SubagentHandback', tool_input: { message }, tool_use_id: 'toolu_slice' }
  assert.equal(decisionOf(check({ ...e, hook_event_name: 'PreToolUse' }, {}, home)), 'allow')
  const gapsDir = join(dir, '.team', 'gaps')
  const files = existsSync(gapsDir) ? readdirSync(gapsDir, { recursive: true }).filter(name => name.endsWith('.json')) : []
  assert.ok(files.length <= 1, String(files))
  const { record } = recordHandback(e, { trigger: 'handback', report: message, env: {}, home, gitBudgetMs: 60_000 })
  return { gap: files.length === 0 ? undefined : JSON.parse(readFileSync(join(gapsDir, files[0]), 'utf8')).slice, ...record.slice, gaps: record.gaps }
}
const both = seen => [seen.gap, seen.id, seen.source]

// wrong implementation: the schema check without the card (it takes the REPORT's line), or the mismatch lost
test("the bound card's slice wins over the REPORT's Slice line and the prompt, for the schema check and the record", () => {
  const [home, logs] = [tempDir(), tempDir()]
  bindCard(home, where(logs), cardOf(S2))
  const seen = slicesOf({ home, logs, rows: [prompt(`Slice: ${S3}`)], lines: [`Slice: ${S1}`] })
  assert.deepEqual([both(seen), seen.mismatch], [[S2, S2, 'card'], true])
  const [quietHome, quietLogs] = [tempDir(), tempDir()]
  bindCard(quietHome, where(quietLogs), cardOf(S2))
  const quiet = slicesOf({ home: quietHome, logs: quietLogs, rows: [prompt('Build it.')] })
  assert.deepEqual([both(quiet), quiet.mismatch], [[S2, S2, 'card'], false])
})

// wrong implementation: the text searched for the one slice ID it names, when a card lists every slice of the job
test('a head whose prompt is the real card text of a two-slice plan, with no card bound to it: the slice is the card\'s own', () => {
  const { card } = makeCard(TWO_SLICES, S2)
  const { text } = cardText(card, madePath(shortId(card)))
  for (const other of [S1, S2]) assert.ok(text.includes(other), `the card text lists ${other}`)
  const seen = slicesOf({ dir: project(TWO_SLICES), rows: [prompt(`Build the API.\n${text}\nEnd with your REPORT block.`), turn] })
  assert.deepEqual([both(seen), seen.mismatch], [[S2, S2, 'prompt'], false])
})

// wrong implementation: an unreadable card ending the search (no slice at all), or its GAP dropped once another source answers
test('a bound card that cannot be read falls through to the REPORT, then the prompt; the record keeps its GAP', () => {
  const broken = () => {
    const home = tempDir()
    mkdirSync(join(home, '.claude', 'section-team', 'cards'), { recursive: true })
    writeFileSync(join(home, '.claude', 'section-team', 'cards', `${AGENT}.json`), '{"v":1')
    return home
  }
  const fromReport = slicesOf({ home: broken(), rows: [prompt(`Slice: ${S3}`)], lines: [`Slice: ${S2}`] })
  assert.deepEqual([both(fromReport), fromReport.mismatch], [[S2, S2, 'report'], false])
  const fromPrompt = slicesOf({ home: broken(), rows: [prompt(`Slice: ${S3}`)] })
  assert.deepEqual(both(fromPrompt), [S3, S3, 'prompt'])
  for (const { gaps } of [fromReport, fromPrompt]) assert.deepEqual([gaps.includes('card-unreadable'), gaps.includes('no-slice')], [true, false], String(gaps))
})

// wrong implementation: the first prompt of the transcript for every job, or the last user row, which may be a skill load or a compaction summary
test('without a card or a Slice line the slice is the one the prompt of the current job names', () => {
  const rows = [prompt(`Slice: ${S1}`), turn, later(`A new job.\nSlice: ${S2}`), turn]
  assert.deepEqual(both(slicesOf({ rows })), [S2, S2, 'prompt'])
  const noise = [skillLoad(`An example: Slice: ${S3}`), summary(`Earlier the head built ${S3}.`)]
  assert.deepEqual(both(slicesOf({ rows: [...rows, ...noise] })), [S2, S2, 'prompt'], 'harness rows start no job')
  assert.deepEqual(both(slicesOf({ rows: [prompt([{ type: 'text', text: `Your slice is ${S2} (R2).` }])] })), [S2, S2, 'prompt'], 'text parts')
})

// wrong implementation: no fallback (a fix list loses the slice), or a fallback to the first job although a later one was for another slice
test('a later job that names no slice keeps the first prompt\'s, unless a job in between named one', () => {
  const fixes = later('Fix the two items below and hand back again.')
  assert.deepEqual(both(slicesOf({ rows: [prompt(`Slice: ${S2}`), turn, fixes, turn] })), [S2, S2, 'prompt'])
  for (const between of [later(`Slice: ${S3}`), later(`This touches ${S1} and ${S3}.`)]) {
    const seen = slicesOf({ rows: [prompt(`Slice: ${S2}`), turn, between, turn, fixes, turn] })
    assert.deepEqual([both(seen), seen.gaps.includes('no-slice')], [[null, null, 'none'], true])
  }
  const two = slicesOf({ rows: [prompt(`Slice: ${S2}`), turn, later(`This touches ${S1} and ${S3}.`)] })
  assert.deepEqual(both(two), [null, null, 'none'], 'a current prompt that names two slices picks none, and not the first job\'s')
})

// wrong implementation: a throw, or source prompt with no id, when nothing names a slice
test('nothing names a slice: source none in the record and a no-slice GAP in both', () => {
  for (const rows of [[], [prompt('Build the API.')], [turn]]) {
    const seen = slicesOf({ rows })
    assert.deepEqual([both(seen), seen.mismatch, seen.gaps.includes('no-slice')], [[null, null, 'none'], false, true])
  }
})

// wrong implementation: the prompt read for every agent, so a helper told about a slice is recorded as that slice's head
test("a helper's, a reviewer's and an advisor's record take no slice from their prompt", () => {
  for (const agent_type of ['section-team:coder', 'section-team:reviewer', 'section-team:plan-advisor']) {
    const seen = slicesOf({ rows: [prompt(`Slice: ${S2}`)], agent_type })
    assert.deepEqual([seen.gap, seen.id, seen.source], [undefined, null, 'none'], agent_type)
  }
})
