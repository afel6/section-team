// What the kit's records say about the checkout a run left: its trees and diff, the gate's receipt, the newest grade of each changed path, the tracked
// checks, the packets, and from these one outcome for the run and one for each slice. The reviews and the git work are read with the kit's own functions,
// so a path counts as reviewed here exactly when the Stop gate counts it. A kit call that throws leaves its keys null; nothing is guessed in its place.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { gitEnv, parseDigest, parseId } from '../../hooks/lib/digest.mjs'
import { PATHSPECS } from '../../kit/hooks/lib/packet.mjs'
import { holds } from '../../kit/lib/coverage.mjs'
import { changedSince, checkReceipts, gradedReviews, isGraded, isSameCheckout, newlyFailing, sessionReceipts, treeNow } from '../../kit/lib/judge.mjs'
import { KIT_DIR, readRun } from '../../kit/lib/store.mjs'
import { adjudicate } from './adjudicate.mjs'
import { namesIn, readLines, readSealed } from './files.mjs'
import { RUN_SLICE } from './validate.mjs'

const GIT_OUTPUT_MAX = 64 * 1024 * 1024
const DEFERRED = 'deferred' // a stop that waited for background work: no verdict
const LEFT_OUT = 'packet_file_missing' // the label of a file git archive left out of a packet, so no check in it saw that file

const sum = numbers => numbers.reduce((total, n) => total + n, 0)
const unique = values => [...new Set(values)]
const count = (list, test) => list.filter(test).length
// What fn gives, null when it throws: a kit call that cannot answer leaves its keys unmeasured.
const attempt = fn => {
  try {
    return fn()
  } catch {
    return null
  }
}

// ---- the gate receipt

// Whether a gate record judged the checkout as it was left. The record of a gap has no tree, and neither may the checkout: null is no match.
const isAboutFinal = ({ tree, verdict, trigger }, final) => (tree !== null && tree === final) || (verdict === 'gap' && trigger === 'after-run')

// The record's keys about the gate, from the sealed records of gates.jsonl, oldest first (null when it cannot be read).
export function gateKeys(records, { session, hasRun, final }) {
  if (records === null) return { gate_receipt: null, gate_verdict: null, gate_trigger: null, deferrals: null }
  const own = records.filter(({ kind, session_id }) => kind === 'gate' && session_id === session)
  const receipt = hasRun ? own.findLast(record => record.verdict !== DEFERRED && isAboutFinal(record, final)) : undefined
  return {
    gate_receipt: receipt?.id ?? null, gate_verdict: receipt?.verdict ?? null, gate_trigger: receipt?.trigger ?? null, deferrals: count(own, ({ verdict }) => verdict === DEFERRED),
  }
}

// ---- grades and checks

// The grade of a set: the worst of its paths. A set with no path is a gap, since nothing in it was reviewed.
const worst = (order, values) => order.find(value => values.includes(value))
const setGrade = grades => worst(['fail', 'gap', 'pass'], grades) ?? 'gap'

// The grade of each changed path, path -> pass, fail or gap: that of the newest review whose packet holds the path as it is now. When none does, a path is
// a fail as long as the newest graded review of the session failed: an edit after a FAIL does not clear it (R2). reviews are gradedReviews', receipts
// the session's, both oldest first.
export function gradesOf(changed, reviews, receipts) {
  const unreviewed = receipts.findLast(isGraded)?.pass === false ? 'fail' : 'gap'
  const gradeOf = change => {
    const review = reviews.findLast(({ files }) => holds(files, change))
    if (review === undefined) return unreviewed
    return review.pass ? 'pass' : 'fail'
  }
  return new Map(unique(changed.map(({ path }) => path)).sort().map(path => [path, setGrade(changed.filter(change => change.path === path).map(gradeOf))]))
}

// A null exit without a signal is a check that never ran; with one it was stopped, by its time limit for one.
const isFailure = ({ exit, signal }) => (exit === null ? typeof signal === 'string' : exit !== 0)
const isSameCheck = a => b => isDeepStrictEqual(a.cmd, b.cmd)

// The tracked checks of a run, { state, disagree }. failing are those newlyFailing lists, null when it could not say; receipts are the check receipts of every
// packet of this content. disagree counts the checks that pass while one of these packets has them failing.
export function checksOf(checks, { failing, receipts }) {
  const seen = checks.map(check => {
    if (check.exit !== 0) return { state: 'base_failing' }
    const fails = receipts.filter(isSameCheck(check)).some(isFailure)
    if (failing !== null && !failing.some(isSameCheck(check))) return { state: 'pass', disagrees: fails }
    return { state: fails ? 'newly_failing' : 'gap' }
  })
  return { state: worst(['newly_failing', 'gap', 'base_failing', 'pass'], seen.map(({ state }) => state)) ?? 'pass', disagree: count(seen, ({ disagrees }) => disagrees === true) }
}

// ---- the outcome and the slices

const judged = ({ checks, grade, rounds }) => adjudicate({ checks, grade, rounds, final: true, extra: [], vendor_errors: 0, repro: null, resolution: null })
const roundsOf = heads => Math.max(0, ...heads.map(({ row }) => row.fix_rounds ?? 0))

// The slices of the run, [{ slice, paths, rounds }]: each slice a builder's newest record names and its plan holds, with the changed paths in its heads' leases,
// and RUN_SLICE for the paths in none of them. paths is null when it is not known what changed.
function slicePaths(changed, heads) {
  if (changed === null) return [{ slice: RUN_SLICE, paths: null, rounds: roundsOf(heads) }]
  const planned = heads.filter(head => (head.planned ?? null) !== null)
  const slices = unique(planned.map(head => head.planned)).sort().map(slice => {
    const own = planned.filter(head => head.planned === slice)
    return { slice, paths: changed.filter(path => own.some(({ work }) => work.own.has(path))), rounds: roundsOf(own) }
  })
  const rest = changed.filter(path => !slices.some(({ paths }) => paths.includes(path)))
  return rest.length > 0 || slices.length === 0 ? [...slices, { slice: RUN_SLICE, paths: rest, rounds: roundsOf(heads) }] : slices
}

// The outcome of the run, on which the arms are compared, and that of each slice: { outcome, slices, counts }. grades are gradesOf's, null when it is not
// known what changed (checks are a gap then); heads are joinHeads'.
export function judgeSlices({ grades, checks }, heads) {
  const changed = grades === null ? null : [...grades.keys()]
  const judge = (paths, rounds) => judged({ checks, grade: setGrade((paths ?? []).map(path => grades.get(path))), rounds })
  const all = slicePaths(changed, heads).map(({ slice, paths, rounds }) => ({ slice, paths, ...judge(paths, rounds) }))
  const { advisory: _advice, ...outcome } = judge(changed, roundsOf(heads))
  const withStatus = status => count(all, slice => slice.status === status)
  return {
    outcome, slices: all.map(({ advisory: _also, ...slice }) => slice),
    counts: { unverified: withStatus('UNVERIFIED'), gap: withStatus('GAP'), break_glass: withStatus('BREAK_GLASS'), advisory: count(all, ({ advisory }) => advisory > 0) },
  }
}

// ---- packets

const isSliceId = text => attempt(() => parseId(text).local.startsWith('S')) === true
const isManifest = ({ kind, size }) => kind === 'packet' && typeof size?.tokens_est === 'number'
const isBuild = ({ kind, labels }) => kind === 'packet-build' && Array.isArray(labels)

// The files of one packet folder: { manifest, build, checks, damaged }, null for what is missing, damaged, or a build.json of another packet.
function readPacket(dir) {
  const manifest = readSealed(join(dir, 'manifest.json'), isManifest)
  const build = readSealed(join(dir, 'build.json'), isBuild)
  const checks = namesIn(join(dir, 'checks')).filter(name => name.endsWith('.json')).map(name => readSealed(join(dir, 'checks', name), ({ packet }) => typeof packet === 'string'))
  return {
    manifest: manifest.record, build: build.record !== null && build.record.packet === manifest.record?.id ? build.record : null,
    checks: checks.map(({ record }) => record).filter(record => record !== null), damaged: sum([manifest, build, ...checks].map(({ damaged }) => damaged)),
  }
}
// The packets in .team/tmp/<job>/<slice>/. Every other folder there is a section's scratch, so its name is all that is looked at.
function readPackets(top) {
  const area = join(top, '.team', 'tmp')
  return namesIn(area).filter(job => isSliceId(`${job}/S1`)).flatMap(job => namesIn(join(area, job)).filter(slice => isSliceId(`${job}/${slice}`)).map(slice => readPacket(join(area, job, slice))))
}

const packetRow = ({ manifest: { id, card, size }, build }) => ({
  id, card, changed_lines: size.changed_lines, tokens_est: size.tokens_est, build_ms: build?.build_ms ?? null, labels: build?.labels.length ?? null,
})
const lostRow = id => ({ id, card: null, changed_lines: null, tokens_est: null, build_ms: null, labels: null })

// The record's packets and receipts. A packet that run.mjs start built to run the checks once is not one of the run's. A reviewed packet that is no longer on
// disk, since a rebuild replaced it, is a row with its id alone. reviews are the session's receipts, null when they cannot be read.
function packetKeys(packets, start, reviews) {
  const isStart = ({ manifest }) => manifest !== null && manifest.base_tree === null && manifest.tree === start
  const startIds = packets.filter(isStart).map(({ manifest }) => manifest.id)
  const own = packets.filter(packet => packet.manifest !== null && !isStart(packet)).map(packetRow)
  const lost = unique((reviews ?? []).map(({ manifest }) => manifest)).filter(id => id !== null && !startIds.includes(id) && !own.some(row => row.id === id)).map(lostRow)
  const checks = packets.flatMap(packet => packet.checks).filter(({ packet }) => !startIds.includes(packet))
  return {
    packets: [...own, ...lost].sort((a, b) => (a.id < b.id ? -1 : 1)),
    receipts: reviews === null ? null : unique([...reviews, ...checks].map(({ id }) => id)).sort(),
  }
}

// ---- the checkout

// Lines added and deleted between two trees, in the files a packet holds; a binary file has none.
function diffLines(top, from, to, deadline) {
  const args = ['-C', top, 'diff', '--numstat', '--no-renames', '--ignore-submodules=all', parseDigest(from, 'git-tree'), parseDigest(to, 'git-tree'), '--', ...PATHSPECS]
  const timeout = Math.max(1, Math.ceil(deadline - performance.now()))
  const text = execFileSync('git', args, { encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout, maxBuffer: GIT_OUTPUT_MAX, windowsHide: true })
  const rows = text.split('\n').filter(line => line !== '').map(line => line.split('\t', 2).map(number => (number === '-' ? 0 : Number(number))))
  return { added: sum(rows.map(([added]) => added)), deleted: sum(rows.map(([, deleted]) => deleted)) }
}

// The check receipts of every packet that was taken of the files that are there now, those apart that the packet left out.
function receiptsHere(top, packets, final, deadline) {
  const leftOut = build => (build?.labels ?? []).filter(({ label }) => label === LEFT_OUT).map(({ path }) => path)
  return packets.filter(({ manifest }) => manifest !== null).flatMap(({ manifest, build }) => attempt(() => (
    isSameCheckout(top, { packet: manifest.tree, not_in_packet: leftOut(build) }, final, deadline) ? checkReceipts(top, manifest.id, manifest.tree) : []
  )) ?? [])
}

// The grades and the checks of what changed; with nothing known of what changed both are open.
function judgeChanges(top, { run, final, changed, receipts, packets }, deadline) {
  if (changed === null) return { grades: null, checks: 'gap', disagree: 0 }
  const reviews = attempt(() => gradedReviews(top, changed, receipts ?? [], deadline)) ?? []
  const isTracked = run.checks.some(({ exit }) => exit === 0)
  const { state, disagree } = checksOf(run.checks, {
    failing: attempt(() => newlyFailing(top, { baseChecks: run.checks, changed, tree: final, reviews }, deadline)),
    receipts: isTracked ? receiptsHere(top, packets, final, deadline) : [],
  })
  return { grades: gradesOf(changed, reviews, receipts ?? []), checks: state, disagree }
}

const reviewTotals = receipts => (receipts === null ? { total: null, ungraded: null } : { total: receipts.length, ungraded: count(receipts, receipt => !isGraded(receipt)) })

// Everything the checkout says about a session's run: { keys, reviews, grades, checks, evidence }. keys are the record's own; reviews are the session's
// receipts, oldest first, null when they cannot be read; grades and checks are what judgeSlices takes. Every git call of the kit shares the deadline, a
// performance.now() reading.
export function readCheckout(top, session, deadline) {
  const found = attempt(() => readRun(top))
  const run = found?.session_id === session ? found : null
  const start = run?.start_tree ?? null
  const final = attempt(() => treeNow(top, deadline))
  const changed = start === null || final === null ? null : attempt(() => changedSince(top, start, final, deadline))
  const [gates, lines] = ['gates.jsonl', 'reviews.jsonl'].map(name => readLines(join(top, KIT_DIR, name)))
  const receipts = attempt(() => sessionReceipts(top, session))
  const packets = readPackets(top)
  const { grades, checks, disagree } = judgeChanges(top, { run, final, changed, receipts, packets }, deadline)
  const lineCounts = changed === null ? null : attempt(() => diffLines(top, start, final, deadline))
  return {
    keys: {
      trees: { start, final }, diff: lineCounts === null ? null : { files: grades.size, ...lineCounts }, ...packetKeys(packets, start, receipts), reviews: reviewTotals(receipts),
      ...gateKeys(gates.records, { session, hasRun: run !== null, final }),
    },
    reviews: receipts, grades, checks,
    evidence: {
      unverified_records: gates.damaged + lines.damaged + sum(packets.map(({ damaged }) => damaged)), unreadable_lines: gates.unreadable + lines.unreadable, checks_disagree: disagree,
    },
  }
}
