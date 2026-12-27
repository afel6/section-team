import { test, after } from 'node:test'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check } from '../hooks/pre-tool-use.mjs'
import { gateReasons } from '../hooks/lib/handback-gate.mjs'
import { verifyRecord } from '../hooks/lib/digest.mjs'
import { DEFAULT_MODE, GATES } from '../hooks/lib/mode.mjs'
import { MAX_RANGE_IDS, OUTSIDE_PROJECT, PLAN_FILE_ENV, answers, parsePlan, planFile, readPlan, sliceIdIn } from '../hooks/lib/plan-file.mjs'
import { decisionOf } from './decision.mjs'
import { LONG_RUNS, assertReadsFast } from './long-runs.mjs'

// The hand-back schema check: a builder's REPORT must answer every R-n of its slice with evidence; a miss writes one GAP record
// under .team/gaps/<job>/<agent_id>.<S n>.json and the hand-back is never denied for it.

// The tests pick the project through each event's cwd; this also keeps spawned hooks off the session's project.
delete process.env.CLAUDE_PROJECT_DIR
// Each test names its plan path itself; the user's own setting would move the plan file away from the one a test writes.
delete process.env.SECTION_TEAM_PLAN_FILE

const SCRIPT = fileURLToPath(new URL('../hooks/pre-tool-use.mjs', import.meta.url))
const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-schema-')))
  made.push(dir)
  return dir
}
const HOME = tempDir()
const hookEnv = home => ({ ...process.env, HOME: home, USERPROFILE: home })
const runHook = (input, imports = []) => spawnSync(process.execPath, [...imports.flatMap(m => ['--import', m]), SCRIPT], { input: JSON.stringify(input), encoding: 'utf8', env: hookEnv(tempDir()) })
// A getter planted on every object by --import: reading that key anywhere throws, as a broken rule would.
const plant = key => `data:text/javascript,Object.defineProperty(Object.prototype,'${key}',{get(){throw Object.assign(new Error('planted'),{code:'EPLANTED'})}})`

const JOB = 'J-20261221T100000Z-a1b2c3'
const SLICE = `${JOB}/S2`
const AGENT = 'a1b2c3d4e5f6'
const PLAN = `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S1 UI | frontend | \`src/ui/**\`, \`index.html\` | R1, R10 |
| S2 API | backend | \`src/api/**\`, \`tests/api*.test.mjs\` | R4 (refusal body), R9 |
| **S3** Ops | devops | \`deploy.yaml\` (only after a yes) | R16-R18 (env) |

## Numbered requirements
| R | Requirement | Source | Tag | Risk |
|---|---|---|---|---|
| R1 | Survey of every module | U1 | local | low |
| R4 | One order write gate gives 413 | U3 | seam | high |
| R9 | Pool timeout gives 503 | U3 | seam | med |
| R10 | Wrong refusals fixed | U3 | local | med |
`

const project = (plan = PLAN) => {
  const dir = tempDir()
  if (plan !== null) {
    mkdirSync(join(dir, '.team', 'plans'), { recursive: true })
    writeFileSync(planFile(dir, JOB), plan)
  }
  return dir
}
const report = (lines, status = 'partial') => `## REPORT · backend · 2026-12-21 10:00\nStatus: ${status}\nJob: api\nChanged: src/api/a.mjs\n${lines.join('\n')}\n`
const handback = (dir, body, extra = {}) => ({
  agent_type: 'section-team:backend', agent_id: AGENT, tool_use_id: 'toolu_1', tool_name: 'SubagentHandback',
  tool_input: { message: `short notes\n${body}` }, cwd: dir, ...extra,
})
const ANSWERS_R4 = 'R4: `node --test tests/api.test.mjs` exit 0'
const ANSWERS_R9 = 'R9: src/api/pool.mjs:42 releases the connection first'
const verdictOf = e => check(e, {}, HOME)

// The GAP file of the agent's hand-back about a slice of JOB, or about no slice (null).
const gapAt = (dir, slice = 'S2', agent = AGENT) => (slice === null ? join(dir, '.team', 'gaps', 'no-job', `${agent}.json`) : join(dir, '.team', 'gaps', JOB, `${agent}.${slice}.json`))
const gapFiles = dir => {
  const root = join(dir, '.team', 'gaps')
  return existsSync(root) ? readdirSync(root, { recursive: true }).filter(name => name.endsWith('.json')).map(name => join(root, name)) : []
}
const readGap = file => JSON.parse(readFileSync(file, 'utf8'))
const GAP_KEYS = ['agent_id', 'agent_type', 'at', 'check', 'id', 'job', 'kind', 'missing', 'reason', 'size_chars', 'slice', 'tool_use_id', 'warn_oversize']

// The spawn prompt is the first user row of the head's own transcript: <transcript dir>/<session>/subagents/agent-<agent_id>.jsonl.
const withPrompt = (dir, content) => {
  const subagents = join(dir, 'transcripts', 's1', 'subagents')
  mkdirSync(subagents, { recursive: true })
  const rows = [{ type: 'attachment' }, { type: 'user', message: { role: 'user', content } }, { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }]
  writeFileSync(join(subagents, `agent-${AGENT}.jsonl`), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  return { transcript_path: join(dir, 'transcripts', 's1.jsonl'), session_id: 's1' }
}

test('a hand-back missing an R-n writes a GAP and is not denied', () => {
  const dir = project()
  const e = handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4]))
  assert.equal(decisionOf(verdictOf(e)), 'allow')
  assert.equal(verdictOf(e).notice, null)
  assert.deepEqual(gapFiles(dir), [gapAt(dir)])
  const gap = readGap(gapAt(dir))
  assert.deepEqual(Object.keys(gap).sort(), GAP_KEYS)
  const { id, at, ...rest } = gap
  assert.deepEqual(rest, {
    kind: 'GAP', check: 'handback-schema', job: JOB, slice: SLICE, agent_id: AGENT, agent_type: 'section-team:backend', tool_use_id: 'toolu_1',
    missing: ['R9'], reason: 'no-evidence', warn_oversize: null, size_chars: e.tool_input.message.length,
  })
  assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.ok(verifyRecord(gap), 'the record carries its own digest as its id')
  // The spawned hook prints nothing: no deny, no notice.
  rmSync(join(dir, '.team', 'gaps'), { recursive: true })
  const run = runHook(e)
  assert.equal(decisionOf(run), 'allow')
  assert.equal(readGap(gapAt(dir)).reason, 'no-evidence')
})

test('a complete hand-back writes no GAP', () => {
  const dir = project()
  assert.equal(decisionOf(verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4, ANSWERS_R9])))), 'allow')
  // One line may answer several R-IDs.
  assert.equal(decisionOf(verdictOf(handback(dir, report([`Slice: ${SLICE}`, 'Tests: `node --test` exit 0 (R4, R9)'])))), 'allow')
  assert.deepEqual(gapFiles(dir), [])
})

test('an R-n named without evidence counts as missing', () => {
  for (const line of ['R9: done', 'R9: see src/api/pool.mjs', 'R9: `npm test` passed', 'R9: tested `pool release`', 'R9: test pool release', 'R9 done\nsrc/api/pool.mjs:42']) {
    const dir = project()
    assert.equal(decisionOf(verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4, line])))), 'allow', line)
    assert.deepEqual(readGap(gapAt(dir)).missing, ['R9'], line)
  }
})

test('an unreadable or missing plan file writes a GAP with reason plan-unreadable, never a deny', () => {
  const folderPlan = project(null)
  mkdirSync(planFile(folderPlan, JOB), { recursive: true })
  for (const dir of [project(null), project('# Plan\n\nNo tables yet.\n'), project('## Area slices\n| Slice | Head |\n|---|---|\n| S2 | backend |\n'), folderPlan]) {
    const e = handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4, ANSWERS_R9]))
    assert.equal(decisionOf(verdictOf(e)), 'allow', dir)
    const gap = readGap(gapAt(dir))
    assert.equal(gap.reason, 'plan-unreadable', dir)
    assert.equal(gap.slice, SLICE)
    assert.equal(gap.missing, null)
  }
})

// An unbounded expansion would build a hundred million strings, so these two tests run it in a child with a small heap and a time limit:
// a regression ends as a failed child, not as a machine out of memory.
const HUGE_RANGE = 'R1-R99999999'
const EDGE_RANGE = 'R9007199254740992-R9007199254740994'
const planWith = rids => `## Area slices\n| Slice | Head | Lease | R |\n|---|---|---|---|\n| S2 API | backend | \`src/**\` | ${rids} |\n`
const SMALL_HEAP = { ...process.env, NODE_OPTIONS: '--max-old-space-size=96' }

// wrong implementation: R-ranges expanded however wide they are (a plan file one hand-written line can then cost gigabytes), or a cap far above any real plan
test('a range of R-IDs wider than MAX_RANGE_IDS makes the plan unreadable and is never expanded; one at the cap still expands', () => {
  assert.equal(MAX_RANGE_IDS, 1000)
  const atCap = parsePlan(planWith(`R1-R${MAX_RANGE_IDS}`))
  assert.equal(atCap.slices[0].rids.length, MAX_RANGE_IDS)
  assert.deepEqual(atCap.slices[0].rids.slice(-2), ['R999', 'R1000'])
  assert.equal(parsePlan(planWith(`R1-R${MAX_RANGE_IDS + 1}`)), null)
  assert.equal(parsePlan(planWith(`R5-R${5 + MAX_RANGE_IDS}`)), null)
  assert.equal(parsePlan(planWith('R4, R9-R99999999999999999999999')), null) // a number past what a double holds exactly
  // The probe: the parse is the one that answers, in a child that would die of its heap if it had expanded anything.
  const probe = [
    `import { parsePlan } from ${JSON.stringify(new URL('../hooks/lib/plan-file.mjs', import.meta.url).href)}`,
    'const start = performance.now()',
    `const plan = parsePlan(${JSON.stringify(planWith(HUGE_RANGE))})`,
    // a narrow range whose ends are past 2**53: a counting loop stops advancing there and never ends, an index-based expansion does
    `const edge = parsePlan(${JSON.stringify(planWith(EDGE_RANGE))})`,
    'process.stdout.write(JSON.stringify({ plan, edge, ms: performance.now() - start }))',
  ].join('\n')
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', env: SMALL_HEAP, timeout: 30_000 })
  assert.equal(run.status, 0, run.stderr.slice(0, 300))
  const { plan, edge, ms } = JSON.parse(run.stdout)
  assert.equal(plan, null)
  assert.ok(edge === null || edge.slices.length === 1) // it returned: unreadable or read, never a hang
  assert.ok(ms < 1000, String(ms))
})

test('a plan with an over-wide R-range gives a GAP with reason plan-unreadable and no deny, and the spawned hook returns fast', () => {
  const dir = project(planWith(HUGE_RANGE))
  const e = handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4, ANSWERS_R9]))
  const start = performance.now()
  const run = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(e), encoding: 'utf8', env: { ...SMALL_HEAP, HOME, USERPROFILE: HOME }, timeout: 30_000 })
  assert.equal(decisionOf(run), 'allow', run.stderr.slice(0, 300))
  assert.ok(performance.now() - start < 10_000)
  const gap = readGap(gapAt(dir))
  assert.deepEqual([gap.reason, gap.slice, gap.missing], ['plan-unreadable', SLICE, null])
})

test("the schema rule's own error writes a GAP and the call goes on", () => {
  // Only the schema rule reads transcript_path on a partial hand-back, so the hook still allows with no line at all.
  const dir = project()
  const run = runHook(handback(dir, report([ANSWERS_R4])), [plant('transcript_path')])
  assert.equal(run.status, 0)
  assert.equal(run.stderr, '')
  assert.equal(decisionOf(run), 'allow')
  const gap = readGap(gapAt(dir, null))
  assert.equal(gap.reason, 'error:EPLANTED')
  assert.deepEqual([gap.job, gap.slice, gap.missing, gap.size_chars], [null, null, null, null])
  // A throw every rule meets: the GAP is still written, and the hook fails open with its one line, as before.
  const both = project()
  const { tool_input: _unused, ...noInput } = handback(both, '')
  const broken = runHook(noInput, [plant('tool_input')])
  assert.equal(broken.status, 0)
  assert.deepEqual(JSON.parse(broken.stdout), { systemMessage: 'section-team pre-tool-use: no rule was checked: EPLANTED' })
  assert.equal(readGap(gapAt(both, null)).reason, 'error:EPLANTED')
})

test('retries count once: one GAP per agent_id and slice, the last hand-back the one kept', () => {
  const dir = project()
  // The first attempt is refused by the grade gate (done, code, no grade); the head retries as partial.
  const first = verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4], 'done')))
  assert.equal(decisionOf(first), 'deny')
  assert.equal(decisionOf(verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4]), { tool_use_id: 'toolu_2' }))), 'allow')
  assert.deepEqual(gapFiles(dir), [gapAt(dir)])
  assert.equal(readGap(gapAt(dir)).tool_use_id, 'toolu_2')
  // A first attempt with no slice, then one with a slice: still one file, under the job.
  const moved = project()
  verdictOf(handback(moved, report([ANSWERS_R4])))
  assert.deepEqual(gapFiles(moved), [gapAt(moved, null)])
  verdictOf(handback(moved, report([`Slice: ${SLICE}`, ANSWERS_R4]), { tool_use_id: 'toolu_2' }))
  assert.deepEqual(gapFiles(moved), [gapAt(moved)])
})

const NO_REPORT = 'section-team: your hand-back has no `## REPORT` block, so it cannot be handed back yet. End with your REPORT block (Status: done, partial, blocked or ungraded) and nothing after it.'
const LONG_HEAD = /more than 1200 characters above its REPORT block/

test('the existing grade gate is unchanged: the schema rule runs first and does not alter its refusals', () => {
  for (const lines of [[`Slice: ${SLICE}`, ANSWERS_R4], [`Slice: ${SLICE}`, ANSWERS_R4, ANSWERS_R9]]) {
    const dir = project()
    const ungraded = verdictOf(handback(dir, report(lines, 'done')))
    assert.equal(decisionOf(ungraded), 'deny')
    assert.equal(ungraded.reason, gateReasons(GATES[DEFAULT_MODE]).ungraded)
    const long = verdictOf({ ...handback(dir, ''), tool_input: { message: `${'x'.repeat(1201)}\n${report([...lines], 'done').replace('Changed: src/api/a.mjs', 'Changed: src/api/a.mjs\nQuality: 9/10 (reviewer, 0 fix rounds)')}` } })
    assert.equal(decisionOf(long), 'deny')
    assert.match(long.reason, LONG_HEAD)
  }
  const dir = project()
  const none = verdictOf({ ...handback(dir, ''), tool_input: { message: 'no report here' } })
  assert.equal(decisionOf(none), 'deny')
  assert.equal(none.reason, NO_REPORT)
  // The rule ran first: the refused hand-back has its GAP (no REPORT, so no slice).
  assert.equal(readGap(gapAt(dir, null)).reason, 'no-slice')
})

test('a GAP record holds no REPORT text', () => {
  const MARKER = 'MARKER-7f3e-report-text'
  const dir = project()
  verdictOf(handback(dir, `${MARKER} above\n${report([`Slice: ${SLICE}`, ANSWERS_R4, `R9: ${MARKER}`, `Next: ${MARKER}`])}`))
  const text = readFileSync(gapAt(dir), 'utf8')
  assert.equal(text.includes(MARKER), false)
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), GAP_KEYS)
})

test('non-builder hand-backs are not checked and write nothing', () => {
  const dir = project()
  const body = report([`Slice: ${SLICE}`, ANSWERS_R4])
  for (const agent_type of ['section-team:ai-engineer', 'section-team:data-scientist', 'section-team:plan-advisor', 'section-team:coder', 'section-team:reviewer', 'section-team:scout', 'reviewer', undefined]) {
    assert.equal(decisionOf(verdictOf(handback(dir, body, { agent_type }))), 'allow', String(agent_type))
  }
  assert.equal(existsSync(join(dir, '.team', 'gaps')), false)
})

test('no slice writes a GAP with reason no-slice, never a deny', () => {
  const cases = [
    { lines: [ANSWERS_R4, ANSWERS_R9], slice: null },
    { lines: ['Slice: S2', ANSWERS_R4, ANSWERS_R9], slice: null },
    { lines: [`Slice: ${JOB}/S7`, ANSWERS_R4, ANSWERS_R9], slice: `${JOB}/S7` },
  ]
  for (const { lines, slice } of cases) {
    const dir = project()
    assert.equal(decisionOf(verdictOf(handback(dir, report(lines)))), 'allow', lines[0])
    const gap = readGap(gapAt(dir, slice === null ? null : 'S7'))
    assert.deepEqual([gap.reason, gap.job, gap.slice, gap.missing], ['no-slice', slice === null ? null : JOB, slice, null], lines[0])
  }
})

test("the slice comes from the REPORT's Slice line, else from the spawn prompt", () => {
  const fromPrompt = project()
  const prompt = withPrompt(fromPrompt, `Build the API.\nSlice: ${SLICE}\nPlan: .team/plans/${JOB}.md`)
  verdictOf(handback(fromPrompt, report([ANSWERS_R4]), prompt))
  assert.deepEqual(readGap(gapAt(fromPrompt)).missing, ['R9'])
  // A prompt in text parts that names the slice once, with no Slice line.
  const parts = project()
  verdictOf(handback(parts, report([ANSWERS_R4]), withPrompt(parts, [{ type: 'text', text: `Your slice is ${SLICE} (R4, R9).` }])))
  assert.equal(readGap(gapAt(parts)).slice, SLICE)
  // The REPORT's line wins over the prompt: S1's R1 and R10 are then the ones checked.
  const both = project()
  verdictOf(handback(both, report([`Slice: ${JOB}/S1`, ANSWERS_R4]), withPrompt(both, `Slice: ${SLICE}`)))
  assert.deepEqual(readGap(gapAt(both, 'S1')).missing, ['R1', 'R10'])
  // A prompt naming two slices and no Slice line does not pick one.
  const two = project()
  verdictOf(handback(two, report([ANSWERS_R4]), withPrompt(two, `Yours is ${SLICE}; ${JOB}/S1 is the frontend's.`)))
  assert.equal(readGap(gapAt(two, null)).reason, 'no-slice')
})

test('a later complete hand-back from the same agent_id removes its GAP, and only its own', () => {
  const dir = project()
  verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4])))
  verdictOf(handback(dir, report([`Slice: ${SLICE}`]), { agent_id: 'other0agent' }))
  assert.equal(gapFiles(dir).length, 2)
  assert.equal(decisionOf(verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4, ANSWERS_R9]), { tool_use_id: 'toolu_2' }))), 'allow')
  assert.deepEqual(gapFiles(dir), [gapAt(dir, 'S2', 'other0agent')])
})

// wrong implementation: one file per agent (S1's GAP is lost once S2 is handed back), or a hand-back about one slice clearing every GAP of the agent
test("a hand-back about one slice replaces or clears only that slice's GAP and the one with no slice", () => {
  const dir = project()
  verdictOf(handback(dir, report([ANSWERS_R4])))
  verdictOf(handback(dir, report([`Slice: ${JOB}/S1`])))
  assert.deepEqual(gapFiles(dir), [gapAt(dir, 'S1')], 'naming a slice removes the GAP that named none')
  verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4])))
  assert.deepEqual(gapFiles(dir).sort(), [gapAt(dir, 'S1'), gapAt(dir, 'S2')])
  verdictOf(handback(dir, report([ANSWERS_R4])))
  assert.deepEqual(gapFiles(dir).sort(), [gapAt(dir, 'S1'), gapAt(dir, 'S2'), gapAt(dir, null)], 'naming no slice leaves the slices\' GAPs')
  verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4, ANSWERS_R9])))
  assert.deepEqual(gapFiles(dir), [gapAt(dir, 'S1')], "a complete S2 clears S2's GAP and the one with no slice")
  assert.deepEqual(readGap(gapAt(dir, 'S1')).missing, ['R1', 'R10'])
})

// wrong implementation: the schema check without the look at the mode every other writer has, so an off project still gets GAP files
test('in a project whose mode is off the schema check writes nothing and clears nothing', () => {
  const dir = project()
  verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4])))
  const before = readFileSync(gapAt(dir), 'utf8')
  writeFileSync(join(dir, '.team', 'mode.json'), '{"mode":"off"}')
  for (const lines of [[`Slice: ${JOB}/S1`], [ANSWERS_R4], [`Slice: ${SLICE}`, ANSWERS_R4, ANSWERS_R9]]) {
    assert.equal(decisionOf(verdictOf(handback(dir, report(lines)))), 'allow', lines[0])
    assert.deepEqual(gapFiles(dir), [gapAt(dir)], lines[0])
  }
  assert.equal(readFileSync(gapAt(dir), 'utf8'), before)
})

// wrong implementation: no R-ID missing read as every R-ID answered, so the hand-back counts as complete and clears the slice's GAP
test('a slice whose R cell names no R-ID gives a GAP with reason no-rids and clears nothing', () => {
  const dir = project()
  const e = handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4]))
  verdictOf(e)
  for (const cell of ['', 'none yet', '—']) {
    writeFileSync(planFile(dir, JOB), planWith(cell))
    assert.equal(decisionOf(verdictOf(e)), 'allow', cell)
    assert.deepEqual(gapFiles(dir), [gapAt(dir)], cell)
    const gap = readGap(gapAt(dir))
    assert.deepEqual([gap.reason, gap.job, gap.slice, gap.missing], ['no-rids', JOB, SLICE, null], cell)
  }
})

test('a line naming R10 does not answer R1', () => {
  const dir = project()
  const e = handback(dir, report([`Slice: ${JOB}/S1`, 'R10: `node --test tests/ui.test.mjs` exit 0']), { agent_type: 'section-team:frontend' })
  assert.equal(decisionOf(verdictOf(e)), 'allow')
  assert.deepEqual(readGap(gapAt(dir, 'S1')).missing, ['R1'])
  assert.equal(answers('R10: `npm test` exit 0', 'R1'), false)
  assert.equal(answers('R11 and xR1: src/a.mjs:3', 'R1'), false)
  assert.equal(answers(`${JOB}/R1: src/a.mjs:3`, 'R1'), true)
})

test('evidence is a file:line, the word test then a backticked name, or a backticked command then its exit code, on the R-n line', () => {
  for (const line of ['R9: src/api/pool.mjs:42', 'R9: C:\\work\\app\\pool.py:7', 'R9: test `pool releases before download`', 'R9: `npm test` exit 0', 'R9: `npm test` exit=1', 'R9 checked by `node --test x.mjs` (exit 0)']) {
    assert.equal(answers(`Status: done\n${line}\n`, 'R9'), true, line)
  }
  for (const line of ['R9: done', 'R9: src/api/pool.mjs', 'R9: tests `x`', 'R9: `npm test` passed', 'R9: exit 0', 'R9: test pool release', 'R9: done\nsrc/api/pool.mjs:42', 'R4: src/api/pool.mjs:42']) {
    assert.equal(answers(line, 'R9'), false, line)
  }
})

// wrong implementation: the spaces between a command and its exit split in every way, or a path tried from each of its characters
test('the slice and the evidence are looked for in time in step with the length of a line, whatever long run it holds', () => {
  const places = {
    'after the R-ID': run => `R9:${run}!`, 'in a path': run => `R9: a${run}!`, 'after the word test': run => `R9: test${run}!`,
    'in backticks': run => `R9: \`npm test${run}!`, 'after a command': run => `R9: \`npm test\`${run}!`, 'after exit': run => `R9: \`npm test\` exit${run}!`,
    'in a range': run => `R1${run}!: a.mjs:4`, 'in a Slice line': run => `Slice${run}!: ${SLICE}`, 'after Slice': run => `Slice:${run}!`,
  }
  const readAll = text => [answers(text, 'R9'), sliceIdIn(text, true)]
  for (const [place, textOf] of Object.entries(places)) for (const run of LONG_RUNS) assertReadsFast(readAll, textOf(run), place)
})

// wrong implementation: the REPORT read again for each requirement of the slice, so a long one outlasts the hook's 10 s limit
test('a long REPORT is read once, however many requirements its slice has', () => {
  const LIMIT_MS = 3000 // over ten times the time of one reading, and far under that of a thousand
  const dir = project(planWith(`R1-R${MAX_RANGE_IDS}`))
  const read = text => assert.equal(decisionOf(verdictOf(handback(dir, text))), 'allow')
  assertReadsFast(read, report([`Slice: ${SLICE}`, '\n'.repeat(200_000), ANSWERS_R4]), 'blank lines', LIMIT_MS)
  assert.equal(readGap(gapAt(dir)).missing.length, MAX_RANGE_IDS - 1)
})

// wrong implementation: the number of every R-ID taken as whole digits, so one the plan's reader writes as 1e+23 ends the check in an error
test('an R-ID too long for a number is missing, like any other that no line answers', () => {
  const dir = project(planWith(`R4, R1${'0'.repeat(23)}`))
  assert.equal(decisionOf(verdictOf(handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4])))), 'allow')
  const { reason, missing } = readGap(gapAt(dir))
  assert.deepEqual({ reason, missing }, { reason: 'no-evidence', missing: ['R1e+23'] })
})

// wrong implementation: only the two ends of a range answered, the plan's own rule taken as it is (R1 - 3 tests pass then answers R2 and R3),
// or a range expanded however wide it is
test('a REPORT line answers every R-ID of a range whose two ends both have their R, up to MAX_RANGE_IDS wide', () => {
  const [test, wide] = ['test `slice rules`', `R1-R${MAX_RANGE_IDS + 1}`]
  for (const range of ['R16-R18', 'R16\u2013R18', 'R16 - R18']) {
    assert.deepEqual(['R15', 'R16', 'R17', 'R18', 'R19'].map(rid => answers(`${range}: ${test}`, rid)), [false, true, true, true, false], range)
  }
  for (const line of [`R1 - 3 tests pass, ${test}`, `R1-3: ${test}`]) {
    assert.deepEqual(['R1', 'R2', 'R3'].map(rid => answers(line, rid)), [true, false, false], line)
  }
  assert.equal(answers('R16-R18: done', 'R17'), false, 'a range needs its evidence too')
  assert.equal(answers(`R1-R${MAX_RANGE_IDS}: ${test}`, 'R500'), true, 'a range at the cap')
  for (const rid of ['R1', 'R500', `R${MAX_RANGE_IDS + 1}`]) assert.equal(answers(`${wide}: ${test}`, rid), false, `${rid} in ${wide}`)
  assert.equal(answers(`${wide}, R500: ${test}`, 'R500'), true, 'an ID the line names beside the wide range')
  assert.deepEqual(['R18', 'R17', 'R16'].map(rid => answers(`R18-R16: ${test}`, rid)), [true, false, true], 'a range written backwards names its two ends')
  assert.equal(answers(`${HUGE_RANGE}: ${test}`, 'R7'), false)
  assert.deepEqual(['R9007199254740993', 'R9007199254740995'].map(rid => answers(`${EDGE_RANGE}: ${test}`, rid)), [true, false], 'numbers past 2**53')
})

test('the plan file v0 reader parses the Area slices and Numbered requirements tables', () => {
  assert.equal(planFile(join('/', 'p'), JOB), join('/', 'p', '.team', 'plans', `${JOB}.md`))
  assert.deepEqual(parsePlan(PLAN), {
    slices: [
      { id: 'S1', section: 'frontend', paths: ['src/ui/**', 'index.html'], prose: '', rids: ['R1', 'R10'] },
      { id: 'S2', section: 'backend', paths: ['src/api/**', 'tests/api*.test.mjs'], prose: '', rids: ['R4', 'R9'] },
      { id: 'S3', section: 'devops', paths: ['deploy.yaml'], prose: '(only after a yes)', rids: ['R16', 'R17', 'R18'] },
    ],
    requirements: [
      { id: 'R1', text: 'Survey of every module', tag: 'local', risk: 'low' }, { id: 'R4', text: 'One order write gate gives 413', tag: 'seam', risk: 'high' },
      { id: 'R9', text: 'Pool timeout gives 503', tag: 'seam', risk: 'med' }, { id: 'R10', text: 'Wrong refusals fixed', tag: 'local', risk: 'med' },
    ],
  })
  // Columns are found by their header, in any order.
  const reordered = '## Area slices\n\n| Head | R | Slice | Lease |\n|---|---|---|---|\n| backend | R9, R4 | S2 API | `src/**` |\n'
  assert.deepEqual(parsePlan(reordered), { slices: [{ id: 'S2', section: 'backend', paths: ['src/**'], prose: '', rids: ['R9', 'R4'] }], requirements: [] })
  for (const text of [null, '', '# Plan\n', '## Area slices\n| Slice | Head |\n|---|---|\n| S2 | backend |\n']) assert.equal(parsePlan(text), null, String(text))
})

test('a slice ID is read from a Slice line, or from text that names exactly one', () => {
  assert.equal(sliceIdIn(`Status: done\n- **Slice:** ${SLICE}\n`), SLICE)
  assert.equal(sliceIdIn(`Coordination: ${SLICE} agreed`), null)
  assert.equal(sliceIdIn(`Coordination: ${SLICE} agreed`, true), SLICE)
  assert.equal(sliceIdIn(`${SLICE} and ${JOB}/S1`, true), null)
  assert.equal(sliceIdIn(`Slice: ${JOB}/R2`, true), null)
  assert.equal(sliceIdIn(`Slice: ${JOB}/S12x`, true), null)
})

test('a GAP that cannot be saved still allows the hand-back, with one line saying so', () => {
  const dir = project()
  writeFileSync(join(dir, '.team', 'gaps'), 'a file where the folder goes')
  const e = handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4]))
  const verdict = verdictOf(e)
  assert.equal(decisionOf(verdict), 'allow')
  assert.match(verdict.notice, /^section-team: the hand-back's GAP record could not be saved \(\w+\); the hand-back went on\.$/)
  const run = runHook(e)
  assert.equal(run.status, 0)
  assert.deepEqual(JSON.parse(run.stdout), { systemMessage: verdict.notice })
})

// A synthetic plan file v0 (fixtures/plan-example.md): its Slice 0 bullet is row S1, and slices S2-S8 follow.
const EXAMPLE = readFileSync(new URL('./fixtures/plan-example.md', import.meta.url), 'utf8')

// wrong implementation: a parser that reads only the first table, or drops a slice whose lease holds no backticked path
test('parsePlan reads the example plan', () => {
  const plan = parsePlan(EXAMPLE)
  assert.deepEqual(plan.requirements.map(r => r.id), Array.from({ length: 21 }, (_, i) => `R${i + 1}`))
  assert.deepEqual(plan.slices.map(s => [s.id, s.section]), [
    ['S1', 'backend'], ['S2', 'backend'], ['S3', 'ai-llm'], ['S4', 'database'], ['S5', 'frontend'], ['S6', 'docs'], ['S7', 'devops'], ['S8', 'testing'],
  ])
  assert.deepEqual(plan.slices[0].paths, ['server/shop/contracts.py', 'server/shop/models.py', 'server/shop/permissions.py', 'server/migrations/versions/', 'src/ui/api.ts', 'server/tests/test_response_contracts.py'])
  assert.deepEqual(plan.slices[0].rids, ['R4', 'R5', 'R9', 'R16', 'R17', 'R18'])
  assert.deepEqual(plan.slices[1].rids, ['R4', 'R8', 'R9', 'R13', 'R17', 'R18'])
  assert.deepEqual(plan.slices[7], { id: 'S8', section: 'testing', paths: [], prose: 'read-only on product code', rids: ['R15', 'R20'] })
})

// wrong implementation: prose words in a lease cell read as globs, or lease text outside backticks dropped without a trace
test('prose is not a path', () => {
  const slice = id => parsePlan(EXAMPLE).slices.find(s => s.id === id)
  assert.deepEqual([slice('S4').paths, slice('S4').prose], [['server/tests/{rebuild_test_db,test_00_schema_migration,test_orders_seed,conftest}.py'], 'first-step downgrade'])
  assert.deepEqual([slice('S7').paths, slice('S7').prose], [['deploy.yaml', 'Dockerfile', '.gitignore'], '(only after a yes), hosting actions are for the owner'])
  assert.equal(slice('S1').prose, 'one new revision in, the types in')
  assert.equal(slice('S5').prose, '')
})

// wrong implementation: the setting ignored (always .team/plans/<job>.md), or a template without {job} refused
test('the plan file is where SECTION_TEAM_PLAN_FILE says, .team/plans/<job id>.md by default', () => {
  const root = join('/', 'p')
  assert.equal(PLAN_FILE_ENV, 'SECTION_TEAM_PLAN_FILE')
  assert.equal(planFile(root, JOB, {}), join(root, '.team', 'plans', `${JOB}.md`))
  assert.equal(planFile(root, JOB, { SECTION_TEAM_PLAN_FILE: '.team/notes/plan-v0.md' }), join(root, '.team', 'notes', 'plan-v0.md'))
  assert.equal(planFile(root, null, { SECTION_TEAM_PLAN_FILE: '.team/notes/plan-v0.md' }), join(root, '.team', 'notes', 'plan-v0.md'))
  assert.equal(planFile(root, JOB, { SECTION_TEAM_PLAN_FILE: 'plans/{job}/{job}.md' }), join(root, 'plans', JOB, `${JOB}.md`))
  assert.equal(planFile(root, JOB, { SECTION_TEAM_PLAN_FILE: '.team/x/../plans/{job}.md' }), join(root, '.team', 'plans', `${JOB}.md`))
  assert.equal(planFile(root, null, {}), null, 'a template with {job} names no file without a job')
  const dir = project()
  assert.deepEqual(readPlan(dir, JOB, {}), { file: planFile(dir, JOB, {}), plan: parsePlan(PLAN), reason: null })
  assert.deepEqual(readPlan(dir, JOB, { SECTION_TEAM_PLAN_FILE: 'none.md' }), { file: join(dir, 'none.md'), plan: null, reason: 'plan-unreadable' })
  assert.deepEqual(readPlan(dir, null, {}), { file: null, plan: null, reason: 'no-job' })
})

// wrong implementation: an absolute path or a ../ path read as given, though it leads outside the project
test('a plan path outside the project is refused: the plan counts as unreadable with reason plan-path-outside-project', () => {
  const root = join(tempDir(), 'project')
  mkdirSync(root)
  const outside = join(dirname(root), 'plan.md')
  writeFileSync(outside, PLAN)
  for (const value of [outside, join(root, '.team', 'plans', `${JOB}.md`), '/plan.md', '../plan.md', '.team/../../plan.md', 'x/../../{job}.md']) {
    const env = { SECTION_TEAM_PLAN_FILE: value }
    assert.throws(() => planFile(root, JOB, env), err => err.code === OUTSIDE_PROJECT, value)
    assert.deepEqual(readPlan(root, JOB, env), { file: null, plan: null, reason: OUTSIDE_PROJECT }, value)
  }
  assert.equal(OUTSIDE_PROJECT, 'plan-path-outside-project')
})

// wrong implementation: the schema check keeps its own .team/plans/<job>.md path and ignores the setting
test('the schema check reads the plan where the setting says, and a path outside the project gives a GAP plan-path-outside-project', () => {
  const dir = project(null)
  mkdirSync(join(dir, '.team', 'notes'), { recursive: true })
  writeFileSync(join(dir, '.team', 'notes', 'plan-v0.md'), PLAN)
  const e = handback(dir, report([`Slice: ${SLICE}`, ANSWERS_R4]))
  assert.equal(decisionOf(check(e, { SECTION_TEAM_PLAN_FILE: '.team/notes/plan-v0.md' }, HOME)), 'allow')
  assert.deepEqual([readGap(gapAt(dir)).reason, readGap(gapAt(dir)).missing], ['no-evidence', ['R9']])
  assert.equal(decisionOf(check(e, {}, HOME)), 'allow')
  assert.equal(readGap(gapAt(dir)).reason, 'plan-unreadable')
  assert.equal(decisionOf(check(e, { SECTION_TEAM_PLAN_FILE: '../plan.md' }, HOME)), 'allow')
  assert.deepEqual([readGap(gapAt(dir)).reason, readGap(gapAt(dir)).slice], [OUTSIDE_PROJECT, SLICE])
})
