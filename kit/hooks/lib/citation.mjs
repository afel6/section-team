// The reviewer's packet citation (K1). Every Agent call that starts a reviewer (section-team:reviewer, or the kit's kit:reviewer), whoever
// makes it, carries one prompt line
//   Packet: <packet folder> git-tree:<hex> jcs-sha256:<hex>
// which is the `dir` and `packet` that scripts/packet.mjs build prints. The folder is the packet folder itself (not its manifest file):
// resolved with realpath, letter case ignored on Windows, it is a folder named packet inside the .team/tmp/ of the checkout that holds it, of any
// repository, and the manifest.json beside it has the cited id as its own id and as the digest of its body, and names the cited tree. After a build that
// failed for a reason outside its job the line is
//   Packet: none <record file> jcs-sha256:<hex>
// which that build prints: the file is its GAP record inside the .team/gaps/packet/ of the checkout that holds it, whole and fresh (gapReason). A prompt
// with no such line, nor one that has `Packet:` and both digests but not the exact form, passes where neither the call's working folder nor the project
// folder lies in a checkout (needsNone), also when a repository lies below them. No git process runs here: what changed after that tree was reviewed is
// told at the hand-back, by the reviewed field of section-team's hand-back record, which lists the paths a packet holds that differ from the tree handed
// back.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitTimeout } from './deadline.mjs'
import { recordId, verifyRecord } from './digest.mjs'
import { REVIEWER_TYPES } from './grade.mjs'
import { CLEARED, NO_LINE, PACKET_FOLDER, PACKET_FORMAT, checkoutAbove, citationIn, emptyPacket, isOutsideFailure } from './packet.mjs'
import { projectDirOf } from './paths.mjs'
import { placeOf } from './project-settings.mjs'
import { currentJob } from './transcript.mjs'

export const PACKET_CLI = fileURLToPath(new URL('../../scripts/packet.mjs', import.meta.url))
const PACKET_AREA = ['.team', 'tmp']
const GAP_AREA = ['.team', 'gaps', 'packet']
const GAP_MAX_AGE_MS = 30 * 60_000 // a failed build lets a reviewer start without a packet this long
const EMPTY_MS = 3_000 // the most a stop hook takes to remove a packet's files
const EMPTIED = 'the cited packet was emptied when its review ended'
const OUTSIDE = 'packet path outside packet area'
const HOW = [
  `Run \`node "${PACKET_CLI}" build\` (with a job card, \`build --card C-<12 hex>\`) in the checkout to grade`,
  `and put the dir and packet it prints in the reviewer prompt as one line: \`${PACKET_FORMAT}\`.`,
  'Give the build a timeout of 10 minutes, and have git ignore dependency folders (node_modules and the like) first, or it copies them.',
  'With changed files in more than one repository, or in a submodule, build in each and start one reviewer per packet.',
  'When no packet can be built, the build prints a line `Packet: none <record file> jcs-sha256:<hex>`: put that line in the prompt instead.',
].join(' ')
const refusal = what => `section-team: ${what}, so the reviewer was not started. ${HOW}`

// Paths compared as Windows does, without regard to letter case.
const key = path => (process.platform === 'win32' ? path.toLowerCase() : path)

// The real path, or the error code that stopped realpath.
function resolved(path) {
  try {
    return { real: realpathSync.native(path), code: null }
  } catch (err) {
    return { real: null, code: err?.code ?? 'unknown' }
  }
}

// A checkout's area, a folder below it given by its names: { real }, null when there is none; or the reason it cannot be read.
function areaOf(checkout, names) {
  const path = join(checkout, ...names)
  const { real, code } = resolved(path)
  return code === null || code === 'ENOENT' ? { real } : { reason: `the folder ${path} cannot be read (${code})` }
}
// Whether a resolved folder holds a real path below it. join() ends the folder with one separator, a drive's root (D:\) included.
const holds = (folder, real) => folder.real !== null && real !== null && key(real).startsWith(key(join(folder.real, sep)))

const GITDIR = 'gitdir: '
// A checkout's git common dir, read from files as git reads it: a .git folder is itself the common dir; a .git file (a linked worktree)
// starts with a `gitdir: <path>` line, and the commondir file in that gitdir names the common dir, relative to the gitdir or absolute (a
// gitdir with no commondir file is its own common dir, as for git). { dir } as a real path, or { reason }.
export function commonDirOf(checkout) {
  const dotGit = join(checkout, '.git')
  try {
    if (statSync(dotGit).isDirectory()) return { dir: realpathSync.native(dotGit) }
    const [line] = readFileSync(dotGit, 'utf8').split(/\r?\n/, 1)
    if (!line.startsWith(GITDIR) || line === GITDIR) return { reason: `the .git file of ${checkout} does not start with a \`gitdir: <path>\` line` }
    const gitdir = resolve(checkout, line.slice(GITDIR.length))
    let named = '.'
    try {
      named = readFileSync(join(gitdir, 'commondir'), 'utf8').replace(/[\r\n]+$/, '')
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
    return { dir: realpathSync.native(resolve(gitdir, named)) }
  } catch (err) {
    return { reason: `the git common dir of ${checkout} cannot be read (${err?.code ?? 'unknown'})` }
  }
}

// The checkout whose area (PACKET_AREA or GAP_AREA below it) holds the cited path by its real path, whatever repository it is of: { real, checkout }, or the
// { reason } there is none. Asked are the checkout that holds the call's working folder, then the ones that hold the cited path as written and by its real
// path. An area that cannot be read is the reason only when no other holds the path.
function holderOf(path, base, area) {
  const cited = resolved(path)
  if (cited.code === 'ENOENT') return { reason: 'the cited path does not exist' }
  if (cited.code !== null) return { reason: `the cited path cannot be read (${cited.code})` }
  const { real } = cited
  const checkouts = [base, resolve(path), real].map(checkoutAbove).filter(checkout => checkout !== null)
  const areas = checkouts.map(checkout => ({ checkout, ...areaOf(checkout, area) }))
  const holder = areas.find(found => found.reason === undefined && holds(found, real))
  if (holder !== undefined) return { real, checkout: holder.checkout }
  return { reason: areas.find(found => found.reason)?.reason ?? `${OUTSIDE}: no checkout has the cited path in its ${area.join('/')}` }
}

// The reason a cited GAP record, by its real path, does not let a reviewer start without a packet, or null when it does: it is the record of a packet build
// that failed for a reason outside its job, not over GAP_MAX_AGE_MS ago. The record is in a folder a job can write to, so the id shows that it is whole and
// the time that it is fresh.
function gapReason(file, id) {
  let gap
  let isWhole
  try {
    gap = JSON.parse(readFileSync(file, 'utf8'))
    isWhole = verifyRecord(gap) && gap.id === id
  } catch (err) {
    return `the cited GAP record cannot be read (${err?.code ?? 'no record'})`
  }
  if (!isWhole) return 'the cited GAP record does not hash to the cited jcs-sha256 id'
  if (gap.kind !== 'gap' || gap.source !== 'packet' || gap.action !== 'build') return 'the cited record is not the record of a packet build that failed'
  if (!isOutsideFailure(gap.code)) return 'the cited packet build failed for a reason of its own job'
  const age = Date.now() - Date.parse(gap.at)
  if (Number.isNaN(age)) return 'the cited GAP record has no time that can be read'
  if (age < 0) return 'the cited GAP record has a time in the future'
  return age <= GAP_MAX_AGE_MS ? null : `the cited GAP record is over ${GAP_MAX_AGE_MS / 60_000} minutes old`
}

// The reason the resolved cited path is no packet folder whose manifest backs the cited tree and id, or null when it is one.
function packetReason(real, { tree, id }) {
  if (key(basename(real)) !== PACKET_FOLDER || !statSync(real).isDirectory()) return 'the cited path is not a packet folder'
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(dirname(real), 'manifest.json'), 'utf8'))
  } catch (err) {
    return err instanceof SyntaxError ? 'the packet\'s manifest.json is not JSON' : `the packet's manifest.json cannot be read (${err?.code ?? 'unknown'})`
  }
  let digest
  try {
    digest = recordId(manifest)
  } catch {
    return 'the packet\'s manifest.json is not a packet record'
  }
  if (digest !== id) return 'the packet\'s manifest does not hash to the cited jcs-sha256 id'
  if (manifest.id !== id) return 'the packet\'s manifest gives another id as its own'
  return manifest.tree === tree ? null : 'the packet\'s manifest names another git-tree'
}

// Whether two checkouts belong to one repository: one git common dir, by its real path. False when either cannot be read.
export function isSameRepository(checkout, other) {
  const [mine, theirs] = [commonDirOf(checkout), commonDirOf(other)]
  return mine.dir !== undefined && theirs.dir !== undefined && key(mine.dir) === key(theirs.dir)
}

// Whether a call needs no Packet line: its working folder lies outside git (placeOf), and the project folder does too or is the home folder itself. Both count,
// so a cd out of a repository does not skip the rule.
const needsNone = (base, project, home) => placeOf(base, home) === 'outside' && placeOf(project, home) !== 'checkout'

// The citation of an Agent call that starts a reviewer, with the checkout that holds what it cites: { folder, tree, id, checkout } when its Packet line names
// a packet whose manifest backs it, { gap, id, checkout } when it names the record of a build that gave none, { reason } when it does neither, or null for
// any other call and for one with no Packet line that needs none.
export function packetCitation(e, env = process.env, home = homedir()) {
  if (e?.tool_name !== 'Agent' || !REVIEWER_TYPES.includes(e.tool_input?.subagent_type)) return null
  const citation = citationIn(e.tool_input.prompt)
  const project = projectDirOf(e, env)
  const base = typeof e.cwd === 'string' && isAbsolute(e.cwd) ? e.cwd : project
  if (citation.reason === NO_LINE && base !== null && needsNone(base, project, home)) return null
  if (citation.reason) return citation
  if (base === null) return { reason: 'the call names no working folder, so it has no packet area' }
  const { gap, folder, id } = citation
  const { real, checkout, reason } = gap === undefined ? holderOf(folder, base, PACKET_AREA) : holderOf(gap, base, GAP_AREA)
  const why = reason ?? (gap === undefined ? packetReason(real, citation) : gapReason(real, id))
  return why === null ? { ...citation, checkout } : { reason: why }
}

// Whether the packet of a citation had its files removed (emptyCited).
const isEmptied = ({ folder }) => folder !== undefined && existsSync(join(dirname(realpathSync.native(folder)), CLEARED))

// The refusal of an Agent call that starts a reviewer without citing its packet, or citing one whose files are gone, or null for a good citation and
// where packetCitation gives null.
export function citationRefusal(e, env = process.env, home = homedir()) {
  const citation = packetCitation(e, env, home)
  if (citation === null) return null
  const reason = citation.reason ?? (isEmptied(citation) ? EMPTIED : null)
  return reason === null ? null : refusal(reason)
}

// The citation of a reviewer that stopped, from its SubagentStop event and the prompt of its current job (transcript.mjs), as packetCitation gives it.
export const stoppedCitation = (e, { prompt }, env = process.env) =>
  packetCitation({ tool_name: 'Agent', tool_input: { subagent_type: e.agent_type, prompt }, cwd: e.cwd }, env)

// Empties the packet a reviewer cited (emptyPacket) once it stops, since its review is over; nothing for another agent's stop, or a citation that is not
// good or names no packet. The folder is tried as cited and by its real path: a link above it can hide the packet area from one of the two. It takes
// EMPTY_MS at most, for the hook has a time limit of its own: the next build removes the rest.
export function emptyCited(e, env = process.env) {
  if (!REVIEWER_TYPES.includes(e?.agent_type)) return
  const citation = stoppedCitation(e, currentJob(e.agent_transcript_path), env)
  if (citation?.folder === undefined) return
  const until = performance.now() + gitTimeout(EMPTY_MS)
  for (const folder of [citation.folder, realpathSync.native(citation.folder)]) emptyPacket(folder, until)
}
