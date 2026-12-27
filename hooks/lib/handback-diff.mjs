// The hand-back diff record, report only: what a section changed in the checkout its job card was made for since the card's base tree, each
// path set against the slices of the job's plan file (plan-file.mjs), with what its REPORT claims, what its transcript shows it wrote, and
// what changed after the newest review of each checkout it had reviewed (reviewed). A helper, a reviewer or an advisor has no card, so its record
// holds its writes and no diff. Every record has the same keys. One record per hand-back, .team/records/<session_id>/
// handback-<agent_id>[-n].json under the record root (paths.mjs), holding paths, IDs and codes, plus the plan's lease text outside its
// backticked globs (secrets replaced), and never REPORT text. It never refuses anything: a part it cannot work out is a GAP code in the
// record, its own error a GAP error:<code>.
import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, realpathSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import { cardFor } from './card.mjs'
import { isSameRepository } from './citation.mjs'
import { GIT_BUDGET_MS, timeLeft } from './deadline.mjs'
import { canonicalJson, gitEnv, parseDigest, recordDigest, recordId, treeId } from './digest.mjs'
import { errorCode } from './gaps.mjs'
import { globToRegExp } from './glob.mjs'
import { REVIEWER_TYPE, isCodeFile, reviewsOf, writesOf } from './grade.mjs'
import { isPathPart, subagentBase, subagentsDir } from './head-context.mjs'
import { headSlice } from './head-slice.mjs'
import { META_FILE, headState, metaOf } from './heads.mjs'
import { readMode } from './mode.mjs'
import { GIT_FATAL_STATUS, PACKET_AREA_PATHSPEC, checkoutAbove, parseTreeDiff, treeDiffArgs } from './packet.mjs'
import { recordRoot } from './paths.mjs'
import { readPlan } from './plan-file.mjs'
import { redact } from './redact.mjs'
import { ADVISOR_IDS, BUILDER_IDS, PREFIX, changedPaths, extractReport, parseReport, sectionIdFromType } from './report.mjs'
import { rowsOf } from './transcript.mjs'

const GIT_OUTPUT_MAX = 64 * 1024 * 1024
const SHOWN_ESCAPES = 5
const MAX_RECORDS = 999
const NO_SESSION = 'no-session'
const NO_AGENT = 'no-agent'
const AGENT_TYPE = /^[\w:.-]{1,128}$/
const CARD_LINE = /^[ \t]*(?:[-*][ \t]+)?Card[ \t]*:(.*)$/gim
const CARD_REF = /\b(?:C-([0-9a-f]{12})|jcs-sha256:([0-9a-f]{12,64}))(?![0-9a-f])/
// What only a builder head is given: a card, and with it a job, a slice and a start tree. No other agent's record says it lacks them.
const BUILDER_GAPS = ['no-card', 'no-slice', 'no-job', 'no-start-tree']
const unique = items => [...new Set(items)]
// The team's own folders: section-team's .team/ and the kit's .kit/ records.
const isTeam = (path, platform) => (platform === 'win32' ? /^\.(?:team|kit)\//i : /^\.(?:team|kit)\//).test(path)
const inTeamFolder = path => /(?:^|\/)\.(?:team|kit)\//i.test(path) // the same folders of any checkout, for a path that may be outside this one
const keyOf = platform => path => (platform === 'win32' ? path.toLowerCase() : path)

// Each slice of a plan as { id, match }, match telling whether a path relative to the checkout is in the slice's lease.
export function leasesOf(plan, platform = process.platform) {
  return plan.slices.map(slice => {
    const globs = slice.paths.map(glob => globToRegExp(glob, platform))
    return { id: slice.id, match: path => globs.some(glob => glob.test(path)) }
  })
}

// team for a path under .team/; own when the head's own lease holds it, even when another lease does too; other:<slice> for the first
// other slice whose lease holds it; else escape. own is one of leases, or null for a head with no slice in the plan. (A record also has the
// class unattributed, for an escape another head may have made: see attributed.)
export function classify(path, own, leases, platform = process.platform) {
  if (isTeam(path, platform)) return 'team'
  if (own?.match(path)) return 'own'
  const other = leases.find(lease => lease !== own && lease.match(path))
  return other === undefined ? 'escape' : `other:${other.id}`
}

// match when the REPORT's first Card line that holds a card reference (C-<12 hex>, or jcs-sha256: and 12 to 64 hex) names the bound
// card, wrong when it names another, missing when no Card line holds one.
export function cardCited(report, card) {
  for (const [, value] of String(report).replace(/\*\*/g, '').matchAll(CARD_LINE)) {
    const ref = CARD_REF.exec(value)
    if (ref !== null) return card.id.startsWith(`jcs-sha256:${ref[1] ?? ref[2]}`) ? 'match' : 'wrong'
  }
  return 'missing'
}

const git = (dir, args, timeout) => execFileSync('git', ['-C', dir, ...args], {
  encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout, maxBuffer: GIT_OUTPUT_MAX, windowsHide: true,
})

// The checkout the event's cwd is in: its git top folder, else the record root.
function checkoutOfEvent(e, root, left) {
  if (typeof e.cwd !== 'string' || !isAbsolute(e.cwd)) return root
  try {
    return resolve(git(e.cwd, ['rev-parse', '--show-toplevel'], left()).trim())
  } catch {
    return root // no repository or no git here: the record root stands in, and its tree records its own GAP if it fails too
  }
}

const real = path => {
  try {
    return realpathSync.native(path)
  } catch {
    return path // not there: compared as written
  }
}
const samePath = (a, b) => relative(real(a), real(b)) === ''

// The top folder and the git common dir of the checkout that holds dir.
const repositoryOf = (dir, left) => git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], left()).trim().split(/\r?\n/)

// The git common dir of the repository dir is in, or null when git sees none there.
function commonDirOf(dir, left) {
  try {
    return repositoryOf(dir, left)[1]
  } catch (err) {
    if (err.status === GIT_FATAL_STATUS) return null
    throw err
  }
}

// Whether the folder a card was made for can be diffed: it is still the top folder of a checkout of root's repository, or, when root is in no
// repository, of one inside root. When git gives no answer (missing, out of time) it counts as usable, and the tree that then fails is the GAP.
function isUsable(checkout, root, left) {
  if (typeof checkout !== 'string' || !isAbsolute(checkout)) return false
  try {
    const [top, common] = repositoryOf(checkout, left)
    if (!samePath(top, checkout)) return false
    if (samePath(common, join(root, '.git'))) return true
    const rootCommon = commonDirOf(root, left)
    return rootCommon === null ? inCheckout(real(checkout), real(root), root) !== null : samePath(common, rootCommon)
  } catch (err) {
    return err.status !== GIT_FATAL_STATUS
  }
}

// The checkout a record is about: { checkout, gaps }, the one the card was made for, else the event's own: with no card, or as
// checkout-mismatch when the card's cannot be used. Then nothing is diffed: the card's base tree says nothing about another checkout.
function checkoutPart(e, card, root, left) {
  if (card !== null && isUsable(card.checkout, root, left)) return { checkout: resolve(card.checkout), gaps: [] }
  return { checkout: checkoutOfEvent(e, root, left), gaps: card === null ? [] : ['checkout-mismatch'] }
}

// path (absolute, or relative to base) relative to the checkout with / between folders, or null when it is outside the checkout.
function inCheckout(path, checkout, base) {
  const rel = relative(checkout, resolve(base, path))
  return rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel.split(sep).join('/')
}

// An absolute path as a record shows it: in full with / between folders, the home folder as ~.
function shownPath(path, home) {
  const inHome = inCheckout(path, home, home)
  return inHome === null ? path.split(sep).join('/') : `~/${inHome}`
}

// The rows of git diff-tree -z --name-status: a status and its path, or for a rename or copy (R100, C75) the old path, then the new.
function nameStatusRows(text) {
  const fields = text.split('\0')
  const rows = []
  for (let i = 0; i + 1 < fields.length && fields[i] !== '';) {
    const status = fields[i][0]
    const pair = status === 'R' || status === 'C'
    rows.push(pair ? { status, from: fields[i + 1], path: fields[i + 2] } : { status, path: fields[i + 1] })
    i += pair ? 3 : 2
  }
  return rows
}

// The diff from the card's base tree to the tree now of the checkout it was made for (checkoutPart), both without the packets under
// .team/tmp/: { trees, rows, gaps }, rows null when there is none to make. left() is the time (ms) the record's git work has left; running
// out is a tree-failed or diff-failed GAP.
function treePart(card, { checkout, gaps }, left) {
  const start = card?.base_tree ?? null
  const trees = { start, start_source: start === null ? 'none' : 'card.base_tree', end: null }
  if (start === null) return { trees, rows: null, gaps: ['no-start-tree', ...gaps] }
  if (gaps.length > 0) return { trees, rows: null, gaps }
  let end
  try {
    end = treeId(checkout, { timeout: left(), exclude: [PACKET_AREA_PATHSPEC] })
  } catch {
    return { trees, rows: null, gaps: ['tree-failed'] }
  }
  try {
    const out = git(checkout, ['diff-tree', '-r', '-z', '-M', '--name-status', parseDigest(start, 'git-tree'), parseDigest(end, 'git-tree')], left())
    return { trees: { ...trees, end }, rows: nameStatusRows(out), gaps: [] }
  } catch {
    return { trees: { ...trees, end }, rows: null, gaps: ['diff-failed'] } // a base tree this repository does not hold, or git failed
  }
}

// The agents of the session, each { id, type, parent } (heads.mjs metaOf): { agents, gaps }, one whose meta file cannot be read left out with a GAP.
function agentsPart(e) {
  const dir = subagentsDir(e) ?? ''
  let names
  try {
    names = readdirSync(dir)
  } catch (err) {
    return { agents: [], gaps: err.code === 'ENOENT' ? [] : ['meta-unreadable'] }
  }
  const agents = names.filter(name => META_FILE.test(name)).map(name => {
    try {
      const meta = metaOf(join(dir, name))
      return meta === null ? null : { id: META_FILE.exec(name)[1], type: meta.type, parent: meta.parent }
    } catch {
      return null
    }
  })
  return { agents: agents.filter(agent => agent !== null), gaps: agents.includes(null) ? ['meta-unreadable'] : [] }
}

// The agent that started the event's agent, or null: the main session did, or no meta file says. One that cannot be read throws.
function parentOf(e) {
  const base = subagentBase(e, e.agent_id)
  return base === null ? null : (metaOf(`${base}.meta.json`)?.parent ?? null)
}

// The card the agent works by, or null with its GAP code: the one bound to it, or for a helper the one bound to the head that started it.
function cardPart(e, role, home) {
  let gap = 'meta-unreadable'
  try {
    const holder = role === 'helper' ? parentOf(e) : e.agent_id
    gap = 'card-unreadable' // a bound card file that is not JSON or does not match its id
    const card = cardFor(home, { ...e, agent_id: holder })
    return { card, gaps: card === null ? ['no-card'] : [] }
  } catch {
    return { card: null, gaps: [gap] }
  }
}

// The checkout another head works in, told from files alone: the one its card was made for, else the nearest folder with a .git entry above
// the cwd its transcript's rows give; null when neither tells.
function checkoutOfHead(e, id, rows, home) {
  let card = null
  try {
    card = cardFor(home, { ...e, agent_id: id })
  } catch { /* a card that cannot be read tells nothing, so its cwd is asked */ }
  if (typeof card?.checkout === 'string') return card.checkout
  const cwd = rows?.findLast(row => typeof row?.cwd === 'string')?.cwd
  if (cwd === undefined || !isAbsolute(cwd)) return null
  try {
    return checkoutAbove(cwd)
  } catch {
    return null // a folder on the way that cannot be read tells nothing either
  }
}

// The agent ids of the other builder heads that worked in the checkout since this one started (since, ms), sorted. A head that is over (heads.mjs
// headState) and did nothing since then is out. One still at work counts however old its last row is (a long call), and so does one when since or its
// checkout is not known: it cannot be ruled out.
function overlapOf(e, agents, since, checkout, home, now) {
  const worked = id => {
    const { over, lastAt, rows } = headState(e, id, agents.filter(agent => agent.parent === id).map(agent => agent.id), home, now)
    if (over && (lastAt === null || lastAt < since)) return false
    const theirs = checkoutOfHead(e, id, rows, home)
    return theirs === null || samePath(theirs, checkout)
  }
  return agents.filter(agent => agent.id !== e.agent_id && BUILDER_IDS.includes(agent.type) && worked(agent.id)).map(agent => agent.id).sort()
}

// claimed_unchanged: paths the REPORT's Changed line names that the diff does not hold; unclaimed: changed rows outside .team/ whose
// paths it names neither of. Both empty when there is no diff to compare with.
function claimsPart(report, changed, diffed, checkout, platform) {
  if (!diffed) return { claimed_unchanged: [], unclaimed: [] }
  const key = keyOf(platform)
  const claimed = changedPaths(parseReport(report).changed).map(path => inCheckout(path, checkout, checkout)).filter(path => path !== null)
  const named = new Set(claimed.map(key))
  const touched = new Set(changed.flatMap(row => [row.path, row.from ?? row.path]).map(key))
  const isNamed = row => named.has(key(row.path)) || (row.from !== undefined && named.has(key(row.from)))
  return {
    claimed_unchanged: unique(claimed.filter(path => !touched.has(key(path)))).map(redact),
    unclaimed: changed.filter(row => !isTeam(row.path, platform) && !isNamed(row)).map(row => row.path),
  }
}

// What the agent's transcript shows it wrote, by the checkout: { written (writesOf), base (the folder its relative paths start from), outside,
// elsewhere, reviewer, gaps }. outside is the code files outside its own lease, each with its class (a helper's with no class left out),
// elsewhere the number of paths outside the checkout (null when the transcript cannot be read), and reviewer, for a reviewer or an advisor,
// every path outside .team/ and .kit/: one outside the checkout in full, with the home folder as ~. A transcript that cannot be read is a GAP.
function writesPart(e, role, { checkout, own, classOf, platform, home }) {
  const base = typeof e.cwd === 'string' && isAbsolute(e.cwd) ? e.cwd : checkout
  const written = writesOf(e, platform, home)
  if (written === null) return { written: { paths: [], since: NaN }, base, outside: [], elsewhere: null, reviewer: [], gaps: ['transcript-unreadable'] }
  const inside = path => inCheckout(path, checkout, base)
  const shown = path => inside(path) ?? shownPath(resolve(base, path), home)
  const code = unique(written.paths.filter(isCodeFile).map(inside).filter(path => path !== null && !isTeam(path, platform)))
  return {
    written, base,
    outside: code.filter(path => !own?.match(path)).map(path => ({ path: redact(path), class: classOf(path) })).filter(row => role !== 'helper' || row.class !== null),
    elsewhere: new Set(written.paths.filter(path => inside(path) === null).map(path => keyOf(platform)(resolve(base, path)))).size,
    reviewer: ['reviewer', 'advisor'].includes(role) ? unique(written.paths.map(shown).filter(path => !inTeamFolder(path))).map(redact) : [],
    gaps: [],
  }
}

// changed as it reads beside another builder head in the checkout: { changed, gaps }, each escape that neither the head's transcript nor those of
// the helpers it started show as unattributed, since the other head may have made it.
function attributed(changed, e, agents, { written, base }, { checkout, platform, home }) {
  const helpers = agents.filter(agent => agent.parent === e.agent_id).map(agent => writesOf({ ...e, agent_id: agent.id }, platform, home))
  const key = keyOf(platform)
  const shown = new Set([written, ...helpers].flatMap(writes => writes?.paths ?? []).map(path => inCheckout(path, checkout, base)).filter(path => path !== null).map(key))
  const mark = (path, name) => (name === 'escape' && !shown.has(key(path)) ? 'unattributed' : name)
  return {
    changed: changed.map(row => ({ ...row, class: mark(row.path, row.class), ...(row.from === undefined ? {} : { from_class: mark(row.from, row.from_class) }) })),
    gaps: helpers.includes(null) ? ['transcript-unreadable'] : [],
  }
}

// The reviews of the head's own transcript (grade.mjs reviewsOf) that cite a packet, or a build that gave none. A transcript that cannot be read has none;
// writesPart has its GAP.
function citedReviews(e) {
  const base = subagentBase(e, e.agent_id)
  try {
    return base === null ? [] : reviewsOf(rowsOf(`${base}.jsonl`)).filter(({ cited }) => cited.reason === undefined)
  } catch {
    return []
  }
}

// One review as the record holds it: { review, gaps }, review { checkout, packet, tree, changed_after }. checkout is the one whose packet was reviewed, null
// for the record's own; packet and tree are null for a review whose build gave no packet. changed_after is the sorted paths a packet holds that differ
// between that tree and end, the tree handed back: none when the reviewed code is the handed-back code, null when there is no packet or no end tree, when the
// packet is of another repository, whose trees say nothing about this one, or when git cannot compare the two (then with a GAP).
function reviewPart({ cited, checkout: of }, end, checkout, home, left) {
  const isOwn = of === null || samePath(of, checkout)
  const [packet, tree] = cited.tree === undefined ? [null, null] : [cited.id, cited.tree]
  const since = (changed_after, gaps = []) => ({ review: { checkout: isOwn ? null : redact(shownPath(of, home)), packet, tree, changed_after }, gaps })
  if (tree === null || end === null || !(isOwn || isSameRepository(of, checkout))) return since(null)
  if (tree === end) return since([])
  try {
    const out = git(checkout, treeDiffArgs(parseDigest(tree, 'git-tree'), parseDigest(end, 'git-tree')), left())
    return since(parseTreeDiff(out).map(file => file.path).sort())
  } catch {
    return since(null, ['reviewed-diff-failed']) // a reviewed tree this repository does not hold, or git failed
  }
}

// The reviews a builder's hand-back stands on: { reviewed, gaps }, reviewed one row for each checkout its reviewer calls cite (reviewPart), or null.
function reviewedPart(e, end, checkout, home, left) {
  const parts = citedReviews(e).map(review => reviewPart(review, end, checkout, home, left))
  return { reviewed: parts.length === 0 ? null : parts.map(({ review }) => review), gaps: parts.flatMap(({ gaps }) => gaps) }
}

// What kind of agent a section-team type is; its helpers are the coder and the scout.
function roleOf(type) {
  const id = sectionIdFromType(type)
  if (BUILDER_IDS.includes(id)) return 'builder'
  if (ADVISOR_IDS.includes(id)) return 'advisor'
  return type === REVIEWER_TYPE ? 'reviewer' : 'helper'
}

const identity = e => ({
  session_id: isPathPart(e.session_id) ? e.session_id : null,
  agent_id: isPathPart(e.agent_id) ? e.agent_id : null,
  agent_type: typeof e.agent_type === 'string' && AGENT_TYPE.test(e.agent_type) ? e.agent_type : null,
  role: roleOf(e.agent_type),
})

const escapesOf = changed => unique(changed.flatMap(row => [row.class === 'escape' ? row.path : null, row.from_class === 'escape' ? row.from : null]).filter(path => path !== null))

// The record's fields from what the hook could read; each part it could not work out adds its GAP code. A helper's card, job and slice are its
// head's; only a builder head has a diff, and an overlap.
function fields(e, reportText, { root, home, env, platform, now, left }) {
  const report = extractReport(reportText) ?? ''
  const role = roleOf(e.agent_type)
  const isHead = role === 'builder'
  const { card, gaps: cardGaps } = cardPart(e, role, home)
  const slice = headSlice(e, card, report)
  const { plan, file, reason } = readPlan(root, slice.job, env)
  const planned = plan?.slices.find(s => s.id === slice.local) ?? null
  const leases = plan === null ? [] : leasesOf(plan, platform)
  const own = leases.find(lease => lease.id === planned?.id) ?? null
  const unclassed = plan === null || (role === 'helper' && card === null)
  const classOf = path => (unclassed ? (isTeam(path, platform) ? 'team' : null) : classify(path, own, leases, platform))
  const place = checkoutPart(e, card, root, left)
  const { checkout } = place
  const tree = treePart(isHead ? card : null, place, left)
  const rows = (tree.rows ?? []).map(row => ({ ...row, class: classOf(row.path), ...(row.from === undefined ? {} : { from_class: classOf(row.from) }) }))
  const writes = writesPart(e, role, { checkout, own, classOf, platform, home })
  const session = isHead ? agentsPart(e) : { agents: [], gaps: [] }
  const overlap = overlapOf(e, session.agents, writes.written.since, checkout, home, now)
  const { changed, gaps: helperGaps } = overlap.length > 0 && escapesOf(rows).length > 0 ? attributed(rows, e, session.agents, writes, { checkout, platform, home }) : { changed: rows, gaps: [] }
  const review = isHead ? reviewedPart(e, tree.trees.end, checkout, home, left) : { reviewed: null, gaps: [] }
  const [digest, atSpawn] = [plan === null ? null : recordDigest(plan), card?.plan ?? null]
  const gaps = [
    ...cardGaps, ...(slice.id === null ? ['no-slice'] : []), ...(plan === null ? [reason] : []), ...(plan !== null && slice.local !== null && planned === null ? ['slice-not-in-plan'] : []),
    ...tree.gaps, ...writes.gaps, ...session.gaps, ...helperGaps, ...review.gaps,
  ]
  return {
    job: slice.job, ...identity(e), card: card?.id ?? null, card_cited: isHead && card !== null ? cardCited(report, card) : null,
    slice: { id: slice.id, source: slice.source, mismatch: slice.mismatch, rids: planned?.rids ?? [] },
    plan: { path: file === null ? null : relative(root, file).split(sep).join('/'), digest, digest_at_spawn: atSpawn, changed: atSpawn !== null && digest !== atSpawn },
    trees: tree.trees, reviewed: review.reviewed, overlap, changed, escapes: escapesOf(changed), ...claimsPart(report, changed, tree.rows !== null, checkout, platform),
    writes_outside_slice: writes.outside, writes_outside_checkout: writes.elsewhere, reviewer_writes: writes.reviewer,
    unparsed_prose: (plan?.slices ?? []).filter(s => s.prose !== '').map(s => ({ slice: s.id, text: redact(s.prose) })),
    gaps: unique(gaps).filter(gap => isHead || !BUILDER_GAPS.includes(gap)),
  }
}

// The fields of a record whose making failed, with the same keys, so every record reads alike.
const failedFields = (e, err) => ({
  job: null, ...identity(e), card: null, card_cited: null, slice: { id: null, source: 'none', mismatch: false, rids: [] },
  plan: { path: null, digest: null, digest_at_spawn: null, changed: false }, trees: { start: null, start_source: 'none', end: null }, reviewed: null, overlap: [],
  changed: [], escapes: [], claimed_unchanged: [], unclaimed: [], writes_outside_slice: [], writes_outside_checkout: null, reviewer_writes: [],
  unparsed_prose: [], gaps: [`error:${errorCode(err)}`],
})

const recordDir = (root, sessionId) => join(root, '.team', 'records', sessionId ?? NO_SESSION)
const recordName = (agentId, n) => `handback-${agentId ?? NO_AGENT}${n === 1 ? '' : `-${n}`}.json`

// Writes the record under the first free name (flag wx), so a later hand-back of the same head never replaces an earlier record. With
// firstOnly (a stop record) only the first name is tried, and null comes back when it is taken: the head has a record already.
function writeRecord(root, record, firstOnly) {
  const dir = recordDir(root, record.session_id)
  mkdirSync(dir, { recursive: true })
  const text = `${canonicalJson(record)}\n`
  for (let n = 1; n <= (firstOnly ? 1 : MAX_RECORDS); n++) {
    const file = join(dir, recordName(record.agent_id, n))
    let fd
    try {
      fd = openSync(file, 'wx')
    } catch (err) {
      if (err.code === 'EEXIST') continue // for firstOnly the loop ends and null is returned
      throw err
    }
    try {
      writeSync(fd, text)
    } finally {
      closeSync(fd)
    }
    return file
  }
  if (firstOnly) return null
  throw new Error(`over ${MAX_RECORDS} hand-back records for one agent in one session`)
}

// Writes the hand-back diff record of the section agent event e names: trigger handback (its hand-back) or stop (it stopped, and only
// when it has no record yet, whichever record is written first). report is its hand-back's text. startedAt is when the hook process
// began (performance.now(), see deadline.mjs; the default is now) and gitBudgetMs the time from then that the git work of the record's own
// fields (the checkout, its trees and the diff) may take. The git calls before that (the project root, the mode file) are bounded by the
// process's clock (startHookClock), not by gitBudgetMs. root is the event's record root when the caller has worked it out already (default:
// recordRoot). Returns { file, record }, or null when there is nothing to record: not a
// section-team agent, no project folder, a project that is off, or a stop of an agent with no usable ID or with a record already.
// Throws only when the record cannot be written.
export function recordHandback(e, { trigger, report, env = process.env, home = homedir(), now = new Date(), platform = process.platform, gitBudgetMs = GIT_BUDGET_MS, startedAt = performance.now(), root: given }) {
  const started = performance.now()
  if (typeof e?.agent_type !== 'string' || !e.agent_type.startsWith(PREFIX)) return null
  const root = given === undefined ? recordRoot(e, env) : given
  if (root === null || readMode(root).off) return null
  const { session_id, agent_id } = identity(e)
  // a head that handed back has its record already: no git work for a second one (the wx flag in writeRecord stays the guard)
  if (trigger === 'stop' && (agent_id === null || existsSync(join(recordDir(root, session_id), recordName(agent_id, 1))))) return null
  let made
  try {
    made = fields(e, report, { root, home, env, platform, now: now.getTime(), left: () => timeLeft(startedAt + gitBudgetMs) })
  } catch (err) {
    made = failedFields(e, err)
  }
  const record = { v: 1, kind: 'handback-diff', trigger, ...made, ms: Math.round(performance.now() - started), at: now.toISOString() }
  const full = { ...record, id: recordId(record) }
  const file = writeRecord(root, full, trigger === 'stop')
  return file === null ? null : { file, record: full }
}

// The one line for the user when a record lists escapes, else null.
export function escapeLine(result) {
  const escapes = result?.record.escapes ?? []
  if (escapes.length === 0) return null
  const { record, file } = result
  const more = escapes.length > SHOWN_ESCAPES ? ` and ${escapes.length - SHOWN_ESCAPES} more` : ''
  const where = ['.team', 'records', record.session_id ?? NO_SESSION, basename(file)].join('/')
  const count = `${escapes.length} path${escapes.length === 1 ? '' : 's'}`
  return `section-team: ${record.agent_type ?? 'a section'} ${record.agent_id ?? NO_AGENT} changed ${count} outside every slice of the plan: ${escapes.slice(0, SHOWN_ESCAPES).join(', ')}${more} (report only; ${where})`
}
