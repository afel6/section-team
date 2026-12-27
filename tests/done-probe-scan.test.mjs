import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundPath, cardText, keepLine, makeCard, shortId } from '../hooks/lib/card.mjs'
import { precompactLine, scan } from './probe/done-probe-scan.mjs'

// The done probe's scan on synthetic transcripts: pass needs one compact boundary, no supervisor brief after it and, in a SessionStart
// row after it, the card text session start sends; compaction_ms, precompact_line and basis are reported and never change pass.

const SCRIPT = fileURLToPath(new URL('./probe/done-probe-scan.mjs', import.meta.url))
const MARKER = '[section-team supervisor]'
const JOB = 'J-20261222T100000Z-c0ffee'
const PLAN = `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S2 API | backend | \`src/api/**\` | R4 |

## Numbered requirements
| R | Requirement | Source | Tag | Risk |
|---|---|---|---|---|
| R4 | One order write gate gives 413 | U3 | seam | high |
`
// The bound card file of the head: the made card plus the head's agent id, session and transcript.
const CARD = { ...makeCard(PLAN, `${JOB}/S2`).card, agent_id: 'a7be4f2200c78f5a1', session_id: 'sid-probe', transcript_path: 'sid-probe.jsonl' }
const CARD_LINE = `JOB CARD ${shortId(CARD)} ${CARD.id}` // also the whole context SubagentStart sends
const CARD_TEXT = cardText(CARD, boundPath(CARD.agent_id)).text // what SessionStart(compact) sends
const KEEP_LINE = keepLine(CARD)
const at = seconds => new Date(Date.UTC(2026, 11, 22, 10, 0, 0) + seconds * 1000).toISOString()

const prompt = (s, text = 'Build slice S2.') => ({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } })
const reply = s => ({ type: 'assistant', timestamp: at(s), message: { role: 'assistant', content: [{ type: 'text', text: 'Reading.' }] } })
const hookRow = (s, hookEvent, extra = {}) => ({ type: 'attachment', timestamp: at(s), attachment: { type: 'hook_success', hookEvent, hookName: hookEvent, durationMs: 45, exitCode: 0, ...extra } })
const contextRow = (s, content) => ({ type: 'attachment', timestamp: at(s), attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', hookName: 'SessionStart:compact', content: [content] } })
const boundary = s => ({ type: 'system', subtype: 'compact_boundary', timestamp: at(s), compactMetadata: { trigger: 'auto', preTokens: 101000 } })
const summary = (s, text = 'Summary of the work so far.') => ({ type: 'user', isCompactSummary: true, timestamp: at(s), message: { role: 'user', content: text } })
const jsonl = rows => `${rows.map(row => JSON.stringify(row)).join('\n')}\n`

// Spawn at 0 s, reads to 5 s, PreCompact hook at 10 s, boundary at 20 s, the summary at 95 s, SessionStart(compact) at 100 s, work to 300 s.
const RUN = [prompt(0), reply(5), hookRow(10, 'PreCompact'), boundary(20), summary(95), contextRow(100, CARD_TEXT), reply(300)]

test('a run with one boundary, the card after it and no brief passes; compaction_ms runs from the PreCompact hook row to the first SessionStart row after the boundary', () => {
  assert.deepEqual(scan(jsonl(RUN), CARD), {
    valid: true, boundaries: 1, brief_rows: 0, card_present: true, pass: true, compaction_ms: 90_000, precompact_line: 'off', basis: 'done-probe',
  })
})

test('with no PreCompact hook row, compaction_ms starts at the last row before the boundary', () => {
  const rows = RUN.filter(row => row.attachment?.hookEvent !== 'PreCompact')
  assert.equal(scan(jsonl(rows), CARD).compaction_ms, 95_000)
  assert.equal(scan(jsonl(RUN.filter(row => row.attachment?.hookEvent !== 'SessionStart')), CARD).compaction_ms, null)
})

test('precompact_line is on only when the run\'s hooks.json registers a PreCompact hook', () => {
  const command = { type: 'command', command: 'node pre-compact.mjs', timeout: 10 }
  assert.equal(precompactLine({ hooks: { PreCompact: [{ hooks: [command] }], SessionStart: [{ hooks: [command] }] } }), 'on')
  assert.equal(precompactLine({ hooks: { SessionStart: [{ hooks: [command] }] } }), 'off')
  assert.equal(precompactLine({ hooks: { PreCompact: [] } }), 'off')
  assert.equal(scan(jsonl(RUN), CARD, { precompact: 'on', basis: 'probe-run3-reference' }).precompact_line, 'on')
  assert.equal(scan(jsonl(RUN), CARD, { basis: 'probe-run3-reference' }).basis, 'probe-run3-reference')
})

test('compaction_ms never changes pass: a slow compaction still passes and a fast one with the brief still fails', () => {
  const slow = RUN.map(row => (row.attachment?.hookEvent === 'SessionStart' ? contextRow(100_000, CARD_TEXT) : row))
  assert.equal(scan(jsonl(slow), CARD).pass, true)
  assert.equal(scan(jsonl(slow), CARD).compaction_ms, 99_990_000)
  const fastWithBrief = [...RUN.slice(0, 4), contextRow(21, `${MARKER}\n${CARD_TEXT}`), reply(30)]
  assert.equal(scan(jsonl(fastWithBrief), CARD).compaction_ms, 11_000)
  assert.equal(scan(jsonl(fastWithBrief), CARD).pass, false)
})

test('the brief counts only after the boundary: quoted in the spawn prompt it passes, in a SessionStart row after it fails', () => {
  const quoted = [prompt(0, `The supervisor's brief starts ${MARKER}.`), ...RUN.slice(1)]
  assert.equal(scan(jsonl(quoted), CARD).brief_rows, 0)
  assert.equal(scan(jsonl(quoted), CARD).pass, true)
  const after = [...RUN.slice(0, 5), contextRow(100, `${MARKER}\nYou are the supervisor.`), contextRow(101, CARD_TEXT), reply(300)]
  assert.equal(scan(jsonl(after), CARD).brief_rows, 1)
  assert.equal(scan(jsonl(after), CARD).pass, false)
})

test('the card counts only as the whole card text in a SessionStart row after the boundary', () => {
  const sessionStartRow = [...RUN.slice(0, 5), contextRow(100, 'other plugin text'), contextRow(101, CARD_TEXT), reply(300)]
  assert.equal(scan(jsonl(sessionStartRow), CARD).card_present, true)
  assert.equal(scan(jsonl(sessionStartRow), CARD).pass, true)
  const before = [prompt(0, `Build slice S2.\n${CARD_TEXT}`), ...RUN.slice(1, 5), contextRow(100, 'other plugin text'), reply(300)]
  assert.equal(scan(jsonl(before), CARD).card_present, false)
  assert.equal(scan(jsonl(before), CARD).pass, false)
  const summaryOnly = [...RUN.slice(0, 4), summary(95, KEEP_LINE), contextRow(100, 'other plugin text'), reply(300)]
  assert.equal(scan(jsonl(summaryOnly), CARD).card_present, false)
  // The JOB CARD line alone (SubagentStart's context, or a summary quoting it) is not the card text.
  const lineOnly = [...RUN.slice(0, 4), summary(95, `Working on ${CARD_LINE}.`), contextRow(100, CARD_LINE), reply(300)]
  assert.equal(scan(jsonl(lineOnly), CARD).card_present, false)
  assert.equal(scan(jsonl(lineOnly), CARD).pass, false)
  // The whole card text quoted in a row that is not a SessionStart row is not what session start sent.
  const quoted = [...RUN.slice(0, 4), summary(95, CARD_TEXT), reply(300)]
  assert.equal(scan(jsonl(quoted), CARD).card_present, false)
})

test('no boundary or two boundaries make the run invalid, never a pass', () => {
  const none = RUN.filter(row => row.subtype !== 'compact_boundary')
  assert.deepEqual([scan(jsonl(none), CARD).valid, scan(jsonl(none), CARD).boundaries, scan(jsonl(none), CARD).pass], [false, 0, false])
  const two = [...RUN, boundary(310), contextRow(320, CARD_TEXT)]
  assert.deepEqual([scan(jsonl(two), CARD).valid, scan(jsonl(two), CARD).boundaries, scan(jsonl(two), CARD).pass], [false, 2, false])
})

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })

test('the CLI reads the transcript, the card file and the run\'s hooks.json, and prints the fields as JSON', () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-probe-')))
  made.push(dir)
  const files = { transcript: join(dir, 'agent.jsonl'), card: join(dir, 'card.json'), hooks: join(dir, 'hooks.json') }
  writeFileSync(files.transcript, jsonl(RUN))
  writeFileSync(files.card, JSON.stringify(CARD))
  writeFileSync(files.hooks, JSON.stringify({ hooks: { PreCompact: [{ hooks: [{ type: 'command', command: 'node x', timeout: 10 }] }] } }))
  const result = spawnSync(process.execPath, [SCRIPT, files.transcript, files.card, files.hooks], { encoding: 'utf8', timeout: 60_000 })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { ...scan(jsonl(RUN), CARD), precompact_line: 'on' })
  const usage = spawnSync(process.execPath, [SCRIPT, files.transcript], { encoding: 'utf8', timeout: 60_000 })
  assert.equal(usage.status, 1)
  assert.match(usage.stderr, /^usage: /)
  writeFileSync(files.card, JSON.stringify({ ...CARD, slice: `${JOB}/S9` })) // its id no longer matches its body
  const tampered = spawnSync(process.execPath, [SCRIPT, files.transcript, files.card, files.hooks], { encoding: 'utf8', timeout: 60_000 })
  assert.equal(tampered.status, 1)
  assert.equal(tampered.stdout, '')
  assert.match(tampered.stderr, /^done-probe-scan: [^\n]+\n$/)
})
