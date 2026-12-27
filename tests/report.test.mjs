import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sectionIdFromType, extractReport, parseReport, reportHead, SECTION_IDS, changedPaths, changesCode, changesFiles, needsGate, failsGate, PASS_OVERALL } from '../hooks/lib/report.mjs'
import { GATES } from '../hooks/lib/mode.mjs'
import { LONG_RUNS, assertReadsFast } from './long-runs.mjs'

const CLEAN = `Some work notes first.

## REPORT · backend · 2026-10-12 14:32
Status:       done
Job:          Build /api/login
Changed:      src/api/login.ts
Tests:        8 ran, 8 passed
Coordination: frontend → agreed {token, user}
Helpers used: sonnet ×2 (tests)
Problems:     none
Next:         rate limiting
`

test('section id comes only from section-team: prefixed types', () => {
  assert.equal(sectionIdFromType('section-team:frontend'), 'frontend')
  assert.equal(sectionIdFromType('ai-llm'), null)
  assert.equal(sectionIdFromType('security'), null)
  assert.equal(sectionIdFromType('section-team:nope'), null)
  assert.equal(sectionIdFromType('section-team:'), null)
  assert.equal(sectionIdFromType('section-team:data-scientist'), 'data-scientist')
  assert.equal(sectionIdFromType('section-team:plan-advisor'), 'plan-advisor')
  assert.equal(sectionIdFromType('general-purpose'), null)
  assert.equal(sectionIdFromType(''), null)
  assert.equal(sectionIdFromType(undefined), null)
  assert.equal(SECTION_IDS.length, 13)
})

test('the scout, coder and reviewer helpers are not sections', () => {
  assert.equal(sectionIdFromType('section-team:reviewer'), null)
  assert.equal(sectionIdFromType('section-team:scout'), null)
  assert.equal(sectionIdFromType('section-team:coder'), null)
})

test('extracts the block from the heading to the end', () => {
  const block = extractReport(CLEAN)
  assert.ok(block.startsWith('## REPORT · backend'))
  assert.ok(!block.includes('work notes'))
  assert.ok(block.endsWith('Next:         rate limiting\n'))
})

test('no REPORT heading gives null', () => {
  assert.equal(extractReport('all done, no report'), null)
  assert.equal(extractReport(undefined), null)
})

test('handles CRLF, bold labels and a markdown fence', () => {
  const messy = '```markdown\r\n### REPORT · testing\r\n**Status:** Partial — 2 failing\r\n- **Job:** auth tests\r\n**Helpers used:** haiku ×1\r\n```\r\nthanks'
  const block = extractReport(messy)
  assert.ok(block.startsWith('### REPORT · testing'))
  assert.ok(!block.includes('```'))
  assert.ok(!block.includes('thanks'))
  assert.ok(!block.includes('\r'))
  const r = parseReport(block)
  assert.equal(r.status, 'partial')
  assert.equal(r.job, 'auth tests')
  assert.equal(r.helpers, 'haiku ×1')
})

test('parses every field and normalises status', () => {
  const r = parseReport(extractReport(CLEAN))
  assert.deepEqual(r, {
    status: 'done', job: 'Build /api/login', changed: 'src/api/login.ts', tests: '8 ran, 8 passed',
    coordination: 'frontend → agreed {token, user}', helpers: 'sonnet ×2 (tests)', problems: 'none', next: 'rate limiting', quality: null,
  })
})

test('missing fields stay empty strings', () => {
  const r = parseReport('## REPORT · docs\nStatus: blocked | waiting on backend\n')
  assert.equal(r.status, 'blocked')
  assert.equal(r.job, '')
  assert.equal(parseReport(undefined).status, '')
})

test('status survives punctuation, backticks and emoji around the word', () => {
  for (const [raw, want] of [['blocked.', 'blocked'], ['`blocked`', 'blocked'], ['⚠ partial', 'partial'], ['❌ blocked', 'blocked'], ['**Partial** — 2 failing', 'partial'], ['DONE', 'done'], ['✅ done', 'done']]) {
    assert.equal(parseReport(`## REPORT · docs\nStatus: ${raw}\n`).status, want, raw)
  }
  assert.equal(parseReport('## REPORT · docs\nStatus: shipped\n').status, 'shipped')
})

// wrong implementation: a status word taken from the inside of a longer word, or from words that deny it, so a done REPORT passes for blocked and its grade
// is never checked; a match on whole words only, so "partially done" counts as done; or "was done" read as a done that is denied, so the word after it counts
test('a status word counts only where it starts a word and nothing right before it denies it', () => {
  for (const [raw, want] of [
    ['unblocked, done', 'done'], ['un-blocked, done', 'done'], ['Unblocked; DONE', 'done'],
    ['not blocked, done', 'done'], ['no longer blocked, done', 'done'], ['Not  `blocked`: done', 'done'], ["isn't blocked any more, done", 'done'],
    ['nothing blocked, all done', 'done'], ['not blocked, not partial, done', 'done'], ['not done, blocked', 'blocked'],
    ['partially done', 'partial'], ['ungraded (work done)', 'ungraded'], ['partial, tests done', 'partial'], ['_blocked_', 'blocked'],
    ['done, not blocked', 'done'], ['no, blocked', 'blocked'], ['cannot go on — blocked', 'blocked'],
    ['isn’t blocked, done', 'done'], ['neither blocked nor partial, done', 'done'], ['previously blocked, now done', 'done'],
    ['was `blocked`, done', 'done'], ['tests were partial, done now', 'done'], ['without partial work, done', 'done'],
    ['the migration was done, partial index included', 'done'], ['both endpoints were `done`; blocked users cannot log in', 'done'],
    ['neither blocked nor partial, everything was done', 'done'], ['was done, now blocked', 'done'], ['previously done, now blocked', 'blocked'],
    ['minor blocked, done', 'blocked'], ['blocked, was done', 'blocked'],
  ]) {
    assert.equal(parseReport(`## REPORT · docs\nStatus: ${raw}\n`).status, want, raw)
  }
  for (const raw of ['unblocked', 'not blocked', 'no longer blocked', 'not partial']) {
    const report = parseReport(`## REPORT · backend\nStatus: ${raw}\nChanged: src/api.mjs\n`)
    assert.equal(needsGate(report), true, raw)
  }
})

// wrong implementation: a section that says only what it was before read as one that claims done, so it is sent back for a grade
test('a status that holds nothing but a word denied by neither, nor, without, previously, was or were is read as that word', () => {
  for (const [raw, want] of [
    ['previously blocked', 'blocked'], ['the deploy was blocked', 'blocked'], ['tests were partial', 'partial'], ['neither blocked nor partial', 'blocked'],
    ['not blocked, was partial', 'partial'], ['without done', 'done'],
  ]) {
    assert.equal(parseReport(`## REPORT · docs\nStatus: ${raw}\n`).status, want, raw)
  }
})

test('heading is matched case-insensitively', () => {
  for (const heading of ['## Report · docs', '## report · docs', '### REPORT']) {
    const block = extractReport(`notes\n${heading}\nStatus: done\n`)
    assert.ok(block?.startsWith(heading), heading)
  }
  assert.equal(extractReport('## Reporting is hard\nStatus: done\n'), null)
})

test('the last REPORT heading wins', () => {
  const text = '## REPORT · backend\nStatus: partial\nJob: first try\n\nretrying...\n\n## REPORT · backend\nStatus: done\nJob: second try\n'
  const block = extractReport(text)
  assert.ok(block.startsWith('## REPORT · backend\nStatus: done'))
  assert.ok(!block.includes('first try'))
  assert.equal(parseReport(block).job, 'second try')
})

const FULL = '## REPORT · backend\nStatus: done\nJob: api\nChanged: src/x.mjs\nQuality: 9/10 (reviewer, 0 fix rounds)\n'

// wrong implementation: the last heading taken whatever stands under it, so a heading for notes hides the REPORT above it
test('a later heading with no Status, Changed or Quality under it does not take the place of the REPORT, and its text stays in the block', () => {
  for (const [name, after] of Object.entries({
    'words only': '## Report notes\nThe endpoint is in place.\n',
    'another field': '## REPORT, continued\nNext: rate limiting\nR4: src/x.mjs:42\n',
    'a field with no value': '## Report notes\n**Status:**\nChanged:\n- the cart page\n',
    'a field after the code fence that holds the heading': '```\n## Report notes\n```\nStatus: fine\n',
    'two such headings': '## Report notes\nfine\n### Report log\nfine\n',
  })) {
    const text = `Two lines of notes.\n\n${FULL}\n${after}`
    assert.equal(extractReport(text), `${FULL}\n${after}`, name)
    assert.equal(reportHead(text), 'Two lines of notes.', name)
    const { status, changed, quality } = parseReport(extractReport(text))
    assert.deepEqual({ status, changed, quality }, { status: 'done', changed: 'src/x.mjs', quality: 9 }, name)
  }
})

test('of two REPORTs the last one counts, whichever of Status, Changed or Quality it gives, and so does the one below a quoted template', () => {
  for (const last of [
    FULL.replace('9/10', '7/10'), '## REPORT\nStatus: partial\n', '### Report · api\n**Changed:** none\n', '## report\r\n- quality: 8/10\r\n',
    '```\n## REPORT\nStatus: blocked\n```\n',
  ]) {
    const lf = last.replace(/\r\n/g, '\n')
    assert.equal(extractReport(`${FULL}\n${last}`), lf.replaceAll('```\n', ''), last)
  }
  const template = '## REPORT · <section>\nStatus:       done | partial | blocked | ungraded\nChanged:      <files, or "none">\nQuality:      <overall>/10\n'
  for (const quoted of [template, `\`\`\`\n${template}\`\`\`\n`]) assert.equal(extractReport(`${quoted}\n${FULL}`), FULL)
})

test('with no Status, Changed or Quality line under any heading, the last heading counts', () => {
  assert.equal(extractReport('notes\n## REPORT · backend\nall done\n'), '## REPORT · backend\nall done\n')
  assert.equal(reportHead('notes\n## REPORT · backend\nall done\n'), 'notes')
  assert.equal(extractReport('Status: done\n## REPORT\nJob: one\n\n## Report notes\nJob: two\n'), '## Report notes\nJob: two\n')
  assert.equal(reportHead('## REPORT\nJob: one\n\n## Report notes\nJob: two\n'), '## REPORT\nJob: one')
})

test('keeps fenced code blocks inside the report', () => {
  const text = '## REPORT · backend\nStatus: partial\nProblems:\n```js\nconst x = 1\n```\nNext: deploy\n'
  const block = extractReport(text)
  assert.ok(block.includes('```js\nconst x = 1\n```\n'))
  assert.ok(block.includes('Next: deploy'))
  assert.equal(parseReport(block).next, 'deploy')
})

const LOGGED = '## REPORT · backend\nStatus: done\nChanged: src/x.mjs\nTests: 3 ran, 1 log\n'
const GRADED = 'Quality: 9/10 (reviewer, 0 fix rounds)\nNext: none\n'

// wrong implementation: the first fence line taken for the end of the REPORT, so the Quality line under a log is lost; or the last fence line, so the text
// after the REPORT is read as part of it; or an inner block told by its language word alone, though a log often has none
test('a REPORT in a code fence goes on past a fenced block in it and ends at its own closing fence', () => {
  for (const [name, open, log, close] of [
    ['a log with a language', '```', '```text\nok 1\n```\n', '```'],
    ['a plain log', '```', '```\nok 1\n```\n', '```'],
    ['a plain log in a fence with a language', '```markdown', '```\nok 1\n```\n', '```'],
    ['two plain logs in a row', '```', '```\nok 1\n```\n\n```\nok 2\n```\n', '```'],
    ['a plain log and one with a language', '```', '```\nok 1\n```\n```js\nok 2\n```\n', '```'],
    ['a log in a longer fence', '````', '```\nok 1\n```\n', '````'],
    ['a log in tildes', '```', '~~~\nok 1\n~~~\n', '```'],
    ['a log in tildes that is not closed', '```', '~~~\nok 1\n', '```'],
    ['a code span on a line of its own', '```', '```npm test```\n', '```'],
    ['a log with a language that holds nothing', '```', '```text\n\n```\n', '```'],
  ]) {
    for (const after of ['', 'thanks\n', 'Job: none\n', '\n```\nok 3\n```\nJob: none\n']) {
      const block = extractReport(`Notes.\n${open}\n${LOGGED}${log}${GRADED}${close}\n${after}`)
      assert.equal(block, `${LOGGED}${log}${GRADED}`, `${name}, then ${JSON.stringify(after)}`)
      assert.equal(parseReport(block).quality, 9, name)
    }
  }
})

// wrong implementation: every pair of fence lines skipped as an inner block, so a grade below the REPORT's own fence counts as its Quality line; or the blank
// lines between that fence and the next block taken for a log
test('text after the closing fence of a REPORT is no field of it, save a plain block with a new field that has other text between it and that fence', () => {
  const quoted = `\`\`\`\n${GRADED}\`\`\`\n`
  for (const [report, afters] of [
    [LOGGED, [
      GRADED, `\n${GRADED}`, `thanks\n\`\`\`\nok 1\n\`\`\`\n${GRADED}`, `\`\`\`\nok 1\n\`\`\`\n${GRADED}`,
      `thanks\n\`\`\`yaml\n${GRADED}\`\`\`\n`, `\`\`\`js\nok 1\n\`\`\`\n${GRADED}\`\`\`\nok 2\n\`\`\`\n`,
      quoted, `\n${quoted}`, `\n \t\n${quoted}`, `\n${quoted}\nthanks\n`,
    ]],
    [`${LOGGED}\`\`\`\nok 1\n\`\`\`\n${GRADED}`, ['```\nJob: none\n```\n', '\n```\nJob: none\n```\n']],
  ]) {
    for (const after of afters) assert.equal(extractReport(`\`\`\`\n${report}\`\`\`\n${after}`), report, JSON.stringify(after))
  }
  // the text between the two fences reads like a log of the REPORT, and nothing in it tells which it is
  assert.equal(parseReport(extractReport(`\`\`\`\n${LOGGED}\`\`\`\n\nThe grade:\n\n${quoted}`)).quality, 9)
})

test('parseReport reads the reviewer grade', () => {
  assert.equal(parseReport('## REPORT · backend\nStatus: done\nQuality:      8.5/10 (reviewer, 1 fix rounds)\n').quality, 8.5)
  assert.equal(parseReport('## REPORT · docs\nStatus: done\nQuality: n/a (no code)\n').quality, null)
  assert.equal(parseReport('## REPORT · docs\nStatus: done\n').quality, null)
  // wrong implementation: another count on an n/a line read as a grade, so honest work that needs no review is refused for having none
  for (const quality of ['n/a (docs only; 10/10 links resolve)', 'N/A, 9/10 pages read', '`n/a` (10/10 links)', '_n/a_ (10/10 links)']) {
    assert.equal(parseReport(`## REPORT · docs\nStatus: done\nQuality: ${quality}\n`).quality, null, quality)
  }
  // wrong implementation: an n/a anywhere on the line taken for no grade, so a grade that names an item not scored is lost
  assert.equal(parseReport('## REPORT · backend\nStatus: done\nQuality: 9/10 (reviewer, 1 fix round; security n/a)\n').quality, 9)
  // wrong implementation: n/a read from the start of a longer word, so the grade after it is lost
  assert.equal(parseReport('## REPORT · backend\nStatus: done\nQuality: n/archive 9/10\n').quality, 9)
})

// wrong implementation: a pattern that starts again at each character of a run, or splits a run of spaces in every way, so one long line keeps a reader
// for minutes and the hook that checks the grade is stopped at its time limit
test('a REPORT is read in time in step with its length, whatever long run stands above it, in a label or in the value of a field', () => {
  const block = lines => `## REPORT · backend\n${lines}\n`
  const names = ['Status', 'Job', 'Changed', 'Tests', 'Quality', 'Coordination', 'Helpers used', 'Problems', 'Next']
  const places = {
    'above the REPORT': run => `${run}\n${FULL}`,
    'in a label': run => block(`Job${run}!: api`),
    'before a line separator': run => block(`Job:${run}x\u2028!`),
    'after a fence that holds the REPORT': run => `\`\`\`\n${FULL}\`\`\`${run}\u2028!\n${run}`,
    'before a status word': run => block(`Status: not${run}blocked`),
    ...Object.fromEntries(names.map(name => [`the value of ${name}`, run => block(`${name}:${run}!`)])),
  }
  const readAll = text => {
    const { changed } = parseReport(extractReport(text))
    return [reportHead(text), changesCode(changed), changesFiles(changed), changedPaths(changed)]
  }
  for (const [place, textOf] of Object.entries(places)) for (const run of LONG_RUNS) assertReadsFast(readAll, textOf(run), place)
})

test('changesCode: true only when the Changed line names a non-doc file', () => {
  assert.equal(changesCode('none'), false)
  assert.equal(changesCode(''), false)
  assert.equal(changesCode(undefined), false)
  assert.equal(changesCode('updated the docs'), false)
  assert.equal(changesCode('README.md, docs/guide.md, notes.txt'), false)
  assert.equal(changesCode('src/api.mjs, test/api.test.mjs'), true)
  assert.equal(changesCode('README.md and src\app.ts (new)'), true)
  assert.equal(changesCode('package.json'), true)
})

test('a path under .team/ is the team\'s own record, never a changed file', () => {
  const details = '.team/reports/2026-11-10/120000-testing-details.md'
  for (const changed of [details, `\`${details}\``, `./${details}`, '.team/notes/api.json', `${details}, .team/notes/decisions.md`]) {
    assert.equal(changesCode(changed), false, changed)
    assert.equal(changesFiles(changed), false, changed)
  }
  for (const changed of [`${details}, src/a.mjs`, `src/a.mjs, ${details}`, `src/a.mjs (${details} has the probe log)`]) {
    assert.equal(changesCode(changed), true, changed)
    assert.equal(changesFiles(changed), true, changed)
  }
  assert.equal(changesCode('src/my.team/a.mjs'), true)
  // a line that names .team/ paths counts only the other files it names: tags, connectors and notes beside them are no change
  for (const changed of ['.team/notes/auth.md (new), .team/notes/INDEX.md', '.team/notes/a.md and .team/notes/b.md', '`.team/notes/api.md` (new), `.team/notes/INDEX.md` (one line)', `${details} — logged the spec reading`, `none (${details})`, ` , ${details} ,`, '.team/notes/café-menu.md', '.team/notes/会议.md, .team/notes/INDEX.md']) assert.equal(changesFiles(changed), false, changed)
  for (const changed of [`README.md (new), ${details}`, `${details}; Dockerfile`]) assert.equal(changesFiles(changed), true, changed)
  // a code path joined to a .team/ path by a character no path holds still counts
  for (const changed of [`${details}|src/server.mjs`, '.team/notes/d.md<br>src/server.mjs', 'docs/.team/x.md+src/server.mjs', 'src/server.mjs|lib/.team/x.md']) {
    assert.equal(changesCode(changed), true, changed)
    assert.equal(changesFiles(changed), true, changed)
  }
})

test('reportHead: the trimmed text above the last REPORT heading, CRLF as LF; null without a heading', () => {
  assert.equal(reportHead(CLEAN), 'Some work notes first.')
  assert.equal(reportHead('  one\r\ntwo  \r\n\r\n## REPORT · backend\r\nStatus: done\r\n'), 'one\ntwo')
  assert.equal(reportHead('## REPORT · backend\nStatus: partial\n\nretrying\n\n## REPORT · backend\nStatus: done\n'), '## REPORT · backend\nStatus: partial\n\nretrying')
  assert.equal(reportHead('## REPORT · backend\nStatus: done\n'), '')
  assert.equal(reportHead('all done, no report'), null)
  assert.equal(reportHead(undefined), null)
})

test('needsGate: changed code without a reviewer grade, unless the section is blocked', () => {
  const report = (changed, quality, status = 'done') => parseReport(`## REPORT · backend\nStatus: ${status}\nChanged: ${changed}\n${quality === undefined ? '' : `Quality: ${quality}\n`}`)
  assert.equal(needsGate(report('src/api.mjs')), true)
  assert.equal(needsGate(report('src/api.mjs', 'n/a (no code)')), true)
  assert.equal(needsGate(report('src/api.mjs', 'n/a (10/10 links resolve)')), true)
  assert.equal(needsGate(report('src/api.mjs', '8.5/10 (reviewer, 1 fix rounds)')), false)
  assert.equal(needsGate(report('src/api.mjs', '6/10 (reviewer, 2 fix rounds)', 'partial')), false)
  assert.equal(needsGate(report('src/api.mjs', 'not graded: reviewer unavailable', 'partial')), false)
  assert.equal(needsGate(report('src/api.mjs', undefined, 'blocked')), false)
  assert.equal(needsGate(report('none')), false)
  assert.equal(needsGate(report('README.md')), false)
})

test('failsGate: a done REPORT that changed code with a grade under the pass mark', () => {
  const report = (changed, quality, status = 'done') => parseReport(`## REPORT · frontend
Status: ${status}
Changed: ${changed}
Quality: ${quality}
`)
  assert.equal(PASS_OVERALL, 8)
  assert.equal(failsGate(report('public/app.js', '7/10 (reviewer, 1 fix round; second grade not run)')), true)
  assert.equal(failsGate(report('public/app.js', '7.9/10 (reviewer, 0 fix rounds)')), true)
  assert.equal(failsGate(report('public/app.js', '8/10 (reviewer, 1 fix round)')), false)
  assert.equal(failsGate(report('public/app.js', '8.4/10 (reviewer, 0 fix rounds)')), false)
  assert.equal(failsGate(report('public/app.js', '6/10 (reviewer, 2 fix rounds)', 'partial')), false)
  assert.equal(failsGate(report('public/app.js', '5/10 (reviewer)', 'blocked')), false)
  assert.equal(failsGate(report('README.md', '7/10 (reviewer)')), false)
  assert.equal(failsGate(report('public/app.js', 'n/a (no code)')), false)
})

test('the Quality grade is the first X/10 on the line, so a grade history must start with the final grade', () => {
  const report = quality => parseReport(`## REPORT · backend
Status: done
Changed: src/api.mjs
Quality: ${quality}
`)
  assert.equal(report('8.5/10 (reviewer, 1 fix round; first grade 6/10)').quality, 8.5)
  assert.equal(failsGate(report('8.5/10 (reviewer, 1 fix round; first grade 6/10)')), false)
  assert.equal(failsGate(report('6/10 -> 8.5/10 (reviewer, 1 fix round)')), true)
})

test('parseReport recognises Status: ungraded, an honest way out of the gate', () => {
  const r = parseReport('Status: ungraded — no Agent tool\nChanged: a.mjs\nQuality: n/a')
  assert.equal(r.status, 'ungraded')
  assert.equal(needsGate(r), false)
  assert.equal(failsGate(r), false)
  for (const raw of ['`ungraded`', '⚠ ungraded', '**Ungraded** — no Agent tool', 'UNGRADED']) {
    assert.equal(parseReport(`## REPORT · backend\nStatus: ${raw}\n`).status, 'ungraded', raw)
  }
  assert.equal(failsGate(parseReport('Status: ungraded\nChanged: a.mjs\nQuality: 5/10 (reviewer)'), 9), false)
})

test('failsGate takes the mode pass mark, Balanced by default', () => {
  const report = (quality, status = 'done') => parseReport(`## REPORT · frontend
Status: ${status}
Changed: public/app.js
Quality: ${quality}
`)
  assert.equal(PASS_OVERALL, GATES.balanced.passOverall)
  assert.equal(failsGate(report('8/10 (reviewer, 1 fix round)')), false)
  assert.equal(failsGate(report('8/10 (reviewer, 1 fix round)'), 8), false)
  assert.equal(failsGate(report('8/10 (reviewer, 1 fix round)'), 9), true)
  assert.equal(failsGate(report('8.9/10 (reviewer)'), 9), true)
  assert.equal(failsGate(report('9/10 (reviewer)'), 9), false)
  assert.equal(failsGate(report('5/10 (reviewer)', 'partial'), 9), false)
})
