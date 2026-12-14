// The Stop hook's notice that a failing final review was followed by builder fixes with no testing re-grade.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { regradeLine } from '../hooks/lib/regrade.mjs'
import { saveSummary } from '../hooks/stop.mjs'

const temps = []
after(() => temps.forEach(dir => rmSync(dir, { recursive: true, force: true })))
const project = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'st-regrade-')))
  temps.push(dir)
  return dir
}
const report = (id, status, changed, quality) => `## REPORT · ${id} · 2026-12-14 10:00\nStatus: ${status}\nJob: x\nChanged: ${changed}\nQuality: ${quality}\n`
const save = (dir, name, text, day = '2026-12-14') => {
  mkdirSync(join(dir, '.team', 'reports', day), { recursive: true })
  writeFileSync(join(dir, '.team', 'reports', day, name), text)
}
const LINE = /final review was not re-graded/
const FAIL = report('testing', 'partial', 'tests/a.test.mjs', '6/10 (reviewer, 2 fix rounds)')
const PASS = report('testing', 'done', 'tests/a.test.mjs', '9/10 (reviewer, 0 fix rounds)')
const FIX = report('backend', 'done', 'src/a.mjs', '8.5/10 (reviewer, 1 fix rounds)')

test('a passing final review, or no review at all, gives no notice', () => {
  const dir = project()
  assert.equal(regradeLine(dir), null)
  save(dir, '100000-backend.md', FIX)
  assert.equal(regradeLine(dir), null)
  save(dir, '100100-testing.md', PASS)
  assert.equal(regradeLine(dir), null)
})

test('a failing final review, fixes, and a later passing testing REPORT gives no notice', () => {
  const dir = project()
  save(dir, '100000-testing.md', FAIL)
  save(dir, '100100-backend.md', FIX)
  save(dir, '100200-testing.md', PASS)
  assert.equal(regradeLine(dir), null)
})

test('a failing final review followed by fixes and no testing re-grade gives the notice', () => {
  const dir = project()
  save(dir, '100000-testing.md', FAIL)
  save(dir, '100100-backend.md', FIX)
  assert.match(regradeLine(dir), LINE)
  save(dir, '100200-testing.md', report('testing', 'partial', 'none', '6/10 (reviewer, 2 fix rounds)'))
  assert.equal(regradeLine(dir), null, 'a second failing review did re-grade the fixes')
  save(dir, '100300-frontend.md', report('frontend', 'done', 'src/b.tsx', '9/10 (reviewer, 0 fix rounds)'))
  assert.match(regradeLine(dir), LINE, 'fixes after the second review are not graded')
  save(dir, '100400-testing.md', PASS)
  assert.equal(regradeLine(dir), null)
})

test('reports before the previous summary are not read, and a done review under the pass mark fails', () => {
  const dir = project()
  save(dir, '100000-testing.md', report('testing', 'done', 'none', '7/10 (reviewer, 2 fix rounds)'))
  save(dir, '100100-backend.md', FIX)
  assert.match(regradeLine(dir), LINE)
  save(dir, '100200-supervisor-summary.md', '## Team summary\n')
  assert.equal(regradeLine(dir, join(dir, '.team', 'reports', '2026-12-14', '100200-supervisor-summary.md')), null)
})

test('saving the Team summary says the line, and still saves the summary', () => {
  const dir = project()
  save(dir, '100000-testing.md', FAIL)
  save(dir, '100100-backend.md', FIX)
  const said = []
  const file = saveSummary({ cwd: dir, last_assistant_message: '## Team summary\n- backend done\n' }, new Date(2026, 11, 14, 11, 0, 0), {}, line => said.push(line))
  assert.notEqual(file, null)
  assert.equal(said.length, 1)
  assert.match(said[0], LINE)
})

test("the pass mark is the project mode's: a done testing REPORT at 8/10 passes in Balanced and fails in Max", () => {
  const EIGHT = report('testing', 'done', 'tests/a.test.mjs', '8/10 (reviewer, 2 fix rounds)')
  const balanced = project()
  save(balanced, '100000-testing.md', EIGHT)
  save(balanced, '100100-backend.md', FIX)
  assert.equal(regradeLine(balanced), null, 'Balanced (no mode file): 8 is a pass')
  const max = project()
  mkdirSync(join(max, '.team'), { recursive: true })
  writeFileSync(join(max, '.team', 'mode.json'), '{"mode":"max"}')
  save(max, '100000-testing.md', EIGHT)
  save(max, '100100-backend.md', FIX)
  assert.match(regradeLine(max), LINE, 'Max: 8 is under the pass mark of 9')
  save(max, '100200-testing.md', PASS)
  assert.equal(regradeLine(max), null, 'a 9/10 re-grade passes Max')
  assert.match(regradeLine(balanced, null, 9), LINE, 'the pass mark can be passed in')
})
