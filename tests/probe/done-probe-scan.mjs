#!/usr/bin/env node
// Scans the transcript of a builder head that went through one compaction (the job card's done probe) and prints what it found as JSON:
//   node tests/probe/done-probe-scan.mjs <head transcript.jsonl> <bound card.json> <hooks.json of the run> [--basis done-probe|probe-run3-reference]
// pass needs exactly one compact boundary, no row after it carrying the supervisor's brief, and a SessionStart row after it whose
// content holds the card text session start sends (its JOB CARD line and the card). compaction_ms, precompact_line and basis are
// reported only: they never change pass.
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { boundPath, cardText, isAgentId, isCard } from '../../hooks/lib/card.mjs'
import { isMainModule } from '../../hooks/lib/paths.mjs'

const MARKER = '[section-team supervisor]' // the first line of the supervisor's brief
const BASES = ['done-probe', 'probe-run3-reference']
const USAGE = 'usage: done-probe-scan <head transcript.jsonl> <card.json> <hooks.json> [--basis done-probe|probe-run3-reference]'

const isBoundary = row => row?.type === 'system' && row?.subtype === 'compact_boundary'
const hookEventOf = row => (row?.type === 'attachment' ? row.attachment?.hookEvent : undefined)
const timeOf = row => Date.parse(row?.timestamp)
const contentOf = row => [row.attachment?.content].flat().filter(text => typeof text === 'string')

// 'on' when the run's hooks.json registers a PreCompact hook, else 'off'.
export function precompactLine(hooksJson) {
  const entries = hooksJson?.hooks?.PreCompact
  return Array.isArray(entries) && entries.some(entry => Array.isArray(entry?.hooks) && entry.hooks.length > 0) ? 'on' : 'off'
}

// From the PreCompact hook row before the boundary (else the last timed row before it) to the first SessionStart hook row after it, by
// the rows' own timestamps; null when either end is missing.
function compactionMs(rows, boundary) {
  const before = rows.slice(0, boundary).filter(row => Number.isFinite(timeOf(row)))
  const start = before.findLast(row => hookEventOf(row) === 'PreCompact') ?? before.at(-1)
  const end = rows.slice(boundary + 1).find(row => hookEventOf(row) === 'SessionStart' && Number.isFinite(timeOf(row)))
  return start === undefined || end === undefined ? null : timeOf(end) - timeOf(start)
}

// card is the head's bound card file (cards/<agent_id>.json); one whose id does not match its body throws.
export function scan(transcript, card, { precompact = 'off', basis = 'done-probe' } = {}) {
  if (!BASES.includes(basis)) throw new Error(`basis must be ${BASES.join(' or ')}`)
  if (!isCard(card) || !isAgentId(card.agent_id)) throw new Error('the card file is not a bound job card')
  const sent = cardText(card, boundPath(card.agent_id)).text
  const rows = transcript.split('\n').filter(line => line.trim() !== '').map((line, i) => {
    try {
      return JSON.parse(line)
    } catch {
      throw new Error(`transcript line ${i + 1} is not JSON`)
    }
  })
  const marks = rows.flatMap((row, i) => (isBoundary(row) ? [i] : []))
  const valid = marks.length === 1
  const after = valid ? rows.slice(marks[0] + 1) : []
  const briefRows = after.filter(row => JSON.stringify(row).includes(MARKER)).length
  const cardPresent = after.some(row => hookEventOf(row) === 'SessionStart' && contentOf(row).some(text => text.includes(sent)))
  return {
    valid, boundaries: marks.length, brief_rows: briefRows, card_present: cardPresent, pass: valid && briefRows === 0 && cardPresent,
    compaction_ms: valid ? compactionMs(rows, marks[0]) : null, precompact_line: precompact, basis,
  }
}

if (isMainModule(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({ options: { basis: { type: 'string' } }, allowPositionals: true })
    if (positionals.length !== 3) throw new Error(USAGE)
    const [transcript, cardFile, hooksFile] = positionals.map(file => readFileSync(file, 'utf8'))
    const result = scan(transcript, JSON.parse(cardFile), { precompact: precompactLine(JSON.parse(hooksFile)), basis: values.basis ?? 'done-probe' })
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } catch (err) {
    process.stderr.write(`${err.message === USAGE ? USAGE : `done-probe-scan: ${err.message}`}\n`)
    process.exitCode = 1
  }
}
