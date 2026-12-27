// One digest scheme and one set of IDs for the records section-team writes. Digests are tagged strings, so a hash of one kind is
// never read as another:
//   jcs-sha256:<64 hex>  a JSON record in RFC 8785 (JCS) canonical form, hashed as UTF-8
//   raw-sha256:<64 hex>  bytes as they are, such as a file outside git or a check's output
//   git-tree:<40|64 hex> a checkout's content, as git would store it as a tree
// A record's ID is the digest of the record without its own id field.
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { timeLeft } from './deadline.mjs'

// Windows else looks for a program such as git in the current folder before PATH, so a git.exe committed to a repository would run. It reads this
// variable from the process that starts the program; every hook and script that starts one loads this module first.
process.env.NoDefaultCurrentDirectoryInExePath = '1'

const GIT_TIMEOUT_MS = 10_000
const SECOND_MS = 1000
const HEX = { 'git-tree': /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, 'jcs-sha256': /^[0-9a-f]{64}$/, 'raw-sha256': /^[0-9a-f]{64}$/ }
const JOB = /^J-\d{8}T\d{6}Z-[0-9a-f]{6}$/
const LOCAL = /^[RS][1-9]\d*$/
const QUALIFIED = /^(J-\d{8}T\d{6}Z-[0-9a-f]{6})\/([RS][1-9]\d*)$/
const TREE_SOURCES = ['worktree', 'index']

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex') // createHash, not crypto.hash: the Node 20.16 floor
const isPlainObject = v => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))

// RFC 8785: keys sorted by UTF-16 code units at every depth, numbers and strings as JSON.stringify writes them, no whitespace.
// Throws on anything JSON cannot carry (NaN, Infinity, undefined, an array hole, a function, BigInt, Symbol, a lone surrogate) and on
// any object that is not a plain one (Date, Map, a class instance), rather than writing it as something else.
export function canonicalJson(v) {
  if (v === null || typeof v === 'boolean') return JSON.stringify(v)
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('canonicalJson: a number must be finite')
    return JSON.stringify(v)
  }
  if (typeof v === 'string') {
    if (!v.isWellFormed()) throw new Error('canonicalJson: a string holds a lone surrogate')
    return JSON.stringify(v)
  }
  if (Array.isArray(v)) return `[${Array.from(v, canonicalJson).join(',')}]` // Array.from reads a hole as undefined, which throws
  if (!isPlainObject(v)) throw new Error(`canonicalJson: unsupported ${typeof v}`)
  if (Object.getOwnPropertySymbols(v).length > 0) throw new Error('canonicalJson: an object has a symbol key')
  return `{${Object.keys(v).sort().map(k => `${canonicalJson(k)}:${canonicalJson(v[k])}`).join(',')}}` // default sort: UTF-16 code units
}

export const recordDigest = record => `jcs-sha256:${sha256(Buffer.from(canonicalJson(record), 'utf8'))}`

export function recordId(record) {
  if (!isPlainObject(record)) throw new Error('recordId: a record is a plain object')
  const { id, ...rest } = record
  return recordDigest(rest)
}

export const verifyRecord = record => isPlainObject(record) && typeof record.id === 'string' && record.id === recordId(record)

export function rawDigest(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('rawDigest: give the bytes (a Buffer or Uint8Array), not text')
  return `raw-sha256:${sha256(bytes)}`
}

// The hex of a digest with the expected tag; throws on another tag, a wrong length or anything but lowercase hex.
export function parseDigest(text, expectedTag) {
  if (!Object.hasOwn(HEX, expectedTag)) throw new Error('parseDigest: the tag must be git-tree, jcs-sha256 or raw-sha256')
  const prefix = `${expectedTag}:`
  const hex = typeof text === 'string' && text.startsWith(prefix) ? text.slice(prefix.length) : ''
  if (!HEX[expectedTag].test(hex)) throw new Error(`parseDigest: not a ${expectedTag} digest`)
  return hex
}

// git's location variables. A project's .claude settings env reaches the hooks and scripts, and with one of these set git answers for another repo.
const GIT_LOCATION_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_CEILING_DIRECTORIES']

// A copy of the process env without them, in any letter case (Windows reads Git_Dir as GIT_DIR): what every git call here runs with.
export const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !GIT_LOCATION_VARS.includes(key.toUpperCase())))

// Git Bash makes a file named nul from `2>nul`, a slip for `2>/dev/null`. On Windows no program can read it by that name and git cannot store it, so
// there git add leaves it out, at any depth and in any letter case.
const NUL_PATHSPECS = process.platform === 'win32' ? [':(exclude,icase,glob)**/nul'] : []

// core.safecrlf is off because git add would else refuse a file whose line ends it changes; it does not change what git stores.
function git(dir, args, env = {}, timeout = GIT_TIMEOUT_MS) {
  try {
    return execFileSync('git', ['-C', dir, '-c', 'core.safecrlf=false', ...args], {
      encoding: 'utf8', env: { ...gitEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout, windowsHide: true,
    }).trim()
  } catch (err) {
    throw new Error(`treeId: git ${args[0]} failed`, { cause: err })
  }
}

// The tree of the checkout that holds dir: with { from: 'worktree' } as `git add -A` would stage it (.gitignore honoured), with
// { from: 'index' } as staged. It works on a copy of the real index in a temp folder, which keeps the index's stat data, so the user's index, HEAD and refs
// stay as they were; git writes the blob and tree objects into the repository's object store. Throws on any git error, and when its git
// calls together run past timeout (ms, default GIT_TIMEOUT_MS for each call). exclude is git pathspecs that are left unstaged: what a path
// under one of them holds is not read again, so the tree keeps what the index holds there (nothing, for an untracked path).
// The copy is given the index's own time, rounded down to the second, since a file copy keeps the time on Windows and gets a new one elsewhere: git reads
// a file with unchanged stat data again only when it is not older than the index, so a newer copy hides a change made in the second the index was written.
export function treeId(dir, { from = 'worktree', timeout, exclude = [] } = {}) {
  if (!TREE_SOURCES.includes(from)) throw new Error('treeId: from must be worktree or index')
  const deadline = timeout === undefined ? null : performance.now() + timeout
  const left = () => (deadline === null ? GIT_TIMEOUT_MS : timeLeft(deadline))
  const realIndex = resolve(dir, git(dir, ['rev-parse', '--git-path', 'index'], {}, left())) // a linked worktree's index is not under dir/.git
  const tmp = mkdtempSync(join(tmpdir(), 'st-digest-'))
  try {
    const env = { GIT_INDEX_FILE: join(tmp, 'index') }
    const stat = statSync(realIndex, { bigint: true, throwIfNoEntry: false }) // before the copy: an index replaced in between can only look older
    if (stat !== undefined) { // none before the first commit: start empty
      copyFileSync(realIndex, env.GIT_INDEX_FILE)
      const second = Math.floor(Number(stat.mtimeMs) / SECOND_MS) // from the bigint: mtimeMs as a float can itself round up to the next second
      utimesSync(env.GIT_INDEX_FILE, second, second)
    }
    if (from === 'worktree') git(dir, ['add', '-A', '--', ':/', ...NUL_PATHSPECS, ...exclude], env, left())
    const tree = git(dir, ['write-tree'], env, left())
    if (!HEX['git-tree'].test(tree)) throw new Error('treeId: git write-tree gave no tree id')
    return `git-tree:${tree}`
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

// J-<UTC time, compact ISO with no colon, so it is a valid folder name on Windows>-<6 hex>, such as J-20261220T144700Z-a1b2c3.
export function jobId(now = new Date(), rand = randomBytes(3)) {
  const id = `J-${now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}-${Buffer.from(rand).toString('hex')}`
  if (!JOB.test(id)) throw new Error('jobId: the time or random bytes give no job id')
  return id
}

// A requirement (R<n>) or slice (S<n>) ID inside a job, n from 1 with no leading zero: J-…/R1.
export function qualify(job, local) {
  if (typeof job !== 'string' || !JOB.test(job)) throw new Error('qualify: not a job id')
  if (typeof local !== 'string' || !LOCAL.test(local)) throw new Error('qualify: the local id must be R<n> or S<n>, n from 1')
  return `${job}/${local}`
}

export function parseId(id) {
  const match = typeof id === 'string' ? QUALIFIED.exec(id) : null
  if (match === null) throw new Error('parseId: not a J-…/R<n> or J-…/S<n> id')
  return { job: match[1], local: match[2] }
}
