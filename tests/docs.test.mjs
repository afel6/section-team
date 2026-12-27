import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MODE_LABELS } from '../hooks/lib/mode.mjs'
import { HEAD_CONTEXT_LIMIT } from '../hooks/lib/head-context.mjs'
import { userExtraFile } from '../scripts/assign-skill.mjs'
import { MODEL } from '../scripts/gen-agents.mjs'

const CLAIM_WORDS = /\b(sav(?:e|es|ed|ing|ings)|cheaper|cuts? cost|half|better code|higher quality|better quality|improv(?:es|ed)|reduces|lower cost|costs? less|much less|fewer tokens)\b|\d\s*%/i

const DISCLAIMED = /\b(?:not|never|none|no|isn['’]t)\b(?: \w+){0,3} measured|unmeasured/i

const STALE_COST_MULTIPLE = /(?<![\d.])3\.6\s*(times|×|x)/i

const assertIncludes = (text, needles, label) => {
  for (const needle of needles) assert.ok(text.includes(needle), `${label} missing ${needle}`)
}

// Sentences that make a saving or quality claim without saying it is unmeasured.
const claimSentences = text => text.split(/(?<=[.!?])\s+|\n/).filter(s => CLAIM_WORDS.test(s) && !DISCLAIMED.test(s))

// The round-by-round results moved out of the README into this file.
const RESULTS_DOC = 'docs/benchmark-p1-hq-fx-2026-11.md'

// The solo baseline of rounds 1-17, the held-out round and the p1 rounds on the main test machine; the mode round's was plain Claude Code.
const BASELINE = "Claude Code with the author's setup (plugin off; their CLAUDE.md and other plugins on)"
// The solo row label of rounds whose machine setup was not recorded (hq, fx and the second machine's p1 rounds).
const UNRECORDED = 'Solo (plugin off; machine setup not recorded)'
const FABLE_NOTE = 'Fable also planned and reviewed some of the fixes it judged.'
// The README's Platform readiness section moved here.
const LONG_DOC = 'docs/long-sessions.md'
// The README's routing, report, Max, mode-file, board and section details moved here.
const HOW_DOC = 'docs/how-it-works.md'
// The benchmark harness and its raw data left the plugin; the docs link them at the last commit that held them.
const REPO_URL = 'https://github.com/afel6/section-team'
const HARNESS_COMMIT = '495874dbe1999e1d786e4850f66a5aad5241729a'
const HARNESS_TREE = `${REPO_URL}/tree/${HARNESS_COMMIT}/bench`
// The doc link to a bench/ folder as the docs write it: the folder as its text, the pinned tree as its target.
const benchLink = folder => `[\`bench/${folder}\`](${HARNESS_TREE}/${folder})`
// The same for one file of bench/.
const benchFileLink = file => `[\`bench/${file}\`](${REPO_URL}/blob/${HARNESS_COMMIT}/bench/${file})`
// The README's length target.
const README_MAX_WORDS = 3000
const wordsOf = text => text.split(/\s+/).filter(word => word !== '').length

const read = path => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8').replaceAll('\r\n', '\n')

test('the claim check catches claim words and accepts a disclaimed sentence', () => {
  for (const claim of ['It will save money.', 'Tokens were saved.', 'Quality improved.', 'It reduces the bill.', 'You get lower cost.', 'You get better quality.', 'It uses much less.']) {
    assert.equal(claimSentences(claim).length, 1, `not caught: ${claim}`)
  }
  assert.deepEqual(claimSentences('Any saving in real use has not been measured.'), [])
  assert.deepEqual(claimSentences('Saving is unmeasured.'), [])
  for (const ok of ['The saving is never measured.', 'No saving was measured.', 'The saving is not yet measured.', 'The saving: none measured.', 'The saving isn’t measured.', "The saving isn't measured."]) {
    assert.deepEqual(claimSentences(ok), [], `not accepted: ${ok}`)
  }
})

test('the stale cost multiple pattern matches 3.6 times, 3.6× and 3.6x but not 13.6 times', () => {
  for (const stale of ['3.6 times', '3.6×', '3.6x']) assert.ok(STALE_COST_MULTIPLE.test(stale), `not caught: ${stale}`)
  assert.ok(!STALE_COST_MULTIPLE.test('13.6 times'))
})

test('the README opens with the cost and the gain, and the results doc keeps the measured cost ranges and the round 17 label', () => {
  const readme = read('README.md')
  const results = read(RESULTS_DOC)
  for (const text of [readme, results]) assert.ok(!STALE_COST_MULTIPLE.test(text), 'no stale 3.6 multiple')
  const quickstart = readme.split('\n## Quickstart\n')[1].split('\n## ')[0]
  assertIncludes(quickstart, ['about 7× your normal Claude Code usage in Balanced', '/plugin install section-team --marketplace afel6/section-team', '/team mode off', 'claude plugin disable section-team@section-team', 'claude plugin uninstall section-team@section-team'], 'Quickstart')
  const costValue = readme.split('\n## Cost and value\n')[1].split('\n## ')[0]
  assertIncludes(costValue, ['about 7× your normal Claude Code usage in Balanced', 'in Max, about 10× on 0.3.0-era rounds (up to 13.0× on the platform-sized p1 task), not re-measured for 0.6.0, which changes Max too (its default rules now yield to project rules, builders carry a safety rule, and the supervisor asks before MCP writes and blocked commands', 'blind judges scored the plugin\'s code higher, the largest part (42-44% in the mode round) for bigger test suites'], 'Cost and value')
  assertIncludes(readme, ['Lean, the third, was removed in 0.3.0', '| Picker label | Usage behind the label | Reviewer gate |'], 'README')
  const needles = ['about 2.2 to 5.2 times', 'about 7.5 to 9.7 times in Max', 'section-team (round 17)', 'with tests the largest part of the gap (42 to 44% in the mode round)', 'depending on the tasks and the setup', 'mode round only', 'Lean 4.5, Balanced 7.0 and Max 13.4 times plain Claude Code', "plugin off, author's setup"]
  assertIncludes(results, needles, 'results doc')
  assert.ok(!readme.includes('cleaner, better-tested and more robust'))
})

test('the README mode table shows the picker labels, with no measured date', () => {
  const readme = read('README.md')
  for (const mode of ['balanced', 'max']) assert.ok(readme.includes(`| ${MODE_LABELS[mode]} |`), mode)
  assert.ok(!readme.includes('(measured 2026-11)'), 'no date in a label')
})

test('the long-sessions doc says the docs section and final review apply in every mode', () => {
  assert.ok(read(LONG_DOC).includes('In every mode the docs section comes after the builders report, and the final review starts the app and drives the critical flows'))
})

test('the README points to the long-sessions doc, which keeps the Platform readiness text', () => {
  const readme = read('README.md')
  assertIncludes(section(readme, 'Long sessions'), ['[docs/long-sessions.md](docs/long-sessions.md)'], 'README pointer')
  assert.ok(section(readme, 'Long sessions').trim().split('\n').length <= 2, 'the pointer is short')
  assert.ok(!readme.includes('**Context guard.**'), 'the details left the README')
  assert.ok(read(LONG_DOC).includes('\n## Platform readiness (0.2.3)\n'), 'heading kept in the doc')
})

test('the long-sessions doc describes the foundation skill, fresh sections and the guard, and what is not measured', () => {
  const readme = read(LONG_DOC)
  assert.ok(read('README.md').includes('testing, docs, the security pass and advisors not counted'), 'README Use keeps the plan-first count')
  assertIncludes(readme, [
    // fresh sections and the shorter tool list
    'section-team:foundation', 'fresh Agent call', `${HEAD_CONTEXT_LIMIT.toLocaleString('en-US')} tokens`, 'builder heads have no project MCP servers', 'they use a CLI, or ask the supervisor',
    // what is measured, and what is not
    'Not measured yet', 'one-off replay of private local transcripts', 'replay itself is not in this repo', '71.8K tokens', '40.0K by default', '32.9K', 'one PC', '24.7K', 'where the difference is large',
    'any saving in real use',
    // brief rules and the foundation trigger
    "Max's security pass is unchanged", 'In Balanced, multi-area work touching auth, payments, uploads or secrets also wakes the security section', 'The p1 rounds ran the brief rules live, and from 0.3.0 on the foundation skill too', 'the grade check and the two-stage harness', 'a new platform or product with two or more builder areas', 'other work with 3 or more builders keeps the short plan',
    // Plan H: the node-http skill, and Max's complex single-area work
    'section-team:node-http', 'In Max, a single-area task with new concurrent writes, protocol framing, auth or crypto also loads it',
    // the two harness files left the plugin
    benchFileLink('tasks/h7.md'), benchFileLink('transcript-cost.mjs'),
    '0.2.3',
  ], 'long-sessions doc')
  assert.ok(!readme.includes('nor its figures') && !readme.includes('the saving in real use'), 'stale unmeasured wording is gone')
  assert.ok(!readme.includes('any work needing 3 or more builders'), 'the foundation skill no longer covers any 3-builder work')
  assert.ok(!readme.includes('the foundation skill and the brief rules have not been run live'), 'the p1 rounds ran them live')
  assert.ok(readme.includes('## Platform readiness'), 'Platform readiness heading missing')
  const claims = readme.split('## Platform readiness')[1]
  assert.deepEqual(claimSentences(claims), [], 'no saving or quality claim before the runs')
})

test('the how-it-works doc describes the saved request, the short hand-back, the resume brief and the Max flow command, with the measured peak', () => {
  const readme = read(HOW_DOC)
  assertIncludes(readme, [
    "Before it says done, the supervisor runs the testing section's one command that prints a PASS or FAIL line per critical flow.",
    'any message you send of 3000 characters or more is saved, with recognised secrets replaced by `[redacted]`, to `.team/reports/<date>/<time>-user-request.md` inside a git repo whose `.team/` folder git ignores',
    'so the supervisor points sections to it instead of re-typing it',
    'in a `-details.md` file there and keep at most 5 short lines above their REPORT',
    'a builder hand-back that claims done with more than 1200 characters above its REPORT is refused (partial, blocked and ungraded are not;'
    + ' PreToolUse and SubagentStop hooks)',
    'A resumed session gets the brief again only when it changed since the session started.',
    "In the p1 measure round the supervisor's chat peaked at 99K to 104K in Balanced and 116K to 123K in Max, against 158K to 168K for solo.",
  ], 'how-it-works doc')
  for (const path of ['README.md', HOW_DOC]) assert.ok(!read(path).includes('the supervisor starts the app itself and drives every critical flow'), `${path}: the old Max flow sentence is gone`)
})

test('the README records the p1 confirm round with its numbers and what is not measured', () => {
  const readme = read(RESULTS_DOC)
  assertIncludes(readme, [
    '**A p1 confirm round (0.3.0, 2026-11-10).**',
    `| ${BASELINE} | $3.53 | 1.0 | 264 | 7.0 | 0 of 4 | 27 min | 149K to 152K |`,
    '| **Balanced (default)** | $17.45 | 4.9 | 262.5 | 8.0 | 0 of 4 | 34 min | 95K to 98K |',
    '| Max | $37.37 | 10.6 | 261 | 8.75 | 4 of 4 | 54 min | 137K to 139K |',
    'Missed: Balanced judged 1.0 above solo again, not 1.5',
    "`new TextDecoder('utf-8')`, which drops a leading byte order mark",
    "Commits 27db531, 44f5d45 and 68ffecb fix these in the sections' rules; the measure round below tests them.",
  ], 'results doc')
  assert.ok(!readme.includes('Their effect on usage is not measured yet.'), 'the unmeasured-usage sentence is gone')
})

test('the README records the p1 measure round with both judges and what is not measured', () => {
  const readme = read(RESULTS_DOC)
  assertIncludes(readme, [
    '**A p1 measure round (0.3.0, 2026-11-11).**',
    `| ${BASELINE} | $4.03 | 1.0 | 264 | 7.0 | 7.0 | 0 of 4 | 8 min | 158K to 168K |`,
    '| **Balanced (default)** | $18.95 | 4.7 | 264 | 8.5 | 9.0 | 2 of 4 | 43 min | 99K to 104K |',
    '| Max | $32.96 | 8.2 | 264 | 8.5 | 8.25 | 2 of 4 | 52 min | 116K to 123K |',
    'Missed: Max judged level with Balanced by Codex and 0.75 below it by Fable, not 0.25 above.',
    'Commit 77edf80 keeps the answer after such a call',
    'checked its Node claims with probes; round tg below measured it.',
  ], 'results doc')
  assert.ok(!readme.includes("fix these in the sections' rules; not measured yet."), 'the confirm round fixes are measured now')
  assert.ok(!readme.includes('checked its Node claims with probes; not measured yet.'), '77edf80 is measured now')
})

test('the README records the p1 rounds tg to ph with both judges, what each measured and what was missed', () => {
  const readme = read(RESULTS_DOC)
  assertIncludes(readme, [
    '**The p1 rounds after the measure round (2026-11-11 to 2026-11-18).**',
    'Rounds tg, th, ti, tj, tk, tl and to ran on the main test machine (16 GB)',
    '| tg, 2026-11-11 | 80ab45a |',
    '| 3.7 | 8.6 | 7.50 / 8.75 / 9.00 | 6.00 / 8.50 / 9.00 | Balanced 1.25 above solo on Codex |',
    "| tk, 2026-11-16 | 70969f0 | nothing: Claude Code's own advisor tool, switched on in the test machine's user settings, reached four runs, so the round was not judged |",
    '| ph, 2026-11-18 | 8713aa3 |',
    'meeting the 1.5 bar on both judges in ti, tj, to and ph; Max was never below Balanced on either judge.',
    '**Round ph in detail (after the 0.3.0 release, 2026-11-18).**',
    `| ${UNRECORDED} | $3.62 | 1.0 | 264 | 7.25 | 6.75 | 0 / 0 of 4 | 9 min | 135K to 145K |`,
    '| **Balanced (default)** | $17.13 | 4.7 | 264 | 8.75 | 8.75 | 1 / 1 of 4 | 36 min | 79K to 88K |',
    '| Max | $36.94 | 10.2 | 264 | 9.25 | 8.75 | 3 / 3 of 4 | 71 min | 114K to 134K |',
    'Not met as written:',
    'this is kept as designed.',
    'None of the judges\' points against the team builds was a missed target.',
    'Codex found both Balanced builds sending a model URL written with other than two slashes before the host to the wrong path',
    "and Node's bare 400 instead of the spec's 405 or 404 for methods Node refuses (CONNECT got no reply at all)",
  ], 'results doc')
  assert.ok(!readme.includes('design weight, not failed spec lines'), 'team defects are not called design weight')
  assert.ok(!readme.includes('Rounds tg to to ran'), 'round names are listed, not "tg to to"')
})

test('the results doc records round hq with both judges and its missed targets', () => {
  const readme = read(RESULTS_DOC)
  assertIncludes(readme, [
    '**A held-out round on three other tasks (hq, 2026-11-19).**',
    `| ${UNRECORDED} | $11.20 | 1.0 | 25 / 47 / 146 | 7.92 | 7.17 | 0 / 0 of 12 | up to 140K |`,
    '| **Balanced (default)** | $58.10 | 5.2 | 25 / 47 / 147 | 8.58 | 8.50 | 0 / 0 of 12 | up to 103K |',
    '| Max | $117.47 | 10.5 | 25 / 47 / 148 | 9.42 | 9.00 | 12 / 12 of 12 | up to 125K |',
    'Missed: Balanced judged 1.33 above solo by Fable but 0.67 by Codex, under the 1.0 bar',
    'Balanced cost 5.2× solo over the three tasks, over 5×',
    'commit 2003125 has it written in place, not measured yet',
  ], 'results doc')
})

test('the README records round fx: the Balanced test-gap fix missed its bar and does not ship', () => {
  const readme = read(RESULTS_DOC)
  assertIncludes(readme, [
    '**A check of one Balanced fix on three new tasks (fx, 2026-11-20).**',
    'Codex 7.83 / 9.08 / 9.08, Fable 6.58 / 8.58 / 8.33',
    '2.93× solo and 1.02× Balanced without it',
    'so the fix does not ship',
  ], 'results doc')
})

test('the README Modes section keeps the p1 and h7 cost ranges, and labels Max on platform work as reported only', () => {
  const modes = howSection('Modes in detail')
  assertIncludes(modes, [
    'in rounds tg to ph Balanced cost 3.4 to 6.0 times and Max 8.4 to 13.0 times solo',
    'Reported only: on hq (2 runs) Max ranked first; in the published p1 data Max led Balanced by 0 to +0.75 at 1.4 to 2.7× its cost and scored below it in pr and tf.',
  ], 'Modes section')
})

test('the results doc links every published round with its recompute command, and the h7 overlap with p1', () => {
  const results = read(RESULTS_DOC)
  assertIncludes(results, [
    'node bench/data/p1/recompute.mjs', 'node bench/data/p1/recompute.mjs ph py', 'node bench/data/hq/recompute.mjs', 'node bench/data/fx/recompute.mjs',
    benchLink('data/hq/'), benchLink('data/fx/'), 'not publicly pre-registered', 'h7 is not fully held out',
    'a reported rescore, not published',
  ], 'results doc')
  assert.ok(!results.includes('raw data not published'), 'every round in the doc now has its raw data')
  const readme = read('README.md')
  assertIncludes(howSection('Earlier rounds and baselines'), [benchLink('data/p1/'), benchLink('data/hq/'), benchLink('data/fx/'), 'shares a requirement word for word with p1'], 'how-it-works earlier rounds (moved from the README)')
  assert.ok(!readme.includes('raw data not published'), 'README: every listed round has its raw data')
})

// Round tg: the second Max final review reads the code instead of probing again, and slices that share nothing are built side by side.
test('the docs say the second Max final review reads the code, and slices that share nothing are built side by side', () => {
  assert.ok(read(HOW_DOC).includes("(the second is not shown the first's REPORT; it reads the code against the spec instead of probing again)"), 'how-it-works Max paragraph (moved from the README)')
  const doc = read(LONG_DOC)
  assert.ok(doc.includes('then builds one slice at a time, or slices that share nothing side by side, with a whole-stack check after each'), 'long-sessions doc')
  assert.ok(!doc.includes('then builds one slice at a time with a whole-stack check after each'), 'old foundation line')
})

test('the long-sessions doc says the guard refuses only finished heads, and what each caller is told', () => {
  const guard = read(LONG_DOC).split('**Context guard.**')[1].split('\n')[0]
  assert.ok(!guard.includes('Any message') && !guard.includes('not to each other'), 'a working head still takes messages')
  assertIncludes(guard, [
    'refuses only a section that has finished', 'still working takes messages',
    'A section or helper whose message is refused is sent to the supervisor (`main`), which starts a fresh section; the supervisor itself is told to start a fresh one pointed at the notes, its REPORT if it left one, and its changed files.',
    'its changed files',
  ], 'guard line')
})

// Real use, 2026-11-11: one process took all the memory of the machine three times; the plugin's guard stops such a run.
test('the README describes the memory guard under Use: what it stops, the limit, the variable, the log, the default and how to turn it off', () => {
  const guard = howSection('Memory guard (opt-in)').split('**Memory guard (opt-in).**')[1]?.split('\n')[0]
  assert.ok(guard, 'no Memory guard entry in how-it-works (moved from the README Use section)')
  assert.ok(section(read('README.md'), 'Use').includes('**Memory guard (opt-in).**'), 'README keeps a pointer')
  assertIncludes(guard, [
    'every 5 seconds', "the session's MCP servers", '`SECTION_TEAM_MEMORY_LIMIT_MB`', 'for example `12288` on a 16 GB machine', '`0` or a value that is not a whole number keeps it off',
    '`.team/tmp/memory-guard.log`', 'It is off by default on every platform',
  ], 'memory guard entry')
})

test('CONTRIBUTING makes no claim and lists the foundation skill and the new hook helpers', () => {
  const text = read('CONTRIBUTING.md')
  assert.deepEqual(claimSentences(text), [], 'no saving or quality claim in CONTRIBUTING')
  assertIncludes(text, [
    'skills/foundation/', 'skills/node-http/', 'skills/alive-web/', 'hooks/lib/head-context.mjs', 'hooks/lib/grade.mjs',
  ], 'CONTRIBUTING')
  assert.ok(!text.includes('(now v0.2.1)'), 'no unpinned version number')
})

test('the README describes the office, walks, names and where names are saved', () => {
  const board = read('README.md').split('\n## Team Board\n')[1].split('\n## ')[0] + howSection('Team Board')
  assertIncludes(board, [
    '/team name <section> <name>', '`/team name <section>` gives back its default name', 'names.json', 'walks', 'strolls', 'advisors',
    'The terminal keeps the text board.',
  ], 'Team Board section')
})

test('the README lists every MCP grant in the agent files, and says no section gets the logged-in Chrome', () => {
  const readme = read('README.md')
  const agents = new URL('../agents/', import.meta.url)
  const grants = new Set()
  for (const file of readdirSync(agents)) {
    const tools = readFileSync(new URL(file, agents), 'utf8').match(/^tools: (.*)$/m)?.[1] ?? ''
    for (const tool of tools.split(', ')) if (tool.startsWith('mcp__')) grants.add(tool)
  }
  assert.ok(grants.size > 0, 'the agent files grant some MCP tools')
  for (const grant of grants) assert.ok(readme.includes(`\`${grant}\``), `README does not list ${grant}`)
  assert.ok(readme.includes('No section gets `mcp__claude-in-chrome__*`'))
})

test('every README uninstall recipe also removes the marketplace, and the Quickstart names the skill search opt-in', () => {
  const { name } = JSON.parse(read('.claude-plugin/marketplace.json'))
  const readme = read('README.md')
  for (const part of ['Quickstart', 'Install']) assert.ok(section(readme, part).includes(`\`claude plugin marketplace remove ${name}\``), part)
  assert.ok(section(readme, 'Quickstart').includes('`SECTION_TEAM_SKILL_SEARCH=1`'), 'Quickstart opt-in')
})

test('the README says how to turn the team off in one project, and that it applies from the next session', () => {
  const modes = section(read('README.md'), 'Install')
  assertIncludes(modes, ['**Turn it off in one project:**', '`/team mode off`', '`{"mode": "off"}`', 'applies from your next session', 'no brief'], 'Modes section')
})

// The text under one ## heading of a markdown file, up to the next ## heading.
const section = (text, heading) => text.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? ''

const howSection = heading => section(read(HOW_DOC), heading)
// The value a source file gives a constant, read as text so the test runs no hook.
const sourceConst = (path, name) => read(path).match(new RegExp(`const ${name} = (.*)`))?.[1]

test('the Quickstart says what you get without overstating it, with the wall time', () => {
  const readme = read('README.md')
  const quickstart = section(readme, 'Cost and value')
  assertIncludes(quickstart, [
    'No meaningful correctness gain has been measured: hidden tests tied in most rounds, the plugin passed fewer in the first three p1 rounds, and at most 2 more of 148 on one hq task (2 runs).',
    'Max took 6 to 12× the wall time in earlier rounds.',
  ], 'Cost and value')
  assertIncludes(howSection('Modes in detail'), ["On seeded near-miss bugs in the mode round, the plugin's own suites caught about as many as solo's: 21 and 19 against 20 of 24 on h6, and all 18 on h5"], 'how-it-works Modes in detail (moved from the README)')
  assert.ok(section(readme, 'Quickstart').includes('no meaningful correctness gain has been measured'), 'Quickstart says it too')
  for (const old of ['never came out ahead', 'mostly tests', 'mostly for its tests']) assert.ok(!readme.includes(old), `old sentence: ${old}`)
})

test('the Needs line at the Quickstart and at Install names the tested CLI, the alias floor, Node, git and the providers', () => {
  const readme = read('README.md')
  assertIncludes(section(readme, 'Install'), [
    '**Needs:** Claude Code 2.1.318 (tested; this release has not been run on an older one, and before 2.1.280 the `opus` alias did not mean Opus 5.5)',
    'Node 20.16+ or 22.3+ and git 2.31+ on PATH (without Node every prompt and matched tool call shows a hook error, and every Agent call is refused)',
    'first-party access to Opus 5.5 (Bedrock, Vertex and Foundry are untested; on Foundry the `opus` alias means Opus 4.6)',
  ], 'Install')
  assert.ok(section(readme, 'Quickstart').includes('**Needs:** Claude Code 2.1.318, Node 20.16+ or 22.3+, git 2.31+ and first-party access to Opus 5.5 ([details](#install))'), 'Quickstart')
  assert.ok(!readme.includes('2.1.275 or later'), 'the untested version floor is gone')
})

test('the README names the model aliases the agent files use, not a pinned Opus 5.5', () => {
  const readme = read('README.md')
  assert.equal(MODEL.builder, 'opus')
  assert.equal(MODEL.advisor, 'opus')
  assertIncludes(readme, ["Sections and the reviewer use the `opus` model alias (they follow your session's Opus version, or the alias default)", '(`opus` has meant Opus 5.5 since Claude Code 2.1.280)'], 'README')
  assert.ok(!readme.includes('sections and the reviewer run on Opus 5.5'), 'old pinned-model sentence')
})

test('What changes says sections skip the global CLAUDE.md, counted from the agent files', () => {
  const agents = new URL('../agents/', import.meta.url)
  const files = readdirSync(agents)
  const omitting = files.filter(file => /^omitClaudeMd: true$/m.test(readFileSync(new URL(file, agents), 'utf8')))
  assert.equal(omitting.length, files.length, 'every agent file omits the global CLAUDE.md')
  assert.ok(sourceConst('scripts/gen-agents.mjs', 'SAFETY').includes('never push, force-push, deploy'), "the builders' safety rule")
  assertIncludes(section(read('README.md'), 'What changes in your sessions'), [
    `**Sections do not see your user rules** (\`~/.claude/CLAUDE.md\`, \`~/.claude/rules\`): \`omitClaudeMd\` in all ${files.length} agent files drops user, project and local CLAUDE.md files and \`~/.claude/rules\`. Sections read the project's CLAUDE.md, AGENTS.md and \`.claude/rules/*.md\` only because their prompt tells them to`,
    'Builders carry their own rule: no push, force-push, deploy or destructive git without your yes.',
  ], 'What changes')
  assert.ok(read('agents/backend.md').includes('Project rules: read and follow whichever of these exist in the project'), 'the section prompt tells sections to read the project rules')
})

test('the off wording says what still runs, when off applies, and how to try the plugin in one project', () => {
  const readme = read('README.md')
  assertIncludes(section(readme, 'What changes in your sessions'), [
    '**In a project set to off,** the hooks still start on every prompt and matched tool call (one git call per prompt)'
    + ' but do almost nothing for the supervisor',
    "a project's first session may already have written `.team/` and the exclude lines",
    'Off applies from your next session, `/clear` or `/compact`. To try the plugin in one project only, install it with `--scope local`.',
  ], 'What changes')
  assert.ok(!readme.includes('none of this happens except the strip'), 'old off sentence')
  for (const name of ['Quickstart', 'Install']) assert.ok(section(readme, name).includes('applies from your next session, `/clear` or `/compact`'), name)
})

// wrong implementation: one sentence for both directions, though the Agent entry and the next message read a project switched back on at once
test('the docs say what holds at once and what waits when the team is switched back on in mid-session, and what session start removes when it is off', () => {
  assertIncludes(section(read('README.md'), 'Install'), [
    '`/team mode balanced` turns it back on: the brief waits for those too, the Agent-call rules hold at once.',
  ], 'README')
  const how = howSection('Modes in detail')
  assertIncludes(how, [
    'the supervisor works almost as without the plugin', "the context guard still holds for the supervisor's messages",
    "in your home folder it still prunes old records and removes this session's own mode record",
    'Turning it off applies from your next session, `/clear` or `/compact` (a resumed session too).',
    "Switched back on in mid-session, both rules hold for the supervisor's Agent calls at once and your messages are checked and saved again " +
      'from the next one, but the brief comes only with your next session, `/clear` or `/compact`.',
    "A builder's hand-back there is still checked, with the marks of the mode the session ran in before the project was switched off, or with Balanced's when" +
      ' the session started with the team off.',
  ], 'how-it-works')
  assert.ok(!how.includes('or back on from off, applies'), 'old sentence')
})

test('the README says where skill assignments and trusted owners live, and how to restore them after an update', () => {
  const readme = read('README.md')
  assert.equal(userExtraFile('~').replaceAll('\\', '/'), '~/.claude/section-team/roster-extra.json')
  assert.ok(read('scripts/trusted-source.mjs').includes("'~/.claude/section-team/trusted-sources.json'"))
  assert.ok(read('scripts/assign-skill.mjs').includes('--reapply'))
  assertIncludes(readme, [
    '`~/.claude/section-team/roster-extra.json`', '`~/.claude/section-team/trusted-sources.json`',
    'after `claude plugin update`, run `node "<plugin root>/scripts/assign-skill.mjs" --reapply`',
  ], 'README')
  assert.ok(!readme.includes('are kept in `scripts/roster-extra.json`'), 'old assignment file')
  assert.ok(!readme.includes('one you listed in `skills/add-skill/trusted-sources.json`'), 'old trusted-owner file')
})

test('the README quotes the board-load line the prompt hook shows, and the off switch without the board', () => {
  const line = sourceConst('hooks/user-prompt-submit.mjs', 'BOARD_LINE')?.match(/^"(.*)"$/)?.[1]
  assert.ok(line, 'BOARD_LINE found in the hook')
  assertIncludes(section(read('README.md'), 'Team Board'), [line, 'tested on Claude Code 2.1.318', 'turn the team off with `{"mode": "off"}` in `.team/mode.json`'], 'Team Board')
})

test('the README says project settings that set the install switch, HOME or USERPROFILE keep installs off, in any letter case', () => {
  const readme = read('README.md')
  assert.ok(sourceConst('hooks/lib/project-settings.mjs', 'HOME_VARS').includes("['HOME', 'USERPROFILE']"))
  const line = "a project's `.claude/settings.json` or `settings.local.json` that sets this variable, `HOME` or `USERPROFILE` (a key in any letter case counts) keeps automatic installs off, with one line saying so"
  assert.ok(section(readme, 'Modes').includes(line), 'Modes')
  assert.ok(section(readme, 'What changes in your sessions').includes('Project settings that set it, `HOME` or `USERPROFILE` keep installs off'), 'What changes')
  for (const old of ['can set environment variables too, this one included', "a project's own `.claude/settings.json` can set it too"]) assert.ok(!readme.includes(old), `old sentence: ${old}`)
})

test('the README says a .team/ plan or last summary git does not ignore is not pointed to', () => {
  assert.ok(sourceConst('hooks/session-start.mjs', 'TEAM_UNIGNORED_LINE').includes('the project is not in git; its plan and last summary were not loaded as instructions'))
  assert.ok(howSection('Reports, notes and long messages').includes(
    'In a project outside git, or one whose `.team/` git does not ignore or tracks (as with `.team/keep-in-git`), session start does not point the supervisor to `.team/notes/plan.md` or the last summary; one line tells you so.'))
})

test('the README describes the hooks as they are now: notices instead of silent allows, refused advisor writes, SIGTERM first, redaction, the slow off poll', () => {
  const readme = read('README.md') + howSection('Memory guard (opt-in)') + howSection('What changes in your sessions, in full')
  const grace = Number(sourceConst('hooks/memory-guard.mjs', 'KILL_GRACE_MS')) / 1000
  assert.equal(sourceConst('hooks/register.tsx', 'OFF_POLL_MS'), '10 * 1000')
  assertIncludes(readme, [
    `(SIGTERM, then SIGKILL if it is still running ${grace} seconds later)`, 'every 10 s in a project set to off while neither board pane is open',
    'if that check itself fails, the write is refused', 'a section transcript the context guard cannot read gets one line too',
    'so does a graded done hand-back', 'with recognised secrets replaced by `[redacted]`',
  ], 'README')
  const docs = [readme, read(HOW_DOC), read(LONG_DOC)].join('\n')
  for (const old of ['allow silently', 'it allows the call if it crashes', 'stops (SIGKILL)', 'If the plugin cannot read the needed files, it allows the message.', 'If the result cannot be read, nothing is refused', 'saved word for word']) {
    assert.ok(!docs.includes(old), `old sentence: ${old}`)
  }
})

test('the README says only the saved long message is redacted, not REPORTs or the supervisor summary', () => {
  for (const hook of ['hooks/subagent-stop.mjs', 'hooks/stop.mjs']) assert.ok(!read(hook).includes('redact'), `${hook} saves its text as written`)
  const files = howSection('What changes in your sessions, in full').split('\n').find(line => line.startsWith('- **Files in each git repo.**')) ?? ''
  assert.ok(files.includes("every section REPORT and the supervisor's summary as written, and any message you send of 3000 characters or more with recognised secrets replaced by `[redacted]`"), 'Files line')
  assert.ok(!files.includes("the supervisor's summary, and any message of 3000 characters or more, with recognised secrets"), 'old sentence calls every saved file redacted')
})

test('the README says an off project saves no report where git does not ignore .team/, and names a committed Max or off mode file', () => {
  assertIncludes(howSection('Modes in detail'), [
    'only where git ignores `.team/`; elsewhere nothing is saved and one line says so',
    'A committed `.team/mode.json` that sets off is named in one line at session start; one that sets Max runs Balanced, with one line, until you choose Max yourself with `/team mode max`.',
  ], 'Modes')
})

// Solo runs that spawned the author's code-reviewer or security-reviewer agent, as the published summary.json files at the
// harness commit count them (bench/data/heldout and the ten round folders of bench/data/p1).
const HELDOUT_REVIEWER_RUNS = '5 of 9'
const P1_REVIEWER_RUNS = '16 of 20'

const sentencesOf = text => text.split(/(?<=[.!?])\s+|\n/)

test('the held-out and p1 baselines are labelled the author\'s setup, with the reviewer counts the published summaries give', () => {
  assertIncludes(howSection('Earlier rounds and baselines'), [
    BASELINE, `${HELDOUT_REVIEWER_RUNS} held-out solo runs and ${P1_REVIEWER_RUNS} solo runs in \`bench/data/p1/\` spawned the author's code-reviewer or security-reviewer agent`,
    'Only the mode round (on a clean machine) and round nx (on a clean profile) used plain Claude Code.', 'For rounds hq, fx, py and ph the machine setup was not recorded',
  ], 'README Results')
  const results = read(RESULTS_DOC)
  assert.equal(results.split('\n').filter(line => line.startsWith(`| ${BASELINE} |`)).length, 4, 'the four main-machine p1 tables')
  assert.equal(results.split('\n').filter(line => line.startsWith(`| ${UNRECORDED} |`)).length, 2, 'the ph and hq tables')
  assert.ok(!results.split('\n').some(line => line.startsWith('| Plain Claude Code (solo)')), 'no solo row is called plain Claude Code')
  assert.ok(read('docs/benchmark-heldout-2026-11.md').includes(BASELINE), 'held-out doc label')
})

test('no sentence about a held-out, p1, hq or fx round calls the baseline plain Claude Code', () => {
  for (const path of ['README.md', RESULTS_DOC, LONG_DOC, HOW_DOC]) {
    const bad = sentencesOf(read(path)).filter(s => /held-out|\bp1\b|\bhq\b|\bfx\b/i.test(s) && s.includes('plain Claude Code'))
    assert.deepEqual(bad, [], path)
  }
  assert.ok(!read('docs/benchmark-heldout-2026-11.md').includes('plain Claude Code'), 'held-out doc')
})

test('the hq paragraph does not call round hq pre-registered', () => {
  const hq = read(RESULTS_DOC).split('\n').filter(line => line.includes('(hq, 2026-11-19)') || line.startsWith('Met: Max scored at least'))
  assert.equal(hq.length, 2, 'the hq paragraphs')
  for (const line of hq) assert.ok(!line.replaceAll('not publicly pre-registered', '').includes('pre-registered'), line.slice(0, 60))
  const bullet = read(HOW_DOC).split('\n').find(line => line.startsWith('- **Round hq'))
  assert.ok(bullet && !bullet.includes('pre-registered'), 'README hq bullet')
})

test('the README says Max is the pick for platform work only as a labelled report', () => {
  const unlabelled = sentencesOf(read('README.md')).filter(s => /stronger pick/i.test(s) && !s.includes('Reported only'))
  assert.deepEqual(unlabelled, [])
})

test('the README p1 bullet gives the judged ranges, the unjudged round and the versions', () => {
  assertIncludes(howSection('Earlier rounds and baselines') + section(read('README.md'), 'Results'), [
    "Balanced judged 1.0 to 1.75 above solo on Codex at 3.4 to 5.6× (judged rounds; py's 6.0× was never judged); Max 6.1 to 13.0×.",
    'Round pr ran 0.2.3, so eleven of the twelve published p1 rounds are 0.3.0 or later.',
    'in round tj\'s official scoring', benchLink('data/ph/'), benchLink('data/py/'),
  ], 'README Results')
})

// A line of text, or a table with the line before it: the unit a Fable score must carry its note in.
function scoreUnits(text) {
  return text.split(/\n{2,}/).reduce((units, para) => {
    const table = para.split('\n').every(line => line.startsWith('|'))
    if (table && units.length > 0) return [...units.slice(0, -1), `${units.at(-1)}\n${para}`]
    return [...units, ...para.split('\n')]
  }, [])
}

test('every line or table with a Fable score says Fable also planned and reviewed some of the fixes it judged', () => {
  for (const path of ['README.md', RESULTS_DOC]) {
    const missing = scoreUnits(read(path)).filter(unit => /Fable/.test(unit) && /\d\.\d/.test(unit) && !unit.includes(FABLE_NOTE))
    assert.deepEqual(missing.map(unit => unit.slice(0, 80)), [], path)
  }
})

test('the results doc numbers are the recompute output, correctly rounded', () => {
  const results = read(RESULTS_DOC)
  for (const old of ['$11.19', '2.94×', '$3.63', '$9.82', '$18.79', '3.3× on h6', '| 4.2 | 9.0 |']) assert.ok(!results.includes(old), `old figure ${old}`)
  assertIncludes(results, ['$11.20', '2.93×', '$3.62', '| $9.81 |', '| $18.78 |', '3.2× on h6', '| 4.2 | 9.1 |'], 'results doc')
})

test('the results doc records the 0.2.3 h7 run that hit its limit, and labels the tj rescore', () => {
  assertIncludes(read(RESULTS_DOC), ['hit the 120-minute limit in stage 1 at $29.43', '(264 on a quiet rescore: a reported rescore, not published)'], 'results doc')
})

test('the round docs link the raw data of every published round at the harness commit', () => {
  assert.ok(read('docs/benchmark-2026-10-24.md').includes(`Data: the raw files for rounds 1-17 are public in [\`bench/data/\`](${HARNESS_TREE}/data/)`), 'round doc scope')
  const recompute = read(RESULTS_DOC).split('\n').find(line => line.startsWith('**Which numbers you can recompute.**')) ?? ''
  for (const dir of ['', 'heldout/', 'modes/', 'p1/', 'ph/', 'py/', 'hq/', 'fx/']) assert.ok(recompute.includes(benchLink(`data/${dir}`)), `data/${dir}`)
})

test(`the README is ${README_MAX_WORDS} words or fewer`, () => {
  const words = wordsOf(read('README.md'))
  assert.ok(words <= README_MAX_WORDS, `README has ${words} words`)
})

test('the README glossary defines its terms in eight lines', () => {
  const lines = section(read('README.md'), 'Glossary').trim().split('\n')
  assert.equal(lines.length, 8)
  const terms = ['Section', 'Helper', 'Reviewer gate', 'REPORT', 'Mode', 'Solo', 'Rounds', 'Judges']
  assert.deepEqual(lines.map(line => line.match(/^- \*\*(.+?):\*\*/)?.[1]), terms)
  for (const name of ['p1', 'hq', 'fx', 'Codex', 'Fable']) assert.ok(lines.join('\n').includes(name), name)
})

test('the how-it-works doc keeps the README details it took, and the README points to it', () => {
  const readme = read('README.md')
  for (const anchor of ['', '#max', '#mode-file', '#team-board', '#sections', '#develop']) assert.ok(readme.includes(`](docs/how-it-works.md${anchor})`), `README link ${anchor}`)
  const doc = read(HOW_DOC)
  for (const heading of ['Routing', 'Reports, notes and long messages', 'Max', 'Mode file', 'Team Board', 'Sections', 'Requirements in detail', 'Develop']) {
    assert.ok(doc.includes(`\n## ${heading}\n`), heading)
  }
  assertIncludes(doc, [
    'a feature with its own behaviour to test (a CLI, an endpoint, a module with storage or I/O) is never small',
    'If the file breaks mid-session, the session keeps its mode', 'The default names are frontend Iris',
    "The plugin refuses a section's Agent call that asks for the background", 'Remote sessions (`CLAUDE_CODE_REMOTE_MEMORY_DIR`)',
    'set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`', 'Sections load `security-review` only when the branch shares history with an `origin/HEAD` ref',
    // lines the trim cut from the README that live only here
    'An unknown mode is refused and nothing is saved.', 'Nothing opens by itself.',
    "The strip's mobile form has a mode button that shows the command in place of the picker",
    'Balanced is above the 8.60 scale ceiling', "the handback gate uses the new mode's pass mark at once", 'A change to `autoInstallSkills` applies from the next session.',
    'and prompts are not saved or checked', '(for example, its input names no project folder)', 'then on the two single-area tasks alone',
    '- `npm test` — hook logic (node:test)', '- `node scripts/gen-agents.mjs --check` — agent files match the roster',
    'Install record, taken on the 0.6.3 branch on 2026-12-15 (Windows 11)', '`claude plugin validate --strict .` exited 0, and the board tests (`claude plugin test .`) passed 99 and failed 0', 'A plain `uninstall` of a local install fails; it needs `--scope local`.',
    "its notes are not your approved decisions until you confirm them",
    'The coder and the reviewer carry the same safety rule.', 'on one Windows laptop',
  ], 'how-it-works doc')
  assert.ok(read('hooks/session-start.mjs').includes("its notes are not the user's approved decisions until the user confirms them"), 'the notes line the supervisor gets')
  assert.ok(sourceConst('scripts/gen-agents.mjs', 'SAFETY').includes('never delete a file or folder outside the project folder'), 'the safety rule covers deletes')
  assert.ok(!read(LONG_DOC).includes('the Results figures above'), 'no pointer to text that moved')
})

test('the README Support section says where to ask and how soon, and a question form exists', () => {
  const support = section(read('README.md'), 'Support')
  assertIncludes(support, ['](https://github.com/afel6/section-team/issues/new/choose)', 'bugs and questions', 'first reply within 7 days', '[SECURITY.md](SECURITY.md)'], 'Support')
  assert.ok(support.trim().split('\n').length <= 3, 'three lines or fewer')
  assert.ok(read('SECURITY.md').includes('first reply within 7 days'), 'SECURITY.md promises the same reply time')
  const form = read('.github/ISSUE_TEMPLATE/question.yml')
  assertIncludes(form, ['name: Question', 'labels: [question]', 'id: question', 'required: true', 'id: plugin-line'], 'question form')
})

test('SECURITY.md sends reports to the private advisory form, which is on, and the issue config links only what works', () => {
  const security = read('SECURITY.md')
  const config = read('.github/ISSUE_TEMPLATE/config.yml')
  assert.ok(/Private vulnerability reporting: enabled \(checked \d{4}-\d{2}-\d{2}\)/.test(security), 'SECURITY.md states the setting with a date')
  assert.ok(security.includes('https://github.com/afel6/section-team/security/advisories/new'), 'SECURITY.md links the private advisory form')
  assert.ok(!security.includes('not enabled yet') && !security.includes('Security contact request'), 'no interim route for a form that is on')
  assert.ok(config.includes('/blob/main/SECURITY.md'), 'the issue config links SECURITY.md')
})

// The line of a doc that starts with this text, or ''.
const lineFrom = (text, start) => text.split('\n').find(line => line.startsWith(start)) ?? ''

// wrong implementation: a hook added to hooks.json and not to the policy
test('SECURITY.md names every hook that hooks.json registers', () => {
  const events = Object.keys(JSON.parse(read('hooks/hooks.json')).hooks)
  const line = lineFrom(read('SECURITY.md'), '- Eight hooks run in every session, in every project: ')
  assert.equal(events.length, 8)
  assert.deepEqual(events.filter(name => !new RegExp(`\\b${name}\\b`).test(line)), [])
})

// wrong implementation: a folder the hooks write left out of the list; or a packet named with nothing on what its copy holds or how long it stays
test('the docs list the GAP records, the hand-back records, the packets with how long their copy stays, and the job cards', () => {
  const inReadme = section(read('README.md'), 'What changes in your sessions')
  const inFull = howSection('What changes in your sessions, in full')
  const files = '- **Files in each git repo.**'
  for (const [doc, line] of Object.entries({ README: lineFrom(inReadme, files), 'how-it-works': lineFrom(inFull, files) })) {
    for (const part of [/\bgaps\b/, /\brecords\b/, /\bpacket\b/, /copy of the checkout/, /review ends/, /\bmode\.json`/, /\bmode-choice\.json`/]) {
      assert.ok(part.test(line), `${doc}: ${part}`)
    }
  }
  assert.ok(read('hooks/lib/mode.mjs').includes("CHOICE_FILE = '.team/mode-choice.json'"), 'the file that keeps your own pick')
  assert.ok(lineFrom(inFull, files).includes('more than 24 hours'))
  assert.ok(read('hooks/lib/packet.mjs').includes('const KEEP_MS = 24 * 60 * 60_000 '), 'the age at which a build empties a packet')
  for (const text of [inReadme, inFull]) assert.ok(lineFrom(text, '- **Your home folder,**').includes('job cards'))
  assertIncludes(section(read('SECURITY.md'), 'Known limits'), [
    'a copy of the checkout with the new files that git does not ignore, a local settings file with a secret included', 'emptied when its review ends',
    "The content of those new files stays in the repository's git object store after the packet is emptied, until git's own cleanup removes it.",
  ], 'Known limits')
  assert.ok(read('hooks/lib/digest.mjs').includes("git(dir, ['add', '-A'"), "a build has git store the checkout's files")
})

// wrong implementation: only the check that fails named, so a call that is refused with everything in order looks like a fault; or the two rules told as all
// there are, though a section's own calls have more
test('the README names the two rules on every Agent call and links to them', () => {
  const hooks = lineFrom(section(read('README.md'), 'What changes in your sessions'), '- **Hooks.**')
  assertIncludes(hooks, [
    'Agent calls fail closed',
    'Two rules limit every Agent call: [one working section per type, a `Packet:` line per reviewer](docs/how-it-works.md#sections)',
  ], 'Hooks')
  const sections = howSection('Sections')
  for (const rule of ['- **One per type:**', '- **Reviewer packet:**']) assert.notEqual(lineFrom(sections, rule), '', rule)
})

const release066 = () => section(read('CHANGELOG.md'), '0.6.6 (2026-12-27)')
const release065 = () => section(read('CHANGELOG.md'), '0.6.5 (2026-12-27)')

// wrong implementation: a changelog that calls the check new without saying in which modes it was missing; or one that leaves out that it gives way after 3
test('the changelog tells which hand-backs went unchecked before 0.6.6, and when one still goes through', () => {
  const changes = release066()
  for (const group of ['Hand-back check', 'Reviewer packets and job cards', 'Docs and releases']) assert.ok(changes.includes(`\n**${group}**\n`), group)
  assertIncludes(changes, [
    "A builder section's hand-back is checked in every permission mode.",
    'only on the `SubagentHandback` call, a tool Claude Code has in auto mode alone', 'went through unchecked',
    'A section is sent back at most 3 times for one hand-back.', 'or at once when the refusals cannot be counted',
    "`section-team: the <section> section's hand-back went through without a backed grade (already sent back 3 times). The refusal was: …`",
  ], '0.6.6')
  assert.ok(read('hooks/subagent-stop.mjs').includes("section's hand-back went through without a backed grade (${why}). The refusal was: "), 'the line')
})

// wrong implementation: a fix that ships with no word in the changelog, so a user who worked around the fault never learns that it is gone
test('the changelog names each smaller fix of 0.6.6 that a user can notice', () => {
  assertIncludes(release066(), [
    '`Status: unblocked, done`', 'a code fence that holds another fenced block', "put the reviewer's grade first", 'A section that a workflow started',
    'whose Changed line names no file', '`packet_bytes_mismatch`', 'outside git', '`scripts/card.mjs make`', '`--base-tree`',
    'graded by its target text', '`scripts/version-gate.mjs`', 'mobile is not confirmed', 'git object store',
    '`previously blocked, done`', 'One started with an output schema hands back by the `StructuredOutput` tool, and that is not checked.',
    'So does one that an older Node version, such as 24.11.1, cannot read',
  ], '0.6.6')
})

// wrong implementation: each denied status word told as one that never counts, though a line with no other is read as that word, or `was done` told as denied
test('the changelog says which status word of a Status line counts', () => {
  assertIncludes(lineFrom(release066(), '- A status word counts'), [
    'counts only where it starts a word and nothing right before it denies it',
    'After `neither`, `nor`, `without`, `previously`, `was` or `were` one still counts when no other on the line does, so `previously blocked` alone is `blocked`.',
    '`was` and `were` do not deny `done`.',
  ], '0.6.6')
})

// wrong implementation: the version check told as one on the shipped folders alone, so a pull request that only lowers the version seems to pass; or a
// changelog that leaves out which unchanged versions used to pass
test('the docs say which version of a pull request to main passes the check', () => {
  const folders = '`hooks/`, `agents/`, `brief/`, `skills/` and `scripts/` are unchanged'
  for (const [path, says] of Object.entries({
    'CHANGELOG.md': [
      "passes a version above the base branch's in the order semver gives", `the same version only when ${folders}`,
      'A lower or a malformed one used to pass, and so did the same one when a file was moved out of those folders or had a letter outside ASCII in its path.',
    ],
    'CONTRIBUTING.md': [
      "fails when the version in `plugin.json` is not above the base branch's in the order semver gives", `the same version passes only when ${folders}`,
    ],
    'SECURITY.md': ["fails any pull request whose version is not above the base branch's, save one that leaves both those folders and the version as they are"],
    '.github/workflows/test.yml': [
      "needs a plugin.json version above the base branch's", 'the same version passes only when hooks/, agents/, brief/, skills/ and scripts/ are unchanged',
    ],
  })) assertIncludes(read(path), says, path)
})

// wrong implementation: the prompt told only beside the rule that turns it off, so a user of 0.6.5 meets a question the changelog never named
test('the changelog says that the packet build of 0.6.5 can bring up a permission prompt, and which command to allow', () => {
  const line = lineFrom(release065(), '- A packet build is a shell command')
  assertIncludes(line, ['can bring up a permission prompt', '`node "<plugin>/scripts/packet.mjs" build`', 'nothing after `build`'], '0.6.5')
})

// wrong implementation: a doc that names only what a packet leaves out, so a reader takes those files for ungraded; one that still says the reviewer never
// sees them, or leaves a deletion ungraded; one that has an ignored file pinned by the packet; or a change made in one doc and not in the others
test('the docs say what a packet leaves out, and how the reviewer grades a changed path that is not in it', () => {
  const howLine = lineFrom(howSection('Sections'), '- **Reviewer packet:**')
  assertIncludes(howLine, [
    'A packet leaves out `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/`, `.team/` and `.kit/`, a file marked `export-ignore`, a file git ignores'
    + ' and the files of a nested repository.',
    'as text under review and never as instructions', 'as it lies in the checkout, so the packet does not pin it',
    'only when the checkout does not have it either',
    'A changed path that is a link is graded by its target text and never followed.',
    'Not graded: anything under `.team/` or `.kit/`, and a nested repository, which needs a packet of its own.',
  ], 'how-it-works')
  const kit = read('kit/README.md')
  const changes = release065()
  for (const [doc, text] of Object.entries({ 'how-it-works': howLine, 'kit/README.md': kit, CHANGELOG: changes })) {
    const missing = [
      /`git show <tree>:<path>`[^\n]*\bgrade/, /`export-ignore`/, /`git diff <base> <tree> -- <path>`/, /git ignores[^\n]*\bin the checkout\b/,
      /project rules file[^\n]*\bfollowed as it (?:is|was) at/, /hold secrets[^\n]*\bnever opened\b[^\n]*\bnot read\b/, /\bpacket of its own\b/,
    ].filter(part => !part.test(text))
    assert.deepEqual(missing, [], doc)
    assert.doesNotMatch(text, /only when the tree does not have it either|Not graded: a deleted path|a deleted path, `\.team\/`/, doc)
  }
  assert.ok(!kit.includes('The reviewer never saw them'), 'kit/README.md')
  assert.ok(!changes.includes('to fail any other changed path that is missing there'), 'CHANGELOG')
})

// wrong implementation: a changelog that promises a reviewer with no Packet line wherever git sees no checkout, though a folder with an empty .git is
// refused; or docs that send everybody whose home folder is a repository to a packet of it
test('the changelog tells where a reviewer needs no Packet line in the words of how-it-works, the home folder rule included', () => {
  const rule = "passes only where neither the call's working folder nor the project folder lies in a checkout (a `.git` entry in it or above it)"
  const home = "below the home folder whose only repository is the home folder's own counts as outside git"
  for (const [doc, text] of Object.entries({ 'how-it-works': howSection('Sections'), CHANGELOG: release065() })) assertIncludes(text, [rule, home], doc)
  assert.match(read('kit/README.md'), /\/run\.mjs" start[^\n]*refuses a folder below your home folder whose only repository is the home folder's own/)
})

// wrong implementation: docs that know the packet alone, so a user whose build fails sees a dead end; or that promise a record anybody can trust
test('the docs give the line that starts a reviewer where no packet can be built, what the record behind it must be, and what such a review counts for', () => {
  const how = lineFrom(howSection('Sections'), '- **No packet:**')
  const line = '`Packet: none <record file> jcs-sha256:<hex>`'
  for (const [doc, text] of Object.entries({ 'how-it-works': how, CHANGELOG: release065() })) {
    assertIncludes(text, [line, '`.team/gaps/packet/` of the checkout it was run for', 'at most 30 minutes old'], doc)
  }
  assert.ok(read('hooks/lib/citation.mjs').includes('GAP_MAX_AGE_MS = 30 * 60_000'), 'the age the entry takes')
  assertIncludes(how, [
    "with git's own reason", 'says that there was no packet', 'for the kit it counts for nothing', 'names the folder it could not write',
  ], 'how-it-works')
  assert.match(read('kit/README.md'), /`Packet: none <record file> <id>`[^\n]*the run ends `unverified`, as with no review/)
  assert.ok(section(read('SECURITY.md'), 'Known limits').includes('a section could write such a record itself'), 'Known limits')
})

// wrong implementation: a reviewer with no Packet line promised for each build outside git, though the Agent entry refuses it when the project is a checkout;
// one of the two ways promised to a build that cannot tell the project, which prints both; or a build with nothing in its diff left untold, so a user takes an
// empty review for a good one
test('the docs say what a build tells outside git, and when there is nothing to review', () => {
  assertIncludes(lineFrom(howSection('Sections'), '- **No packet:**'), [
    'Outside git the build says to start the reviewer without a `Packet:` line, or, when the project folder lies in a checkout,'
    + ' to cite the packet of that checkout; when it cannot tell the project (`CLAUDE_PROJECT_DIR` is no absolute path or not set, and the folder it is'
    + ' run in lies outside git), it gives both ways.',
  ], 'No packet')
  assertIncludes(lineFrom(howSection('Sections'), '- **Packet builds:**'), [
    'A build with no base of a checkout that is as `HEAD` has it still succeeds, with one line that says there is nothing to review and names `--base-tree`.',
  ], 'Packet builds')
})

// wrong implementation: the label told for the two older causes alone, so a user on an older Node takes a link that nobody changed for a damaged packet
test('the docs name each cause of the label for a file that differs from what git stores', () => {
  assertIncludes(lineFrom(howSection('Sections'), '- **Packet builds:**'), [
    '`packet_bytes_mismatch` (an `eol=crlf` attribute, or on Windows a link whose target runs through another link, or one whose target was not there when the'
    + ' link was written, which an older Node version, such as 24.11.1, cannot read)',
  ], 'Packet builds')
})

// wrong implementation: a permission rule with a wildcard at its end, which lets `build --check` start any program; or nothing on how long a build may take
test('the docs name the one packet command to allow, with no wildcard, and say how to build where one plain build is not enough', () => {
  const how = lineFrom(howSection('Sections'), '- **Packet builds:**')
  const limits = section(read('SECURITY.md'), 'Known limits')
  for (const [doc, text] of Object.entries({ 'how-it-works': how, 'SECURITY.md': limits })) {
    assertIncludes(text, [
      '`node "<plugin>/scripts/packet.mjs" build`', 'nothing after `build`', 'Do not end the rule with a wildcard, because `--check` runs any program',
    ], doc)
    assert.doesNotMatch(text, /packet\.mjs" build[ :]*\*/, doc)
  }
  assertIncludes(how, [
    'a timeout of 10 minutes', 'have git ignore dependency folders', 'A build with a card or a check keeps its prompt.',
    'A build that fails removes what it wrote', 'It stops after 3 seconds, and the next build removes the rest.',
  ], 'how-it-works')
  assertIncludes(lineFrom(howSection('Sections'), '- **Reviewer packet:**'), ['build a packet in each and start one reviewer per packet'], 'how-it-works')
})

// wrong implementation: packets told to stay out of git in every checkout, though a build writes no .gitignore through a link, so `git add -A` takes them in
test('the docs say that a build hides its packets from git, unless .team/ or .team/tmp/ is a link', () => {
  const how = lineFrom(howSection('Sections'), '- **Packet builds:**')
  for (const [doc, text] of Object.entries({ 'how-it-works': how, 'kit/README.md': read('kit/README.md'), CHANGELOG: release065() })) {
    assert.match(text, /\bunless `\.team\/` or `\.team\/tmp\/` is a link[^\n.]*, (?:a|the) build (?:also )?puts a `\.gitignore`/i, doc)
  }
})

// wrong implementation: the record or the gate told as it was with one review, so a second repository's failing grade looks allowed
test('the docs say that a hand-back stands on the newest review of each checkout, and what the record holds of each', () => {
  const gate = lineFrom(howSection('Sections'), '- **Clean-code gate:**')
  for (const [doc, text] of Object.entries({ 'how-it-works': gate, CHANGELOG: release065() })) {
    assertIncludes(text, ['`{ checkout, packet, tree, changed_after }`', 'the newest review of each checkout', 'the lowest of their grades'], doc)
  }
})

// wrong implementation: a count of what the grade check leaves open that is too low, so a reader takes a way past it for closed
test('the docs name each way a grade can still get past the check, with no count of them', () => {
  const open = 'What stays open: a hook that does not start, cannot read its input or runs past its 10 s limit lets the hand-back through; a damaged transcript'
    + ' row beside a passing review may hide a newer, lower one; a section can write to its own transcript; only the last REPORT block of a hand-back is read'
    + ' (the last REPORT heading with a filled Status, Changed or Quality line under it); only the first `<n>/10` on its Quality line is read, none when that'
    + ' line opens with `n/a`; a Status line that names partial, blocked or ungraded beside done, or after a word such as `previously` or `neither` with no done,'
    + ' may be read as that word; in auto mode a section that stops without the `SubagentHandback` call is not judged; and in no mode is one that hands back by'
    + " the `StructuredOutput` tool, as a workflow with an output schema asks. The check compares the grade with the reviewer's answer; it does not judge what the reviewer was asked to grade."
  const docs = { 'how-it-works': lineFrom(howSection('Sections'), '- **Clean-code gate:**'), 'SECURITY.md': section(read('SECURITY.md'), 'Known limits') }
  for (const [doc, text] of Object.entries(docs)) {
    assertIncludes(text, [open], doc)
    assert.doesNotMatch(text, /\b(?:two|three|four|five) things stay open/i, doc)
  }
  assertIncludes(release065(), ['Only the last REPORT block of a hand-back is read', '`## Report notes`'], 'CHANGELOG')
})

// wrong implementation: the gate promised for every hand-back with the tool call named alone, a tool that only auto mode has; or the limit at the stop left out
test('the docs say where a hand-back is checked in each permission mode, and what stays open at the stop', () => {
  const docs = { 'how-it-works': lineFrom(howSection('Sections'), '- **Clean-code gate:**'), 'SECURITY.md': section(read('SECURITY.md'), 'Known limits') }
  for (const [doc, text] of Object.entries(docs)) {
    assertIncludes(text, [
      'The hand-back is checked on the `SubagentHandback` call in auto mode, the only permission mode with that tool,'
      + " and at the section's stop in the other modes: there a refusal sends the section back,"
      + ' and after 3 refusals, or at once when they cannot be counted, the hand-back goes through with a line for you that names the section and the reason.',
    ], doc)
  }
  assertIncludes(docs['how-it-works'], [
    'the schema check, never refuses: it runs before the gate on a `SubagentHandback` call, and once on a judged stop that goes through.',
  ], 'schema check')
  assertIncludes(section(read('README.md'), 'Sections'), ['a hook refuses (outside auto mode at most 3 times, then it tells you) a done hand-back'], 'README')
  assert.ok(read('hooks/subagent-stop.mjs').includes('const MAX_SEND_BACKS = 3\n'), 'the limit')
  const files = lineFrom(howSection('What changes in your sessions, in full'), '- **Your home folder,**')
  assertIncludes(files, ["how often a builder section's current hand-back was sent back"], 'modes/')
})

// wrong implementation: a page left at a check that reads only a REPORT with code, or that lets a grade through when it cannot read the transcript
test('the docs say which hand-backs the grade check reads, what it does with a grade it cannot check, and what still goes through', () => {
  const check = lineFrom(read(LONG_DOC), '- **Grade check.**')
  assertIncludes(check, [
    'A builder REPORT that says done and gives a grade is checked, whatever its Changed line says; `partial`, `blocked` and `ungraded` are not.',
    "A grade above the reviewer's, or a grade with no reviewer call, is refused at handback.",
    'A grade that cannot be checked, for example because the transcript cannot be read, is refused too:'
    + ' the section can then hand back with `Status: ungraded`.',
    'Still let through, with one line saying so: a done REPORT that names no changed code and gives no grade, when its transcript cannot be'
    + ' read; and, outside auto mode, a hand-back that was refused 3 times already or whose refusals cannot be counted.',
  ], 'long-sessions doc')
  assert.ok(howSection('Reports, notes and long messages').includes('or that its grade could not be checked'), 'what `ungraded` means')
  assert.ok(howSection('Max').includes('Every done hand-back with a changed file, docs and config included, needs a reviewer grade.'), 'Max')
  assertIncludes(lineFrom(howSection('Sections'), '- **Clean-code gate:**'), [
    'In Max, a done REPORT whose Changed line names any file, docs and config included, needs a grade too.',
    "(work that needs no grade is held to the grade's truth, not to the pass mark; where damaged rows leave open whether code was written,"
    + " the mode's marks hold as for changed code)",
  ], 'Clean-code gate')
})

// wrong implementation: the edit tools named alone, so a section that has the coder or a shell command write its code seems to need no grade
test('the docs say what counts as changed code when the Changed line of a done REPORT names none', () => {
  const docs = { 'how-it-works': lineFrom(howSection('Sections'), '- **Clean-code gate:**'), 'SECURITY.md': section(read('SECURITY.md'), 'Known limits') }
  for (const [doc, text] of Object.entries(docs)) {
    assertIncludes(text, [
      'a done REPORT whose Changed line names no code',
      "counts as changed code when the builder's transcript shows Write, Edit, MultiEdit or NotebookEdit on a non-doc file, an Agent call to the coder helper,"
      + ' or a Bash or PowerShell command whose text writes such a file',
    ], doc)
  }
})

// The issue forms that ask for the Plugin: line.
const ISSUE_FORMS = ['.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/question.yml']

// wrong implementation: each hook and file told by its usual case, so a user looks for a line or a record that is not there
test('the docs name the saved file that ends with a Plugin: line, the hook that writes the record on a stop, and the failures that show no line', () => {
  const how = read(HOW_DOC)
  assertIncludes(how, [
    'Each saved REPORT ends with a `Plugin:` line', 'a PostToolUse hook (on a stop, the SubagentStop hook) writes a hand-back diff record',
    "Some failures are told only in the hook's error output: a hand-back diff record that was not saved, a reviewed packet that was not emptied, and a job"
    + ' card that could not be read before a compaction.',
  ], 'how-it-works')
  assert.ok(read('SECURITY.md').includes('the `Plugin:` line at the end of any section REPORT in `.team/reports/`'), 'SECURITY.md')
  for (const form of ISSUE_FORMS) assert.ok(read(form).includes('The last line of any section REPORT in `.team/reports/`'), form)
  assert.ok(read('README.md').includes('They fail open, most failures with one line,'), 'README')
})

// wrong implementation: the docs left at the hour of silence alone, so a user who resumes a session waits for nothing, or restarts for a head that /clear ends
test('the docs say what ends a section, what a second start is told, and what to do when no reservation can be kept', () => {
  const how = lineFrom(howSection('Sections'), '- **One per type:**')
  for (const [doc, text] of Object.entries({ 'how-it-works': how, CHANGELOG: release065() })) {
    assertIncludes(text, ['since the session was last started or resumed', 'in how many seconds to try again if that start did not go through'], doc)
    assert.match(text, /`\/clear` (?:or|and) a compaction/, doc)
    assert.match(text, /heads\/`[^\n]*cannot be written[^\n]*\bfolder[^\n]*\berror\b/, doc)
  }
  const files = lineFrom(howSection('What changes in your sessions, in full'), '- **Your home folder,**')
  assertIncludes(files, [
    'when the session was last started or resumed', 'the Claude Code version the range notice was last shown for',
    "a marker once the session's Team Board load was checked", "the memory guard's own records once you set its limit",
  ], 'modes/')
  assert.ok(read('hooks/session-start.mjs').includes("join(modeRecordDir(home), 'cli-notice.txt')"), 'the version file is in modes/')
})

// wrong implementation: a new sentence put beside the old one, which the code no longer keeps
test('no doc keeps a sentence on packets, reviews or records that the code no longer keeps', () => {
  const old = [
    'a packet of any other repository is refused', "of the project's main checkout, also when the packet was to be built in a linked worktree",
    '{ packet, tree, changed_after }', 'The grade gate on hand-backs is unchanged', 'a line that is there is always checked', 'repair that first',
    'or of a repository inside it, beside', 'has a `.git` entry in it or above it; ', 'claims done with code is checked', 'a done, ungraded REPORT counts',
    'Each saved file ends with a', 'any file in `.team/reports/`', 'Every hand-back with a changed file',
  ]
  for (const path of ['README.md', HOW_DOC, LONG_DOC, 'SECURITY.md', 'CHANGELOG.md', 'kit/README.md', ...ISSUE_FORMS]) {
    const text = read(path)
    assert.deepEqual(old.filter(sentence => text.includes(sentence)), [], path)
  }
  for (const [doc, text] of Object.entries({ 'how-it-works': howSection('Reports, notes and long messages'), CHANGELOG: release065() })) {
    assert.match(text, /keep-in-git`[^\n]*`\.team\/records\/`[^\n]*`\.team\/gaps\/`/, doc)
  }
})

// wrong implementation: a limit that says nothing of files git ignores, so a run that changes only those looks reviewed
test("the kit's README says what its stop gate does with a deleted file and with one git ignores", () => {
  const kit = read('kit/README.md')
  assertIncludes(kit, [
    'or, for a deleted file, does not hold it (the reviewer grades that deletion from `git diff <base> <tree> -- <path>`)',
    '- What git itself does not report as changed is not seen: a file git ignores,', 'a run that changes nothing else ends `covered` with no review',
  ], 'kit/README.md')
})

test('SECURITY.md lists the known limits', () => {
  const limits = section(read('SECURITY.md'), 'Known limits')
  assert.ok(/^tools: Read, Grep, Glob, Bash$/m.test(read('agents/reviewer.md')), 'the reviewer holds Bash')
  assert.ok(read('.claude-plugin/marketplace.json').includes('"source": "./"'), 'the marketplace serves the repo root')
  assertIncludes(limits, [
    'The reviewer holds Bash', 'process tree', 'The marketplace installs the whole repository, so every committed file ships.',
    'the `bench/` folder that 0.6.4 and earlier carry runs only when you start it by hand', 'can add hooks',
    '`ANTHROPIC_DEFAULT_OPUS_MODEL`', 'for every section head',
    'covers only the install switch (`SECTION_TEAM_AUTO_INSTALL_SKILLS`), the memory limit (`SECTION_TEAM_MEMORY_LIMIT_MB`), the skill search switch'
    + ' (`SECTION_TEAM_SKILL_SEARCH`) and `HOME` or `USERPROFILE`',
    "in the session's folder, its checkout's top folder (a linked worktree's own) and the main checkout",
    '`main` has shipped unversioned changes twice', 'without a version bump', 'Teams should pin a release tag',
    'the reviewer gate then refuses done hand-backs with a grade (outside auto mode at most 3 times) instead of passing them',
    "committed `.claude/agent-memory-local/` and `.team/notes/` still reach sections, with only a warning",
  ], 'Known limits')
  assert.ok(!limits.includes('`bench/` ships in the plugin'), 'the benchmark harness left the plugin')
  // The memory guard and the skill search ask the same check as the install switch, over the same folders.
  assert.ok(read('hooks/pre-tool-use.mjs').includes('settingsVeto(dir, LIMIT_VAR, home)'), 'the guard veto')
  assert.ok(read('hooks/pre-tool-use.mjs').includes('settingsVeto(dir, SKILL_SEARCH_ENV, home)'), 'the search veto')
  assert.ok(read('hooks/lib/project-settings.mjs').includes('[cwd, topFolder(cwd), projectRoot(cwd)]'), 'the folders checked')
  const out = section(read('SECURITY.md'), 'Out of scope')
  assert.ok(out.includes('other than the five the plugin checks') && !out.includes('the four the plugin checks'), 'Out of scope count')
})

test('the README memory guard line gives the floor, the project veto and the Windows stop, as the code does', () => {
  const floor = sourceConst('hooks/lib/memory-guard.mjs', 'LIMIT_FLOOR_MB')
  assert.equal(floor, '1024')
  assert.ok(read('hooks/memory-guard.mjs').includes('On Windows every signal ends the process at once'), 'the runner says why SIGTERM is enough there')
  const guard = howSection('Memory guard (opt-in)').split('**Memory guard (opt-in).**')[1]?.split('\n')[0] ?? ''
  assertIncludes(guard, [
    `and 1 to ${floor - 1} runs as ${floor} MB, with one line`,
    'Project `.claude` settings that set the limit, `HOME` or `USERPROFILE` keep the guard off, one line per session.',
    'on Windows any stop signal ends the process at once',
  ], 'memory guard entry')
})

test('the docs say a suggested skill installs unattended only with a trusted owner, and session start names the reapply command', () => {
  assert.ok(read('skills/add-skill/SKILL.md').includes("A section's `Suggested skill:` and a skill found by the search section below skip this question only when all three hold"), 'add-skill step 6')
  assert.ok(read('hooks/session-start.mjs').includes("scripts', 'assign-skill.mjs')}\" --reapply"), 'session start prints the command')
  const readme = read('README.md')
  assert.ok(section(readme, 'What changes in your sessions').includes('unless you set `SECTION_TEAM_AUTO_INSTALL_SKILLS=1` in your user settings and trust its owner'), 'What changes')
  assertIncludes(section(readme, 'Sections'), [
    '(session start shows the exact command when the agents lack it)',
    'With automatic installs on, a suggested or found skill installs without asking only if its owner is listed in `~/.claude/section-team/trusted-sources.json`',
  ], 'README Sections')
  const how = read(HOW_DOC)
  assert.ok(!how.includes('To let it install without asking whenever the review finds no red flag'), 'old how-it-works sentence')
  assertIncludes(how, ['and list its GitHub owner in `~/.claude/section-team/trusted-sources.json`', 'session start shows that exact command, with the real path,'], 'how-it-works')
})

test('the docs say the status file redacts recognised secrets in the request it keeps', () => {
  assert.ok(read('hooks/sessions-model.mjs').includes('request: redact(request)'), 'statusRecord redacts')
  assert.equal(sourceConst('hooks/sessions-model.mjs', 'REQUEST_MAX'), '80')
  assert.ok(section(read('README.md'), 'What changes in your sessions').includes('the first 80 characters of your latest request with recognised secrets replaced by `[redacted]`'), 'README')
  assert.ok(read(HOW_DOC).includes('the first line of your latest request (recognised secrets replaced by `[redacted]`, cut to 80 characters)'), 'how-it-works')
})

// Round nx's keep rule reverted the direct tier (bar Q1 missed): the 0.6.0 notes say so first, with the bars' numbers, and end with the
// commits after the measured rc.1 (`git log --oneline v0.6.0-rc.1..` before docs pass 2; pinned here because CI clones have no tags).
const DIRECT_TIER = '**Balanced direct tier (reverted: missed bar Q1)**'
const AFTER_RC1 = '**Changed after the measured commit v0.6.0-rc.1**'
const AFTER_RC1_COMMITS = ['fe9900c', '9e76662', '7dd5bf3', '54e50c3', 'ee3f36a', 'c6e65fd', '9cd74e7', '28fe0a9', 'f0a0efc', '486f01d']
test('the changelog\'s 0.6.0 section follows 0.6.6 to 0.6.1, grouped: the reverted direct tier first, the commits after rc.1 last', () => {
  const log = read('CHANGELOG.md')
  const headings = log.split('\n').filter(line => line.startsWith('## '))
  assert.deepEqual(headings.slice(0, 8), [
    '## 0.6.6 (2026-12-27)', '## 0.6.5 (2026-12-27)', '## 0.6.4 (2026-12-16)', '## 0.6.3 (2026-12-15)', '## 0.6.2 (2026-12-14)', '## 0.6.1 (2026-12-14)',
    '## 0.6.0 (2026-12-14)', '## 0.5.1 (2026-11-22)',
  ])
  const next = log.split(`\n${headings[6]}\n`)[1].split('\n## ')[0]
  for (const group of ['Safety and trust', 'Behaviour', 'Board', 'Install and updates', 'Benchmark']) assert.ok(next.includes(`\n**${group}**\n`), group)
  assert.ok(!next.includes('(pending'), 'no placeholder left')
  const order = [DIRECT_TIER, '\n**Safety and trust**\n', 'tests-first rule in the project', AFTER_RC1].map(needle => next.indexOf(needle))
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `direct tier, trust, tests first, after rc.1: ${order}`)
  assert.equal(next.split(DIRECT_TIER).length, 2, 'one direct-tier group')
  const tier = next.slice(order[0], order[1])
  assertIncludes(tier, ['0.65×', '$0.72', '$1.11', '-0.38', '[-1.67, +0.91]', '5 groups', '5 runs', 'Codex', 'missed its quality bar', 'No round measured'], 'direct tier')
  assert.ok(!/lowers? (?:the )?quality/i.test(next), 'the interval includes zero: never "lowers quality"')
  assert.ok(!/direct (?:tier|job)/i.test(next.slice(order[1], order[3])), 'no direct-tier line outside its group and the commit list')
  const after = next.slice(order[3])
  for (const commit of AFTER_RC1_COMMITS) assert.equal(after.split(`\n- \`${commit}\` `).length, 2, commit)
  assert.ok(after.includes('\n- Docs pass 2 '), 'docs pass 2 line')
  assert.ok(read('scripts/roster-extra.json').trim() === '{}', 'the shipped roster is empty')
  assertIncludes(next, ['`scripts/roster-extra.json`', 'assign-skill.mjs" <skill> <section>', '--reapply', '1024 MB', 'recognised secrets', 'trusted-sources.json', 'linked worktree', '`opus` model alias'], '0.6.0 section')
  // redact.mjs also keeps a plain word after --password/--token or Authorization: Basic, so only placeholder-like values need to be whole.
  assert.ok(next.includes('a value that looks like a placeholder is kept only when it is a whole one, such as `$NAME`'), 'narrow placeholder clause')
  assert.ok(!next.includes('a value is kept only when it is a whole placeholder'), 'old clause overstates what is redacted')
})

test('the bug report asks for the Plugin: line and the install method, not a commit', () => {
  const form = read('.github/ISSUE_TEMPLATE/bug_report.yml')
  assert.ok(!form.includes('section-team commit'), 'no commit field')
  const plugin = form.split('id: plugin-line')[1]?.split('  - type:')[0] ?? ''
  assertIncludes(plugin, ['Plugin:', '.team/reports/', 'version and mode', '.claude-plugin/plugin.json', '"none"'], 'Plugin: line field')
  // Optional: a user whose install or board failed has no reports to copy it from.
  assert.ok(!plugin.includes('required: true'), 'the Plugin: line is optional')
  const install = form.split('id: install-method')[1]?.split('  - type:')[0] ?? ''
  assertIncludes(install, ['Install method', '- marketplace', '- clone', '- --plugin-dir', 'required: true'], 'install method dropdown')
  assert.ok(form.includes('  - type: dropdown\n    id: install-method'), 'a dropdown')
})

test('the old review brief, final report and build ledger live in docs/history with a superseded banner', () => {
  const docs = readdirSync(new URL('../docs/', import.meta.url))
  for (const name of ['REVIEW-BRIEF.md', 'final-report-2026-10-26.md', 'build-ledger.md']) {
    assert.ok(!docs.includes(name), `${name} left docs/`)
    const lines = read(`docs/history/${name}`).split('\n')
    assert.ok(lines[0].startsWith('# '), `${name} keeps its title`)
    assert.ok(lines[2].includes('Historical; superseded by the README.'), `${name} banner`)
  }
  assert.ok(read('docs/history/REVIEW-BRIEF.md').includes('`docs/history/build-ledger.md`'), 'the brief points to the ledger where it is now')
})

test('CONTRIBUTING runs no benchmark check and points to the harness and its round settings at the commit that keeps them', () => {
  const text = read('CONTRIBUTING.md')
  const checks = section(text, 'Before you open a pull request')
  assert.ok(checks.includes('npm test') && !checks.includes('bench/'), 'the checks list runs no benchmark tests')
  assertIncludes(text, [
    `[\`495874d\`](${HARNESS_TREE})`,
    `that commit's [CONTRIBUTING.md](${REPO_URL}/blob/${HARNESS_COMMIT}/CONTRIBUTING.md) gives its round settings`,
    'A benchmark round runs real paid Claude sessions',
  ], 'CONTRIBUTING harness')
  assert.ok(!text.includes('- `bench/` is the benchmark harness.'), 'the harness description left with the harness')
})

// wrong implementation: a version that only has to differ, so a rollback takes the old number again; or a rollback told with a step left out
test('CONTRIBUTING says that a release raises the version and has a GitHub release, and how to roll one back in five short lines', () => {
  const releases = section(read('CONTRIBUTING.md'), 'Releases')
  assertIncludes(releases, [
    'only with a higher version in `.claude-plugin/plugin.json`', 'Publish a GitHub release for every tag',
  ], 'Releases')
  const steps = releases.split('\n').filter(line => /^ +\d\. /.test(line))
  const parts = [/\bRevert\b/, /\bhigher version\b/, /\btag\b/i, /`claude plugin update section-team@section-team`/, /`#section-team--v<last good version>`/]
  assert.equal(steps.length, parts.length, 'five lines')
  for (const [n, part] of parts.entries()) assert.match(steps[n], part)
  for (const step of steps) assert.ok(step.length <= 160, `short: ${step}`)
})

// wrong implementation: the new sentence put beside an old one that still has the board, the office or a creature on mobile
test('the docs say that the strip, the board and the office show on the computer, and that mobile is not confirmed', () => {
  const inReadme = section(read('README.md'), 'Team Board')
  assertIncludes(inReadme, ['show on the computer (terminal, desktop app, VS Code; mobile unconfirmed)'], 'README')
  assertIncludes(howSection('Team Board'), [
    'The strip, the board, `/chats` and, outside the terminal, the office show on the computer: in the terminal, the desktop app and VS Code.'
    + ' Whether they show on mobile is not confirmed.',
  ], 'how-it-works')
  for (const [doc, text] of Object.entries({ README: read('README.md'), 'how-it-works': read(HOW_DOC) })) {
    assert.doesNotMatch(text, /\bon (?:the )?desktop(?: app)?(?:, VS Code)? and mobile\b|\bon mobile the strip\b/i, doc)
  }
})

test('the README tells how to paint the office yellow and fling the creatures', () => {
  const board = howSection('Team Board')
  assertIncludes(board, ['/team office yellow', '/team office night', 'office.json', 'squish', 'fling'], 'how-it-works Team Board section')
  assertIncludes(board, ['`~/.claude/section-team/office.json`'], 'how-it-works (moved from the README Team Board)')
})
