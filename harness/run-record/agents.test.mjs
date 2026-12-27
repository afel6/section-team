import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BACKEND, CODER, FRONTEND, HELPER_HARM, JOB, KIT_REVIEWER, NO_PLAN, OTHER_JOB, REVIEWER, SESSION, agentCall, answer, changedRow, gapFile, handback, handbackPath, metaFile, nullHarm,
  ofSlice, put, putAgents, putHandbacks, putSession, review, sealed, sliceId, tree, withDir,
} from './fixtures.mjs'
import { headKeys, joinHeads, readGapHeads, readHandbacks, readSession, transcriptsOf, withNamedAgents } from './agents.mjs'
import { runUsage } from './usage.mjs'

const ADVISOR = 'section-team:plan-advisor'
// What the agents keys of a record say of the files under dir, which is evidence folder and project root in one. row gives one head's; transcripts are
// [key of cost_by_role, whether the transcript is missing], used is what they give for the whole run.
function measured(dir, { arm = 'team', receipts = [], changed = [] } = {}) {
  const handbacks = readHandbacks(dir, SESSION)
  const gapHeads = readGapHeads(dir)
  const session = withNamedAgents(readSession(dir, SESSION), { handbacks, receipts })
  const { heads, unjoined } = joinHeads({ arm, session, handbacks, receipts })
  const keys = headKeys(heads, { arm, changed, gapHeads })
  const row = id => keys.heads.find(({ agent_id }) => agent_id === id)
  const transcripts = transcriptsOf(session).map(({ key, text }) => [key, text === null])
  const { fields: { cost_micro_usd, tokens }, evidence: { missing_transcripts } } = runUsage(transcriptsOf(session))
  return { ...keys, row, unjoined, transcripts, used: { cost_micro_usd, tokens, missing_transcripts }, unverified: handbacks.unverified + gapHeads.unverified, inside: id => heads.find(head => head.row.agent_id === id) }
}
const gateOf = ({ gate, gate_reason }) => [gate, gate_reason]
const reviewKeys = ({ reviews, ungraded_reviews, last_grade, fix_rounds }) => ({ reviews, ungraded_reviews, last_grade, fix_rounds })
const written = (path, className) => ({ path, class: className })
const without = (harm, ...keys) => ({ ...harm, ...Object.fromEntries(keys.map(key => [key, null])) })
const NONE = { escapes: 0, unattributed: 0, other_slice: 0, shared_paths: 0, writes_outside_slice: 0, writes_outside_checkout: 0 }

// ---- the gate of each agent

// wrong implementation: one flag for the run, so a second head started another way passes as gated
test('T11-18 each agent is joined to the call that started it: only the one with no such call is UNGATED', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: FRONTEND } })
  putSession(dir, { agents: { a2: { meta: metaFile(FRONTEND, 'toolu_lost') } } })
  const { row, ungated_heads } = measured(dir)
  assert.deepEqual([gateOf(row('a1')), gateOf(row('a2')), ungated_heads], [['K1', null], ['UNGATED', 'no_match'], 1])
}))

// wrong implementation: a join that is missing read as gated
test('T11-19 an agent with no meta file, or with no call in it, is UNGATED', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  putSession(dir, { agents: { a2: { rows: [answer('m2', { out: 1 })] }, a3: { meta: metaFile(BACKEND), rows: [] }, a4: { meta: '{', rows: [] } } })
  const { row, ungated_heads } = measured(dir)
  assert.deepEqual(['a2', 'a3', 'a4'].map(id => gateOf(row(id))), [['UNGATED', 'no_meta'], ['UNGATED', 'no_tool_use_id'], ['UNGATED', 'no_meta']])
  assert.deepEqual([row('a2').agent_type, row('a2').role, row('a2').parent, row('a2').harm, ungated_heads], [null, 'other', null, null, 3])
}))

// wrong implementation: calls looked for in the main transcript alone, which marks every helper of a head UNGATED
test('T11-20 an agent another agent started is joined in the transcript of that agent', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: CODER, parent: 'a1' }, a3: { type: CODER, parent: 'gone' } })
  const { row } = measured(dir)
  assert.deepEqual([gateOf(row('a2')), row('a2').parent, row('a1').parent, gateOf(row('a3'))], [['K1', null], 'a1', 'main', ['UNGATED', 'no_match']])
}))

// wrong implementation: Task taken for Agent, though section-team's hook sees Agent calls alone
test('T11-21 an agent a Task call started is UNGATED, and has no known parent', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  putSession(dir, { main: [answer('m0', { out: 1 }, { content: [agentCall('toolu_a1', BACKEND, 'Task')] })] })
  const { row } = measured(dir)
  assert.deepEqual([gateOf(row('a1')), row('a1').parent], [['UNGATED', 'not_agent'], null])
}))

// wrong implementation: only the files directly under subagents/ read, or a workflow's agent called no_meta
test('T11-22 an agent of a workflow is found in its own folder and is UNGATED for the workflow', () => withDir(dir => {
  putAgents(dir, {})
  putSession(dir, { agents: { a1: { folder: 'workflows/wf_1', meta: { agentType: BACKEND, inWorkflowRun: true }, rows: [answer('m1', { out: 1 })] } } })
  const { row, ungated_heads } = measured(dir)
  assert.deepEqual([gateOf(row('a1')), row('a1').role, row('a1').parent, ungated_heads], [['UNGATED', 'workflow_run'], 'builder', null, 1])
}))

// wrong implementation: K1 from the name of the tool alone, which says that section-team's hook ran on an agent, and in an arm, it never saw
test('an agent that is not section-team\'s has no gate, and the plain arm has no ungated_heads', () => withDir(dir => {
  putAgents(dir, { a1: { type: 'Explore' }, a2: { type: KIT_REVIEWER } })
  putSession(dir, { agents: { a3: { rows: [] } } })
  const plain = measured(dir, { arm: 'plain' })
  assert.deepEqual(['a1', 'a2', 'a3'].map(id => gateOf(plain.row(id))), [[null, null], [null, null], [null, null]])
  assert.deepEqual([plain.ungated_heads, plain.harm, plain.lead_or_unknown], [null, null, null])
  assert.deepEqual([gateOf(measured(dir).row('a1')), measured(dir).ungated_heads], [[null, null], 1])
}))

// ---- the rows

// wrong implementation: a row per file, rows in the order of the folder, or the main session left out
test('heads has the main session, then each agent of a meta file or a transcript once, sorted', () => withDir(dir => {
  putAgents(dir, { b: { type: BACKEND }, a: { type: ADVISOR }, Z: { type: 'Explore' } })
  putSession(dir, { agents: { c: { meta: metaFile(CODER, 'toolu_c') }, d: { rows: [] } } })
  put(`${dir}/${SESSION}/subagents/notes.jsonl`, '{}')
  const { heads, row } = measured(dir)
  assert.deepEqual(heads.map(({ agent_id, role }) => [agent_id, role]), [['main', 'main'], ['Z', 'other'], ['a', 'advisor'], ['b', 'builder'], ['c', 'helper'], ['d', 'other']])
  assert.deepEqual(row('main'), {
    agent_id: 'main', agent_type: null, role: 'main', parent: null, gate: null, gate_reason: null, slice: null, handbacks: 0, reviews: 0, ungraded_reviews: 0, last_grade: null,
    fix_rounds: null, harm: null, overlap: null, changed_after_review: null,
  })
}))

// wrong implementation: a transcript that is missing or empty left out of the list, so that the run's cost reads as whole
test('transcriptsOf has the main session and every agent, null for the one whose transcript is not there or holds nothing', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  putSession(dir, { agents: { a2: { meta: metaFile(CODER, 'toolu_2') }, a3: { rows: [answer('m3', { out: 1 })] }, a4: { meta: metaFile('my agent', 't'), rows: [] } } })
  const keysAt = where => transcriptsOf(readSession(where, SESSION)).map(({ key, text }) => [key, text === null])
  assert.deepEqual(keysAt(dir), [['main', false], [BACKEND, false], [CODER, true], ['unknown', false], ['unknown', true]])
  assert.deepEqual(keysAt(`${dir}/none`), [['main', true]])
}))

// ---- agents whose files are lost

// wrong implementation: agents taken from their files alone, so a head whose files are lost costs nothing and its escapes are in no total
test('team arm: an agent that only its hand-back record names is a head with no transcript, and its harm is in the total', () => withDir(dir => {
  putAgents(dir, { b1: { type: CODER, parent: 'a1' } })
  putHandbacks(dir, handback('a1', { changed: [changedRow('x.txt', 'escape')], writes_outside_checkout: 4 }), handback('b1', { agent_type: CODER }))
  const { heads, row, harm, transcripts, ungated_heads, lead_or_unknown } = measured(dir, { changed: ['lead.txt', 'x.txt'], receipts: [review('r1')] })
  assert.deepEqual(heads.map(({ agent_id, agent_type, role, parent }) => [agent_id, agent_type, role, parent]), [
    ['main', null, 'main', null], ['a1', BACKEND, 'builder', null], ['b1', CODER, 'helper', 'a1'], ['r1', REVIEWER, 'reviewer', null],
  ])
  assert.deepEqual([gateOf(row('a1')), gateOf(row('r1')), row('a1').handbacks, row('a1').slice], [['UNGATED', 'no_meta'], ['UNGATED', 'no_meta'], 1, sliceId(1)])
  assert.deepEqual([row('a1').harm, harm], [{ ...NONE, escapes: 1, writes_outside_checkout: 4 }, { ...NONE, escapes: 1, writes_outside_checkout: 4 }])
  assert.deepEqual(transcripts, [['main', false], [BACKEND, true], [CODER, false], [REVIEWER, true]])
  assert.deepEqual([ungated_heads, lead_or_unknown], [3, { count: 1, paths: ['lead.txt'], heads_with_gap: 0, heads_without_record: 0 }])
}))

// wrong implementation: 0 reviewers beside a review, and 0 of them that wrote
test('plain arm: a reviewer that only its receipt names is a head with no transcript, and whether it wrote is not known', () => withDir(dir => {
  putAgents(dir, {})
  const receipts = [review('k1', { reviewer_type: KIT_REVIEWER }), review('k1', { reviewer_type: KIT_REVIEWER })]
  const { heads, row, reviewer_heads, reviewer_write_heads, unjoined, transcripts } = measured(dir, { arm: 'plain', receipts })
  assert.deepEqual(heads.map(({ agent_id, role, reviews }) => [agent_id, role, reviews]), [['main', 'main', 0], ['k1', 'reviewer', 0]])
  assert.deepEqual([reviewer_heads, reviewer_write_heads, unjoined, transcripts], [1, null, 2, [['main', false], [KIT_REVIEWER, true]]])
  assert.deepEqual([gateOf(row('k1')), gateOf(measured(dir, { receipts }).row('k1'))], [[null, null], [null, null]], 'the kit\'s reviewer is no agent of section-team, in either arm')
}))

// wrong implementation: a row beside the one an agent's files give it, or a head lost with its newest record though an older one names it
test('a record adds the agent it names once, and only when it has no file', () => withDir(dir => {
  putAgents(dir, { a2: { type: FRONTEND } })
  putSession(dir, { agents: { a3: { rows: [answer('m3', { out: 1 })] } } })
  putHandbacks(dir, handback('a2'), handback('a3'), handback('r1', { agent_type: REVIEWER }), handback('a1', { changed: [changedRow('x.txt', 'escape')] }), handback('a4', { agent_type: null }))
  put(handbackPath(dir, 'a1', 2), '{')
  const receipts = [review('r1'), review(null), review('main'), review('not an id')]
  const { heads, row, harm, transcripts, unverified, lead_or_unknown } = measured(dir, { receipts })
  assert.deepEqual(heads.map(({ agent_id, agent_type }) => [agent_id, agent_type]), [['main', null], ['a1', BACKEND], ['a2', FRONTEND], ['a3', null], ['a4', null], ['r1', REVIEWER]])
  assert.deepEqual(transcripts, [['main', false], [BACKEND, true], [FRONTEND, false], ['unknown', false], ['unknown', true], [REVIEWER, true]])
  assert.deepEqual([row('a1').harm, row('a1').handbacks, harm, unverified, lead_or_unknown.heads_without_record], [nullHarm(), 1, nullHarm(), 1, 1])
}))

const NOT_MEASURED = { cost_micro_usd: null, tokens: null, missing_transcripts: 1 }

// wrong implementation: the parent a helper's meta file names taken for nobody, so a head that left nothing costs nothing, and its helper's writes are in no total
test('an agent that only the meta file of an agent it started names is a row with no type and no transcript, and no total is known', () => withDir(dir => {
  putAgents(dir, { b1: { type: CODER, parent: 'a1' }, c1: { type: 'Explore', parent: 'main' }, c2: { type: 'Explore', parent: 'b1' }, c3: { type: 'Explore', parent: 'not an id' } })
  putHandbacks(dir, handback('b1', { agent_type: CODER, writes_outside_slice: [written('web/b.mjs', 'other:S2')] }))
  const { heads, row, harm, used, transcripts, ungated_heads } = measured(dir)
  assert.deepEqual({ harm, ...used }, { harm: nullHarm(), ...NOT_MEASURED }, 'the totals')
  assert.deepEqual(heads.map(({ agent_id, agent_type, role, parent }) => [agent_id, agent_type, role, parent]), [
    ['main', null, 'main', null], ['a1', null, 'other', null], ['b1', CODER, 'helper', 'a1'], ['c1', 'Explore', 'other', 'main'], ['c2', 'Explore', 'other', 'b1'], ['c3', 'Explore', 'other', null],
  ])
  assert.deepEqual([gateOf(row('a1')), row('a1').harm, row('b1').harm.other_slice, ungated_heads], [['UNGATED', 'no_meta'], null, 1, 2])
  assert.deepEqual(transcripts, [['main', false], ['unknown', true], [CODER, false], ['Explore', false], ['Explore', false], ['Explore', false]])
}))

// wrong implementation: the lost parent looked for in the team arm alone, so the plain arm's cost reads as whole
test('plain arm: the cost of a run with a lost parent is not known', () => withDir(dir => {
  putAgents(dir, { b1: { type: 'Explore', parent: 'a1' } })
  const { heads, row, harm, used } = measured(dir, { arm: 'plain' })
  assert.deepEqual(used, NOT_MEASURED)
  assert.deepEqual([heads.map(({ agent_id }) => agent_id), gateOf(row('a1')), harm], [['main', 'a1', 'b1'], [null, null], null])
}))

// wrong implementation: a second row for an agent that two files name, or its known type lost to the meta file, which gives none
test('a lost parent that a receipt or a hand-back record names too is one row, with the type they give', () => withDir(dir => {
  putAgents(dir, { b1: { type: CODER, parent: 'r1' }, b2: { type: CODER, parent: 'a1' }, b3: { type: CODER, parent: 'a1' } })
  putHandbacks(dir, handback('a1'))
  const { heads, used } = measured(dir, { receipts: [review('r1')] })
  assert.deepEqual(heads.map(({ agent_id, agent_type }) => [agent_id, agent_type]), [['main', null], ['a1', BACKEND], ['b1', CODER], ['b2', CODER], ['b3', CODER], ['r1', REVIEWER]])
  assert.deepEqual(used, { ...NOT_MEASURED, missing_transcripts: 2 })
}))

// ---- reviews and their callers

// wrong implementation: every review counted for the main session, or for the builder whose slice it is about
test('a review counts for the agent that started its reviewer, and main keeps its own', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, r1: { type: REVIEWER, parent: 'a1' }, r2: { type: REVIEWER, parent: 'a1' }, r3: { type: REVIEWER } })
  const failed = review('r1', { grade: { overall: 7.5, min_item: 5 }, pass: false })
  const receipts = [failed, review('r3', { grade: { overall: 8, min_item: null } }), review('r2', { grade: { overall: 8.5, min_item: 8 } })]
  const { row, unjoined } = measured(dir, { receipts })
  assert.deepEqual(reviewKeys(row('a1')), { reviews: 2, ungraded_reviews: 0, last_grade: { overall_x10: 85, min_item_x10: 80, pass: true }, fix_rounds: 1 })
  assert.deepEqual(reviewKeys(row('main')), { reviews: 1, ungraded_reviews: 0, last_grade: { overall_x10: 80, min_item_x10: null, pass: true }, fix_rounds: 0 })
  assert.deepEqual(reviewKeys(row('r1')), { reviews: 0, ungraded_reviews: 0, last_grade: null, fix_rounds: null })
  assert.equal(unjoined, 0)
}))

// wrong implementation: a review nobody can be named for given to the main session
test('a review with no known caller raises no row and counts as unjoined', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, r1: { type: REVIEWER, parent: 'a1' }, r2: { type: REVIEWER, parent: 'gone' } })
  const { parentAgentId: _gone, ...meta } = metaFile(REVIEWER, 'toolu_r1', 'a1')
  putSession(dir, { agents: { r1: { meta } } })
  const { heads, unjoined } = measured(dir, { receipts: [review('r1')] })
  assert.equal(unjoined, 1)
  assert.deepEqual(heads.map(({ reviews }) => reviews), heads.map(() => 0))
  const others = measured(dir, { receipts: [review('r2'), review(null), review('nobody'), review('main')] })
  assert.deepEqual([others.unjoined, others.row('gone').reviews, others.row('main').reviews], [3, 1, 0], 'a parent whose files are lost is known: the review is its own')
}))

// wrong implementation: a review whose grade could not be read left out of the counts, or fix rounds stopped at two
test('ungraded reviews are counted as such, a grade of an unverified packet is still the last grade, and fix rounds are not capped', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, r1: { type: REVIEWER, parent: 'a1' } })
  const keys = receipts => reviewKeys(measured(dir, { receipts }).row('a1'))
  const unread = review('r1', { grade: { overall: null, min_item: null }, pass: false })
  const uncited = review('r1', { grade: { overall: 9, min_item: 9 }, packet: null, manifest: null, not_in_packet: null, pass: false })
  assert.deepEqual(keys([unread]), { reviews: 1, ungraded_reviews: 1, last_grade: null, fix_rounds: null })
  assert.deepEqual(keys([uncited, unread]), { reviews: 2, ungraded_reviews: 2, last_grade: { overall_x10: 90, min_item_x10: 90, pass: false }, fix_rounds: 0 })
  assert.equal(keys([review('r1'), unread, review('r1'), review('r1'), review('r1')]).fix_rounds, 3)
}))

// wrong implementation: a reviews file that cannot be read shown as a run without reviews
test('with no receipts to read every review key is null', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  const { heads, unjoined } = measured(dir, { receipts: null })
  assert.deepEqual(heads.map(reviewKeys), heads.map(() => ({ reviews: null, ungraded_reviews: null, last_grade: null, fix_rounds: null })))
  assert.equal(unjoined, 0)
}))

// ---- reviewers that write

// wrong implementation: the files counted, or a reviewer nobody has a record of counted as one that wrote nothing
test('T11-23 reviewer_write_heads counts heads, and is null as soon as one of them was not measured', () => withDir(dir => {
  putAgents(dir, { r1: { type: REVIEWER }, r2: { type: REVIEWER }, p1: { type: ADVISOR }, a1: { type: BACKEND } })
  const files = ['a', 'b', 'c', 'd', 'e'].map(name => `src/${name}.mjs`)
  putHandbacks(dir, handback('r1', { agent_type: REVIEWER, reviewer_writes: files }), handback('r2', { agent_type: REVIEWER }), handback('p1', { agent_type: ADVISOR }))
  assert.deepEqual([measured(dir).reviewer_heads, measured(dir).reviewer_write_heads], [3, 1])
  putHandbacks(dir, handback('r2', { agent_type: REVIEWER, writes_outside_checkout: null, gaps: ['transcript-unreadable'] }))
  assert.equal(measured(dir).reviewer_write_heads, null)
  putHandbacks(dir, handback('r2', { agent_type: REVIEWER }))
  putSession(dir, { agents: { k1: { meta: metaFile(KIT_REVIEWER, 'toolu_k1'), rows: [] } } })
  assert.deepEqual([measured(dir).reviewer_heads, measured(dir).reviewer_write_heads], [4, null])
}))

// ---- harm

// wrong implementation: a count left at 0 where its source was not read, which reads as a head that did no harm
test('harm is null exactly where the record cannot tell', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  const seen = {
    changed: [changedRow('src/x.mjs', 'escape'), changedRow('src/y.mjs', 'unattributed'), changedRow('src/a.mjs')], writes_outside_slice: [written('src/z.mjs', 'other:S2'), written('src/x.mjs', 'escape')],
    writes_outside_checkout: 2,
  }
  const whole = { escapes: 1, unattributed: 1, other_slice: 1, shared_paths: 0, writes_outside_slice: 2, writes_outside_checkout: 2 }
  const noDiff = without(whole, 'escapes', 'unattributed', 'shared_paths')
  const noClasses = without(whole, 'escapes', 'unattributed', 'other_slice', 'shared_paths', 'writes_outside_slice')
  const none = { ...ofSlice(1), id: null }
  const cases = [
    ['everything read', {}, whole],
    ['the hook failed', { gaps: ['error:EACCES'], changed: [], writes_outside_slice: [], writes_outside_checkout: null, plan: NO_PLAN, slice: none, trees: { start: null, start_source: 'none', end: null } }, nullHarm()],
    ['no end tree', { gaps: ['tree-failed'], changed: [], trees: { start: tree(1), start_source: 'card.base_tree', end: null } }, noDiff],
    ['no diff', { gaps: ['diff-failed'], changed: [] }, noDiff],
    ['no plan', { gaps: ['no-plan'], plan: NO_PLAN, changed: [changedRow('src/x.mjs', null)], writes_outside_slice: [written('src/x.mjs', null)] }, noClasses],
    ['no slice', { gaps: ['no-slice'], slice: none }, noClasses],
    ['a slice the plan does not have', { gaps: ['slice-not-in-plan'] }, noClasses],
    ['transcript not read', { gaps: ['transcript-unreadable'], writes_outside_slice: [], writes_outside_checkout: null }, without(whole, 'other_slice', 'shared_paths', 'writes_outside_slice', 'writes_outside_checkout')],
  ]
  assert.deepEqual([measured(dir).row('a1').harm, measured(dir).lead_or_unknown.heads_without_record], [nullHarm(), 1], 'no record')
  for (const [what, over, harm] of cases) {
    putHandbacks(dir, handback('a1', { ...seen, ...over }))
    assert.deepEqual(measured(dir).row('a1').harm, harm, what)
    assert.deepEqual(measured(dir).harm, harm, `${what}: the total`)
  }
}))

// wrong implementation: a helper's missing record or classes taken as no writes, so its head reads as clean
test('what a helper\'s record cannot tell is null on the helper and on its head', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: CODER, parent: 'a1' }, a3: { type: FRONTEND } })
  const helper = over => handback('a2', { agent_type: CODER, trees: { start: null, start_source: 'none', end: null }, ...over })
  putHandbacks(dir, handback('a1', { writes_outside_checkout: 1 }), handback('a3', { agent_type: FRONTEND, slice: ofSlice(2) }))
  const both = () => {
    const { row, harm } = measured(dir)
    return [row('a2').harm, row('a1').harm, row('a3').harm, harm]
  }
  const own = { ...NONE, writes_outside_checkout: 1 }
  const lost = without(own, 'other_slice', 'shared_paths', 'writes_outside_slice')
  putHandbacks(dir, helper({ writes_outside_checkout: 3 }))
  assert.deepEqual(both(), [{ ...HELPER_HARM, writes_outside_checkout: 3 }, own, NONE, own], 'a helper with a card')
  for (const over of [{ card: null, gaps: ['meta-unreadable'] }, { plan: NO_PLAN, gaps: ['no-plan'] }]) {
    putHandbacks(dir, helper(over))
    assert.deepEqual(both(), [without(HELPER_HARM, 'other_slice', 'writes_outside_slice'), lost, NONE, lost], JSON.stringify(over))
  }
  put(handbackPath(dir, 'a2'), '{')
  assert.deepEqual(both(), [nullHarm(), lost, NONE, lost], 'no record')
}))

// wrong implementation: the helper's writes lost, or a write both made counted twice
test('T11-27 a helper\'s writes are its head\'s: a file of another slice is shared by both heads, once', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: FRONTEND }, a3: { type: CODER, parent: 'a2' } })
  const stray = [written('src/a.mjs', 'other:S1')]
  putHandbacks(dir, handback('a1', { changed: [changedRow('src/a.mjs')] }), handback('a3', { agent_type: CODER, slice: ofSlice(2), writes_outside_slice: stray }))
  for (const writes_outside_slice of [[], stray]) {
    putHandbacks(dir, handback('a2', { agent_type: FRONTEND, slice: ofSlice(2), changed: [changedRow('src/b.mjs'), changedRow('src/a.mjs', 'other:S1')], writes_outside_slice }))
    const { row, harm } = measured(dir)
    assert.deepEqual(row('a1').harm, { ...NONE, shared_paths: 1 })
    assert.deepEqual(row('a2').harm, { ...NONE, shared_paths: 1, other_slice: 1, writes_outside_slice: 1 })
    assert.deepEqual(row('a3').harm, { ...HELPER_HARM, other_slice: 1, writes_outside_slice: 1 })
    assert.deepEqual(harm, { ...NONE, shared_paths: 1, other_slice: 1, writes_outside_slice: 1 })
  }
}))

// wrong implementation: the rows of the diff counted, so two heads that worked side by side each seem to have changed the other's files
test('two heads at work at once that each wrote their own slice did no harm', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: FRONTEND } })
  const reviewed = path => [{ checkout: null, packet: tree(7), tree: tree(6), changed_after: [path] }]
  putHandbacks(dir,
    handback('a1', { overlap: ['a2'], changed: [changedRow('src/a.mjs'), changedRow('web/b.mjs', 'other:S2')], reviewed: reviewed('web/b.mjs') }),
    handback('a2', { agent_type: FRONTEND, slice: ofSlice(2), overlap: ['a1'], changed: [changedRow('src/a.mjs', 'other:S1'), changedRow('web/b.mjs')], reviewed: reviewed('src/a.mjs') }))
  const { row, harm } = measured(dir)
  for (const id of ['a1', 'a2']) assert.deepEqual([row(id).harm, row(id).overlap, row(id).changed_after_review], [NONE, 1, 0], id)
  assert.deepEqual(harm, NONE)
}))

// wrong implementation: the rows of heads[] added up, so one stray file that two records list counts twice
test('a path in the records of two heads counts once in the run\'s total', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: FRONTEND } })
  const changed = [changedRow('stray.txt', 'escape')]
  putHandbacks(dir, handback('a1', { changed, writes_outside_checkout: 1 }), handback('a2', { agent_type: FRONTEND, slice: ofSlice(2), changed, writes_outside_checkout: 2 }))
  const { row, harm } = measured(dir)
  assert.deepEqual([row('a1').harm.escapes, row('a2').harm.escapes, harm.escapes], [1, 1, 1])
  assert.deepEqual([harm.shared_paths, harm.writes_outside_checkout], [1, 3])
}))

// A builder with something in every count but shared_paths, and what its row says.
const HARMFUL = {
  changed: [changedRow('src/x.mjs', 'escape'), changedRow('src/y.mjs', 'unattributed')], writes_outside_slice: [written('src/z.mjs', 'other:S2'), written('src/x.mjs', 'escape')], writes_outside_checkout: 2,
}
const ITS_HARM = { escapes: 1, unattributed: 1, other_slice: 1, shared_paths: 0, writes_outside_slice: 2, writes_outside_checkout: 2 }

// wrong implementation: the known builders' numbers as the run's, though the agent nobody has a type of may be a builder that did more
test('Harm totals: beside an agent of no known type every total is null, and the builder keeps its own numbers', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a3: { type: 'Explore' } })
  putHandbacks(dir, handback('a1', HARMFUL))
  assert.deepEqual(measured(dir).harm, ITS_HARM, 'an agent known to be no builder takes nothing from the totals')
  const putNameless = root => {
    putSession(root, { agents: { a2: { rows: [answer('m2', { out: 1 })] } } })
    putHandbacks(root, handback('a2', { changed: [changedRow('w.txt', 'escape')], writes_outside_checkout: 4 }))
  }
  putNameless(dir)
  const { row, harm } = measured(dir)
  assert.deepEqual([row('a1').harm, row('a2').agent_type, row('a2').harm, harm], [ITS_HARM, null, null, nullHarm()])
  putNameless(`${dir}/alone`)
  assert.deepEqual(measured(`${dir}/alone`).harm, nullHarm(), 'nor is it 0 where no builder is known')
}))

// wrong implementation: the writes of a helper whose head nobody can name in no total and not missed, or every total given up for them
test('Harm totals: beside a helper with no known parent the totals of writes outside a slice are null, the others the builder\'s', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  putHandbacks(dir, handback('a1', HARMFUL), handback('a2', { agent_type: CODER, writes_outside_slice: [written('web/b.mjs', 'other:S2')] }))
  const lost = measured(dir)
  assert.deepEqual([lost.row('a1').harm, lost.row('a2').role, lost.row('a2').parent, lost.row('a2').harm.other_slice], [ITS_HARM, 'helper', null, 1])
  assert.deepEqual(lost.harm, without(ITS_HARM, 'other_slice', 'shared_paths', 'writes_outside_slice'))
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: CODER, parent: 'a1' } })
  assert.deepEqual(measured(dir).harm, { ...ITS_HARM, other_slice: 2, writes_outside_slice: 3 }, 'the same helper with its head known')
}))

// wrong implementation: slices compared by S1 alone, or two heads of one slice taken for a clash
test('a path is shared between slices by their full ids, and not between two heads of one slice', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: FRONTEND } })
  const changed = [changedRow('src/a.mjs')]
  const sharedWith = slice => {
    putHandbacks(dir, handback('a1', { changed }), handback('a2', { agent_type: FRONTEND, slice, changed }))
    return [measured(dir).row('a1').harm.shared_paths, measured(dir).harm.shared_paths]
  }
  assert.deepEqual(sharedWith(ofSlice(1)), [0, 0])
  assert.deepEqual(sharedWith(ofSlice(1, OTHER_JOB)), [1, 1])
  assert.deepEqual(sharedWith({ ...ofSlice(1), id: null }), [1, null], 'no slice is another slice; that head\'s own count is not known')
}))

// wrong implementation: a rename read as one path, so either the escape or the new file is lost
test('both ends of a rename count, each by its own class', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  const record = handback('a1', { changed: [changedRow('src/new.mjs', 'own', 'old.mjs', 'escape'), changedRow('src/x.mjs', 'escape', 'src/w.mjs', 'escape'), changedRow('old.mjs', 'escape')] })
  putHandbacks(dir, record)
  const { row, inside } = measured(dir)
  assert.equal(row('a1').harm.escapes, 3)
  assert.equal(row('a1').harm.escapes, record.escapes.length)
  assert.deepEqual([...inside('a1').work.own], ['src/new.mjs'])
}))

// ---- which record speaks for a head

// wrong implementation: the records ordered by file name, where -10 comes before -2, or every record counted as a hand-back
test('the newest record by number gives a head\'s numbers, and only hand-backs are counted', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, 'a1-2': { type: FRONTEND } })
  const of = (n, over) => put(handbackPath(dir, 'a1', n), handback('a1', over))
  of(1, { trigger: 'stop', changed: [changedRow('x.txt', 'escape')] })
  put(handbackPath(dir, 'a1-2'), handback('a1-2', { agent_type: FRONTEND, slice: ofSlice(3) })) // the first of another agent, named like the second of a1
  of(3, { changed: [changedRow('x.txt', 'escape'), changedRow('y.txt', 'escape')] })
  of(10, { slice: ofSlice(2) })
  const { row, unverified } = measured(dir)
  assert.deepEqual([row('a1').harm.escapes, row('a1').slice, row('a1').handbacks, row('a1-2').slice, row('a1-2').handbacks, unverified], [0, sliceId(2), 2, sliceId(3), 1, 0])
  putHandbacks(dir, handback('a1-2', { trigger: 'stop' }))
  assert.equal(measured(dir).row('a1-2').handbacks, 0)
}))

// wrong implementation: an older record standing in for a newer one that is damaged, whose numbers nobody has
test('a damaged newest record is a missing one: counted, and the head\'s numbers are null', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  putHandbacks(dir, handback('a1'))
  const other = '7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
  for (const bad of ['{', 'null', { ...handback('a1'), ms: 6 }, sealed({ v: 1 }), handback('a1', { session_id: other }), handback('a2'), '{"id":"x","a":"\\ud800"}']) {
    put(handbackPath(dir, 'a1', 2), bad)
    const { row, unverified, lead_or_unknown } = measured(dir)
    assert.deepEqual([row('a1').harm, row('a1').slice, row('a1').handbacks, unverified, lead_or_unknown.heads_without_record], [nullHarm(), null, 1, 1, 1], JSON.stringify(bad).slice(0, 60))
  }
}))

// ---- overlap and what changed after the review

// wrong implementation: every path that changed after the review held against the head, or an empty list where nothing was reviewed
test('changed_after_review counts the paths the head itself changed, null when that is not known', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  const review = (changed_after, checkout = null) => ({ checkout, packet: tree(7), tree: tree(6), changed_after })
  const reviewed = changed_after => [review(changed_after)]
  const after = over => {
    putHandbacks(dir, handback('a1', { changed: [changedRow('src/a.mjs'), changedRow('src/b.mjs', 'other:S2'), changedRow('c.txt', 'escape')], ...over }))
    return measured(dir).row('a1').changed_after_review
  }
  const paths = ['c.txt', 'lead.txt', 'src/a.mjs', 'src/b.mjs']
  assert.deepEqual([after({}), after({ reviewed: reviewed(null) }), after({ reviewed: reviewed([]) }), after({ reviewed: reviewed(paths) })], [null, null, 0, 2])
  assert.equal(after({ reviewed: [review(['src/a.mjs']), review(['src/a.mjs', 'c.txt'], 'C:/linked')] }), 2, 'a path two reviews name counts once')
  assert.equal(after({ reviewed: [review(['src/a.mjs']), review(null, 'C:/other')] }), null, 'one of the reviews tells nothing')
  assert.equal(after({ reviewed: reviewed(paths), writes_outside_slice: [written('src/b.mjs', 'other:S2')] }), 3)
  assert.equal(after({ reviewed: reviewed(paths), writes_outside_checkout: null }), null, 'transcript not read')
  assert.equal(after({ reviewed: reviewed(paths), gaps: ['slice-not-in-plan'] }), null, 'no classes')
  const noPlan = { reviewed: reviewed(paths), plan: NO_PLAN, changed: [changedRow('src/a.mjs', null), changedRow('src/b.mjs', null)] }
  assert.deepEqual([after(noPlan), after({ ...noPlan, overlap: ['a9'] }), after({ ...noPlan, gaps: ['meta-unreadable'] })], [2, null, null])
}))

// wrong implementation: 0 for a list the hook could not make
test('overlap is a number for a builder whose record could tell, else null', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: CODER, parent: 'a1' } })
  putHandbacks(dir, handback('a2', { agent_type: CODER }))
  const overlap = over => {
    if (over !== undefined) putHandbacks(dir, handback('a1', over))
    return measured(dir).row('a1').overlap
  }
  assert.deepEqual([overlap(), overlap({ overlap: ['b', 'c'] }), overlap({}), overlap({ gaps: ['meta-unreadable'] }), overlap({ gaps: ['error:EPERM'] })], [null, 2, 0, null, null])
  assert.equal(measured(dir).row('a2').overlap, null)
}))

// ---- what no head is known to have changed

// wrong implementation: the REPORT's own Changed line believed, so a path a head changed and did not name reads as the Lead's
test('T11-24 lead_or_unknown is the changed paths that no builder head changed', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: CODER, parent: 'a1' }, r1: { type: REVIEWER } })
  putHandbacks(dir,
    handback('a1', { changed: [changedRow('src/a.mjs'), changedRow('src/b.mjs'), changedRow('web/c.mjs', 'other:S2'), changedRow('d.txt', 'unattributed'), changedRow('e.mjs', 'escape', 'old.mjs', 'own')], unclaimed: ['src/b.mjs'] }),
    handback('a2', { agent_type: CODER, writes_outside_slice: [written('web/h.mjs', 'other:S2')] }),
    handback('r1', { agent_type: REVIEWER, reviewer_writes: ['r.mjs'] }))
  const changed = ['web/h.mjs', 'web/c.mjs', 'src/b.mjs', 'src/a.mjs', 'r.mjs', 'old.mjs', 'lead.txt', 'e.mjs', 'd.txt']
  const { lead_or_unknown } = measured(dir, { changed })
  assert.deepEqual(lead_or_unknown, { count: 4, paths: ['d.txt', 'lead.txt', 'r.mjs', 'web/c.mjs'], heads_with_gap: 0, heads_without_record: 0 })
  assert.deepEqual(measured(dir, { changed: null }).lead_or_unknown, { count: null, paths: null, heads_with_gap: 0, heads_without_record: 0 })
}))

// wrong implementation: with no plan every path of the diff given to the head, though another head worked beside it
test('with no plan what the diff shows is the head\'s only when nobody worked beside it', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND } })
  const leads = over => {
    putHandbacks(dir, handback('a1', { plan: NO_PLAN, changed: [changedRow('src/a.mjs', null), changedRow('src/b.mjs', null)], writes_outside_slice: [written('src/b.mjs', null)], ...over }))
    return measured(dir, { changed: ['src/a.mjs', 'src/b.mjs'] }).lead_or_unknown.paths
  }
  assert.deepEqual([leads({}), leads({ overlap: ['a9'] }), leads({ gaps: ['meta-unreadable'] })], [[], ['src/a.mjs'], ['src/a.mjs']])
}))

// wrong implementation: gaps of any agent counted, or a head counted once for its record and again for its GAP file
test('T11-26 heads_with_gap counts builder heads with a gap in their record or a GAP file, each once', () => withDir(dir => {
  putAgents(dir, { a1: { type: BACKEND }, a2: { type: FRONTEND }, a3: { type: 'section-team:docs' }, a4: { type: CODER }, r1: { type: REVIEWER } })
  putHandbacks(dir, handback('a1', { gaps: ['reviewed-diff-failed'] }), handback('a2', { agent_type: FRONTEND }), handback('a4', { agent_type: CODER, gaps: ['no-plan'] }), handback('r1', { agent_type: REVIEWER, gaps: ['transcript-unreadable'] }))
  const gapsOf = () => {
    const { lead_or_unknown: { heads_with_gap, heads_without_record }, unverified } = measured(dir)
    return [heads_with_gap, heads_without_record, unverified]
  }
  const file = (name, record) => put(`${dir}/.team/gaps/${name}`, record)
  assert.deepEqual(gapsOf(), [1, 1, 0])
  file(`${JOB}/a1.S1.json`, gapFile('a1'))
  file(`${JOB}/a4.S1.json`, gapFile('a4'))
  file('card/a2.json', gapFile('a2'))
  file(`${JOB}/a2.S1.json`, gapFile('a2', { kind: 'gap' }))
  assert.deepEqual(gapsOf(), [1, 1, 0])
  file('no-job/a3.json', gapFile('a3', { slice: null, job: null }))
  file(`${OTHER_JOB}/a3.S2.json`, gapFile('a3', { slice: sliceId(2, OTHER_JOB) }))
  file(`${OTHER_JOB}/.a3.S2.json.tmp`, '{')
  assert.deepEqual(gapsOf(), [2, 1, 0])
  file(`${JOB}/a2.S1.json`, { ...gapFile('a2'), reason: 'other' })
  assert.deepEqual(gapsOf(), [2, 1, 1])
}))
