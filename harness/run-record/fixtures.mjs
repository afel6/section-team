// Shared fixtures for the run record's tests: transcript rows, meta files and the records the hooks and the kit write, each made by a small builder and
// sealed with the real record id. fixtures.test.mjs holds the builders' keys against the real writers' records.
import { join } from 'node:path'
import { gateRecord, sealed } from '../../kit/lib/store.mjs'
import { put, withDir } from '../baseline/test-helpers.mjs'
import { adjudicate } from './adjudicate.mjs'
import { MAIN, runUsage } from './usage.mjs'

export { put, sealed, withDir }

export const SESSION = '3f2b8c1e-7a4d-4c55-9e21-0d6f5a8b7c90'
export const JOB = 'J-20261223T090000Z-a1b2c3'
export const OTHER_JOB = 'J-20261223T110000Z-d4e5f6'
export const AT = '2026-12-23T10:00:00.000Z'
export const OPUS = 'claude-opus-5-6'
export const BACKEND = 'section-team:backend'
export const FRONTEND = 'section-team:frontend'
export const CODER = 'section-team:coder'
export const REVIEWER = 'section-team:reviewer'
export const KIT_REVIEWER = 'kit:reviewer'

// Digests that differ by their number.
const hex = (n, length) => n.toString(16).padStart(length, '0')
export const tree = n => `git-tree:${hex(n, 40)}`
export const jcs = n => `jcs-sha256:${hex(n, 64)}`
export const raw = n => `raw-sha256:${hex(n, 64)}`
export const sliceId = (n, job = JOB) => `${job}/S${n}`

// ---- transcripts

// The usage of one answer or iteration as the API gives it. More keys (speed, iterations, server_tool_use) go in as they are.
export const usage = ({ in: input = 0, out = 0, read = 0, w5m = 0, w1h = 0, ...rest } = {}) => ({
  input_tokens: input, output_tokens: out, cache_read_input_tokens: read, cache_creation_input_tokens: w5m + w1h,
  cache_creation: { ephemeral_5m_input_tokens: w5m, ephemeral_1h_input_tokens: w1h }, ...rest,
})
export const iteration = (type, tokens, model) => ({ type, ...usage(tokens), ...(model === undefined ? {} : { model }) })

// An assistant row with its usage; id null leaves the message without one.
export const answer = (id, tokens, { model = OPUS, version = '2.1.353', content = [] } = {}) => ({
  type: 'assistant', version, message: { ...(id === null ? {} : { id }), role: 'assistant', model, content, usage: usage(tokens) },
})
// The part of an answer's content that starts an agent.
export const agentCall = (id, subagent_type, name = 'Agent') => ({ type: 'tool_use', id, name, input: { subagent_type, prompt: 'job' } })
export const compactBoundary = () => ({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', version: '2.1.353' })
export const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('')

// The content of an agent's meta file; parentAgentId is there only when another agent started it.
export const metaFile = (agentType, toolUseId, parentAgentId) => ({
  agentType, description: 'job', ...(toolUseId === undefined ? {} : { toolUseId }), spawnDepth: parentAgentId === undefined ? 1 : 2,
  ...(parentAgentId === undefined ? {} : { parentAgentId }),
})

// The files of a session under evidence: main its rows, agents { id: { meta, rows, folder } }, folder the way from subagents/ to the agent's files. What is
// left out is not written.
export function putSession(evidence, { main, agents = {} }) {
  if (main !== undefined) put(join(evidence, `${SESSION}.jsonl`), jsonl(main))
  for (const [id, { meta, rows, folder = '' }] of Object.entries(agents)) {
    const base = join(evidence, SESSION, 'subagents', folder, `agent-${id}`)
    if (meta !== undefined) put(`${base}.meta.json`, meta)
    if (rows !== undefined) put(`${base}.jsonl`, jsonl(rows))
  }
}
// A session whose agents { id: { type, parent } } were each started by an Agent call of their parent, the main session by default; the call's id is
// toolu_<agent id>. Every transcript has one answer.
export function putAgents(evidence, agents) {
  const entries = Object.entries(agents)
  const rowsOf = owner => [answer(`msg_${owner}`, { in: 100, out: 10 }, {
    content: entries.filter(([, { parent = MAIN }]) => parent === owner).map(([id, { type }]) => agentCall(`toolu_${id}`, type)),
  })]
  putSession(evidence, { main: rowsOf(MAIN), agents: Object.fromEntries(entries.map(([id, { type, parent }]) => [id, { meta: metaFile(type, `toolu_${id}`, parent), rows: rowsOf(id) }])) })
}

// ---- the records of the hooks and the kit

const ROLES = { [REVIEWER]: 'reviewer', [CODER]: 'helper', 'section-team:scout': 'helper', 'section-team:plan-advisor': 'advisor' }
export const ofSlice = (n, job = JOB) => ({ id: sliceId(n, job), source: 'card', mismatch: false, rids: ['R1'] })
const escapesIn = rows => [...new Set(rows.flatMap(row => [row.class === 'escape' ? [row.path] : [], row.from_class === 'escape' ? [row.from] : []]).flat())]
// A hand-back diff record (hooks/lib/handback-diff.mjs) of a head whose plan holds its slice and that changed nothing.
export const handback = (agent_id, over = {}) => {
  const agent_type = over.agent_type ?? BACKEND
  return sealed({
    v: 1, kind: 'handback-diff', trigger: 'handback', job: JOB, session_id: SESSION, agent_id, agent_type, role: ROLES[agent_type] ?? 'builder',
    card: jcs(0xca), card_cited: 'match', slice: ofSlice(1),
    plan: { path: `.team/plans/${JOB}.md`, digest: jcs(0xb1), digest_at_spawn: jcs(0xb1), changed: false },
    trees: { start: tree(1), start_source: 'card.base_tree', end: tree(2) }, reviewed: null, overlap: [], changed: [], escapes: escapesIn(over.changed ?? []), claimed_unchanged: [],
    unclaimed: [], writes_outside_slice: [], writes_outside_checkout: 0, reviewer_writes: [], unparsed_prose: [], gaps: [], ms: 5, at: AT, ...over,
  })
}
export const NO_PLAN = { path: null, digest: null, digest_at_spawn: null, changed: false }
// Where the hook stores the n-th hand-back record of an agent, and the first records of several stored there.
export const handbackPath = (root, agent_id, n = 1) => join(root, '.team', 'records', SESSION, `handback-${agent_id}${n === 1 ? '' : `-${n}`}.json`)
export const putHandbacks = (root, ...records) => records.forEach(record => put(handbackPath(root, record.agent_id), record))
// A row of a hand-back record's changed; from and from_class make it a rename.
export const changedRow = (path, className = 'own', from, fromClass) => (from === undefined
  ? { status: 'M', path, class: className }
  : { status: 'R', from, path, class: className, from_class: fromClass })

// The hand-back check's GAP file, .team/gaps/<job or no-job>/<agent_id>[.<S n>].json.
export const gapFile = (agent_id, over = {}) => sealed({
  kind: 'GAP', check: 'handback-schema', job: JOB, slice: sliceId(1), missing: ['R1'], reason: 'no-evidence', size_chars: 40, agent_id, agent_type: BACKEND,
  tool_use_id: 'toolu_1', warn_oversize: null, at: AT, ...over,
})

export const runFile = (over = {}) => sealed({ v: 1, kind: 'run', session_id: SESSION, start_tree: tree(1), checks: [], at: AT, ...over })
// A record of .kit/gates.jsonl, by default the check after the run that found the final checkout covered.
export const gate = (over = {}) => gateRecord({ trigger: 'after-run', session_id: SESSION, start_tree: tree(1), tree: tree(2), verdict: 'covered', ...over }, new Date(AT), 5)
// A receipt of .kit/reviews.jsonl; its grade passes unless over says otherwise.
export const review = (agent_id, over = {}) => sealed({
  v: 1, kind: 'review', session_id: SESSION, agent_id, reviewer_type: REVIEWER, packet: tree(2), manifest: jcs(0xaa), not_in_packet: [],
  grade: { overall: 9, min_item: 8 }, pass: true, at: AT, ...over,
})

// The records of one .kit/ JSON-lines file; a text among them is written as a line as it is.
export const putKitLines = (top, name, records) => put(join(top, '.kit', name), records.map(record => `${typeof record === 'string' ? record : JSON.stringify(record)}\n`).join(''))

// A slice's packet folder as the packet script leaves it (hooks/lib/packet.mjs), without the packet's files. checks are { cmd, exit, signal }. Gives its manifest, its
// build.json and its check receipts.
export function putPacket(top, { job = JOB, slice = 'S1', content = tree(2), base_tree = tree(1), card = null, checks = [], labels = [] } = {}) {
  const dir = join(top, '.team', 'tmp', job, slice)
  const commands = checks.map(({ cmd: [cmd, ...args] }) => ({ cmd, args }))
  const manifest = sealed({
    v: 1, kind: 'packet', job, slice, tree: content, base_tree, git: { version: '2.51.0', autocrlf: 'true' }, files: [], exclude: ['.team'], checks: commands, card,
    size: { changed_lines: base_tree === null ? null : 2, tokens_est: 30, warn: false }, // no base, no diff to count
  })
  const build = sealed({ v: 1, kind: 'packet-build', packet: manifest.id, tree: content, build_ms: 12, labels })
  const receipts = checks.map(({ cmd, exit, signal = null }, i) => sealed({
    check: i + 1, cmd, exit, signal, out: raw(i), out_path: `.team/tmp/${job}/${slice}/checks/${i + 1}.out`, ms: 3, tree: content, packet: manifest.id,
  }))
  put(join(dir, 'manifest.json'), manifest)
  put(join(dir, 'build.json'), build)
  receipts.forEach((receipt, i) => put(join(dir, 'checks', `${i + 1}.json`), receipt))
  return { dir, manifest, build, receipts }
}

// ---- the run's own inputs and record

export const slotManifestInput = (over = {}) => ({
  round: 'round-1', slots: [{ slot_id: 'slot-01', arm: 'team', task_digest: raw(1) }, { slot_id: 'slot-02', arm: 'plain', task_digest: raw(1) }, { slot_id: 'slot-03', arm: 'team', task_digest: raw(2) }], ...over,
})
// The file the runner writes for one run.
export const runData = (arm = 'team', over = {}) => ({
  session_id: SESSION, plugin_tree: arm === 'team' ? tree(3) : null, kit_tree: tree(4), kit_tag: null, roster: arm === 'team' ? jcs(5) : null,
  cli: { version: '2.1.353', sha256: hex(6, 64) }, cache_ttl: '5m', wall_ms: 90_000, end_reason: 'ok', void_reason: null, ...over,
})

const NO_REVIEWS = { reviews: 0, ungraded_reviews: 0, last_grade: null, fix_rounds: null }
const NO_HARM = { escapes: 0, unattributed: 0, other_slice: 0, shared_paths: 0, writes_outside_slice: 0, writes_outside_checkout: 0 }
export const HELPER_HARM = { ...NO_HARM, escapes: null, unattributed: null, shared_paths: null }
export const nullHarm = () => Object.fromEntries(Object.keys(NO_HARM).map(key => [key, null]))
// A row of heads[]: any agent but the main session, by default one its caller never had reviewed and that did no harm.
export const headRow = (agent_id, agent_type, role, over = {}) => ({
  agent_id, agent_type, role, parent: MAIN, gate: agent_type?.startsWith('section-team:') ? 'K1' : null, gate_reason: null, slice: null, handbacks: 0, ...NO_REVIEWS,
  harm: { builder: { ...NO_HARM }, helper: { ...HELPER_HARM } }[role] ?? null, overlap: role === 'builder' ? 0 : null, changed_after_review: null, ...over,
})
const mainRow = (over = {}) => ({
  agent_id: MAIN, agent_type: null, role: 'main', parent: null, gate: null, gate_reason: null, slice: null, handbacks: 0, ...NO_REVIEWS, harm: null, overlap: null, changed_after_review: null, ...over,
})
const PASSED_ONCE = { reviews: 1, ungraded_reviews: 0, last_grade: { overall_x10: 90, min_item_x10: 80, pass: true }, fix_rounds: 0 }

// The team arm: one builder head with a coder and a reviewer under it. The plain arm: the main session and the kit's reviewer.
const ROWS = {
  team: () => [
    mainRow(),
    headRow('a1', BACKEND, 'builder', { slice: sliceId(1), handbacks: 1, ...PASSED_ONCE, changed_after_review: 0 }),
    headRow('a2', CODER, 'helper', { parent: 'a1', slice: sliceId(1) }),
    headRow('a3', REVIEWER, 'reviewer', { parent: 'a1' }),
  ],
  plain: () => [mainRow(PASSED_ONCE), headRow('a3', KIT_REVIEWER, 'reviewer')],
}
const outcomeOf = over => {
  const { status, code, counts_as_fail } = adjudicate({ checks: 'pass', grade: 'pass', rounds: 0, final: true, extra: [], vendor_errors: 0, repro: null, resolution: null, ...over })
  return { status, code, counts_as_fail }
}
// A slice of the record as the adjudicator judges it; over is what it is given beside a pass on everything.
export const sliceRow = (slice, paths, over = {}) => ({ slice, paths, ...outcomeOf(over) })
export const countsOf = slices => {
  const number = status => slices.filter(slice => slice.status === status).length
  return { unverified: number('UNVERIFIED'), gap: number('GAP'), break_glass: number('BREAK_GLASS'), advisory: 0 }
}

// The usage keys of a record: every agent row's transcript holds one answer; edit takes [{ key, text }] first, so a test can lose or change one.
export function usageKeys(heads, edit = files => files) {
  const files = heads.map(({ agent_id, agent_type }, i) => ({ key: agent_id === MAIN ? MAIN : agent_type ?? 'unknown', text: jsonl([answer(`msg_${i}`, { in: 100, out: 10 * (i + 1), read: 1000, w5m: 50 })]) }))
  const { fields, cache_writes, evidence } = runUsage(edit(files))
  return { ...fields, cache_ttl: { configured: '5m', ...cache_writes }, evidence: { unverified_records: 0, unjoined_reviews: 0, checks_disagree: 0, ...evidence } }
}

const isTeam = arm => arm === 'team'
const lead = paths => ({ count: paths.length, paths, heads_with_gap: 0, heads_without_record: 0 })
function parts(arm) {
  const heads = ROWS[arm]()
  const slices = isTeam(arm) ? [sliceRow(sliceId(1), ['src/a.mjs', 'src/b.mjs']), sliceRow('run', ['docs/read me.md'])] : [sliceRow('run', ['docs/read me.md', 'src/a.mjs', 'src/b.mjs'])]
  return {
    heads, slices, counts: countsOf(slices), outcome: outcomeOf({}), ...usageKeys(heads), ungated_heads: isTeam(arm) ? 0 : null, reviewer_heads: 1,
    reviewer_write_heads: isTeam(arm) ? 0 : null, harm: isTeam(arm) ? { ...NO_HARM } : null, lead_or_unknown: isTeam(arm) ? lead(['docs/read me.md']) : null,
  }
}

// A whole run record that validates, sealed: three changed files, one review that passed. change edits the fresh record before it is sealed.
export function runRecord(arm = 'team', change = () => {}) {
  const { session_id, plugin_tree, kit_tree, kit_tag, roster, cli, wall_ms, end_reason } = runData(arm)
  const record = {
    v: 1, kind: 'run-record', at: AT, slot_id: 'slot-01', attempt: 1, rerun_of: null, arm, task_digest: raw(1), session_id, plugin_tree, kit_tree, kit_tag, roster, cli,
    wall_ms, end_reason, status: 'final', void_reason: null, trees: { start: tree(1), final: tree(2) }, diff: { files: 3, added: 12, deleted: 4 },
    gate_receipt: gate().id, gate_verdict: 'covered', gate_trigger: 'after-run', deferrals: 0, reviews: { total: 1, ungraded: 0 }, receipts: [review('a3').id],
    packets: [{ id: jcs(0xaa), card: jcs(0xca), changed_lines: 16, tokens_est: 900, build_ms: 420, labels: 0 }], ...parts(arm),
  }
  change(record)
  return sealed(record)
}
