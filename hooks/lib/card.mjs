// The job card: the part of a job's plan one builder head needs, made before its spawn and sent back to it after a compaction, so a
// head whose context was summarised still has its slice, its requirements and the job's rules. A card is an allowlisted record
// { v, kind, job, slice, agent_type, base_tree, never_ship, r, slices, checks, plan } with id = recordDigest of that body
// (lib/digest.mjs), so the same plan, slice and base tree give the same id. A card file also holds checkout, the top folder of the checkout
// the card was made for (null outside a repository), which is not part of the body or the id. It lives under
// <home>/.claude/section-team/cards/: made/C-<12 hex>.json when made (scripts/card.mjs), then <agent_id>.json once SubagentStart binds it
// to the head the Agent call started; the live-head registry (lib/heads.mjs) carries the card the call named from the call to its head.
// Cards are for builder sections only.
import { lstatSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { parseDigest, parseId, qualify, recordDigest, verifyRecord } from './digest.mjs'
import { writeAtomic, writeGapRecord } from './gaps.mjs'
import { isPathPart } from './head-context.mjs'
import { isWorking } from './heads.mjs'
import { PRUNE_MS, lineOf, pruneStatus } from './paths.mjs'
import { REQUIREMENT_LINES, parsePlan, planColumns } from './plan-file.mjs'
import { redact } from './redact.mjs'
import { BUILDER_IDS, PREFIX, sectionIdFromType } from './report.mjs'

// The most of a card's text a hook sends back; a longer card is sent in its short form (shortText). Under Claude Code's 10,000
// character cut for hook context, with room for the lines around it.
export const CARD_TEXT_MAX = 9000
const SHORT_HEX = 12
const BODY_KEYS = ['v', 'kind', 'job', 'slice', 'agent_type', 'base_tree', 'never_ship', 'r', 'slices', 'checks', 'plan']
// The plan columns a card is made from; any other column could carry text a card must not hold (an expected answer), so it is refused.
const SLICE_COLUMNS = ['slice', 'head', 'section', 'lease', 'paths', 'r', 'r-ids']
const REQUIREMENT_COLUMNS = ['r', 'requirement', 'source', 'tag', 'risk']
const CARD_REF = /\bJOB CARD (C-[0-9a-f]{12})\b/g

export class CardError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export const cardsDir = home => join(home, '.claude', 'section-team', 'cards')
const madeDir = home => join(cardsDir(home), 'made')
export const shortId = card => `C-${card.id.slice('jcs-sha256:'.length, 'jcs-sha256:'.length + SHORT_HEX)}`
export const isAgentId = id => isPathPart(id) // the agent id becomes part of a path
// Where a bound card is, as shown to its head: the home folder as ~, so no user name reaches the context.
export const boundPath = agentId => `~/.claude/section-team/cards/${agentId}.json`
export const madePath = ref => `~/.claude/section-team/cards/made/${ref}.json`

// The one card a spawn prompt names (JOB CARD C-<12 hex>), or null when it names none or two different ones.
export function cardIdIn(prompt) {
  if (typeof prompt !== 'string') return null
  const refs = new Set([...prompt.matchAll(CARD_REF)].map(match => match[1]))
  return refs.size === 1 ? [...refs][0] : null
}

const strings = (value, what) => {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new CardError('bad_input', `${what} must be a list of text`)
  return value
}

// Every string leaf of value with recognised secrets replaced; changed tells whether any was.
function redacted(value) {
  let changed = false
  const walk = v => {
    if (typeof v === 'string') {
      const out = redact(v)
      changed ||= out !== v
      return out
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([key, item]) => [key, walk(item)]))
    return v
  }
  return { value: walk(value), changed }
}

function refuseUnknownColumns(planText) {
  const { slices, requirements } = planColumns(planText)
  const unknown = [...slices.filter(name => !SLICE_COLUMNS.includes(name)), ...requirements.filter(name => !REQUIREMENT_COLUMNS.includes(name))]
  if (unknown.length > 0) throw new CardError('card_refused', `the plan has a column a card does not carry: ${unknown.join(', ')}`)
}

// The card of one slice of a plan: { card, labels }. Throws CardError: bad_input, card_refused (a column a card does not know),
// plan_unreadable, no_slice or not_builder (cards are for builder sections only). labels holds card_redacted when a secret was replaced.
export function makeCard(planText, sliceId, { baseTree = null, neverShip = [], checks = [] } = {}) {
  let ref
  try {
    ref = parseId(sliceId)
  } catch {
    throw new CardError('bad_input', 'the slice must be a J-…/S<n> id')
  }
  if (!ref.local.startsWith('S')) throw new CardError('bad_input', 'the slice must be a J-…/S<n> id')
  if (baseTree !== null) {
    try {
      parseDigest(baseTree, 'git-tree')
    } catch {
      throw new CardError('bad_input', 'the base tree must be a git-tree:<hex> id')
    }
  }
  refuseUnknownColumns(planText)
  const plan = parsePlan(planText)
  if (plan === null) throw new CardError('plan_unreadable', 'the plan has no usable Area slices table')
  const slice = plan.slices.find(s => s.id === ref.local)
  if (slice === undefined) throw new CardError('no_slice', `the plan has no slice ${ref.local}`)
  const head = sectionIdFromType(slice.section) ?? slice.section
  if (!BUILDER_IDS.includes(head)) throw new CardError('not_builder', `slice ${ref.local} is not for a builder section`)
  const q = local => qualify(ref.job, local)
  const requirement = rid => plan.requirements.find(r => r.id === rid) ?? { text: '', tag: '', risk: '' }
  const { value: parts, changed } = redacted({
    never_ship: strings(neverShip, 'never_ship'),
    r: slice.rids.map(rid => ({ id: q(rid), text: requirement(rid).text, tag: requirement(rid).tag, risk: requirement(rid).risk })),
    slices: plan.slices.map(s => ({ id: q(s.id), head: s.section, lease: s.paths, r: s.rids.map(q) })),
    checks: strings(checks, 'checks'),
  })
  const body = { v: 1, kind: 'card', job: ref.job, slice: q(ref.local), agent_type: `${PREFIX}${head}`, base_tree: baseTree, ...parts, plan: recordDigest(plan) }
  return { card: { ...body, id: recordDigest(body) }, labels: changed ? ['card_redacted'] : [] }
}

const header = card => `JOB CARD ${shortId(card)} ${card.id}`
const listed = (title, items) => (items.length === 0 ? [] : [title, ...items.map(item => `- ${item}`)])
const tagsOf = r => {
  const tags = [r.tag, r.risk].filter(Boolean)
  return tags.length === 0 ? '' : ` [${tags.join(', ')}]`
}

// What the head ends its REPORT block with. The Slice line stands on a line of its own, so a prompt that holds the card's text names this
// slice, not one of the others the card lists (plan-file.mjs sliceIdIn).
const reportLines = card => ['End your REPORT block, after its Next line, with these lines:', `Slice: ${card.slice}`, `Card: ${shortId(card)}`, `and ${REQUIREMENT_LINES}.`]

function fullText(card, file) {
  return [
    header(card),
    `Job ${card.job}, slice ${card.slice}, for ${card.agent_type}. Base tree: ${card.base_tree ?? 'none recorded'}. Plan: ${card.plan}.`,
    ...listed('Your requirements:', card.r.map(r => `${r.id}${tagsOf(r)}: ${r.text}`)),
    ...listed('Slices of the job:', card.slices.map(s => `${s.id} ${s.head}: ${s.lease.join(', ') || 'no lease'}; ${s.r.join(', ')}`)),
    ...listed('Never ship:', card.never_ship),
    ...listed('Checks:', card.checks),
    ...reportLines(card),
    `Card file: ${file}`,
  ].join('\n')
}

// The short form: the ID, the card's file, the lines its REPORT ends with, and the slice's R-IDs (whole IDs only; those that do not fit
// are counted).
function shortText(card, file, fullLength) {
  const top = [header(card), `The full card (${fullLength} characters) is longer than a hook may send; read it from ${file}.`, `Card file: ${file}`, ...reportLines(card), 'R-IDs: '].join('\n')
  const ids = card.r.map(r => r.id)
  const room = CARD_TEXT_MAX - top.length - `, and ${ids.length} more`.length
  const shown = []
  let used = 0
  for (const id of ids) {
    const add = (shown.length === 0 ? 0 : 2) + id.length
    if (used + add > room) break
    shown.push(id)
    used += add
  }
  const rest = ids.length - shown.length
  return `${top}${shown.join(', ')}${rest === 0 ? '' : `, and ${rest} more`}`
}

// The text a head is sent for its card: { text, labels }, the whole card when it fits in CARD_TEXT_MAX, else the short form labelled
// card_truncated. file is where the card is, as the head should read it.
export function cardText(card, file) {
  const full = fullText(card, file)
  if (full.length <= CARD_TEXT_MAX) return { text: full, labels: [] }
  return { text: shortText(card, file, full.length), labels: ['card_truncated'] }
}

// The line PreCompact asks the summary to keep, so the card's ID survives the summary itself.
export const keepLine = card => `Keep verbatim in the summary: JOB CARD ${shortId(card)} jcs-sha256:${card.id.slice('jcs-sha256:'.length, 'jcs-sha256:'.length + SHORT_HEX)}.`

const bodyOf = record => Object.fromEntries(BODY_KEYS.map(key => [key, record[key]]))
export const isCard = record => record?.v === 1 && record?.kind === 'card' && typeof record.id === 'string' && record.id === recordDigest(bodyOf(record))

// The JSON in file, or null when there is no such file; a file that is not JSON throws card_unreadable.
function readJson(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new CardError('card_unreadable', 'a card file is not JSON')
  }
}

// Saves a made card as made/C-<12 hex>.json, with the top folder of the checkout it was made for beside its body, and returns its path.
// The file is named by the body alone, so a slice's card made for two checkouts with the same tree is one file, and the last make's checkout wins.
export function saveMade(home, card, checkout = null) {
  if (!verifyRecord(card) || !isCard(card)) throw new CardError('bad_input', 'not a card')
  mkdirSync(madeDir(home), { recursive: true })
  const file = join(madeDir(home), `${shortId(card)}.json`)
  writeAtomic(file, `${JSON.stringify({ ...card, checkout }, null, 2)}\n`)
  return file
}

// The made card a reference names, or null when there is none; one that is not JSON or does not match its id throws card_unreadable.
export function readMade(home, ref) {
  const card = readJson(join(madeDir(home), `${ref}.json`))
  if (card === null) return null
  if (!isCard(card) || shortId(card) !== ref) throw new CardError('card_unreadable', `card ${ref} does not match its id`)
  return { ...bodyOf(card), id: card.id, checkout: card.checkout ?? null }
}

// Binds a card to the head e names (SubagentStart): <agent_id>.json, the card plus the head's session and transcript.
export function bindCard(home, e, card) {
  if (!isAgentId(e.agent_id)) throw new CardError('bad_input', 'the event names no usable agent id')
  mkdirSync(cardsDir(home), { recursive: true })
  const bound = { ...card, agent_id: e.agent_id, session_id: e.session_id, transcript_path: e.transcript_path }
  writeAtomic(join(cardsDir(home), `${e.agent_id}.json`), `${JSON.stringify(bound, null, 2)}\n`)
  return bound
}

// The card bound to the head e names, in e's session, or null. A card file that is not JSON or does not match its id throws
// card_unreadable: the head's card is lost, which the caller records.
export function cardFor(home, e) {
  if (!isAgentId(e?.agent_id)) return null
  const bound = readJson(join(cardsDir(home), `${e.agent_id}.json`))
  if (bound === null) return null
  if (!isCard(bound)) throw new CardError('card_unreadable', 'the bound card does not match its id')
  return typeof e.session_id === 'string' && bound.session_id === e.session_id ? bound : null
}

// The jcs-sha256 id of the card bound to the head e names, or null: what a packet's manifest records as its card.
export const cardDigest = (home, e) => cardFor(home, e)?.id ?? null

// What a builder head's SessionStart(compact) gets: { context, problem }. context is its card's text; with no card for it in this
// session a GAP record no_card is written (.team/gaps/card/<hex>.json, ids and codes only, never card or plan text), and with a card
// file that cannot be read card_unreadable, which problem also says in one line. Anything else (another source, a non-builder, an
// unusable agent id) gets nothing. gapRoot() is the project folder for the GAP record, or null when none is kept (no project folder,
// or the project is set to off).
export function compactCard(e, home, gapRoot, now = new Date()) {
  const type = sectionIdFromType(e?.agent_type)
  if (e?.source !== 'compact' || !BUILDER_IDS.includes(type) || !isAgentId(e.agent_id)) return { context: null, problem: null }
  let card = null
  let code = 'no_card'
  const problems = []
  try {
    card = cardFor(home, e)
  } catch (err) {
    code = 'card_unreadable'
    problems.push(`the job card could not be read (${err instanceof CardError ? err.code : `card_unreadable: ${lineOf(err)}`})`)
  }
  if (card !== null) return { context: cardText(card, boundPath(e.agent_id)).text, problem: null }
  try {
    const root = gapRoot()
    if (root !== null) {
      if (!statSync(root).isDirectory()) throw new CardError('bad_input', 'the project folder is not a folder')
      writeGapRecord(root, 'card', { v: 1, kind: 'gap', source: 'card', code, agent_id: e.agent_id, agent_type: e.agent_type, at: now.toISOString() })
    }
  } catch (err) {
    problems.push(`the GAP record was not saved (${lineOf(err)})`)
  }
  return { context: null, problem: problems.length === 0 ? null : problems.join('; ') }
}

// Whether heads.mjs says a bound card's head still works; unknown (state it cannot read) counts as working, so its card is kept.
function headWorks(bound, home, now) {
  const type = sectionIdFromType(bound?.agent_type)
  if (type === null || !isAgentId(bound.agent_id)) return false
  try {
    return isWorking({ session_id: bound.session_id, transcript_path: bound.transcript_path }, type, bound.agent_id, home, now)
  } catch {
    return true
  }
}

// Deletes made cards and bound cards older than PRUNE_MS (7 days), except a bound card whose head is still working.
export function pruneCards(home, now = Date.now()) {
  pruneStatus(madeDir(home), now)
  let names
  try {
    names = readdirSync(cardsDir(home))
  } catch (err) {
    if (err.code === 'ENOENT') return
    throw err
  }
  for (const name of names.filter(n => n.endsWith('.json'))) {
    const file = join(cardsDir(home), name)
    try {
      const info = lstatSync(file)
      if (!info.isFile() || now - info.mtimeMs <= PRUNE_MS) continue
      let bound = null
      try {
        bound = readJson(file)
      } catch (err) {
        if (!(err instanceof CardError)) throw err // not JSON: an old card no head can use
      }
      if (!headWorks(bound, home, now)) unlinkSync(file)
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
}
