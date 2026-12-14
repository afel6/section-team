// Round nx in the README: every number it prints comes from bench/data/nx (the recompute script, or bars-nx.json for the
// bars), each setup is named, and the labels match the round. Run: node --test tests/docs-nx.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { linesOf, tablesOf } from '../bench/data/nx/recompute.mjs'

const NX = new URL('../bench/data/nx/', import.meta.url)
const json = file => JSON.parse(readFileSync(new URL(file, NX), 'utf8'))
const t = tablesOf(fileURLToPath(NX))
const bars = json('bars-nx.json')
const summary = json('summary.json')
// The README writes a minus as U+2212; recompute and the bars print a hyphen.
const norm = text => text.replaceAll('−', '-')
const readme = norm(readFileSync(new URL('../README.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n'))
const section = heading => readme.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? ''
const nxBlock = section('Results').split('**Round nx')[1]?.split('**Earlier rounds**')[0] ?? ''

const r2 = n => Math.round(n * 100) / 100
const times = x => `${x.toFixed(2)}×`
const signed = x => `${x >= 0 ? '+' : ''}${x.toFixed(2)}`
const one = x => x.toFixed(1)
const { cost: c, wall: w, quality: q, nearMiss: nm } = t
const Q1 = bars.bars.Q1
const reported = task => bars.reported.find(row => row.task === task)
const runsPerSetup = task => summary.filter(run => run.cond === 'team-nx' && run.task === task).length
// The Balanced label rounds the team's cost over solo, the three tiers weighted equally; with h8 from base (the routing
// 0.6.0 keeps after L1's revert) it is an estimate, computed as recompute computes the overall row.
const BALANCED = Math.round(c.equal.teamSolo)
const ESTIMATE = r2((c.h8.base + c.h9.team + c.h10.team) / c.equal.solo)
const baseSolo = task => r2(q[task].base - q[task].solo)
const MAX_LABEL = 'about 10× on 0.3.0-era rounds (up to 13.0× on the platform-sized p1 task), not re-measured for 0.6.0, which changes max too'

const assertIncludes = (text, needles, label) => {
  for (const needle of needles) assert.ok(text.includes(needle), `${label} missing ${needle}`)
}

test('the bars file agrees with the recompute output on the figures the README takes from it', () => {
  assert.equal(bars.bars.C1.status, 'met')
  assert.equal(bars.bars.C1.ratio, c.h8.teamBase)
  assert.equal(Q1.status, 'missed')
  assert.equal(Q1.gap, q.h8.teamBase)
  assert.equal(Q1.n, q.h8.groups)
  assert.match(bars.keep.decision, /^revert L1/)
  assert.equal(reported('h10').costRatio, c.h10.teamBase)
  assert.equal(q.h9.groups, q.h10.groups)
  for (const task of ['h8', 'h9', 'h10']) {
    assert.equal(runsPerSetup(task), q[task].groups, `${task}: one run per setup in each group`)
    for (const setup of ['solo', 'base', 'team']) assert.equal(t.hidden[task][setup], t.hidden[task].tests, `${task} ${setup} hidden`)
  }
})

test('Cost and value gives round nx cost, wall time and Codex gaps, naming the build behind each; the Quickstart keeps the Balanced multiple', () => {
  assert.ok(section('Quickstart').includes(`about ${BALANCED}× your normal Claude Code usage in Balanced`), 'Quickstart Balanced multiple')
  const quick = section('Cost and value')
  assertIncludes(quick, [`about ${BALANCED}× your normal Claude Code usage in Balanced`], 'Cost and value')
  // The table: one row per task size, naming the build nearest to 0.6.0 there (v0.5.1 on h8, the release candidate on h9 and h10).
  const rows = [
    `| Small fix | ${times(c.h8.baseSolo)} | ${times(w.h8.baseSolo)} | ${signed(baseSolo('h8'))} | ${q.h8.groups} | Codex | 0.5.1 |`,
    `| Single-area task | ${times(c.h9.teamSolo)} | ${times(w.h9.teamSolo)} | ${signed(q.h9.teamSolo)} | ${q.h9.groups} | Codex | release candidate |`,
    `| Multi-area task | ${times(c.h10.teamSolo)} | ${times(w.h10.teamSolo)} | not quoted (a flagged run in each group) | ${q.h10.groups} | Codex | release candidate |`,
  ]
  assertIncludes(quick, rows, 'Cost and value table')
  assert.ok(section('Quickstart').includes(`${times(c.h10.teamSolo)} usage and ${times(w.h10.teamSolo)} wall time on round nx's multi-area task`), 'Quickstart multi-area cost')
  assert.ok(section('Quickstart').includes('an equal-weight average over a small, a single-area and a multi-area task'), 'Quickstart says what the 7× averages')
  assert.ok(quick.toLowerCase().includes(MAX_LABEL), 'Cost and value Max label')
  // h10's 2 groups each hold a run the mode check flagged, so its quality gaps are not quoted (docs/launch-copy.md).
  assert.ok(!quick.includes(signed(q.h10.teamSolo)), 'no h10 quality gap in Cost and value')
})

test('the Results round nx paragraph names the setups, the judge, the bars, the revert and the unmeasured release', () => {
  assertIncludes(nxBlock, [
    '**solo** is plain Claude Code (plugin off)', '**base** is section-team v0.5.1', '**team** is v0.6.0-rc.1, which added a direct tier (L1) for small fixes',
    `Tasks h8 (a small fix, ${q.h8.groups} groups), h9 (single-area, ${q.h9.groups}) and h10 (multi-area, ${q.h10.groups}) were written by Claude agents that week`,
    'one judge, Codex, scored every group blind (five-dimension means)',
    `L1 met its cost bar (${times(c.h8.teamBase)} base on h8) and missed its quality bar (team - base ${signed(Q1.gap)}, 95% CI [${signed(r2(Q1.lo))}, ${signed(r2(Q1.hi))}] over ${Q1.n} groups; bar at least ${Q1.reading.match(/at least (-?\d+\.\d+)/)[1]})`,
    'pre-registered in the public tag `nx-freeze`', 'no round measured that exact build',
    "The nearest figures for 0.6.0 are base on h8 and team on h9 and h10, where L1 did not fire; h10's quality is not quoted",
    'Gaps against solo are reported, with no pre-set bar.', 'Every setup passed every hidden test',
    '[docs/benchmark-nx-2026-11.md](docs/benchmark-nx-2026-11.md)', '[`bench/data/nx/`](bench/data/nx/)',
  ], 'Results round nx')
  assert.ok(!nxBlock.includes(signed(q.h10.teamBase)), 'no h10 quality gap in Results')
  assert.ok(!/lowers quality|\bproves\b/i.test(readme), 'no "lowers quality" or "proves"')
})

test('the Modes table labels Balanced from round nx and Max with the not re-measured text', () => {
  const modes = section('Modes')
  assertIncludes(modes, [
    `| Balanced · ~${BALANCED}× avg, 12–14× multi-area | Round nx (reported, ${runsPerSetup('h8') + runsPerSetup('h9') + runsPerSetup('h10')} runs per setup): v0.6.0-rc.1 at ${times(c.equal.teamSolo)} plain Claude Code, three tiers weighted equally; estimated ${times(ESTIMATE)} with v0.5.1's h8 in place of the reverted L1. |`,
    '| Max · ~10× usage |',
  ], 'Modes')
  assert.ok(modes.toLowerCase().includes(MAX_LABEL), 'Modes Max label')
  assert.ok(!/~5×|about 5×/.test(readme), 'no old Balanced label')
})

// Typed numbers: money, multiples, signed or plain decimals, percentages and thousands. Versions (0.6.0, v0.5.1) are skipped.
const PATTERNS = { usd: /\$\d+\.\d{2}/g, x: /(?<![\w.])\d+(?:\.\d+)?×/g, pct: /(?<![\w.])\d+(?:\.\d+)?%/g, k: /(?<![\w.,])\d{1,3}(?:,\d{3})+(?!\d)/g, n: /(?<![\w.$])[+-]?\d+\.\d+(?![\d.×%])/g }
const numbersIn = text => Object.entries(PATTERNS).flatMap(([type, re]) => (text.match(re) ?? []).map(token => ({ type, token, key: `${type}:${Number(token.replace(/[$×%,]/g, ''))}` })))
const sentencesOf = text => text.split(/(?<=[.!?])\s+|\n/)

test('every number the README prints for round nx is in the recompute output, the bars file or derived from them', () => {
  const allowed = new Set(numbersIn(norm(linesOf(t).join('\n'))).map(n => n.key))
  for (const task of ['h8', 'h9', 'h10']) {
    allowed.add(`n:${baseSolo(task)}`)
    for (const peak of Object.values(t.mainPeak[task])) allowed.add(`k:${peak}`)
  }
  // pct:95 is the level of the bars' interval (bench/bars-common.mjs), printed as "95% CI".
  // The Balanced label's 12–14× rounds round nx's multi-area 12.40× (release candidate) and 14.17× (v0.5.1).
  for (const key of ['pct:95', `x:${Math.round(c.h10.baseSolo)}`, `x:${BALANCED}`, `x:${ESTIMATE}`, `x:${reported('h9').costRatio}`, `n:${r2(Q1.lo)}`, `n:${r2(Q1.hi)}`, `n:${Number(Q1.reading.match(/at least (-?\d+\.\d+)/)[1])}`]) allowed.add(key)
  const tableRows = section('Cost and value').split('\n').filter(line => line.startsWith('| ') && !line.startsWith('| Task size'))
  const nxText = [nxBlock, ...tableRows, ...sentencesOf(readme).filter(s => /\bnx\b|\bh(?:8|9|10)\b|\bL1\b/.test(s))].join('\n')
  const found = numbersIn(nxText)
  assert.ok(found.length >= 20, `round nx numbers found: ${found.length}`)
  assert.deepEqual(found.filter(n => !allowed.has(n.key)).map(n => n.token), [])
})
