import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canonicalJson, verifyRecord } from '../../hooks/lib/digest.mjs'
import {
  BACKEND, CODER, FRONTEND, KIT_REVIEWER, OPUS, REVIEWER, SESSION, answer, countsOf, headRow, jcs, jsonl, nullHarm, raw, runData, runRecord, sealed, sliceId, sliceRow, tree, usageKeys,
} from './fixtures.mjs'
import { RecordError, roleOf, validateRecord, validateRunData } from './validate.mjs'

const accepted = (record, what) => assert.equal(validateRecord(record), record, what)
const refused = (record, what) => assert.throws(() => validateRecord(record), RecordError, what)
const isRefused = record => {
  try {
    validateRecord(record)
    return false
  } catch (err) {
    assert.ok(err instanceof RecordError, err)
    return true
  }
}

// Every value inside a record, as { keys, name, value }: keys the way to it, name the same with each index as [].
function walk(value, keys = []) {
  const here = { keys, value, name: keys.map(key => (typeof key === 'number' ? '[]' : `.${key}`)).join('').replace(/^\./, '') }
  const inside = Array.isArray(value) ? value.map((item, i) => [i, item]) : value !== null && typeof value === 'object' ? Object.entries(value) : []
  return [here, ...inside.flatMap(([key, item]) => walk(item, [...keys, key]))]
}
const holderOf = (record, keys) => keys.slice(0, -1).reduce((value, key) => value[key], record)
// A copy of the record with the value at keys replaced, sealed again: only the value is wrong, never the id.
function withValue(record, keys, value) {
  const copy = structuredClone(record)
  holderOf(copy, keys)[keys.at(-1)] = value
  return sealed(copy)
}
const edited = (record, change) => {
  const copy = structuredClone(record)
  change(copy)
  return sealed(copy)
}
const TEAM = runRecord('team')
const PLAIN = runRecord('plain')
const RECORDS = { team: TEAM, plain: PLAIN }
const leavesOf = (record, type) => walk(record).filter(({ value, keys }) => typeof value === type && keys[0] !== 'id')
const PATH_LEAVES = ['slices[].paths[]', 'lead_or_unknown.paths[]']

// wrong implementation: an id worked out over pretty JSON or over a body that holds the id, or a validator that never recomputes it
test('T11-1 a whole record validates, its id holds after a read-back, and a change to any field breaks it', () => {
  for (const [arm, record] of Object.entries(RECORDS)) {
    accepted(record, arm)
    const read = JSON.parse(canonicalJson(record))
    assert.ok(verifyRecord(read))
    accepted(read, arm)
    for (const { keys, name, value } of walk(record).filter(leaf => leaf.value === null || typeof leaf.value !== 'object')) {
      const copy = structuredClone(record)
      holderOf(copy, keys)[keys.at(-1)] = { string: `${value}0`, number: value + 1, boolean: !value }[typeof value] ?? 0
      refused(copy, `${arm} ${name}`)
    }
  }
})

// wrong implementation: any finite number taken, so a cost in dollars or a grade of 8.5 gets in
test('T11-2 every number is a whole one, 0 or more', () => {
  refused(edited(TEAM, r => { r.cost_micro_usd = 0.1 + 0.2 }))
  refused(edited(TEAM, r => { r.heads[1].last_grade.overall_x10 = 8.5 }))
  for (const [arm, record] of Object.entries(RECORDS)) for (const { keys, name, value } of leavesOf(record, 'number')) {
    for (const bad of [value + 0.5, -1, `${value}`, 2 ** 53]) assert.ok(isRefused(withValue(record, keys, bad)), `${arm} ${name} ${bad}`)
  }
})

// wrong implementation: a known key's text copied unread, which lets in a model's words or a path that holds the account's name
test('T11-6 no key holds free text or an absolute path', () => {
  for (const [arm, record] of Object.entries(RECORDS)) for (const { keys, name } of leavesOf(record, 'string')) {
    const prose = ['Looks fine to me; nothing to fix.', '', 'main\n']
    const places = ['C:/Users/someone/notes.txt', '/home/someone/notes.txt', 'c:\\Users\\someone', '\\\\host\\share\\x']
    for (const bad of [...(PATH_LEAVES.includes(name) ? [''] : prose), ...places]) assert.ok(isRefused(withValue(record, keys, bad)), `${arm} ${name} ${JSON.stringify(bad)}`)
  }
})

// wrong implementation: unknown keys left out of the check below the top level, or requirement results let in under any name
test('T11-7 a key the record does not know is refused in every object, and so is a missing one', () => {
  for (const [arm, record] of Object.entries(RECORDS)) for (const { keys, name, value } of walk(record).filter(({ value: v }) => v !== null && typeof v === 'object' && !Array.isArray(v))) {
    for (const extra of [{ requirements: { R1: 'pass' } }, { 'R1': 1 }, { note: null }]) {
      const bigger = { ...value, ...extra }
      refused(keys.length === 0 ? sealed(bigger) : withValue(record, keys, bigger), `${arm} ${name} + ${Object.keys(extra)}`)
    }
    for (const key of Object.keys(value).filter(k => k !== 'id' || keys.length > 0)) {
      const { [key]: _gone, ...smaller } = value
      refused(keys.length === 0 ? sealed(smaller) : withValue(record, keys, smaller), `${arm} ${name} - ${key}`)
    }
  }
  assert.throws(() => validateRecord(edited(TEAM, r => { delete r.trees.start })), { name: 'RecordError', message: 'run record: trees has no start' })
})

// wrong implementation: null let in wherever a value may be missing, so what was not measured reads as nothing to see
test('only these values of a complete run may be null on their own', () => {
  const nullable = record => [...new Set(walk(record).filter(({ keys, value }) => keys.length > 0 && keys[0] !== 'id' && value !== null && !isRefused(withValue(record, keys, null))).map(({ name }) => name))].sort()
  const anywhere = ['heads[].last_grade.min_item_x10', 'heads[].parent', 'packets[].card', 'packets[].changed_lines']
  assert.deepEqual(nullable(TEAM), [...anywhere, 'heads[].changed_after_review', 'heads[].overlap', 'heads[].slice', 'reviewer_write_heads'].sort())
  assert.deepEqual(nullable(PLAIN), anywhere)
  for (const [arm, record] of Object.entries(RECORDS)) for (const { keys, name } of walk(record).filter(({ value }) => value === null)) {
    for (const bad of ['Looks fine to me; nothing to fix.', 0.5, {}, [], false]) assert.ok(isRefused(withValue(record, keys, bad)), `${arm} ${name} ${JSON.stringify(bad)}`)
  }
})

// wrong implementation: a mid-loop state written into a record, or a code or a counts_as_fail that does not belong to its status
test('A-12 OPEN is no outcome of a record, and a status has only its own codes', () => {
  const outcomes = [
    ['OPEN', 'fix', true], ['OPEN', 'fix', false], ['OPEN', null, false], ['VERIFIED', 'reviewer_fail', false], ['VERIFIED', null, true], ['UNVERIFIED', null, true], ['UNVERIFIED', 'reviewer_fail', false],
    ['GAP', 'gap', false], ['HOOKS_ABSENT', null, false], ['constructor', null, false],
  ]
  for (const [status, code, counts_as_fail] of outcomes) {
    refused(edited(TEAM, r => { r.outcome = { status, code, counts_as_fail } }), `outcome ${status} ${code}`)
    refused(edited(TEAM, r => { Object.assign(r.slices[1], { status, code, counts_as_fail }) }), `slice ${status} ${code}`)
  }
})

// wrong implementation: the cap read as a crash or a timeout, so the end reasons know no cost_cap
test('T11-9 cost_cap is an end reason of the runner\'s file and of the record', () => {
  const data = runData('team', { end_reason: 'cost_cap' })
  assert.equal(validateRunData(data, 'team'), data)
  accepted(edited(TEAM, r => { r.end_reason = 'cost_cap' }))
  refused(edited(TEAM, r => { r.end_reason = 'killed' }))
})

// wrong implementation: build_ms as the clock gives it
test('T11-28 a packet\'s build time is whole milliseconds, whatever its id', () => {
  accepted(edited(TEAM, r => { r.packets[0].build_ms = 421 }))
  refused(edited(TEAM, r => { r.packets[0].build_ms = 420.7 }))
})

// wrong implementation: a packet whose build.json cannot be read shown with 0 labels, or a replaced packet with sizes nobody read
test('a packet without its build.json has neither time nor labels, and a replaced one has only its id', () => {
  const packet = fields => edited(TEAM, r => { Object.assign(r.packets[0], fields) })
  const gone = { card: null, changed_lines: null, tokens_est: null, build_ms: null, labels: null }
  accepted(packet({ build_ms: null, labels: null }))
  accepted(packet(gone))
  accepted(edited(TEAM, r => { r.packets = [] }))
  refused(packet({ build_ms: null }))
  refused(packet({ labels: null }))
  for (const [key, value] of [['card', jcs(1)], ['changed_lines', 0], ['build_ms', 0]]) refused(packet({ ...gone, [key]: value }), key)
})

// The record of a run git could not judge: no final tree, no diff, one slice about nothing.
const unjudged = (arm, change = () => {}) => runRecord(arm, r => {
  Object.assign(r, { gate_verdict: 'gap', gate_trigger: 'after-run', diff: null, slices: [sliceRow('run', null, { grade: 'gap', checks: 'gap' })], outcome: { status: 'GAP', code: null, counts_as_fail: false } })
  r.trees.final = null
  r.counts = countsOf(r.slices)
  if (r.lead_or_unknown !== null) Object.assign(r.lead_or_unknown, { count: null, paths: null })
  change(r)
})
const isVoid = reason => r => Object.assign(r, { status: 'void', void_reason: reason, ...(reason === 'no_gate_receipt' ? { gate_receipt: null, gate_verdict: null, gate_trigger: null } : {}) })

// wrong implementation: a run git could not judge refused, or its nulls taken in a run that is final and covered
test('what the kit could not measure is null only beside a gap verdict or in a void run', () => {
  for (const arm of ['team', 'plain']) {
    accepted(unjudged(arm), arm)
    accepted(unjudged(arm, r => { r.trees.final = tree(2) }), 'the final tree is kept when only the diff failed')
    accepted(unjudged(arm, isVoid('no_gate_receipt')), 'void')
    accepted(unjudged(arm, r => { isVoid('no_gate_receipt')(r); r.trees.start = null }), 'no start tree')
    refused(unjudged(arm, r => { r.trees.final = tree(2); r.gate_verdict = 'covered' }), 'covered, and nothing was read')
    refused(unjudged(arm, r => { r.trees.start = null }), 'no start tree leaves no receipt')
  }
  const unread = { reviews: { total: null, ungraded: null }, receipts: null }
  const without = r => {
    Object.assign(r, structuredClone(unread))
    for (const row of r.heads) Object.assign(row, { reviews: null, ungraded_reviews: null, last_grade: null, fix_rounds: null })
  }
  accepted(unjudged('team', without), 'the receipts could not be read')
  accepted(unjudged('team', r => { isVoid('no_gate_receipt')(r); r.deferrals = null }), 'the gate records could not be read')
  refused(edited(TEAM, without), 'covered by reviews nobody could read')
  refused(edited(TEAM, r => { r.deferrals = null }))
  refused(unjudged('team', r => { r.reviews = { total: null, ungraded: null } }), 'the rows still hold numbers')
})

// wrong implementation: 0 files, no path or a VERIFIED slice where nothing could be read
test('a run whose changes are not known says so in every key, and is a GAP', () => {
  const wrong = {
    'a diff of 0 files': r => { r.diff = { files: 0, added: 0, deleted: 0 } },
    'no path beside an unknown count': r => { r.lead_or_unknown.paths = [] },
    'no path the head did not change': r => { Object.assign(r.lead_or_unknown, { count: 0, paths: [] }) },
    'a slice with no path': r => { r.slices[0].paths = [] },
    'a second slice': r => { r.slices.push(sliceRow(sliceId(1), [], { grade: 'gap' })); r.counts = countsOf(r.slices) },
    'a slice of the plan': r => { r.slices[0].slice = sliceId(1) },
    'a slice that passed': r => { r.slices = [sliceRow('run', null)]; r.counts = countsOf(r.slices) },
    'an outcome that passed': r => { r.outcome = TEAM.outcome },
    'a verdict on the final tree': r => { isVoid('init_mismatch')(r); r.gate_verdict = 'covered' },
  }
  for (const [what, change] of Object.entries(wrong)) refused(unjudged('team', change), what)
  accepted(edited(TEAM, isVoid('no_gate_receipt')), 'both trees are there')
  for (const side of ['start', 'final']) refused(edited(TEAM, r => { isVoid('no_gate_receipt')(r); r.trees[side] = null }), `paths, and no ${side} tree`)
})

// wrong implementation: VERIFIED for a slice with nothing in it, or for a run with a slice nobody reviewed
test('a slice or a run is VERIFIED only over paths, and a run only when every slice with paths is', () => {
  const slicesOf = (slices, change = () => {}) => edited(TEAM, r => { Object.assign(r, { slices, counts: countsOf(slices) }); change(r) })
  const all = ['docs/read me.md', 'src/a.mjs', 'src/b.mjs']
  const gap = { grade: 'gap' }
  accepted(slicesOf([sliceRow(sliceId(1), [], gap), sliceRow('run', all)]), 'an empty slice is a GAP and takes nothing from the run')
  refused(slicesOf([sliceRow(sliceId(1), []), sliceRow('run', all)]), 'an empty slice that passed')
  refused(slicesOf([sliceRow(sliceId(1), ['src/a.mjs'], gap), sliceRow('run', ['docs/read me.md', 'src/b.mjs'])]), 'one slice not reviewed')
  const nothing = r => { Object.assign(r, { diff: { files: 0, added: 0, deleted: 0 } }); Object.assign(r.lead_or_unknown, { count: 0, paths: [] }) }
  refused(slicesOf([sliceRow('run', [], gap)], nothing), 'a run that changed nothing')
  accepted(slicesOf([sliceRow('run', [], gap)], r => { nothing(r); r.outcome = { status: 'GAP', code: null, counts_as_fail: false } }))
  accepted(slicesOf([sliceRow(sliceId(1), ['src/a.mjs'], gap), sliceRow('run', ['docs/read me.md', 'src/b.mjs'], { grade: 'fail' })], r => { r.outcome = { status: 'UNVERIFIED', code: 'reviewer_fail', counts_as_fail: true } }))
})

// wrong implementation: a changed path in no slice, a slice named twice, or counts that say something else than the slices
test('the slices hold every changed path, and counts are numbers of slices', () => {
  refused(edited(TEAM, r => { r.slices[0].paths.pop() }), 'a changed path in no slice')
  refused(edited(TEAM, r => { r.diff.files = 4 }))
  refused(edited(TEAM, r => { r.slices[1].slice = r.slices[0].slice }), 'one slice twice')
  refused(edited(TEAM, r => { r.slices = [] }))
  refused(edited(TEAM, r => { r.slices[0].paths.reverse() }), 'paths in no order')
  refused(edited(TEAM, r => { r.slices[0].paths[1] = r.slices[0].paths[0]; r.diff.files = 2 }), 'one path twice')
  refused(edited(TEAM, r => { r.counts.gap = 1 }), 'the gate\'s gap is no slice')
  refused(edited(TEAM, r => { r.counts.unverified = 1 }))
  refused(edited(TEAM, r => { r.lead_or_unknown.count = 0 }))
  refused(edited(TEAM, r => { r.lead_or_unknown.paths = ['docs/other.md'] }), 'a path that did not change')
})

// wrong implementation: the plain arm shown with 0 where only section-team has something to count, or a team run that leaves it out
test('what only the team arm has is null exactly in the plain arm', () => {
  for (const key of ['plugin_tree', 'roster', 'ungated_heads', 'harm', 'lead_or_unknown']) {
    refused(edited(TEAM, r => { r[key] = null }), `team without ${key}`)
    refused(edited(PLAIN, r => { r[key] = TEAM[key] }), `plain with ${key}`)
  }
})

// wrong implementation: any text or a path as rerun_of, or a second attempt that names no first
test('rerun_of is a record id from the second attempt on', () => {
  accepted(edited(TEAM, r => { Object.assign(r, { attempt: 2, rerun_of: jcs(9) }) }))
  for (const fields of [{ attempt: 2 }, { rerun_of: jcs(9) }, { attempt: 0 }, { attempt: 2, rerun_of: 'slot-01/attempt-1' }]) refused(edited(TEAM, r => { Object.assign(r, fields) }), JSON.stringify(fields))
})

// wrong implementation: a run with no receipt marked final, or a receipt that is no verdict on the checkout as it ended
test('a final run has a gate receipt about its final tree; a void one says why', () => {
  for (const reason of ['no_gate_receipt', 'init_mismatch']) accepted(edited(TEAM, isVoid(reason)), reason)
  accepted(edited(TEAM, r => { Object.assign(r, { gate_verdict: 'uncovered', gate_trigger: 'stop' }) }))
  accepted(edited(TEAM, r => { Object.assign(r, { gate_verdict: 'gap' }) }), 'the check after the run gave no verdict, but git answers now')
  const wrong = [
    { gate_receipt: null, gate_verdict: null, gate_trigger: null }, { gate_receipt: null }, { gate_verdict: null }, { gate_trigger: null },
    { status: 'void' }, { void_reason: 'init_mismatch' }, { status: 'void', void_reason: 'record_invalid' }, { status: 'void', void_reason: 'no_gate_receipt' },
    { status: 'void', void_reason: 'evidence_missing' }, // the usage of a main transcript that is said to be missing
    { gate_verdict: 'deferred' }, { gate_verdict: 'uncovered' }, { gate_verdict: 'gap', gate_trigger: 'stop' },
  ]
  for (const fields of wrong) refused(edited(TEAM, r => { Object.assign(r, fields) }), JSON.stringify(fields))
})

const withUsage = (arm, edit) => edited(RECORDS[arm], r => { Object.assign(r, usageKeys(r.heads, edit)) })
// wrong implementation: the sum of the transcripts that were there, or null for one sum and a number for the next
test('a missing transcript leaves no sum of the run, and an unpriced request no cost', () => {
  const lost = files => files.map(file => (file.key === REVIEWER ? { ...file, text: null } : file))
  const missing = withUsage('team', lost)
  accepted(missing)
  accepted(edited(withUsage('team', files => files.map((file, i) => (i === 0 ? { ...file, text: null } : file))), isVoid('evidence_missing')))
  for (const [key, value] of [['tokens', TEAM.tokens], ['web_searches', 0], ['compactions', 0], ['cost_micro_usd', 1]]) refused(edited(missing, r => { r[key] = value }), key)
  refused(edited(missing, r => { r.cache_ttl.w5m_tokens = 0 }))
  refused(edited(missing, r => { r.evidence.missing_transcripts = 0 }))
  const odd = files => files.map((file, i) => (i === 0 ? { ...file, text: jsonl([answer('m1', { out: 5 }, { model: 'claude-next-9' })]) } : file))
  const unpriced = withUsage('team', odd)
  accepted(unpriced)
  refused(edited(unpriced, r => { r.cost_micro_usd = 0 }))
  refused(edited(unpriced, r => { r.evidence.unpriced_requests = 0 }))
  refused(edited(unpriced, r => { r.cost_by_role.main = 0; r.cost_micro_usd = Object.values(r.cost_by_role).reduce((a, b) => a + b, 0) }), 'an unknown model that costs 0')
  refused(edited(unpriced, r => { r.unknown_models = ['claude-other-9'] }), 'an unknown model no transcript names')
})

// wrong implementation: a total or a key nobody can work out again from the record
test('the cost is the sum of its keys, one for the main session and one for each type of agent', () => {
  refused(edited(TEAM, r => { r.cost_micro_usd += 1 }))
  refused(edited(TEAM, r => { r.cost_by_role = { main: r.cost_micro_usd } }), 'the agents\' keys left out')
  refused(edited(TEAM, r => { r.cost_by_role['section-team:docs'] = 0 }), 'a type no row has')
  refused(edited(TEAM, r => { r.cache_ttl.w5m_tokens += 1 }))
  accepted(edited(TEAM, r => { r.cost_by_role.advisor_tool = 7; r.cost_micro_usd += 7 }))
  const nameless = edited(TEAM, r => { r.heads.push(headRow('a4', null, 'other', { parent: null })); Object.assign(r, usageKeys(r.heads), { harm: nullHarm() }) })
  accepted(nameless, 'an agent with no meta file is priced as unknown')
  refused(edited(nameless, r => { r.cost_by_role['kit:reviewer'] = r.cost_by_role.unknown; delete r.cost_by_role.unknown }))
})

const withRow = (row, change = () => {}) => edited(TEAM, r => { r.heads.push(row); Object.assign(r, usageKeys(r.heads)); change(r) })
// wrong implementation: a role taken from the row as it is, so a builder called other takes its harm out of the totals
test('a row\'s role is the one its agent type has', () => {
  const roles = {
    [BACKEND]: 'builder', 'section-team:ai-llm': 'builder', 'section-team:plan-advisor': 'advisor', [REVIEWER]: 'reviewer', [KIT_REVIEWER]: 'reviewer', [CODER]: 'helper',
    'section-team:unheard-of': 'helper', Explore: 'other', 'my-plugin:backend': 'other', backend: 'other',
  }
  for (const [type, role] of Object.entries(roles)) assert.equal(roleOf(type), role, type)
  assert.equal(roleOf(null), 'other')
  accepted(withRow(headRow('a4', 'Explore', 'other')))
  refused(withRow(headRow('a4', FRONTEND, 'other', { gate: 'K1' })))
  refused(withRow(headRow('a4', 'Explore', 'helper')))
  refused(withRow(headRow('a4', null, 'main')))
})

// wrong implementation: rows in the order the folder lists them, an agent twice, or no row for the main session
test('heads is the main session, then every agent once, sorted by id', () => {
  refused(edited(TEAM, r => { r.heads.reverse() }))
  refused(edited(TEAM, r => { [r.heads[1], r.heads[2]] = [r.heads[2], r.heads[1]] }))
  refused(edited(TEAM, r => { r.heads.splice(2, 0, r.heads[1]) }))
  refused(edited(TEAM, r => { r.heads.shift() }))
  refused(edited(TEAM, r => { r.heads = [] }))
  for (const fields of [{ handbacks: 1 }, { slice: sliceId(1) }, { parent: 'a1' }, { gate: 'K1' }, { harm: nullHarm() }, { overlap: 0 }]) refused(edited(TEAM, r => { Object.assign(r.heads[0], fields) }), JSON.stringify(fields))
})

// wrong implementation: another plugin's agent held to section-team's own gate, or a section-team agent with no word on it
test('gate stands on section-team agents alone, with a reason exactly when it is UNGATED', () => {
  const gated = (type, role, gate, gate_reason) => withRow(headRow('a4', type, role, { gate, gate_reason }), r => {
    r.ungated_heads = gate === 'UNGATED' ? 1 : 0
    if (type === null) r.harm = nullHarm()
  })
  for (const reason of ['workflow_run', 'no_tool_use_id', 'no_match', 'not_agent']) accepted(gated(CODER, 'helper', 'UNGATED', reason), reason)
  accepted(gated(null, 'other', null, null))
  accepted(gated(null, 'other', 'UNGATED', 'no_meta'))
  const noMeta = gated(CODER, 'helper', 'UNGATED', 'no_meta')
  refused(noMeta, 'a transcript with no meta file has no type')
  accepted(edited(noMeta, r => { Object.assign(r, usageKeys(r.heads, files => files.map((file, i) => (i === files.length - 1 ? { ...file, text: null } : file)))) }), 'a record named it, and its transcript is missing')
  refused(gated(CODER, 'helper', 'UNGATED', null))
  refused(gated(CODER, 'helper', 'K1', 'no_match'))
  refused(gated(CODER, 'helper', null, null))
  refused(gated('Explore', 'other', 'UNGATED', 'not_agent'))
  refused(edited(gated(CODER, 'helper', 'UNGATED', 'no_match'), r => { r.ungated_heads = 0 }))
})

// wrong implementation: 0 for what no record shows, or a total that leaves out the head nobody could measure
test('harm is null where it was not measured, and then so is the total', () => {
  const ofBuilder = (harm, totals = harm) => edited(TEAM, r => { Object.assign(r.heads[1].harm, harm); Object.assign(r.harm, totals) })
  const no = (...keys) => Object.fromEntries(keys.map(key => [key, null]))
  accepted(ofBuilder(nullHarm()), 'no record')
  accepted(ofBuilder(no('escapes', 'unattributed', 'shared_paths')), 'no diff')
  accepted(ofBuilder(no('escapes', 'unattributed', 'other_slice', 'shared_paths', 'writes_outside_slice')), 'no plan')
  accepted(ofBuilder(no('other_slice', 'shared_paths', 'writes_outside_slice', 'writes_outside_checkout')), 'no transcript')
  refused(ofBuilder(nullHarm(), {}), 'a total without the head that has no record')
  refused(ofBuilder({}, nullHarm()), 'a null total over measured heads')
  refused(ofBuilder(no('escapes', 'shared_paths')), 'unattributed measured without the diff')
  refused(ofBuilder(no('escapes', 'unattributed')), 'shared paths known without the diff')
  refused(ofBuilder(no('other_slice', 'shared_paths')), 'writes outside the slice known without classes')
  refused(ofBuilder(no('writes_outside_checkout')), 'the other writes known without the transcript')
  const { harm } = TEAM.heads[2]
  for (const key of ['escapes', 'unattributed', 'shared_paths']) refused(edited(TEAM, r => { r.heads[2].harm = { ...harm, [key]: 0 } }), `a helper has no ${key}`)
  const lostWrites = no('other_slice', 'shared_paths', 'writes_outside_slice')
  accepted(edited(ofBuilder(lostWrites), r => { r.heads[2].harm = nullHarm(); r.heads[1].changed_after_review = null }), 'a helper with no record takes only the counts of its writes from its head and the totals')
  refused(edited(TEAM, r => { r.heads[1].harm = null }))
  refused(edited(TEAM, r => { r.heads[3].harm = nullHarm() }), 'a reviewer')
  refused(edited(TEAM, r => { r.heads[2].overlap = 0 }), 'overlap of a helper')
  refused(edited(TEAM, r => { r.heads[2].changed_after_review = 0 }))
})

// wrong implementation: the totals held against the builders' rows alone, so numbers pass that leave out an agent nobody can place, and its nulls do not
test('Harm totals: null beside an agent of no known type, and for writes outside a slice beside a helper with no known parent', () => {
  const beside = (type, role, gate_reason) => totals => withRow(headRow('a4', type, role, { parent: null, gate: 'UNGATED', gate_reason }), r => { Object.assign(r.harm, totals); r.ungated_heads = 1 })
  const isRefusedForTotals = (record, what) => assert.throws(() => validateRecord(record), { name: 'RecordError', message: /breaks the rule: a total of harm is null exactly/ }, what)
  const nameless = beside(null, 'other', 'no_meta')
  accepted(nameless(nullHarm()), 'an agent of no known type')
  isRefusedForTotals(nameless({}), 'the numbers of the known builder')
  for (const key of Object.keys(nullHarm())) isRefusedForTotals(nameless({ ...nullHarm(), [key]: 0 }), `an agent of no known type, and a number of ${key}`)
  const lost = beside(CODER, 'helper', 'not_agent')
  const writes = { other_slice: null, shared_paths: null, writes_outside_slice: null }
  accepted(lost(writes), 'a helper with no known parent')
  isRefusedForTotals(lost({}), 'the numbers without that helper\'s writes')
  isRefusedForTotals(lost(nullHarm()), 'the counts that do not come from its writes are known')
  for (const key of Object.keys(writes)) isRefusedForTotals(lost({ ...writes, [key]: 0 }), `a helper with no known parent, and a number of ${key}`)
  for (const [type, role] of [['Explore', 'other'], [REVIEWER, 'reviewer']]) {
    const row = headRow('a4', type, role, { parent: null })
    accepted(withRow(row, r => { r.reviewer_heads = role === 'reviewer' ? 2 : 1 }), `${type}: known to be neither a builder nor a helper`)
  }
})

// wrong implementation: 0 reviewers that wrote, where the kit's reviewer has no record to say so
test('reviewer_write_heads is null beside a reviewer that never has a record', () => {
  refused(edited(PLAIN, r => { r.reviewer_write_heads = 0 }))
  refused(withRow(headRow('a4', KIT_REVIEWER, 'reviewer'), r => { r.reviewer_heads = 2 }))
  accepted(withRow(headRow('a4', KIT_REVIEWER, 'reviewer'), r => { r.reviewer_heads = 2; r.reviewer_write_heads = null }))
  accepted(withRow(headRow('a4', 'section-team:ai-engineer', 'advisor'), r => { r.reviewer_heads = 2; r.reviewer_write_heads = 2 }))
  refused(edited(TEAM, r => { r.reviewer_heads = 0 }))
  refused(edited(TEAM, r => { r.reviewer_write_heads = 2 }), 'more than there are')
  const unreviewed = change => edited(TEAM, r => { r.heads.pop(); Object.assign(r, usageKeys(r.heads), { reviewer_heads: 0 }); change(r) })
  accepted(unreviewed(() => {}))
  refused(unreviewed(r => { r.reviewer_write_heads = null }), 'no reviewer lacks a record')
})

// wrong implementation: a head with no readable grade shown as one with 0 fix rounds
test('fix_rounds is null exactly where there is no last grade', () => {
  refused(edited(TEAM, r => { r.heads[2].fix_rounds = 0 }))
  refused(edited(TEAM, r => { r.heads[1].fix_rounds = null }))
  refused(edited(TEAM, r => { r.heads[1].last_grade = null }))
  refused(edited(TEAM, r => { r.heads[1].ungraded_reviews = 2 }), 'more than its reviews')
  accepted(edited(TEAM, r => { Object.assign(r.heads[1], { reviews: 6, ungraded_reviews: 1, fix_rounds: 5 }); r.reviews = { total: 6, ungraded: 1 } }), 'over the cap, as it happened')
})

// wrong implementation: an ASCII pattern that refuses real file names, or one that lets a way out of the checkout through
test('a path is relative, with / between its parts; spaces and any letters are fine', () => {
  const at = path => edited(TEAM, r => { r.slices[1].paths = [path]; r.lead_or_unknown.paths = [path] })
  for (const path of ['a b/c d.md', 'docs/ملاحظات.md', 'größe/é.txt', '..notes/x', 'a/b..c', '.github/x.yml', 'x', "it's [1] (2) #3 $a.txt"]) accepted(at(path), path)
  for (const path of ['', '/etc/x', 'C:/x', 'c:x', 'a\\b', '../x', 'a/../x', 'a/..', '..', 'a\nb', 'a\u0000b', 'a\u0085b', 7, null]) refused(at(path), JSON.stringify(path))
})

// wrong implementation: a model or version pattern taken from today's names alone
test('model names and CLI versions in use are accepted', () => {
  accepted(edited(TEAM, r => { r.models = ['claude-haiku-5-5-20260901', OPUS, `${OPUS}[1m]`, 'us.anthropic.claude-opus-5-6-v1:0']; r.cli_seen = ['2.1.353', '2.2.0-beta.1'] }))
  for (const cli_seen of [['2.1'], ['2.1.360', '2.1.353'], ['2.1.353', '2.1.353']]) refused(edited(TEAM, r => { r.cli_seen = cli_seen }), JSON.stringify(cli_seen))
})

// wrong implementation: a type check by typeof, which takes a list for an object and a class instance for a record
test('what is no record at all is refused with the same error', () => {
  for (const value of [undefined, null, [], 'x', 7, {}, new Date(0), Object.assign(new (class Record {})(), TEAM)]) refused(value)
  refused({ ...TEAM, [Symbol('x')]: 1 })
  const holed = structuredClone(TEAM)
  holed.models = new Array(1)
  refused(holed)
})

// wrong implementation: a message that quotes the refused value or key, which may be a path or a person's words
test('the error names the key and never the value', () => {
  const marker = 'C:/Users/MARKER_7f3'
  const cases = [r => { r.slot_id = marker }, r => { r[marker] = 1 }, r => { r.cost_by_role[marker] = 1 }, r => { r.slices[0].paths[0] = marker }, r => { r.heads[1][marker] = 1 }]
  for (const change of cases) assert.throws(() => validateRecord(edited(TEAM, change)), err => err instanceof RecordError && !/MARKER|\n/.test(err.message) && err.message.startsWith('run record'))
  assert.throws(() => validateRecord(edited(TEAM, r => { r.heads[1].gate = 'yes' })), /heads\[1\]\.gate /)
})

// wrong implementation: the runner's file trusted as it is, or a key it left out read as null
test('the runner\'s file has exactly its keys, each with its own pattern', () => {
  for (const arm of ['team', 'plain']) {
    const data = runData(arm)
    assert.equal(validateRunData(data, arm), data)
    for (const key of Object.keys(data)) {
      const { [key]: _gone, ...smaller } = data
      assert.throws(() => validateRunData(smaller, arm), RecordError, `${arm} without ${key}`)
      assert.throws(() => validateRunData({ ...data, [key]: 'Looks fine to me; nothing to fix.' }, arm), RecordError, `${arm} ${key}`)
    }
    assert.throws(() => validateRunData({ ...data, resultText: '' }, arm), RecordError)
  }
  const wrong = [
    { session_id: '../x' }, { session_id: null }, { plugin_tree: raw(1) }, { kit_tree: null }, { cli: { version: '2.1.353' } }, { cli: { version: '2.1.353', sha256: raw(1) } },
    { cache_ttl: '1d' }, { wall_ms: 1.5 }, { wall_ms: null }, { end_reason: null }, { void_reason: 'evidence_missing' }, { void_reason: 'no_gate_receipt' },
  ]
  for (const fields of wrong) assert.throws(() => validateRunData(runData('team', fields), 'team'), RecordError, JSON.stringify(fields))
  for (const fields of [{ void_reason: 'init_mismatch' }, { kit_tag: 'kit-v0.1.0' }, { cache_ttl: '1h' }]) validateRunData(runData('team', fields), 'team')
  assert.equal(runData().session_id, SESSION)
})

// wrong implementation: a team run without its plugin tree, or a plain one with a roster, let through to the record
test('the runner\'s file fits its arm', () => {
  assert.throws(() => validateRunData(runData('team'), 'plain'), RecordError)
  assert.throws(() => validateRunData(runData('plain'), 'team'), RecordError)
  for (const key of ['plugin_tree', 'roster']) assert.throws(() => validateRunData(runData('team', { [key]: null }), 'team'), RecordError, key)
  assert.throws(() => validateRunData(runData('team'), 'both'), RecordError)
})
