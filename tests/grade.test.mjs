import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { KIT_REVIEWER_TYPE, REVIEWER_TYPES, gradeCheck, gradeOf, gradeRule, senderOf } from '../hooks/lib/grade.mjs'
import { GATES } from '../hooks/lib/mode.mjs'
import { decide } from '../hooks/pre-tool-use.mjs'

const SESSION = 'sid-1'
const SECTION = 'a1b2c3'
const REVIEWER = 'ad43ae'
const CALL = 'toolu_9'
const NO_CALL = 'section-team: your REPORT gives a grade, but no reviewer call is in your transcript. Run section-team:reviewer on your changed files.'
const mismatch = (a, b) => `section-team: your REPORT says ${a}/10, but the reviewer said ${b}/10. Report the reviewer's grade.`

// The refusals of a grade that nothing in the transcript backs, for a REPORT that says quality.
const uncheckedReason = (why, next, quality) => `section-team: your REPORT says ${quality}/10, but ${why}, so the grade cannot be checked. ${next}`
const TRY_AGAIN = 'Try the hand-back once more. If it is refused again, hand back with `Status: ungraded` and say why: the supervisor has the work graded.'
const REVIEW_AGAIN = 'Run section-team:reviewer again with a new Agent call and report the grade it gives, or hand back with `Status: ungraded` and say why.'
const unchecked = (why, quality = 9) => uncheckedReason(why, TRY_AGAIN, quality)
const NO_TRANSCRIPT = unchecked('your transcript is missing or cannot be read')
const NO_TOOL_CALL = unchecked('your transcript holds no tool call')
const DAMAGED_ROWS = unchecked('some rows of your transcript cannot be read and the others hold no reviewer call')
const FAILED_CALLS = unchecked('every reviewer call in your transcript ended in an error')
const noOverall = (quality = 9, checkout) =>
  uncheckedReason(`the reviewer's answer${checkout === undefined ? '' : ` for ${checkout}`} in your transcript has no \`Overall: <n>/10\` line`,
    REVIEW_AGAIN, quality)

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })

// Transcript lines in the shapes real section transcripts hold.
const agentCall = (subagent_type = 'section-team:reviewer', id = CALL, name = 'Agent') => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { subagent_type, prompt: 'grade it' } }] } })
const otherTool = { type: 'assistant', message: { content: [{ type: 'text', text: 'working' }, { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.mjs' } }] } }
const gradeBlock = overall => `[Subagent hand-back] The text below is the final report.\n\n  The changes hold up.\n  \n  ## GRADE\n  Overall: ${overall}/10\n  Verdict: pass\n  structure: 9 — small helpers\n  Fixes:\n  - none\n`
const toolResult = (text, id = CALL) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } })
const POINTER = `  This agent's report was delivered to you as a message from "${REVIEWER}" (its SubagentHandback call). Read it there; it is not repeated here.\n  \nagentId: ${REVIEWER} (use SendMessage with to: '${REVIEWER}', summary: '<5-10 word recap>' to continue this agent)\n<usage>subagent_tokens: 10</usage>`
const queued = prompt => ({ type: 'attachment', attachment: { type: 'queued_command', prompt } })
const agentMessage = (text, from = REVIEWER) => queued(`<agent-message from="${from}">\n${text}</agent-message>`)
const taskNotification = (text, id = REVIEWER) => queued(`<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${CALL}</tool-use-id>\n<result>${text}</result>\n</task-notification>`)

// The two ways the reviewer's answer reaches a section.
const inToolResult = overall => [agentCall(), toolResult(`${gradeBlock(overall)}\nagentId: ${REVIEWER} (use SendMessage)`)]
const inAttachment = overall => [agentCall(), toolResult(POINTER), agentMessage(gradeBlock(overall))]
const FORMS = { 'a tool_result': inToolResult, 'a queued_command attachment': inAttachment }

const asLines = entries => entries.map(entry => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n') + '\n'

// Lays out a session as Claude Code does, with the section's transcript in place; null leaves the file out.
function eventWith(entries) {
  const dir = mkdtempSync(join(tmpdir(), 'ct-grade-'))
  made.push(dir)
  const subagents = join(dir, SESSION, 'subagents')
  mkdirSync(subagents, { recursive: true })
  if (entries !== null) writeFileSync(join(subagents, `agent-${SECTION}.jsonl`), asLines(entries))
  return { agent_id: SECTION, session_id: SESSION, transcript_path: join(dir, `${SESSION}.jsonl`) }
}
const ruleFor = (entries, quality) => gradeRule(eventWith(entries), quality)

for (const [form, delivered] of Object.entries(FORMS)) {
  test(`a REPORT at or under the reviewer's grade passes, delivered in ${form}`, () => {
    assert.equal(ruleFor(delivered(9), 9), null)
    assert.equal(ruleFor(delivered(9), 8), null)
  })

  test(`a REPORT above the reviewer's grade is refused, delivered in ${form}`, () => {
    assert.equal(ruleFor(delivered(8), 9), mismatch(9, 8))
    assert.equal(ruleFor([otherTool, ...delivered(7), otherTool], 8.5), mismatch(8.5, 7))
  })
}

// wrong implementation: only section-team:reviewer is a reviewer call, so a kit:reviewer grade reads as no reviewer call
test("the kit's reviewer (kit:reviewer) is a reviewer call: its grade backs a REPORT as section-team:reviewer's does", () => {
  assert.equal(KIT_REVIEWER_TYPE, 'kit:reviewer')
  assert.deepEqual(REVIEWER_TYPES, ['section-team:reviewer', 'kit:reviewer'])
  const kit = overall => [agentCall(KIT_REVIEWER_TYPE), toolResult(`${gradeBlock(overall)}\nagentId: ${REVIEWER} (use SendMessage)`)]
  assert.equal(ruleFor(kit(9), 9), null)
  assert.equal(ruleFor(kit(8), 9), mismatch(9, 8))
  assert.equal(ruleFor([agentCall('kit:reviewer2'), toolResult(gradeBlock(9))], 9), NO_CALL)
})

// wrong implementation: the first Overall line read, or the lowest item taken from prose before the GRADE block
test("gradeOf: the answer's last Overall line and the lowest item after it, or null with no Overall line", () => {
  const answer = 'A first pass:\nOverall: 3/10\ntests: 1 — none yet\n## GRADE\nOverall: 8.5/10\nstructure: 7 — ok\n**tests**: 6.5 — thin\nsecurity: n/a\nFixes:\n- naming: 2 — later prose\n'
  assert.deepEqual(gradeOf(answer), { overall: 8.5, min_item: 6.5 })
  assert.deepEqual(gradeOf('## GRADE\nOverall: 9/10\nFixes:\n- none\n'), { overall: 9, min_item: null })
  assert.equal(gradeOf('Looks good; nothing to fix.'), null)
  assert.equal(gradeOf(undefined), null)
})

test('a task notification from the reviewer counts as delivery', () => {
  const entries = grade => [agentCall(), toolResult(`Async agent launched. agentId: ${REVIEWER}`), taskNotification(gradeBlock(grade))]
  assert.equal(ruleFor(entries(9), 9), null)
  assert.equal(ruleFor(entries(8), 9), mismatch(9, 8))
})

test('a tool_result whose content is a plain string is read', () => {
  const entry = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: CALL, content: gradeBlock(8) }] } }
  assert.equal(ruleFor([agentCall(), entry], 9), mismatch(9, 8))
})

test('no reviewer call at all is refused, with the exact wording', () => {
  assert.equal(ruleFor([otherTool], 9), NO_CALL)
  assert.equal(ruleFor([otherTool, agentCall('section-team:coder'), toolResult(gradeBlock(9))], 9), NO_CALL)
  assert.equal(ruleFor([agentCall('code-reviewer'), toolResult(gradeBlock(9))], 9), NO_CALL)
  assert.equal(ruleFor([agentCall('section-team:reviewer', CALL, 'Read'), toolResult(gradeBlock(9))], 9), NO_CALL)
})

// wrong implementation: a grade nobody can find in the reviewer's answer let through, so any number passes once a reviewer was called
test('a reviewer call with no readable grade is refused, and the reason says to run the reviewer again', () => {
  const cases = {
    'no result yet': [agentCall()],
    'the result of another call': [agentCall(), toolResult(gradeBlock(5), 'toolu_other')],
    'a pointer with nothing delivered': [agentCall(), toolResult(POINTER)],
    'a call the guard refused': [agentCall(), toolResult('section-team: run helpers in the foreground: pass `run_in_background: false`.')],
    'a result with no GRADE block': [agentCall(), toolResult('The changes pass: overall 5/10.')],
    'an answer without a number': [agentCall(), toolResult('## GRADE\nOverall: n/a\nVerdict: pass')],
    'a grade out of something else': [agentCall(), toolResult('Overall: 5/100')],
  }
  for (const [name, entries] of Object.entries(cases)) assert.equal(ruleFor(entries, 9), noOverall(), name)
})

test('only the last reviewer call counts', () => {
  assert.equal(ruleFor([...inToolResult(9), ...inToolResult(7)], 9), mismatch(9, 7))
  assert.equal(ruleFor([...inToolResult(7), ...inAttachment(9)], 9), null)
  assert.equal(ruleFor([...inToolResult(5), agentCall()], 9), noOverall(), 'the last call is still running, so the old grade says nothing')
  assert.equal(ruleFor([...inToolResult(9), otherTool, agentCall('section-team:coder', 'toolu_2'), toolResult('done', 'toolu_2')], 9), null, 'a later coder is no reviewer')
})

const [TREE, ID] = [`git-tree:${'a'.repeat(40)}`, `jcs-sha256:${'b'.repeat(64)}`]
const packetLine = (checkout, slice = 'S1') => `Packet: ${join(checkout, '.team', 'tmp', 'J-20261221T120000Z-abc123', slice, 'packet')} ${TREE} ${ID}`
const gapLine = checkout => `Packet: none ${join(checkout, '.team', 'gaps', 'packet', `${'b'.repeat(64)}.json`)} ${ID}`
let citing = 0
// A reviewer call whose prompt holds this line, and its answer: a text, or the grade of a GRADE block.
function reviewOf(line, answer) {
  const call = agentCall('section-team:reviewer', `toolu_c${++citing}`)
  call.message.content[0].input.prompt = `Grade it.\n${line}`
  return [call, toolResult(typeof answer === 'number' ? gradeBlock(answer) : answer, `toolu_c${citing}`)]
}
const refusedCall = line => {
  const [call, result] = reviewOf(line, 'section-team: the reviewer was not started.')
  result.message.content[0].is_error = true
  return [call, result]
}
const mismatchFor = (a, b, checkout) =>
  `section-team: your REPORT says ${a}/10, but the reviewer said ${b}/10${checkout === undefined ? '' : ` for ${checkout}`}.`
  + ' Report the lowest grade. When it is under the pass mark, have that review done again with a new Agent `section-team:reviewer` call, or hand back with'
  + ' `Status: partial`.'

// wrong implementation: the last call of all read alone, so a passing review of one repository hides a failing one of another; the first or the lowest
// review of a checkout, so no fix ever counts; a checkout told by the whole path of its packet, so each build is a new one; the text cut at the first
// /.team/, so a checkout kept inside another's .team/ is taken for that one; or a refusal that names no way on, so a low grade for a checkout holds for good
test('of reviews that cite packets of several checkouts the newest of each counts, and the REPORT is held to the lowest grade', () => {
  const [a, b] = [resolve('/work/a'), resolve('/work/b')]
  const inner = join(a, '.team', 'worktrees', 'x')
  assert.equal(ruleFor([...reviewOf(packetLine(a), 3), ...reviewOf(packetLine(b), 9)], 9), mismatchFor(9, 3, a))
  assert.equal(ruleFor([...reviewOf(packetLine(a), 9), ...reviewOf(packetLine(b), 3)], 9), mismatchFor(9, 3, b))
  assert.equal(ruleFor([...reviewOf(packetLine(a), 8), ...reviewOf(packetLine(b), 7), ...reviewOf(packetLine(inner), 9)], 8), mismatchFor(8, 7, b))
  assert.equal(ruleFor([...reviewOf(packetLine(a), 3), ...reviewOf(packetLine(inner), 9)], 9), mismatchFor(9, 3, a))
  assert.equal(ruleFor([...reviewOf(packetLine(a), 3), ...reviewOf(packetLine(b), 9), ...reviewOf(packetLine(a, 'S2'), 9)], 9), null)
  assert.equal(ruleFor([...reviewOf(packetLine(a), 9), ...reviewOf(packetLine(a, 'S2'), 7)], 9), mismatch(9, 7), 'one checkout needs no name')
  assert.equal(ruleFor([...reviewOf(packetLine(a), 3), ...reviewOf(gapLine(a), 9)], 9), null, 'a review with no packet is one of the same checkout')
  assert.equal(ruleFor([...reviewOf(gapLine(a), 3), ...reviewOf(packetLine(b), 9)], 9), mismatchFor(9, 3, a))
})

// wrong implementation: the paths compared as they are written, so one checkout under two names is two, and its failing review can never be made good
test('a checkout cited by a link and by its real path is one checkout', () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-grade-link-')))
  made.push(root)
  mkdirSync(join(root, 'real'))
  symlinkSync(join(root, 'real'), join(root, 'link'), 'junction')
  assert.equal(ruleFor([...reviewOf(packetLine(join(root, 'real')), 3), ...reviewOf(packetLine(join(root, 'link')), 9)], 9), null)
  if (process.platform !== 'win32') return
  assert.equal(ruleFor([...reviewOf(packetLine(join(root, 'real')), 3), ...reviewOf(packetLine(join(root, 'REAL')), 9)], 9), null)
})

// wrong implementation: the items of the last review alone; or a low item that does not say which review gave it
test('an item under the minimum in the newest review of any cited checkout is refused, naming that checkout', () => {
  const [a, b] = [resolve('/work/a'), resolve('/work/b')]
  const rule = (...reviews) => gradeRule(eventWith(reviews.flat()), 8, GATES.balanced)
  const low = rule(reviewOf(packetLine(a), itemBlock({ security: 5 })), reviewOf(packetLine(b), itemBlock({})))
  assert.ok(low?.startsWith(`section-team: the reviewer scored security 5/10 for ${a}, under the 6/10 minimum for an item.`), low)
  assert.equal(rule(reviewOf(packetLine(a), itemBlock({ security: 5 })), reviewOf(packetLine(b), itemBlock({})), reviewOf(packetLine(a), itemBlock({}))), null)
})

// wrong implementation: a review with no readable grade left out, so the other checkout's grade passes for both; or one that hides the grades that can be read
test('with no readable grade for one of the cited checkouts the hand-back is refused, naming that checkout, unless another review refuses it', () => {
  const [a, b] = [resolve('/work/a'), resolve('/work/b')]
  const check = (...reviews) => gradeCheck(eventWith(reviews.flat()), 9, GATES.balanced)
  assert.deepEqual(check(reviewOf(packetLine(a), 'no block'), reviewOf(packetLine(b), 9)), { reason: noOverall(9, a), notice: null })
  assert.deepEqual(check(reviewOf(packetLine(a), 'no block'), reviewOf(packetLine(b), 3)), { reason: mismatchFor(9, 3, b), notice: null })
})

// wrong implementation: a call that was refused taken for the newest review, so it hides the grade before it, or makes every hand-back read as unchecked; or a
// review outside git, which cites nothing, held against the project once it is a repository, where no such review can be made again
test('a refused call is no review, and a review that cites no packet counts only when it is the last', () => {
  const a = resolve('/work/a')
  const check = (...reviews) => gradeCheck(eventWith(reviews.flat()), 9, GATES.balanced)
  const PASSES = { reason: null, notice: null }
  assert.deepEqual(check(reviewOf(packetLine(a), 5), refusedCall(packetLine(a))), { reason: mismatch(9, 5), notice: null })
  assert.deepEqual(check(refusedCall('no line'), refusedCall(packetLine(resolve('/work/typo'))), reviewOf(packetLine(a), 9)), PASSES)
  assert.deepEqual(check(refusedCall(packetLine(a))), { reason: FAILED_CALLS, notice: null }, 'a refused call alone')
  assert.deepEqual(check(refusedCall(packetLine(a)), ['{not json']), { reason: FAILED_CALLS, notice: null }, 'and beside a row that cannot be read')
  assert.deepEqual(check(reviewOf('no line', 3), reviewOf(packetLine(a), 9)), PASSES)
  assert.deepEqual(check(reviewOf(packetLine(a), 9), reviewOf('no line', 3)), { reason: mismatchFor(9, 3), notice: null })
})

test('of two reviewer calls in one message, the last is the one read', () => {
  const both = { type: 'assistant', message: { content: [...agentCall('section-team:reviewer', 'toolu_a').message.content, ...agentCall('section-team:reviewer', 'toolu_b').message.content] } }
  assert.equal(ruleFor([both, toolResult(gradeBlock(5), 'toolu_b'), toolResult(gradeBlock(9), 'toolu_a')], 9), mismatch(9, 5))
})

test('text from anyone but that reviewer is not its grade', () => {
  const notTheReviewer = {
    'a coder quoting a grade': agentMessage('Applied the fixes.\nOverall: 5/10', 'acoder1'),
    'another task': taskNotification('Overall: 5/10', 'acoder1'),
    'the supervisor': queued('From main: the last round was\nOverall: 5/10'),
    'a message naming the reviewer in its text': queued(`From main: <agent-message from="${REVIEWER}">\nOverall: 5/10`),
    'a supervisor message naming the reviewer as a task id': queued(`From main: <task-id>${REVIEWER}</task-id>\nOverall: 5/10`),
    'a reviewer-shaped prompt in an attachment that is not queued': { type: 'attachment', attachment: { type: 'hook_success', prompt: `<agent-message from="${REVIEWER}">\n${gradeBlock(5)}</agent-message>` } },
  }
  for (const [name, entry] of Object.entries(notTheReviewer)) {
    assert.equal(ruleFor([...inAttachment(9), entry], 9), null, name)
    assert.equal(ruleFor([agentCall(), toolResult(POINTER), entry], 9), noOverall(), `${name}, with nothing from the reviewer`)
  }
  assert.equal(ruleFor([agentCall(), toolResult('no id here'), queued('From main:\nOverall: 9/10')], 9), noOverall(),
    'no agent id matches a message with no sender')
})

test('a later answer from the same reviewer replaces its first', () => {
  assert.equal(ruleFor([...inToolResult(7), agentMessage(gradeBlock(9))], 9), null)
  assert.equal(ruleFor([...inToolResult(9), agentMessage(gradeBlock(7))], 9), mismatch(9, 7))
})

test('a reviewer resumed by SendMessage was asked again, so only what it said after that counts', () => {
  const resume = to => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_s', name: 'SendMessage', input: { to, message: 'grade again' } }] } })
  assert.equal(ruleFor([...inToolResult(7), resume(REVIEWER), agentMessage(gradeBlock(9))], 9), null)
  assert.equal(ruleFor([...inToolResult(9), resume(REVIEWER), agentMessage(gradeBlock(7))], 9), mismatch(9, 7))
  // A real section: the second grade reached it only as the supervisor's relay, which is no readable result.
  assert.equal(ruleFor([...inToolResult(7), resume(REVIEWER), queued('From main: your reviewer re-graded the wave at 9/10, a pass.')], 9), noOverall())
  const relayed = { type: 'user', message: { content: 'From main: your reviewer re-graded the wave at 9/10.' } }
  assert.equal(ruleFor([...inToolResult(7), resume(REVIEWER), relayed], 9), noOverall())
  assert.equal(ruleFor([...inToolResult(7), resume('acoder1')], 9), mismatch(9, 7), 'resuming a coder asks the reviewer nothing')
  assert.equal(ruleFor([agentCall(), toolResult(POINTER), agentMessage(gradeBlock(5)), resume(REVIEWER)], 9), noOverall(),
    'the answer to the new ask has not come yet')
})

test('the copies a transcript keeps of an API request are not calls', () => {
  const blob = entry => ({ ...entry, type: 'api-request-blob' })
  assert.equal(ruleFor([...inToolResult(8), blob(agentCall())], 9), mismatch(9, 8), 'a copy after the result must not hide the result')
  assert.equal(ruleFor([otherTool, blob(agentCall()), toolResult(gradeBlock(9))], 9), NO_CALL, 'a copy alone is no call')
  assert.equal(ruleFor([blob(otherTool)], 9), NO_TOOL_CALL, 'a copy alone is no tool call either')
  const resent = blob({ message: { content: [{ type: 'tool_use', id: 'toolu_s', name: 'SendMessage', input: { to: REVIEWER } }] } })
  assert.equal(ruleFor([...inAttachment(8), resent], 9), mismatch(9, 8), 'a copied SendMessage is no new ask')
})

test('an agent id quoted in the review does not stand in for the real one at its end', () => {
  const quoting = `agentId: acoder1 came up in the diff.\n${POINTER}`
  assert.equal(ruleFor([agentCall(), toolResult(quoting), agentMessage(gradeBlock(8))], 9), mismatch(9, 8))
})

test('the last Overall line is the grade, however it is spaced or marked, and only a line that starts with it counts', () => {
  const said = text => ruleFor([agentCall(), toolResult(text)], 9.5)
  assert.equal(said(`Overall: 5/10 last round.\n${gradeBlock(8)}`), mismatch(9.5, 8))
  assert.equal(said('## GRADE\n  Overall: 8.5/10'), mismatch(9.5, 8.5))
  assert.equal(said('## GRADE\nOverall: 8 / 10'), mismatch(9.5, 8))
  assert.equal(said('## GRADE\n**Overall:** 8/10'), mismatch(9.5, 8))
  assert.equal(said('## GRADE\n**Overall: 8/10**'), mismatch(9.5, 8))
  assert.equal(said('## GRADE\r\noverall: 8/10\r\nVerdict: fail'), mismatch(9.5, 8))
  assert.equal(said('naming: 5 — clear overall: 3/10'), noOverall(9.5))
  assert.equal(said('- the overall: 3/10 mark'), noOverall(9.5))
  assert.equal(said('Overall:\n3/10 of the files are new'), noOverall(9.5))
  assert.equal(said('Overall\n: 3/10'), noOverall(9.5))
  assert.equal(said('Overall: 3\n/10'), noOverall(9.5))
  assert.equal(said('Overall: 3/\n10'), noOverall(9.5))
  assert.equal(said('## GRADE\n\tOverall:\t8/10'), mismatch(9.5, 8))
})

test('a reviewer call far from the end of a huge transcript is still found', () => {
  const padding = { type: 'user', message: { content: 'x'.repeat(400 * 1024) } }
  assert.equal(ruleFor([...inToolResult(9), padding], 9), null)
  assert.equal(ruleFor([...inToolResult(8), padding], 9), mismatch(9, 8))
  assert.equal(ruleFor([agentCall(), padding, toolResult(POINTER), padding, agentMessage(gradeBlock(8))], 9), mismatch(9, 8))
})

// wrong implementation: what cannot be read let through with a notice, so a made-up grade passes wherever the transcript is missing, damaged or in a shape
// this code does not know
test('a grade is refused when the transcript is missing, damaged or holds no tool call, and the reason says what could not be checked', () => {
  const cases = {
    'no file': [null, NO_TRANSCRIPT],
    'an empty file': [[], NO_TOOL_CALL],
    'no tool call at all': [
      [{ type: 'assistant', message: { content: 'hello' } }, { type: 'user', message: { content: 'hi' } }, { type: 'assistant' }, 5, []], NO_TOOL_CALL],
    'odd content parts': [[{ type: 'assistant', message: { content: [null, 5, 'text'] } }], NO_TOOL_CALL],
    'a half-written last line': [[otherTool, '{"type":"assist'], DAMAGED_ROWS],
    'a damaged first line': [['{not json', otherTool], DAMAGED_ROWS],
    'nothing but a damaged line': [['{not json'], DAMAGED_ROWS],
    'every row read and no reviewer call': [[otherTool], NO_CALL],
  }
  for (const [name, [entries, reason]] of Object.entries(cases)) {
    assert.deepEqual(gradeCheck(eventWith(entries), 9, GATES.balanced), { reason, notice: null }, name)
  }
})

test('a row that is not JSON is skipped: the rest still decides', () => {
  assert.equal(ruleFor(['{not json', ...inToolResult(5)], 9), mismatch(9, 5))
  assert.equal(ruleFor([...inToolResult(5), '{not json'], 9), mismatch(9, 5))
  assert.equal(ruleFor(['{not json', ...inToolResult(9)], 9), null)
})

// wrong implementation: a blank line counted as a row that was left out, so the reason names damage that is not there
test('a blank line is no row that was left out: a missing reviewer call beside it is told as missing', () => {
  for (const blank of ['', '   ', '\t', '\r']) assert.deepEqual(gradeCheck(eventWith([otherTool, blank]), 9, GATES.balanced), { reason: NO_CALL, notice: null }, JSON.stringify(blank))
})

test('a null line is valid JSON and does not hide the rest', () => {
  assert.equal(ruleFor(['null', ...inToolResult(5)], 9), mismatch(9, 5))
})

test('an event that does not name a readable transcript is refused, and an agent id cannot leave the subagents folder', () => {
  const folder = eventWith(null)
  mkdirSync(join(folder.transcript_path.replace(/\.jsonl$/, ''), 'subagents', `agent-${SECTION}.jsonl`))
  const e = eventWith(inToolResult(9))
  assert.equal(gradeRule(e, 9), null, 'control: the same transcript passes when it can be found')
  const broken = [
    folder,
    { ...e, agent_id: undefined },
    { ...e, agent_id: 5 },
    { ...e, agent_id: '' },
    { ...e, agent_id: `../subagents/agent-${SECTION}` },
    { ...e, session_id: undefined },
    { ...e, session_id: '../x' },
    { ...e, transcript_path: undefined },
    { ...e, transcript_path: 5 },
  ]
  for (const event of broken) assert.deepEqual(gradeCheck(event, 9, GATES.balanced), { reason: NO_TRANSCRIPT, notice: null }, JSON.stringify(event))
})

// The same event for a section that a workflow started: its transcript lies in a folder of that workflow's run. usual is what the usual place holds.
function inWorkflow(entries, usual = null, run = 'wf_1a2b3c4d-5e6') {
  const e = eventWith(usual)
  const runs = join(e.transcript_path.replace(/\.jsonl$/, ''), 'subagents', 'workflows')
  mkdirSync(join(runs, 'wf_00000000-000'), { recursive: true })
  mkdirSync(join(runs, run), { recursive: true })
  writeFileSync(join(runs, run, `agent-${SECTION}.jsonl`), asLines(entries))
  return e
}

// wrong implementation: the usual place alone read, so a real grade is refused as one with no transcript; a made-up grade let through because its section runs
// in a workflow; the first run's folder taken for the one that holds the transcript; or the workflow's file read though the usual place has one
test('the transcript of a section inside a workflow is read where Claude Code keeps it, when the usual place has none', () => {
  const verdict = e => gradeCheck(e, 9, GATES.balanced)
  assert.deepEqual(verdict(inWorkflow(inToolResult(9))), { reason: null, notice: null })
  assert.deepEqual(verdict(inWorkflow(inToolResult(6))), { reason: mismatch(9, 6), notice: null })
  assert.deepEqual(verdict(inWorkflow([otherTool])), { reason: NO_CALL, notice: null })
  assert.deepEqual(verdict(inWorkflow(['{not json'])), { reason: DAMAGED_ROWS, notice: null })
  assert.deepEqual(verdict(inWorkflow(inToolResult(9), inToolResult(6))), { reason: mismatch(9, 6), notice: null }, 'the usual place comes first')
  assert.deepEqual(verdict(inWorkflow(inToolResult(9), null, 'other')), { reason: NO_TRANSCRIPT, notice: null }, 'no folder of a run')
  assert.deepEqual(verdict({ ...inWorkflow(inToolResult(9)), agent_id: `../wf_1a2b3c4d-5e6/agent-${SECTION}` }), { reason: NO_TRANSCRIPT, notice: null })
})

test('a readable transcript gives its answer with no notice', () => {
  assert.deepEqual(gradeCheck(eventWith(inToolResult(9)), 9, GATES.balanced), { reason: null, notice: null })
  assert.deepEqual(gradeCheck(eventWith(inToolResult(8)), 9, GATES.balanced), { reason: mismatch(9, 8), notice: null })
})

test('a reviewer call made through the Task tool name counts like one made through Agent', () => {
  const entries = grade => [agentCall('section-team:reviewer', CALL, 'Task'), toolResult(gradeBlock(grade))]
  assert.equal(ruleFor(entries(8), 9), mismatch(9, 8))
  assert.equal(ruleFor(entries(9), 9), null)
})

test('senderOf names the agent behind a queued hand-back, and nobody for anything else', () => {
  assert.equal(senderOf(`<agent-message from="${REVIEWER}">\nhi`), REVIEWER)
  assert.equal(senderOf(`<task-notification>\n<task-id>${REVIEWER}</task-id>`), REVIEWER)
  assert.equal(senderOf(`From main: <task-id>${REVIEWER}</task-id>`), undefined)
  assert.equal(senderOf('plain job'), undefined)
})

// The mode's item minimum: a REPORT may not hand back done while the reviewer scored an item under it.
const ITEMS = ['structure', 'naming', 'duplication', 'size', 'errors', 'tests', 'security', 'leftovers']
const itemBlock = (scores, { overall = 8, mark = line => `  ${line}`, before = '' } = {}) =>
  `${before}## GRADE\n  Overall: ${overall}/10\n  Verdict: fail\n${ITEMS.map(name => mark(`${name}: ${scores[name] ?? 9} — reason`)).join('\n')}\n  Fixes:\n  - fix it\n`
const itemRule = (text, gate, quality = 8) => gradeRule(eventWith([agentCall(), toolResult(`${text}\nagentId: ${REVIEWER} (use SendMessage)`)]), quality, gate)
const lowItem = (name, score, min) => `section-team: the reviewer scored ${name} ${score}/10, under the ${min}/10 minimum for an item. Give the fix list to a coder and grade again with a new Agent \`section-team:reviewer\` call, or hand back with \`Status: partial\` once the fix rounds are used.`

test('an item under the mode minimum is refused, naming the item, its score and the minimum', () => {
  assert.equal(itemRule(itemBlock({ security: 5 }), GATES.balanced), lowItem('security', 5, 6))
  assert.equal(itemRule(itemBlock({ naming: 5.5 }), GATES.balanced), lowItem('naming', 5.5, 6))
})

test('an item exactly at the minimum passes, and no gate means no minimum', () => {
  assert.equal(itemRule(itemBlock(Object.fromEntries(ITEMS.map(name => [name, 6]))), GATES.balanced), null)
  assert.equal(itemRule(itemBlock({ security: 5 }), undefined), null)
})

test('Max refuses an item at 6 and allows 7', () => {
  assert.equal(itemRule(itemBlock({ errors: 6 }, { overall: 9 }), GATES.max, 9), lowItem('errors', 6, 7))
  assert.equal(itemRule(itemBlock({ errors: 7 }, { overall: 9 }), GATES.max, 9), null)
})

test('tests: n/a is ignored, and bold or list-marked item lines are read', () => {
  assert.equal(itemRule(itemBlock({ tests: 'n/a' }), GATES.balanced), null)
  assert.equal(itemRule(itemBlock({ security: 5 }, { mark: line => `  - **${line.replace(':', ':**')}` }), GATES.balanced), lowItem('security', 5, 6))
  assert.equal(itemRule(itemBlock({ security: 5 }, { mark: line => line.toUpperCase() }), GATES.balanced), lowItem('security', 5, 6))
})

test('prose above the block that looks like an item line is not a score', () => {
  assert.equal(itemRule(itemBlock({}, { before: 'security: 3 issues found, all fixed\nnaming: 2 nits\n' }), GATES.balanced), null)
})

test('only the last answer of a resumed reviewer counts for items', () => {
  const resume = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_s', name: 'SendMessage', input: { to: REVIEWER, message: 'again' } }] } }
  const entries = [...inToolResult(7), resume, agentMessage(itemBlock({}))]
  entries[1] = toolResult(`${itemBlock({ security: 5 })}\nagentId: ${REVIEWER} (use SendMessage)`)
  assert.equal(gradeRule(eventWith(entries), 8, GATES.balanced), null)
})

test('a reviewer grade above the REPORT is still refused first, and a block with no item lines allows', () => {
  assert.equal(itemRule(itemBlock({ security: 5 }), GATES.balanced, 9), mismatch(9, 8))
  assert.equal(ruleFor(inToolResult(8).map(entry => entry).slice(0, 2), 8), null)
  assert.equal(gradeRule(eventWith(inToolResult(8)), 8, GATES.max), null)
})

test('at handback, done with a low item is refused and partial with the same item is let through', () => {
  const home = mkdtempSync(join(tmpdir(), 'ct-grade-home-'))
  made.push(home)
  const base = eventWith([agentCall(), toolResult(`${itemBlock({ security: 5 })}\nagentId: ${REVIEWER} (use SendMessage)`)])
  const handback = status => ({ ...base, agent_type: 'section-team:backend', tool_name: 'SubagentHandback', tool_input: { message: `## REPORT · backend · 2026-11-05 10:00\nStatus: ${status}\nJob: api\nChanged: src/api.mjs\nQuality: 8/10 (reviewer, 2 fix rounds)\n` } })
  assert.equal(decide(handback('done'), {}, home), lowItem('security', 5, 6))
  assert.equal(decide(handback('partial'), {}, home), null)
})
