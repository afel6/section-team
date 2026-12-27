// The git work behind a verdict: the checkout's tree now, the paths changed since the run started (nested repositories included), the files of
// the reviews' packets and the tracked checks that newly fail. Every git call shares one deadline (a performance.now() reading), so a stop
// stays inside its hook's time; a call that runs past it is a git-timeout error.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { GIT_BUDGET_MS, timeLeft } from '../hooks/lib/deadline.mjs'
import { gitEnv, parseDigest, treeId, verifyRecord } from '../hooks/lib/digest.mjs'
import { REVIEWER_TYPES } from '../hooks/lib/grade.mjs'
import { EXCLUDE, GIT_FATAL_STATUS, OUTPUT_MAX_BYTES, PACKET_AREA_PATHSPEC, emptyTree, parseTreeDiff, treeDiffArgs } from '../hooks/lib/packet.mjs'
import { coverage, holds } from './coverage.mjs'
import { KitError, readRecords } from './store.mjs'

// treeId reports git's own error as its cause.
const systemCode = err => err?.code ?? err?.cause?.code
const failure = err => (systemCode(err) === 'ETIMEDOUT' ? new KitError('git-timeout', 'git ran past the hook\'s time', { cause: err })
  : systemCode(err) === 'ENOENT' ? new KitError('git-missing', 'git was not found', { cause: err })
    : new KitError('git-failed', 'git could not answer', { cause: err }))

// git's answer, { status, stdout }; a KitError when it does not run or runs past the deadline.
function git(top, args, deadline) {
  const result = spawnSync('git', ['-C', top, ...args], { encoding: 'utf8', env: gitEnv(), timeout: timeLeft(deadline), maxBuffer: OUTPUT_MAX_BYTES, windowsHide: true })
  if (result.error) throw failure(result.error)
  return result
}

// What git printed; a KitError when it failed.
function printed(result, what) {
  if (result.status !== 0) throw new KitError('git-failed', `git ${what} failed with exit ${result.status}`)
  return result.stdout
}

// The checkout that holds dir, else dir itself when git sees none there or cannot answer; the folder the kit's records live under.
export function topFor(dir, deadline = performance.now() + GIT_BUDGET_MS) {
  try {
    return checkoutTop(dir, deadline) ?? dir
  } catch {
    return dir
  }
}

// The top folder of the checkout that holds dir, or null when git sees no checkout there.
export function checkoutTop(dir, deadline) {
  const result = git(dir, ['rev-parse', '--show-toplevel'], deadline)
  return result.status === 0 ? result.stdout.trim() : null
}

// The checkout's tree now, as a packet takes it: without the packet area (.team/tmp), whose copies of the checkout hashed again at every stop
// would use up the hook's time.
export function treeNow(top, deadline) {
  try {
    return treeId(top, { timeout: timeLeft(deadline), exclude: [PACKET_AREA_PATHSPEC] })
  } catch (err) {
    throw failure(err)
  }
}

// The raw diff between two trees under the packet's pathspecs (parseTreeDiff reads it). Null when git cannot give one of them: it is missing or damaged.
function diffTrees(top, from, to, deadline) {
  const result = git(top, treeDiffArgs(from, to), deadline)
  return result.status === GIT_FATAL_STATUS ? null : printed(result, 'diff-tree')
}

const hexOf = tree => parseDigest(tree, 'git-tree')

// A nested repository is one entry in the checkout's tree, a gitlink: its commit and none of its files. One in a folder a packet never holds is not
// judged, like the files there.
const GITLINK_LINE = /^160000 commit ([0-9a-f]+)\t(.+)$/s // a line of git ls-tree
const EXCLUDED_FOLDERS = EXCLUDE.filter(name => name.startsWith('.'))
const isJudged = ({ path }) => !path.toLowerCase().split('/').some(part => EXCLUDED_FOLDERS.includes(part))

// The nested repositories a tree holds, each { path, blob }, blob being its commit.
function gitlinksOf(top, hex, deadline) {
  return printed(git(top, ['ls-tree', '-r', '-z', hex], deadline), 'ls-tree').split('\0').flatMap(line => {
    const [, blob, path] = GITLINK_LINE.exec(line) ?? []
    return path === undefined ? [] : [{ path, blob }]
  }).filter(isJudged)
}

const NESTED_STATUS_ARGS = ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal', '--ignore-submodules=none']

// Whether a nested repository holds more than its commit in the checkout's tree: uncommitted changes, untracked files or another commit (one git was
// told to leave out of that tree). In a folder with no repository, a submodule nobody fetched, git would answer for the checkout around it, so
// there any file counts.
function isEdited(top, { path, blob }, deadline) {
  const dir = join(top, path)
  if (!existsSync(join(dir, '.git'))) return existsSync(dir) && readdirSync(dir).length > 0
  const lines = printed(git(dir, NESTED_STATUS_ARGS, deadline), 'status').split('\0').filter(Boolean)
  return lines.some(line => !line.startsWith('# ')) || !lines.includes(`# branch.oid ${blob}`)
}

const CHANGE_NAMES = { A: 'new', D: 'deleted' } // git's other letters are a path both trees hold
const changeOf = ({ path, blob, status }) => ({ path, blob: status === 'D' ? null : blob, change: CHANGE_NAMES[status] ?? 'changed' })

// The paths changed since the start tree, each { path, blob, change }: its final blob (null when deleted), and new, changed or deleted. A nested
// repository that was added, removed, moved to another commit or edited is one such path, with nested: true.
export function changedSince(top, startTree, tree, deadline) {
  const diff = diffTrees(top, hexOf(startTree), hexOf(tree), deadline)
  if (diff === null) throw new KitError('start-tree-missing', 'git does not have the run\'s start tree')
  const moved = parseTreeDiff(diff, { gitlinks: true }).filter(isJudged).map(changeOf)
  const edited = gitlinksOf(top, hexOf(tree), deadline).filter(link => !moved.some(({ path }) => path === link.path) && isEdited(top, link, deadline))
  return [...parseTreeDiff(diff).map(changeOf), ...[...moved, ...edited.map(link => ({ ...link, change: 'changed' }))].map(row => ({ ...row, nested: true }))]
}

const filesOf = entries => new Map(entries.map(({ path, blob }) => [path, blob]))

// The files of a packet's tree as a Map path -> blob, or null when git cannot give that tree.
function packetFiles(top, tree, deadline) {
  const hex = hexOf(tree)
  const diff = diffTrees(top, emptyTree(hex), hex, deadline)
  return diff === null ? null : filesOf(parseTreeDiff(diff))
}

// Whether a receipt can decide a path: its grade was read, its packet passed the citation checks (packet is null when it did not) and it says which
// files that packet left out.
export function isGraded({ grade, packet, not_in_packet: leftOut }) {
  try {
    return typeof grade?.overall === 'number' && Array.isArray(leftOut) && hexOf(packet) !== ''
  } catch {
    return false
  }
}

// The session's review receipts that carry their own id, oldest first, whichever reviewer type gave them.
export const sessionReceipts = (top, session) => readRecords(top, 'reviews.jsonl')
  .filter(r => verifyRecord(r) && r.kind === 'review' && r.session_id === session && REVIEWER_TYPES.includes(r.reviewer_type))

// The receipts with a readable grade and a verified packet as coverage takes them: [{ pass, files, receipt }], oldest first. Packets are read from the newest
// back, and only until one holds each changed file as it is now: no older review decides anything then, and a run with many reviews stays inside the
// hook's time. A file a packet left out was not read, so it stays in files with no blob: that review decides neither its content nor its deletion.
// Where git cannot give a packet's tree any more (pruned or damaged), a passing review covers nothing, and a failing one counts as holding every
// changed file no newer review decides: an older pass never stands in for a later fail that cannot be read.
export function gradedReviews(top, changed, receipts, deadline) {
  const graded = receipts.filter(isGraded).reverse()
  let open = changed.filter(change => change.nested !== true)
  const read = []
  for (const receipt of graded) {
    if (open.length === 0) break
    const pass = receipt.pass === true
    const files = packetFiles(top, receipt.packet, deadline) ?? (pass ? null : filesOf(open.filter(({ blob }) => blob !== null)))
    if (files === null) continue
    for (const path of receipt.not_in_packet) files.set(path, null)
    read.unshift({ pass, files, receipt })
    open = open.filter(change => !holds(files, change))
  }
  return read
}

// The check receipts the packet script wrote for one packet (its manifest id and tree), from <checkout>/.team/tmp/<job>/<slice>/checks/.
export function checkReceipts(top, manifest, tree) {
  const area = join(top, '.team', 'tmp')
  const list = dir => {
    try {
      return readdirSync(dir)
    } catch {
      return []
    }
  }
  const read = file => {
    try {
      return [JSON.parse(readFileSync(file, 'utf8'))]
    } catch {
      return []
    }
  }
  return list(area).flatMap(job => list(join(area, job)).flatMap(slice => {
    const dir = join(area, job, slice, 'checks')
    return list(dir).filter(name => name.endsWith('.json')).flatMap(name => read(join(dir, name)))
  })).filter(r => verifyRecord(r) && r.packet === manifest && r.tree === tree)
}

// Whether a review's packet was taken of the files that are there now: none was changed, added or deleted since (nor a nested repository), but for those the
// packet left out, which no check in it saw. So a file changed at the review and put back since, no changed path of the run any more, counts too.
export function isSameCheckout(top, { packet, not_in_packet: leftOut }, tree, deadline) {
  const diff = diffTrees(top, hexOf(packet), hexOf(tree), deadline)
  if (diff === null) return false
  return [...parseTreeDiff(diff), ...parseTreeDiff(diff, { gitlinks: true }).filter(isJudged)].every(({ path }) => leftOut.includes(path))
}

// The tracked checks that passed at the start and do not pass now: failing in the packet of the newest passing review that holds every file as it is now,
// or not run there. With no such review among those read, none counts as run: a pass on other content says nothing about this one. Each changed path is asked
// about first: one the packet left out, or a nested repository, is held by no packet. At most one review read holds them all, so git is asked once.
export function newlyFailing(top, { baseChecks, changed, tree, reviews }, deadline) {
  const tracked = baseChecks.filter(check => check.exit === 0)
  if (tracked.length === 0) return []
  const holdsNow = ({ files, receipt }) => changed.every(change => holds(files, change)) && isSameCheckout(top, receipt, tree, deadline)
  const whole = reviews.findLast(review => review.pass && holdsNow(review))?.receipt
  const evidence = whole === undefined ? [] : checkReceipts(top, whole.manifest, whole.packet)
  return tracked.flatMap(check => {
    const now = evidence.findLast(r => isDeepStrictEqual(r.cmd, check.cmd))
    return now?.exit === 0 ? [] : [{ cmd: check.cmd, base_exit: 0, exit: now?.exit ?? null }]
  })
}

// The coverage of a run in its checkout now: { tree, changed, verdict, uncovered, newly_failing }, changed as changedSince gives it. With no
// change since the start, the checks are as they were, so none newly fails.
export function judgeRun(top, run, deadline) {
  const tree = treeNow(top, deadline)
  const changed = changedSince(top, run.start_tree, tree, deadline)
  if (changed.length === 0) return { tree, changed, ...coverage({ changed, receipts: [] }) }
  const reviews = gradedReviews(top, changed, sessionReceipts(top, run.session_id), deadline)
  return { tree, changed, ...coverage({ changed, receipts: reviews, newlyFailing: newlyFailing(top, { baseChecks: run.checks, changed, tree, reviews }, deadline) }) }
}
