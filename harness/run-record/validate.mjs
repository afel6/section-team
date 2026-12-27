// The run record, key by key: what each key may hold (SHAPE), and what the keys must say together (the RULES lists). A record that does not fit is an error
// and is never written. The rules are there for one thing: what was not measured is null, never 0 or an empty list, and nothing is VERIFIED without
// content that was reviewed. The file the runner writes for a run and the slot manifest are checked here too.
// Every value is a number, a digest, an id, a fixed word, a name with its own pattern or a path in the checkout: no key takes free text. An error names the
// key, never the value nor a key the record does not know, since either may be a path outside the checkout or a person's words.
import { parseDigest, verifyRecord } from '../../hooks/lib/digest.mjs'
import { REVIEWER_TYPES } from '../../kit/hooks/lib/grade.mjs'
import { ADVISOR_IDS, BUILDER_IDS, PREFIX } from '../../kit/hooks/lib/report.mjs'
import { FINAL_CODES } from './adjudicate.mjs'
import { ADVISOR_TOOL, MAIN, UNKNOWN } from './usage.mjs'

export class RecordError extends Error {
  name = 'RecordError'
}

// ---- checks of one value: each takes the value and the name of its place, and throws

const refuse = (where, what) => {
  throw new RecordError(`${where} ${what}`)
}
const rule = (test, what) => (value, where) => {
  if (!test(value)) refuse(where, what)
}
const matching = (pattern, what) => rule(value => typeof value === 'string' && pattern.test(value), `is not ${what}`)
const oneOf = (...values) => rule(value => values.includes(value), `is not ${values.join(' or ')}`)
const orNull = check => (value, where) => {
  if (value !== null) check(value, where)
}
const listOf = check => (value, where) => {
  if (!Array.isArray(value)) refuse(where, 'is not a list')
  Array.from(value).forEach((item, i) => check(item, `${where}[${i}]`)) // Array.from: a hole is a value too
}
const isRising = values => values.every((value, i) => i === 0 || values[i - 1] < value)
// A list of texts in the one order it can have: sorted by code unit, each once.
const setOf = check => (value, where) => {
  listOf(check)(value, where)
  if (!isRising(value)) refuse(where, 'is not sorted, or holds a value twice')
}
const isPlain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
// An object with exactly these keys. where ends with a colon at the top: "run record: slot_id", then "run record: trees.start".
const object = shape => (value, where) => {
  if (!isPlain(value)) refuse(where, 'is not an object')
  const missing = Object.keys(shape).find(key => !Object.hasOwn(value, key))
  if (missing !== undefined) refuse(where, `has no ${missing}`)
  if (Object.keys(value).some(key => !Object.hasOwn(shape, key))) refuse(where, 'has a key that is not known')
  for (const [key, check] of Object.entries(shape)) check(value[key], where.endsWith(':') ? `${where} ${key}` : `${where}.${key}`)
}
const digest = tag => rule(value => {
  try {
    return parseDigest(value, tag) !== ''
  } catch {
    return false
  }
}, `is not a ${tag} digest`)

// ---- the kinds of value

const isCount = value => Number.isSafeInteger(value) && value >= 0
const COUNT = rule(isCount, 'is not a whole number, 0 or more')
const FROM_ONE = rule(value => isCount(value) && value > 0, 'is not a whole number, 1 or more')
const FLAG = rule(value => typeof value === 'boolean', 'is not true or false')
const NOTHING = rule(value => value === null, 'is not null')
const JCS = digest('jcs-sha256')
const RAW = digest('raw-sha256')
const TREE = digest('git-tree')
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const TIME = rule(value => typeof value === 'string' && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value)), 'is not a UTC time with milliseconds')
const SLOT = matching(/^slot-\d{2}$/, 'a slot id')
const NAME = matching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'a name of letters, digits, dots and dashes') // a round, a git tag
const VERSION = matching(/^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[A-Za-z0-9.-]{1,64})?$/, 'a version')
const HEX_256 = matching(/^[0-9a-f]{64}$/, '64 hex digits')
const MODEL = matching(/^[A-Za-z0-9][\w.:@[\]-]{0,127}$/, 'a model name')
export const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/
export const AGENT_TYPE = /^[\w:.-]{1,128}$/
const ID = matching(AGENT_ID, 'an agent or session id')
const TYPE = matching(AGENT_TYPE, 'an agent type')
export const RUN_SLICE = 'run' // the slice of the changed paths that no slice of a plan holds
const FULL_SLICE_ID = /^J-\d{8}T\d{6}Z-[0-9a-f]{6}\/S[1-9]\d*$/ // with its job, so two jobs that each have an S1 are two slices
const PLAN_SLICE = matching(FULL_SLICE_ID, 'a full slice id')
const SLICE = rule(value => value === RUN_SLICE || (typeof value === 'string' && FULL_SLICE_ID.test(value)), `is not ${RUN_SLICE} or a full slice id`)
// A path in the checkout, as git gives it: / between its parts and no way out. C: at the start is a Windows drive, so a path of the machine.
const isPath = value => typeof value === 'string' && value !== '' && !/^\/|^[A-Za-z]:|\\|\p{Cc}/u.test(value) && !value.split('/').includes('..')
const PATHS = setOf(rule(isPath, 'is not a path in the checkout'))

// ---- the record

const ARM = oneOf('plain', 'team')
const END_REASON = oneOf('ok', 'timeout', 'crash', 'no-result', 'api-limit', 'api-other', 'error', 'cost_cap')
const CACHE_TTL = oneOf('5m', '1h')
const CLI = object({ version: VERSION, sha256: HEX_256 })
const HARM_KEYS = ['escapes', 'unattributed', 'other_slice', 'shared_paths', 'writes_outside_slice', 'writes_outside_checkout']
const HARM = object(Object.fromEntries(HARM_KEYS.map(key => [key, orNull(COUNT)])))
const OUTCOME_KEYS = { status: oneOf(...Object.keys(FINAL_CODES)), code: rule(value => Object.values(FINAL_CODES).flat().includes(value), 'is not a known code'), counts_as_fail: FLAG }
const outcome = (more = {}) => (value, where) => {
  object({ ...more, ...OUTCOME_KEYS })(value, where)
  if (!FINAL_CODES[value.status].includes(value.code)) refuse(where, 'has the code of another status')
  if (value.counts_as_fail !== (value.status === 'UNVERIFIED')) refuse(where, 'has a counts_as_fail that is not the one of its status')
}
const COST_BY_ROLE = (value, where) => {
  if (!isPlain(value)) refuse(where, 'is not an object')
  for (const cost of Object.values(value)) orNull(COUNT)(cost, `${where}[]`)
}
const HEAD = object({
  agent_id: ID, agent_type: orNull(TYPE), role: oneOf(MAIN, 'builder', 'advisor', 'reviewer', 'helper', 'other'), parent: orNull(ID),
  gate: orNull(oneOf('K1', 'UNGATED')), gate_reason: orNull(oneOf('no_meta', 'workflow_run', 'no_tool_use_id', 'no_match', 'not_agent')), slice: orNull(PLAN_SLICE),
  handbacks: COUNT, reviews: orNull(COUNT), ungraded_reviews: orNull(COUNT),
  last_grade: orNull(object({ overall_x10: COUNT, min_item_x10: orNull(COUNT), pass: FLAG })), fix_rounds: orNull(COUNT), harm: orNull(HARM), overlap: orNull(COUNT),
  changed_after_review: orNull(COUNT),
})
const PACKET = object({ id: JCS, card: orNull(JCS), changed_lines: orNull(COUNT), tokens_est: orNull(COUNT), build_ms: orNull(COUNT), labels: orNull(COUNT) })
const EVIDENCE = object({
  unverified_records: COUNT, unreadable_lines: COUNT, missing_transcripts: COUNT, unjoined_reviews: COUNT, iteration_mismatch: COUNT, unpriced_requests: COUNT, checks_disagree: COUNT,
})

const SHAPE = object({
  v: oneOf(1), kind: oneOf('run-record'), id: JCS, at: TIME,
  slot_id: SLOT, attempt: FROM_ONE, rerun_of: orNull(JCS), arm: ARM, task_digest: RAW, session_id: ID,
  plugin_tree: orNull(TREE), kit_tree: TREE, kit_tag: orNull(NAME), roster: orNull(JCS), cli: CLI, cli_seen: setOf(VERSION), models: setOf(MODEL),
  cache_ttl: object({ configured: CACHE_TTL, w5m_tokens: orNull(COUNT), w1h_tokens: orNull(COUNT) }),
  trees: object({ start: orNull(TREE), final: orNull(TREE) }), diff: orNull(object({ files: COUNT, added: COUNT, deleted: COUNT })), packets: listOf(PACKET),
  tokens: orNull(object({ in: COUNT, out: COUNT, cache_read: COUNT, cache_write_5m: COUNT, cache_write_1h: COUNT })),
  cost_micro_usd: orNull(COUNT), cost_by_role: COST_BY_ROLE, rates: JCS, unknown_models: setOf(MODEL), web_searches: orNull(COUNT),
  usage_rows: object({ seen: COUNT, kept: COUNT, no_id: COUNT }), dedupe: oneOf('message.id/file/max-output'), cost_source: oneOf('transcript'),
  wall_ms: COUNT, end_reason: END_REASON, compactions: orNull(COUNT),
  gate_receipt: orNull(JCS), gate_verdict: orNull(oneOf('covered', 'uncovered', 'unverified', 'gap')), gate_trigger: orNull(oneOf('stop', 'after-run')),
  deferrals: orNull(COUNT), receipts: orNull(setOf(JCS)),
  heads: listOf(HEAD), ungated_heads: orNull(COUNT), reviewer_heads: COUNT, reviewer_write_heads: orNull(COUNT), reviews: object({ total: orNull(COUNT), ungraded: orNull(COUNT) }),
  outcome: outcome(), slices: listOf(outcome({ slice: SLICE, paths: orNull(PATHS) })), counts: object({ unverified: COUNT, gap: COUNT, break_glass: COUNT, advisory: COUNT }),
  harm: orNull(HARM), lead_or_unknown: orNull(object({ count: orNull(COUNT), paths: orNull(PATHS), heads_with_gap: COUNT, heads_without_record: COUNT })),
  status: oneOf('final', 'void'), void_reason: orNull(oneOf('evidence_missing', 'init_mismatch', 'no_gate_receipt')), evidence: EVIDENCE,
})

// ---- what the keys must say together: [the rule, whether the record keeps it]

const same = (...values) => values.every(value => value === values[0])
const implies = (a, b) => !a || b
const allNull = values => values.every(value => value === null)
const noneNull = values => !values.includes(null)
const isUnjudged = record => record.gate_verdict === 'gap' || record.status === 'void'
const isPathless = record => record.slices.some(({ paths }) => paths === null)
const pathsOf = record => new Set(record.slices.flatMap(({ paths }) => paths ?? []))
const withPaths = record => record.slices.filter(({ paths }) => paths !== null && paths.length > 0)
const isGap = ({ status }) => status === 'GAP'
const numberOf = (list, test) => list.filter(test).length

// What an agent is, from its type as its meta file has it, or a record when it has no file at all; null is an agent of no known type.
export function roleOf(type) {
  if (REVIEWER_TYPES.includes(type)) return 'reviewer'
  if (type === null || !type.startsWith(PREFIX)) return 'other'
  const id = type.slice(PREFIX.length)
  if (BUILDER_IDS.includes(id)) return 'builder'
  return ADVISOR_IDS.includes(id) ? 'advisor' : 'helper'
}

const RUN_RULES = [
  ['rerun_of is null exactly for attempt 1', r => (r.rerun_of === null) === (r.attempt === 1)],
  ['plugin_tree, roster, ungated_heads, harm and lead_or_unknown are null exactly in the plain arm',
    r => (r.arm === 'plain' ? allNull : noneNull)([r.plugin_tree, r.roster, r.ungated_heads, r.harm, r.lead_or_unknown])],
  ['gate_receipt, gate_verdict and gate_trigger are null together', r => same(r.gate_receipt === null, r.gate_verdict === null, r.gate_trigger === null)],
  ['void_reason is null exactly for a final run', r => (r.void_reason === null) === (r.status === 'final')],
  ['a run without a gate receipt is void', r => implies(r.gate_receipt === null, r.status === 'void')],
  ['no_gate_receipt is the reason only without one', r => implies(r.void_reason === 'no_gate_receipt', r.gate_receipt === null)],
  ['evidence_missing is the reason only with a missing transcript', r => implies(r.void_reason === 'evidence_missing', r.evidence.missing_transcripts > 0)],
  ['only a stop is uncovered, and only the check after the run is a receipt with a gap',
    r => implies(r.gate_verdict === 'uncovered', r.gate_trigger === 'stop') && implies(r.gate_verdict === 'gap', r.gate_trigger === 'after-run')],
  ['without trees.start there is no gate receipt', r => implies(r.trees.start === null, r.gate_receipt === null)],
  ['without trees.final there is no verdict but a gap', r => implies(r.trees.final === null, [null, 'gap'].includes(r.gate_verdict))],
]

const isPacketWhole = ({ id: _id, ...sizes }) => (sizes.build_ms === null) === (sizes.labels === null) && implies(sizes.tokens_est === null, allNull(Object.values(sizes)))
const CHANGE_RULES = [
  ['trees.final, diff, deferrals, receipts, reviews and the paths are null only in a void run or beside a gap verdict',
    r => isUnjudged(r) || (!isPathless(r) && noneNull([r.trees.final, r.diff, r.deferrals, r.receipts, r.reviews.total, r.reviews.ungraded]))],
  ['without both trees there are no paths', r => implies(r.trees.start === null || r.trees.final === null, isPathless(r))],
  ['without paths there is no diff, one slice, run, and a GAP',
    r => implies(isPathless(r), r.diff === null && r.slices.length === 1 && r.slices[0].slice === RUN_SLICE && isGap(r.slices[0]) && isGap(r.outcome))],
  ['lead_or_unknown.count and .paths are null exactly without paths',
    r => r.lead_or_unknown === null || same(isPathless(r), r.lead_or_unknown.count === null, r.lead_or_unknown.paths === null)],
  ['lead_or_unknown.count is the number of its paths, each one in a slice', r => {
    const { count, paths } = r.lead_or_unknown ?? { count: null, paths: null }
    return paths === null || (count === paths.length && paths.every(path => pathsOf(r).has(path)))
  }],
  ['diff.files is the number of paths in the slices', r => r.diff === null || r.diff.files === pathsOf(r).size],
  ['there is a slice, and none twice', r => r.slices.length > 0 && new Set(r.slices.map(({ slice }) => slice)).size === r.slices.length],
  ['a VERIFIED slice has paths', r => r.slices.every(slice => implies(slice.status === 'VERIFIED', withPaths(r).includes(slice)))],
  ['the outcome is VERIFIED only over paths, and only when every slice that has some is',
    r => implies(r.outcome.status === 'VERIFIED', withPaths(r).length > 0 && withPaths(r).every(({ status }) => status === 'VERIFIED'))],
  ['counts are the numbers of slices of each status',
    r => ['unverified', 'gap', 'break_glass'].every(key => r.counts[key] === numberOf(r.slices, ({ status }) => status === key.toUpperCase()))],
  ['build_ms and labels of a packet are null together, and a packet with no tokens_est has only its id', r => r.packets.every(isPacketWhole)],
]

const costKeyOf = ({ agent_id, agent_type }) => (agent_id === MAIN ? MAIN : agent_type ?? UNKNOWN)
const hasCostKeys = r => {
  const expected = new Set(r.heads.map(costKeyOf))
  const keys = Object.keys(r.cost_by_role)
  return [...expected].every(key => keys.includes(key)) && keys.every(key => expected.has(key) || key === ADVISOR_TOOL)
}
const isCostTotal = r => {
  const costs = Object.values(r.cost_by_role)
  return r.cost_micro_usd === (costs.includes(null) ? null : costs.reduce((total, cost) => total + cost, 0))
}
const USAGE_RULES = [
  ['cost_by_role has main, each type of agent in heads, advisor_tool at most, and nothing else', hasCostKeys],
  ['cost_micro_usd is the sum of cost_by_role, null with a null in it', isCostTotal],
  ['an agent with a type but no meta file is one that only a record names, so its transcript is missing',
    r => r.heads.every(({ agent_type, gate_reason }) => implies(agent_type !== null && gate_reason === 'no_meta', r.cost_by_role[agent_type] === null))],
  ['cost_micro_usd is null exactly with a missing transcript or an unpriced request',
    r => (r.cost_micro_usd === null) === (r.evidence.missing_transcripts + r.evidence.unpriced_requests > 0)],
  ['tokens, web_searches, compactions and the counts of cache_ttl are null exactly with a missing transcript',
    r => (r.evidence.missing_transcripts > 0 ? allNull : noneNull)([r.tokens, r.web_searches, r.compactions, r.cache_ttl.w5m_tokens, r.cache_ttl.w1h_tokens])],
  ['the counts of cache_ttl are the cache writes of tokens',
    r => r.tokens === null || (r.cache_ttl.w5m_tokens === r.tokens.cache_write_5m && r.cache_ttl.w1h_tokens === r.tokens.cache_write_1h)],
  ['unknown_models are in models, with unpriced requests',
    r => r.unknown_models.every(model => r.models.includes(model)) && implies(r.unknown_models.length > 0, r.evidence.unpriced_requests > 0)],
]

function isGateOfType({ agent_type, gate, gate_reason }) {
  if (agent_type === null) return gate === null || gate_reason === 'no_meta'
  return (gate !== null) === agent_type.startsWith(PREFIX)
}
// harm of a builder or a helper: a number stands only where what it is counted from was read. Without the diff (escapes null) or the transcript
// (writes_outside_checkout null) it is not known which paths the head changed, so it shares none that is known.
function isHarmOfRole({ role, harm }) {
  if (!['builder', 'helper'].includes(role)) return harm === null
  if (harm === null) return false
  const isNull = Object.fromEntries(HARM_KEYS.map(key => [key, harm[key] === null]))
  return isNull.escapes === isNull.unattributed && isNull.other_slice === isNull.writes_outside_slice
    && implies(role === 'helper', isNull.escapes)
    && implies(isNull.escapes || isNull.writes_outside_checkout, isNull.shared_paths)
    && implies(isNull.writes_outside_checkout, isNull.other_slice)
}
const MAIN_RULES = [
  ['it is the main session', row => row.agent_id === MAIN && row.role === MAIN && row.handbacks === 0],
  ['the main session has review keys only', row => allNull([row.agent_type, row.parent, row.gate, row.slice, row.harm, row.overlap, row.changed_after_review])],
]
const AGENT_RULES = [
  ['role is the one of agent_type', row => row.role === roleOf(row.agent_type)],
  ['gate stands on section-team agents alone', isGateOfType],
  ['harm is null exactly where it was not measured', isHarmOfRole],
  ['only a builder has overlap and changed_after_review', row => row.role === 'builder' || allNull([row.overlap, row.changed_after_review])],
]
const ROW_RULES = [
  ['gate_reason stands exactly beside UNGATED', row => (row.gate === 'UNGATED') === (row.gate_reason !== null)],
  ['ungraded_reviews are some of reviews', row => (row.reviews === null) === (row.ungraded_reviews === null) && row.ungraded_reviews <= row.reviews],
  ['last_grade and fix_rounds are null together, and without reviews',
    row => (row.last_grade === null) === (row.fix_rounds === null) && implies(row.reviews === null, row.last_grade === null)],
]

// The counts of harm that a helper's writes are part of.
export const WRITE_KEYS = Object.freeze(['other_slice', 'shared_paths', 'writes_outside_slice'])
// Whether the row leaves the run's total of a key of harm unknown: a builder nobody measured, an agent of no known type, which may be a builder, or a
// helper with no known parent, whose writes are some head's.
const hidesTotal = key => ({ role, agent_type, parent, harm }) => (role === 'builder' && harm[key] === null) || (role !== MAIN && agent_type === null)
  || (role === 'helper' && parent === null && WRITE_KEYS.includes(key))

export const isReviewing = ({ role }) => ['reviewer', 'advisor'].includes(role)
const hasNoRecord = row => isReviewing(row) && !row.agent_type.startsWith(PREFIX) // the kit's reviewer: only section-team's agents hand back
const HEAD_RULES = [
  ['heads is sorted by agent_id, each agent once',
    r => isRising(r.heads.slice(1).map(({ agent_id }) => agent_id)) && numberOf(r.heads, ({ agent_id }) => agent_id === MAIN) === 1],
  ['ungated_heads is the number of UNGATED rows', r => r.ungated_heads === null || r.ungated_heads === numberOf(r.heads, ({ gate }) => gate === 'UNGATED')],
  ['reviewer_heads is the number of reviewer and advisor rows', r => r.reviewer_heads === numberOf(r.heads, isReviewing)],
  ['reviewer_write_heads is at most reviewer_heads, and null beside a reviewer that has no record',
    r => (r.reviewer_write_heads === null ? r.reviewer_heads > 0 : r.reviewer_write_heads <= r.reviewer_heads && !r.heads.some(hasNoRecord))],
  ['reviews and those of every row are null together',
    r => same(...[r.reviews.total, r.reviews.ungraded, ...r.heads.map(({ reviews }) => reviews)].map(value => value === null)) && r.reviews.ungraded <= r.reviews.total],
  ['a total of harm is null exactly when that of a builder is, beside an agent of no known type, or, for writes outside a slice, beside a helper with no known parent',
    r => r.harm === null || HARM_KEYS.every(key => (r.harm[key] === null) === r.heads.some(hidesTotal(key)))],
]

function keep(rules, value, where) {
  const broken = rules.find(([, test]) => !test(value))
  if (broken !== undefined) refuse(where, `breaks the rule: ${broken[0]}`)
}
function checkRows(heads, where) {
  if (heads.length === 0) refuse(where, 'heads has no row')
  heads.forEach((row, i) => keep([...(i === 0 ? MAIN_RULES : AGENT_RULES), ...ROW_RULES], row, `${where} heads[${i}]`))
}
// The id is the digest of the rest. canonicalJson throws on what JSON has no form for, a symbol key for one.
function checkId(record, where) {
  try {
    if (verifyRecord(record)) return
  } catch {
    refuse(where, 'holds a value that JSON has no form for')
  }
  refuse(where, 'id is not the digest of the content')
}

// Gives the record back when it is a whole run record; throws a RecordError that names the first key or rule at fault.
export function validateRecord(record) {
  const where = 'run record:'
  SHAPE(record, where)
  checkRows(record.heads, where)
  keep([...RUN_RULES, ...CHANGE_RULES, ...USAGE_RULES, ...HEAD_RULES], record, where)
  checkId(record, where)
  return record
}

// ---- the runner's file of one run, and the slot manifest of a round

const runDataOf = isTeam => object({
  session_id: ID, plugin_tree: isTeam ? TREE : NOTHING, kit_tree: TREE, kit_tag: orNull(NAME), roster: isTeam ? JCS : NOTHING, cli: CLI, cache_ttl: CACHE_TTL, wall_ms: COUNT,
  end_reason: END_REASON, void_reason: orNull(oneOf('init_mismatch')),
})
// Gives the runner's data back when it has exactly its keys and fits the slot's arm.
export function validateRunData(data, arm) {
  ARM(arm, 'run data: the arm')
  runDataOf(arm === 'team')(data, 'run data:')
  return data
}

const MANIFEST = object({ v: oneOf(1), kind: oneOf('slot-manifest'), round: NAME, slots: listOf(object({ slot_id: SLOT, arm: ARM, task_digest: RAW })), at: TIME, id: JCS })
// Gives a round's slot manifest back when it lists at least one slot, each once.
export function validateManifest(manifest) {
  const where = 'slot manifest:'
  MANIFEST(manifest, where)
  const ids = manifest.slots.map(({ slot_id }) => slot_id)
  if (ids.length === 0 || new Set(ids).size !== ids.length) refuse(where, 'slots has no slot, or one twice')
  checkId(manifest, where)
  return manifest
}
