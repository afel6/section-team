import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bindCard, cardText, makeCard, madePath, shortId } from '../hooks/lib/card.mjs'
import { recordHandback } from '../hooks/lib/handback-diff.mjs'
import { planFile } from '../hooks/lib/plan-file.mjs'
import { ADVISOR_IDS, BUILDER_IDS, extractReport, parseReport } from '../hooks/lib/report.mjs'
import { check } from '../hooks/pre-tool-use.mjs'
import { decisionOf } from './decision.mjs'
import { writeSession } from './session-layout.mjs'

// The lines a builder with a job card ends its REPORT block with, after the Next line: Slice, Card and one line per requirement. The agent
// file and the card's text both ask for them; the hand-back schema check and the hand-back record read them.

delete process.env.CLAUDE_PROJECT_DIR
delete process.env.SECTION_TEAM_PLAN_FILE

const JOB = 'J-20261223T100000Z-bead01'
const SLICE = `${JOB}/S2`
const AGENT = 'abead00000000001'
const planOf = rids => `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S1 UI | frontend | \`src/ui/**\` | R1 |
| S2 API | backend | \`src/api/**\` | ${rids} |
`
const PLAN = planOf('R4, R9, R16-R18')
const EVIDENCE = 'the evidence being `file:line`, test `name`, or `command` exit <n> (name and command in backticks)'
const EVIDENCE_LINES = ['R4: src/api/gate.mjs:42', 'R9: test `the pool gives 503`', 'R16-R18: `node --test tests/api.test.mjs` exit 0']

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-cardlines-')))
  made.push(dir)
  return dir
}
const agentFile = id => readFileSync(new URL(`../agents/${id}.md`, import.meta.url), 'utf8')

// The REPORT block of the backend agent file, filled in.
const FILLED = { Status: 'partial', Job: 'one write gate', Changed: 'src/api/gate.mjs', Tests: 'node --test, 12 pass', Quality: '9/10 (reviewer, 0 fix rounds)', Next: 'none' }
const template = () => agentFile('backend').split('nothing after it:\n\n')[1].trim().split('\n').map(line => {
  const [name] = line.split(':')
  return Object.hasOwn(FILLED, name) ? `${name}: ${FILLED[name]}` : line.replace(/<.*/, 'none')
}).join('\n')

// wrong implementation: the lines asked for in one form of the card only, or the slice named by its short ID, which no reader takes
test("the card's text, full and short, asks for the lines and gives this card's own Slice and Card line", () => {
  for (const rids of ['R4, R9, R16-R18', 'R1-R1000']) {
    const { card } = makeCard(planOf(rids), SLICE)
    const { text, labels } = cardText(card, madePath(shortId(card)))
    assert.deepEqual(labels, rids === 'R1-R1000' ? ['card_truncated'] : [], rids)
    const asked = `End your REPORT block, after its Next line, with these lines:\nSlice: ${SLICE}\nCard: ${shortId(card)}\nand one line per requirement, \`R<n>: <evidence>\`, ${EVIDENCE}.\n`
    assert.ok(text.includes(`\n${asked}`), text.slice(0, 900))
  }
})

// wrong implementation: the sentence left out of a builder file, given to an advisor (it has no card), or the lines put in the REPORT template, which every REPORT follows
test('every builder file asks for the lines when there is a job card, and its REPORT template stays as it is', () => {
  const asked = `With a card, end your REPORT block, after its Next line, with \`Slice: J-.../S<n>\`, \`Card: C-<12 hex>\` (both as the card gives them) and one line per requirement, \`R<n>: <evidence>\`, ${EVIDENCE}; these lines are part of the block.`
  for (const id of BUILDER_IDS) {
    assert.equal(agentFile(id).split(asked).length, 2, id)
    assert.ok(agentFile(id).trimEnd().endsWith('\nNext:         <or "none">'), id)
  }
  for (const id of ADVISOR_IDS) assert.ok(!agentFile(id).includes('Slice: J-'), id)
})

// wrong implementation: a Slice or Card line the readers do not take, or one that changes a field of the REPORT
test('a REPORT made from the template plus those lines gives no GAP, cites its card, and reads the same as without them', () => {
  const { card } = makeCard(PLAN, SLICE)
  const { text } = cardText(card, madePath(shortId(card)))
  const [slice, cited] = ['Slice', 'Card'].map(name => text.split('\n').find(line => line.startsWith(`${name}: `)))
  const plain = template()
  const withLines = [plain, slice, cited, ...EVIDENCE_LINES].join('\n')
  assert.deepEqual(parseReport(extractReport(withLines)), parseReport(extractReport(plain)))
  assert.equal(parseReport(plain).next, 'none')

  const [dir, home, logs] = [tempDir(), tempDir(), tempDir()]
  mkdirSync(dirname(planFile(dir, JOB, {})), { recursive: true })
  writeFileSync(planFile(dir, JOB, {}), PLAN)
  writeSession(logs, 'sid-lines', { [AGENT]: { type: 'section-team:backend', rows: [] } })
  const e = { session_id: 'sid-lines', transcript_path: join(logs, 'sid-lines.jsonl'), agent_id: AGENT, agent_type: 'section-team:backend', cwd: dir, tool_name: 'SubagentHandback', tool_input: { message: withLines }, tool_use_id: 'toolu_lines' }
  bindCard(home, e, card)
  assert.equal(decisionOf(check({ ...e, hook_event_name: 'PreToolUse' }, {}, home)), 'allow')
  assert.equal(existsSync(join(dir, '.team', 'gaps')), false)
  const { record } = recordHandback(e, { trigger: 'handback', report: withLines, env: {}, home })
  assert.deepEqual([record.card_cited, record.slice.id, record.slice.mismatch], ['match', SLICE, false])
})
