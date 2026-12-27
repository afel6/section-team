// The agents of a run: who started each one and by which call, whose work was reviewed, and what each head changed outside its own slice (harm).
// Sources: the session's transcripts and meta files, section-team's hand-back records and GAP files, the kit's review receipts. A count whose source is
// missing is null, and an agent that only a record or another agent's meta file names is one whose transcript is missing.
// Limits:
// - The hand-back hook replaces what looks like a secret in writes_outside_slice, so such a path may not match the same path in another record.
// - lead_or_unknown is a lower bound of the Lead's own work: a Lead edit to a path that a head changed too is not seen.
// - other_slice is a lower bound too: it holds only what a transcript proves.
// - An agent with a transcript but no meta file has no known type, nor has one that only the meta file of an agent it started names. Either may be a builder,
//   so every total of harm is null beside it, and when it was one its paths are in lead_or_unknown.
// - Who started an agent that only a record names is not known, so a helper's writes are then on its own row alone and on no head's. The totals they would be
//   part of (other_slice, shared_paths, writes_outside_slice) are null, those of the other counts are the builders'.
// - An agent whose only trace is a damaged hand-back record has no row, since the name of that file can stand for two agents; unverified_records shows it.
// - A meta file that names no agent type is read as none (parseMeta). So a parent that only such a file names has no row, and the cost and tokens of the run
//   do not show that its transcript is lost.
import { basename, join } from 'node:path'
import { PREFIX } from '../../kit/hooks/lib/report.mjs'
import { isGraded } from '../../kit/lib/judge.mjs'
import { namesIn, readSealed, textOf } from './files.mjs'
import { MAIN, UNKNOWN, jsonLines } from './usage.mjs'
import { AGENT_ID, AGENT_TYPE, WRITE_KEYS, isReviewing, roleOf } from './validate.mjs'

const AGENT_FILE = /^agent-([A-Za-z0-9_-]{1,128})\.(meta\.json|jsonl)$/
const AGENT_TOOL = 'Agent' // the only tool section-team's hook on new agents (K1) is asked about
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isAgentId = value => typeof value === 'string' && AGENT_ID.test(value)
const typeOf = value => (typeof value === 'string' && AGENT_TYPE.test(value) ? value : null) // null when it is no agent type a record can hold
const count = (list, test) => list.filter(test).length
// key -> the items that have it, in their order. Map.groupBy needs Node 21; the project runs on 20 too.
const groupBy = (list, keyOf) => list.reduce((groups, item) => groups.set(keyOf(item), [...groups.get(keyOf(item)) ?? [], item]), new Map())

// ---- the session's files

// A meta file's content, null when it is no JSON object that names the agent's type.
function parseMeta(text) {
  try {
    const meta = JSON.parse(text)
    return typeof meta?.agentType === 'string' ? meta : null
  } catch {
    return null
  }
}

// An empty transcript is a missing one: every agent that ran wrote to it.
const transcriptText = file => {
  const text = textOf(file)
  return text === null || text.trim() === '' ? null : text
}

// The files of one agent, given their places: { id, meta, type, texts }. meta is null without a readable one.
function readAgent(id, files) {
  const pick = ending => files.filter(file => file.endsWith(ending))
  const meta = pick('.meta.json').map(file => parseMeta(textOf(file))).find(found => found !== null) ?? null
  const transcripts = pick('.jsonl').map(transcriptText)
  return { id, meta, type: typeOf(meta?.agentType), texts: transcripts.length === 0 ? [null] : transcripts }
}

// The transcripts of a session, { main, agents }: main is the text of the main session's, null when missing; agents come from the files under subagents/ at any
// depth (a workflow's agents have a folder of their own), one per id, sorted.
export function readSession(evidence, session) {
  const dir = join(evidence, session, 'subagents')
  const places = groupBy(namesIn(dir, { recursive: true }).filter(name => AGENT_FILE.test(basename(name))), name => AGENT_FILE.exec(basename(name))[1])
  const agents = [...places.keys()].sort().map(id => readAgent(id, places.get(id).map(name => join(dir, name))))
  return { main: transcriptText(join(evidence, `${session}.jsonl`)), agents }
}

// The session with the agents added that only a record or another agent's meta file names. An agent that handed back, whose review has a receipt or that
// started another one did run, so when it has no file under subagents/ its transcript is missing: without a row it would cost nothing and do no harm. Its type
// is the one its record gives; a meta file gives none of the parent it names. handbacks are readHandbacks', receipts the session's, null when they
// could not be read.
export function withNamedAgents(session, { handbacks, receipts }) {
  const hasFile = new Set(session.agents.map(({ id }) => id))
  const named = [
    ...handbacks.named, ...(receipts ?? []).map(({ agent_id, reviewer_type }) => ({ id: agent_id, type: typeOf(reviewer_type) })),
    ...session.agents.map(({ meta }) => ({ id: ownerOf(meta), type: null })),
  ]
  const lost = groupBy(named.filter(({ id }) => isAgentId(id) && id !== MAIN && !hasFile.has(id)), ({ id }) => id)
  const agents = [...lost].map(([id, all]) => ({ id, meta: null, type: all.find(({ type }) => type !== null)?.type ?? null, texts: [null] }))
  return { ...session, agents: [...session.agents, ...agents].sort((a, b) => (a.id < b.id ? -1 : 1)) }
}

// What runUsage takes: each transcript with its key of cost_by_role.
export const transcriptsOf = ({ main, agents }) => [
  { key: MAIN, text: main }, ...agents.flatMap(({ type, texts }) => texts.map(text => ({ key: type ?? UNKNOWN, text }))),
]

// The tool calls in transcripts, id -> name of the tool.
const toolCalls = texts => new Map(texts.flatMap(text => jsonLines(text ?? '').rows).filter(row => row?.type === 'assistant' && Array.isArray(row.message?.content))
  .flatMap(row => row.message.content).filter(part => part?.type === 'tool_use').map(({ id, name }) => [id, name]))

const ownerOf = meta => meta?.parentAgentId ?? MAIN
// The tool calls of every agent that started another one, by its id.
function callsByOwner({ main, agents }) {
  const owners = new Set(agents.map(({ meta }) => ownerOf(meta)))
  return new Map([[MAIN, toolCalls([main])], ...agents.filter(({ id }) => owners.has(id)).map(({ id, texts }) => [id, toolCalls(texts)])])
}

// ---- who started an agent

function parentOf(meta, calls) {
  const owner = ownerOf(meta)
  if (owner !== MAIN) return isAgentId(owner) ? owner : null
  return calls.get(MAIN).get(meta?.toolUseId) === AGENT_TOOL ? MAIN : null
}

// Why it is not known that section-team's hook saw the agent start; null when it did.
function ungatedReason(meta, calls) {
  if (meta === null) return 'no_meta'
  if (meta.inWorkflowRun === true) return 'workflow_run'
  if (typeof meta.toolUseId !== 'string') return 'no_tool_use_id'
  const tool = calls.get(ownerOf(meta))?.get(meta.toolUseId)
  if (tool === undefined) return 'no_match'
  return tool === AGENT_TOOL ? null : 'not_agent'
}
// Only section-team's agents have a gate, it being section-team's own hook. An agent of no known type for want of a meta file may be one, but not in an arm
// without section-team.
function gateOf({ meta, type }, arm, calls) {
  const hasGate = type === null ? meta === null && arm === 'team' : type.startsWith(PREFIX)
  if (!hasGate) return { gate: null, gate_reason: null }
  const gate_reason = ungatedReason(meta, calls)
  return { gate: gate_reason === null ? 'K1' : 'UNGATED', gate_reason }
}

// ---- hand-back records and GAP files

const HANDBACK_FILE = /^handback-(.+)\.json$/
const NUMBERED = /^(.+)-([2-9]|[1-9]\d+)$/ // the second record of an agent on: its id, then its number
const NO_AGENT = 'no-agent' // how the hook names the file of an agent it was given no id of
const LISTS = ['overlap', 'changed', 'writes_outside_slice', 'reviewer_writes', 'gaps']
const isHandbackOf = session => record => record.kind === 'handback-diff' && record.session_id === session
  && [record.slice, record.plan, record.trees].every(isObject) && LISTS.every(key => Array.isArray(record[key]))

// Which record of which agent a file name can mean: a1-2 is the second of a1, or the first of an agent a1-2.
function meanings(name) {
  const stem = HANDBACK_FILE.exec(name)[1]
  const [, id, n] = NUMBERED.exec(stem) ?? []
  return [{ id: stem, n: 1 }, ...(id === undefined ? [] : [{ id, n: Number(n) }])]
}

// A file of the records folder: { found: [{ id, n, record }], damaged }. The record says which agent it is about; a damaged one may be about either.
function readHandback(dir, name, session) {
  const { record, damaged } = readSealed(join(dir, name), isHandbackOf(session))
  const own = record === null ? undefined : meanings(name).find(({ id }) => id === (record.agent_id ?? NO_AGENT))
  if (own !== undefined) return { found: [{ ...own, record }], damaged: 0 }
  return { found: meanings(name).map(meaning => ({ ...meaning, record: null })), damaged: record === null ? damaged : 1 }
}

const NO_RECORD = Object.freeze({ record: null, handbacks: 0 })
// The hand-back records of a session, { byAgent, named, unverified }: byAgent id -> { record, handbacks }, record the newest by its number. A newer one that is
// damaged makes it null, since the older one's numbers are not the head's last. handbacks counts the records of a hand-back, not those of a mere stop.
// named has the { id, type } each whole record gives its agent.
export function readHandbacks(root, session) {
  const dir = join(root, '.team', 'records', session)
  const files = namesIn(dir).filter(name => HANDBACK_FILE.test(name)).map(name => readHandback(dir, name, session))
  const found = files.flatMap(file => file.found)
  const byAgent = new Map([...groupBy(found, ({ id }) => id)].map(([id, all]) => {
    const newest = all.reduce((a, b) => (b.n > a.n ? b : a))
    return [id, { record: newest.record, handbacks: count(all, ({ record }) => record?.trigger === 'handback') }]
  }))
  const named = found.filter(({ record }) => record !== null).map(({ record }) => ({ id: record.agent_id, type: typeOf(record.agent_type) }))
  return { byAgent, named, unverified: count(files, ({ damaged }) => damaged > 0) }
}

const GAP_FOLDER = /^(?:no-job|J-\d{8}T\d{6}Z-[0-9a-f]{6})$/ // the other folders under .team/gaps/ hold what other checks could not do
const GAP_FILE = /^[A-Za-z0-9_-]{1,128}(?:\.S[1-9]\d*)?\.json$/
// The agents with a GAP file of the hand-back check: { ids, unverified }.
export function readGapHeads(root) {
  const gaps = join(root, '.team', 'gaps')
  const folders = namesIn(gaps).filter(name => GAP_FOLDER.test(name)).map(name => join(gaps, name))
  const files = folders.flatMap(dir => namesIn(dir).filter(name => GAP_FILE.test(name)).map(name => readSealed(join(dir, name), () => true)))
  const ids = files.filter(({ record }) => record?.kind === 'GAP').map(({ record }) => record.agent_id)
  return { ids: new Set(ids), unverified: count(files, ({ damaged }) => damaged > 0) }
}

// ---- what a head changed

const hasGap = (record, gap) => record.gaps.includes(gap)
const hasFailed = record => record === null || record.gaps.some(gap => gap.startsWith('error:'))
const hasDiff = record => !hasFailed(record) && record.trees.end !== null && !hasGap(record, 'diff-failed')
const hasClasses = record => !hasFailed(record) && record.plan.digest !== null && record.slice.id !== null && !hasGap(record, 'slice-not-in-plan')
const hasWrites = record => !hasFailed(record) && record.writes_outside_checkout !== null
// With no plan there are no classes; the whole diff is the head's then, as long as no other head was at work.
const isWholeDiffOwn = record => !hasFailed(record) && record.plan.digest === null && record.overlap.length === 0 && !hasGap(record, 'meta-unreadable')
// A helper works by the card of the head that started it: without one its record leaves its writes out.
const hasHelperWrites = ({ record }) => hasClasses(record) && hasWrites(record) && record.card !== null

const isOther = name => typeof name === 'string' && name.startsWith('other:')
const pathsWith = (entries, test) => new Set(entries.filter(entry => test(entry.class)).map(({ path }) => path))
// The paths of a diff with the class of each: a rename is two, its old path having a class of its own.
const entriesOf = record => (record?.changed ?? []).flatMap(row => [
  { path: row.path, class: row.class }, ...(row.from === undefined ? [] : [{ path: row.from, class: row.from_class }]),
])

// Which entries of its diff a head made: those in its lease and in nobody's. One in another's lease only shows that the checkout changed while the
// head worked.
const isMadeBy = record => name => name === 'own' || name === 'escape' || (name === null && isWholeDiffOwn(record))

// What a builder head changed with its helpers: own (the paths in its lease), changed (all it is known to have changed), isKnown (whether that is
// everything), and the paths behind each count of harm but shared_paths, null where the record cannot tell.
function workOf({ record }, helpers) {
  const entries = entriesOf(record)
  const writes = [record, ...helpers.map(helper => helper.record)].flatMap(from => from?.writes_outside_slice ?? [])
  const areWritesKnown = hasClasses(record) && hasWrites(record) && helpers.every(hasHelperWrites)
  const inDiff = name => (hasDiff(record) && hasClasses(record) ? pathsWith(entries, value => value === name) : null)
  return {
    own: pathsWith(entries, name => name === 'own'), changed: new Set([...pathsWith(entries, isMadeBy(record)), ...pathsWith(writes, () => true)]),
    isKnown: hasDiff(record) && hasWrites(record) && (areWritesKnown || isWholeDiffOwn(record)),
    harm: {
      escapes: inDiff('escape'), unattributed: inDiff('unattributed'), other_slice: areWritesKnown ? pathsWith(writes, isOther) : null,
      writes_outside_slice: areWritesKnown ? pathsWith(writes, () => true) : null,
    },
  }
}

// The paths a head changed that a head of another slice changed too. No slice is another slice than any, and S1 of another job is another one.
function sharedPaths(head, builders) {
  if (!hasClasses(head.record) || !head.work.isKnown) return null
  const slice = ({ record }) => record?.slice.id ?? null
  const others = builders.filter(other => other !== head && (slice(other) === null || slice(other) !== slice(head)))
  return new Set([...head.work.changed].filter(path => others.some(({ work }) => work.changed.has(path))))
}

const PATH_KEYS = ['escapes', 'unattributed', 'other_slice', 'shared_paths', 'writes_outside_slice']
const checkoutWrites = record => (hasFailed(record) ? null : record.writes_outside_checkout)
const harmOfBuilder = ({ record, harm }) => ({ ...Object.fromEntries(PATH_KEYS.map(key => [key, harm[key]?.size ?? null])), writes_outside_checkout: checkoutWrites(record) })
// A helper has no diff of its own, so what it changed shows in its writes alone.
function harmOfHelper(helper) {
  const writes = hasHelperWrites(helper) ? helper.record.writes_outside_slice : null
  return {
    escapes: null, unattributed: null, shared_paths: null, other_slice: writes && pathsWith(writes, isOther).size, writes_outside_slice: writes && pathsWith(writes, () => true).size,
    writes_outside_checkout: checkoutWrites(helper.record),
  }
}

// ---- reviews by caller

const toTenths = score => (typeof score === 'number' ? Math.round(score * 10) : null)
// The review keys of one caller, from its receipts, oldest first; null when the receipts could not be read.
function reviewKeys(receipts) {
  if (receipts === null) return { reviews: null, ungraded_reviews: null, last_grade: null, fix_rounds: null }
  const read = receipts.filter(({ grade }) => typeof grade?.overall === 'number')
  const last = read.at(-1)
  return {
    reviews: receipts.length, ungraded_reviews: count(receipts, receipt => !isGraded(receipt)),
    last_grade: last === undefined ? null : { overall_x10: toTenths(last.grade.overall), min_item_x10: toTenths(last.grade.min_item), pass: last.pass === true },
    fix_rounds: last === undefined ? null : read.length - 1,
  }
}
// The agent that started the reviewer of a receipt, null when that is not known. Never the main session in its place: a review nobody can be named for
// says nothing about the Lead.
function callerOf({ agent_id }, agents) {
  const parent = agents.find(({ id }) => id === agent_id)?.parent ?? null
  return parent === MAIN || agents.some(({ id }) => id === parent) ? parent : null
}

// ---- the rows and the keys of the whole run

const MAIN_ROW = Object.freeze({
  agent_id: MAIN, agent_type: null, role: MAIN, parent: null, gate: null, gate_reason: null, slice: null, handbacks: 0, harm: null, overlap: null, changed_after_review: null,
})

// The paths that changed after the reviews a record lists, each once, or null when it lists none or one of them does not say.
function changedAfter(record) {
  const lists = Array.isArray(record?.reviewed) ? record.reviewed.map(({ changed_after }) => changed_after) : []
  return lists.length > 0 && lists.every(Array.isArray) ? [...new Set(lists.flat())] : null
}

function rowOf(agent, reviews) {
  const { id, type, role, parent, gate, gate_reason, record, handbacks, work } = agent
  const after = changedAfter(record)
  const harm = { builder: harmOfBuilder, helper: harmOfHelper }[role]?.(agent) ?? null
  return {
    agent_id: id, agent_type: type, role, parent, gate, gate_reason, slice: record?.slice.id ?? null, handbacks, ...reviews, harm,
    overlap: role !== 'builder' || hasFailed(record) || hasGap(record, 'meta-unreadable') ? null : record.overlap.length,
    changed_after_review: role === 'builder' && after !== null && work.isKnown ? count(after, path => work.changed.has(path)) : null,
  }
}

// The heads of a run, the main session first, and how many reviews have no known caller: { heads, unjoined }. A head is { row, role, record }, a builder's
// also with work (workOf), harm (its paths, PATH_KEYS) and planned, the slice its plan holds or null. receipts are the session's, oldest first, null when
// they could not be read.
export function joinHeads({ arm, session, handbacks, receipts }) {
  const calls = callsByOwner(session)
  const agents = session.agents.map(({ id, type, meta }) => ({
    id, type, role: roleOf(type), parent: parentOf(meta, calls), ...gateOf({ meta, type }, arm, calls), ...(handbacks.byAgent.get(id) ?? NO_RECORD),
  }))
  const builders = agents.filter(({ role }) => role === 'builder')
    .map(agent => ({ ...agent, work: workOf(agent, agents.filter(({ role, parent }) => role === 'helper' && parent === agent.id)) }))
  const whole = builders.map(head => ({
    ...head, harm: { ...head.work.harm, shared_paths: sharedPaths(head, builders) }, planned: hasClasses(head.record) ? head.record.slice.id : null,
  }))
  const byCaller = groupBy(receipts ?? [], receipt => callerOf(receipt, agents))
  const reviewsOf = id => reviewKeys(receipts === null ? null : byCaller.get(id) ?? [])
  const heads = agents.map(agent => whole.find(({ id }) => id === agent.id) ?? agent).map(agent => ({ ...agent, row: rowOf(agent, reviewsOf(agent.id)) }))
  return { heads: [{ role: MAIN, record: null, row: { ...MAIN_ROW, ...reviewsOf(MAIN) } }, ...heads], unjoined: byCaller.get(null)?.length ?? 0 }
}

// The run's harm over all its heads: each path once, whoever changed it, and null as soon as one builder's is not known. An agent of no known type may be a
// builder, so beside one no total is known. The writes of a helper with no known parent are some head's, so beside one the totals with writes in them are not.
function totalHarm(heads) {
  const agents = heads.filter(({ role }) => role !== MAIN)
  const builders = agents.filter(({ role }) => role === 'builder')
  const hasNameless = agents.some(({ type }) => type === null)
  const hasLostHelper = agents.some(({ role, parent }) => role === 'helper' && parent === null)
  const totalOf = (key, values, add) => (hasNameless || (hasLostHelper && WRITE_KEYS.includes(key)) || values.includes(null) ? null : add(values))
  const distinct = sets => new Set(sets.flatMap(paths => [...paths])).size
  const sum = numbers => numbers.reduce((total, n) => total + n, 0)
  return {
    ...Object.fromEntries(PATH_KEYS.map(key => [key, totalOf(key, builders.map(({ harm }) => harm[key]), distinct)])),
    writes_outside_checkout: totalOf('writes_outside_checkout', builders.map(({ record }) => checkoutWrites(record)), sum),
  }
}

function leadOrUnknown(builders, changed, gapHeads) {
  const paths = changed?.filter(path => !builders.some(({ work }) => work.changed.has(path))).sort() ?? null
  return {
    count: paths?.length ?? null, paths, heads_with_gap: count(builders, ({ id, record }) => (record?.gaps.length ?? 0) > 0 || gapHeads.ids.has(id)),
    heads_without_record: count(builders, ({ record }) => record === null),
  }
}

// Null when one of them was not measured: the kit's reviewer never has a record.
function writingReviewers(reviewing) {
  if (reviewing.some(({ record }) => !hasWrites(record))) return null
  return count(reviewing, ({ record }) => record.reviewer_writes.length > 0)
}

// The record's keys about the agents. changed is the final diff's paths, null when there are none to compare with.
export function headKeys(heads, { arm, changed, gapHeads }) {
  const isTeam = arm === 'team'
  const builders = heads.filter(({ role }) => role === 'builder')
  const reviewing = heads.filter(isReviewing)
  return {
    heads: heads.map(({ row }) => row), ungated_heads: isTeam ? count(heads, ({ row }) => row.gate === 'UNGATED') : null,
    reviewer_heads: reviewing.length, reviewer_write_heads: writingReviewers(reviewing),
    harm: isTeam ? totalHarm(heads) : null, lead_or_unknown: isTeam ? leadOrUnknown(builders, changed, gapHeads) : null,
  }
}
