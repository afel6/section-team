// A packet: the files of one slice as git stores them, written out for a reviewer and for the slice's checks, with a manifest record
// and one receipt record per check. It lives in <project>/.team/tmp/<job>/<slice>/: packet/ holds the files, manifest.json the
// manifest, build.json what one build of it took and found (its time and labels, which are no part of the manifest or its id),
// checks/<n>.out a check's output and checks/<n>.json its receipt; an empty file cleared says that the files in packet/ were removed when its
// review ended. The packet ID is `<tree> <manifest id>`.
// Imports node builtins and ./digest.mjs only, so it ships with digest.mjs (and what digest.mjs imports) and no hook code.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { performance } from 'node:perf_hooks'
import { canonicalJson, gitEnv, jobId, parseDigest, qualify, recordDigest, treeId } from './digest.mjs'

// Never in a packet, at any depth and in any letter case: agent instruction files, section-team's own folders and the kit's records.
export const EXCLUDE = Object.freeze(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude', '.team', '.kit'])
// The git pathspecs of a tree's files that a packet holds: everything but EXCLUDE.
export const PATHSPECS = Object.freeze(['.', ...EXCLUDE.map(name => `:(exclude,icase,glob)**/${name}${name.startsWith('.') ? '/**' : ''}`)])
// The packets' own folder, <project>/.team/tmp/. Each packet there is a copy of the checkout, so every tree taken of a checkout (here, for a job card,
// in the hand-back record and in the kit's stop gate) leaves the folder out by this pathspec: hashed again, the copies would cost each later tree the
// time of another checkout. Git's own ignore rules do not see to that: with .team/keep-in-git, and in a checkout only the kit runs in, .team/ is not ignored.
export const PACKET_AREA_PATHSPEC = ':(exclude,icase,glob)**/.team/tmp/**'
export const PACKET_FOLDER = 'packet'
export const CLEARED = 'cleared' // the file beside a packet's manifest.json that says its files were removed
const KEEP_MS = 24 * 60 * 60_000 // how long the files of a packet whose review never ended are kept
export const WARN_LINES = 1500
export const WARN_TOKENS = 60_000
const BYTES_PER_TOKEN = 4
const GIT_TIMEOUT_MS = 120_000
const GIT_LINE_MAX = 200 // the most characters of git's own text that an error repeats
export const CHECK_TIMEOUT_MS = 10 * 60_000
export const OUTPUT_MAX_BYTES = 256 * 1024 * 1024 // git's own output; a check's output goes to files and has no cap
const CHUNK_BYTES = 1024 * 1024
const SHA1_HEX_LENGTH = 40
const GITLINK_MODE = '160000' // a submodule entry: a commit, not a file
export const GIT_FATAL_STATUS = 128 // git's exit status for "not a git repository" and its other fatal errors

// An error with a short code (git_missing, not_a_repo, git_failed, tar_missing, tar_failed, check_failed_to_start, bad_input, and no_card and
// card_unreadable from scripts/packet.mjs) and a one-line message. A message names a path only where git's own reason does (the path it stopped at),
// where git gives no checkout though a .git entry is there (the folder of that entry) and where a job folder is a link (that job folder); a GAP record
// holds the code alone.
export class PacketError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.code = code
  }
}

// The codes of a build that failed for a reason outside its job: git or tar missing or failing, a system error (E…), Node's own (ERR_…) and unexpected.
// Only these let a reviewer start without a packet, so the list is closed: a mistyped check, folder or card, which anybody can write, is none of them.
const OUTSIDE_FAILURE = /^(?:git_missing|git_failed|tar_missing|tar_failed|unexpected|E[A-Z0-9_]+)$/
export const isOutsideFailure = code => typeof code === 'string' && OUTSIDE_FAILURE.test(code)
export const OUTSIDE_GIT = 'the folder is not inside a git checkout; outside git, start the reviewer without a Packet line'

// Runs cmd and gives its result; an error's code and message name cmd, also when program, the full path to start for it, is given, and the message has
// git's own reason.
function run(cmd, args, what, { program = cmd, ...opts } = {}, okStatus = [0]) {
  const result = spawnSync(program, args, { encoding: 'utf8', env: gitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: OUTPUT_MAX_BYTES, windowsHide: true, ...opts })
  if (result.error?.code === 'ENOENT') throw new PacketError(`${cmd}_missing`, `${cmd} was not found; install it or put it on PATH`, { cause: result.error })
  if (result.error) throw new PacketError(`${cmd}_failed`, `${what} did not finish (${result.error.code})`, { cause: result.error })
  const reason = cmd === 'git' ? gitReason(result.stderr, GIT_ERROR) : ''
  if (!okStatus.includes(result.status)) throw new PacketError(`${cmd}_failed`, withReason(`${what} failed with exit ${result.status}`, reason))
  return result
}
const git = (top, args, opts, okStatus) => run('git', ['-C', top, ...args], `git ${args.find(arg => /^[a-z][a-z-]*$/.test(arg))}`, opts, okStatus)

// Whether dir has a .git entry. A file has none, which some Node versions say with ENOTDIR, also with throwIfNoEntry: false.
function hasGit(dir) {
  try {
    return statSync(join(dir, '.git'), { throwIfNoEntry: false }) !== undefined
  } catch (err) {
    if (err?.code === 'ENOTDIR') return false
    throw err
  }
}

// The checkout that holds dir: the nearest folder up from it with a .git entry (a folder, or a file in a linked worktree), which is where
// scripts/packet.mjs puts its packets; null when there is none. Throws when a folder on the way cannot be read.
export function checkoutAbove(dir) {
  for (let at = dir; ; at = dirname(at)) {
    if (hasGit(at)) return at
    if (dirname(at) === at) return null
  }
}

// The checkout that holds dir by its path as written or, since a link can lead into one, by its real path; null when neither does.
export function checkoutOf(dir) {
  const written = checkoutAbove(dir)
  if (written !== null) return written
  let real
  try {
    real = realpathSync.native(dir)
  } catch {
    return null // no such folder, or one that cannot be read
  }
  return checkoutAbove(real)
}

export const PACKET_FORMAT = 'Packet: <packet folder> git-tree:<hex> jcs-sha256:<hex>'
export const NO_LINE = 'no line of the reviewer prompt gives its packet'
const NOT_EXACT = 'a Packet line of the reviewer prompt is not in the exact form (outside git, leave the line out)'
// What a line that is meant to cite a packet holds, whatever its form.
const LINE_PARTS = [/Packet:/, /git-tree:[0-9a-f]/i, /jcs-sha256:[0-9a-f]/i]
// The two forms of a prompt's Packet line, each also after a list bullet, in backticks and with its path in quotes: a packet, or the GAP record of the
// build that gave none.
const PACKET_LINE = /^(?:[-*+•] +)?(`?)Packet: (["']?)(?<folder>[^\s`"'].*)\2 (?<tree>git-tree:\S+) (?<id>jcs-sha256:\S+)\1$/u
const GAP_LINE = /^(?:[-*+•] +)?(`?)Packet: none (["']?)(?<gap>.+)\2 (?<id>jcs-sha256:\S+)\1$/u

// Whether text is a digest with this tag, as digest.mjs writes one.
function isDigest(text, tag) {
  try {
    parseDigest(text, tag)
    return true
  } catch {
    return false
  }
}

// What one line cites, { folder, tree, id } or { gap, id }, or null when it is in neither form.
function lineCitation(line) {
  const packet = PACKET_LINE.exec(line)?.groups
  if (packet !== undefined && isDigest(packet.tree, 'git-tree') && isDigest(packet.id, 'jcs-sha256')) return { ...packet }
  const none = GAP_LINE.exec(line)?.groups
  return none !== undefined && isDigest(none.id, 'jcs-sha256') ? { ...none } : null
}

// What the prompt's one Packet line cites, a packet { folder, tree, id } or the GAP record of a failed build { gap, id }, or the { reason } it has none. Only
// lines in one of the two forms count, so a sentence that begins with `Packet:` is none. Where none counts, one with all LINE_PARTS is told to be not exact.
export function citationIn(prompt) {
  const lines = typeof prompt === 'string' ? prompt.split(/\r?\n/) : []
  const cited = lines.map(lineCitation).filter(line => line !== null)
  if (cited.length === 0) return { reason: lines.some(line => LINE_PARTS.every(part => part.test(line))) ? NOT_EXACT : NO_LINE }
  if (cited.length > 1) return { reason: `the reviewer prompt has ${cited.length} Packet lines, not one` }
  return isAbsolute(cited[0].folder ?? cited[0].gap) ? cited[0] : { reason: 'the Packet line gives a relative path' }
}

// Text without the characters that move the cursor, turn the text after them around or show nothing: each becomes a ?.
const printable = text => text.replace(/[\p{Cc}\p{Cf}]/gu, '?')
const GIT_ERROR = /^(?:error|fatal): .*/m
// Git's reason in what it wrote on stderr: its first line that starts as told, else all of it on one line, cut at GIT_LINE_MAX characters; '' for no text.
function gitReason(stderr, start) {
  const text = String(stderr ?? '')
  return [...printable(start.exec(text)?.[0] ?? text.trim().replace(/\s+/g, ' '))].slice(0, GIT_LINE_MAX).join('')
}
const withReason = (message, reason) => (reason === '' ? message : `${message}: ${reason}`)

// The one-line message for a folder git gives no checkout for, with exit GIT_FATAL_STATUS and this stderr, though a .git entry lies above it (another
// owner's repository, a damaged one, or a folder that is not there): git's first fatal: line and the folder that holds the entry. null when none does,
// so the folder is outside git.
export function checkoutRefused(dir, stderr) {
  const checkout = checkoutOf(resolve(dir))
  if (checkout === null) return null
  return withReason(`git gave no checkout for this folder, though ${printable(checkout)} holds a .git`, gitReason(stderr, /^fatal: .*/m))
}

// The top folder of the checkout that holds dir. A missing git is told by spawn's ENOENT, a folder git gives no checkout for by git's exit status.
export function projectTop(dir) {
  const result = git(dir, ['rev-parse', '--show-toplevel'], {}, [0, GIT_FATAL_STATUS])
  if (result.status === 0) return result.stdout.trim()
  const refused = checkoutRefused(dir, result.stderr)
  if (refused !== null) throw new PacketError('git_failed', refused)
  throw new PacketError('not_a_repo', OUTSIDE_GIT)
}

// The tree of the commit HEAD names in the checkout that holds dir, or null when there is no commit yet or git cannot tell.
export function headTree(dir) {
  try {
    return `git-tree:${git(dir, ['rev-parse', 'HEAD^{tree}']).stdout.trim()}`
  } catch {
    return null
  }
}

// The one-line message for treeId's error, with the reason when there is one: the time was up, or git's first error: or fatal: line, else its whole
// text, which names the path git stopped at.
export function treeFailure(err) {
  const reason = err?.cause?.code === 'ETIMEDOUT' ? 'ran out of time' : gitReason(err?.cause?.stderr, GIT_ERROR)
  return withReason('git could not record the checkout as a tree', reason)
}

// The checkout's tree with the repository's own line-ending settings (digest.mjs's treeId): what a hand-back is compared with.
function snapshot(top) {
  try {
    return treeId(top, { timeout: GIT_TIMEOUT_MS, exclude: [PACKET_AREA_PATHSPEC] })
  } catch (err) {
    throw new PacketError('git_failed', treeFailure(err), { cause: err })
  }
}

// The git arguments that print the raw diff between two trees under the packet's pathspecs. ls-tree takes no pathspec magic, so a tree's files are
// listed as a diff from the empty tree; -z keeps every path as it is, and --ignore-submodules=none every gitlink, whatever .gitmodules says of it.
export const treeDiffArgs = (from, to) => ['diff-tree', '-r', '-z', '--no-renames', '--ignore-submodules=none', from, to, '--', ...PATHSPECS]
// The hash of the repository an object id is from, told by the id's length.
const algorithmOf = hex => (hex.length === SHA1_HEX_LENGTH ? 'sha1' : 'sha256')
// The id of the tree with no file in the repository hex is an object id of, worked out without git, which knows it in every repository.
export const emptyTree = hex => createHash(algorithmOf(hex)).update('tree 0\0').digest('hex')

// The files of that raw diff, each { path, mode, blob, status } of the second tree (blob is the all-zero id when the path is not in it,
// status D); a gitlink (a nested repository's commit, not a file) in either tree is left out. With gitlinks: true, those rows alone.
export function parseTreeDiff(stdout, { gitlinks = false } = {}) {
  const fields = stdout.split('\0')
  const files = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [srcMode, mode, , blob, status] = fields[i].slice(1).split(' ') // ":<src mode> <mode> <src blob> <blob> <status>"
    const isGitlink = srcMode === GITLINK_MODE || mode === GITLINK_MODE
    if (isGitlink === gitlinks) files.push({ path: fields[i + 1], mode, blob, status })
  }
  return files
}

// The tree's files minus the exclusions, in git's order, each {path, mode, blob}, as a diff from the empty tree under the pathspecs
// git archive gets.
function listFiles(top, hex) {
  return parseTreeDiff(git(top, treeDiffArgs(emptyTree(hex), hex)).stdout).map(({ path, mode, blob }) => ({ path, mode, blob }))
}

// The tar to start. On Windows it is the one Git ships, <Git>/usr/bin/tar.exe (git --exec-path is <Git>/<mingw64>/libexec/git-core), by its full
// path: the tar of Windows, first on PATH outside Git Bash, garbles a name that is not ASCII. A Git that ships none leaves it to PATH.
function tarProgram() {
  if (process.platform !== 'win32') return 'tar'
  const shipped = join(run('git', ['--exec-path'], 'git --exec-path').stdout.trim(), '..', '..', '..', 'usr', 'bin', 'tar.exe')
  return existsSync(shipped) ? shipped : 'tar'
}

// git archive pinned to core.autocrlf=false and core.eol=lf (which a text attribute with no eol takes), so that only an explicit eol=crlf changes a
// file's bytes, unpacked by tar into dir. The archive file sits beside dir and tar gets it by a relative name, since GNU tar reads a name with a
// drive colon as a remote host. The MSYS tar Git for Windows ships writes a stored symlink as a real one only with winsymlinks:native in MSYS and
// fails on it otherwise; other tars ignore MSYS. An archive that fails is tried once more without the content of Git LFS files, which may be nowhere on
// this machine: true when the packet comes from that second try and holds their pointers.
function extract(top, hex, sliceDir, dir) {
  const archive = join(sliceDir, 'packet.tar')
  const args = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=tar', `--output=${archive}`, hex, '--', ...PATHSPECS]
  const tarEnv = { ...gitEnv(), MSYS: [process.env.MSYS, 'winsymlinks:native'].filter(Boolean).join(' ') }
  let pointers = false
  try {
    try {
      git(top, args)
    } catch {
      git(top, args, { env: { ...gitEnv(), GIT_LFS_SKIP_SMUDGE: '1' } })
      pointers = true
    }
    run('tar', ['-x', '-f', '../packet.tar'], 'tar', { program: tarProgram(), cwd: dir, env: tarEnv })
  } finally {
    rmSync(archive, { force: true })
  }
  return pointers
}

// A link's target text as bytes, or null when Node cannot read it: the tar of Git for Windows writes a link in another form when its target is not there,
// and Node with libuv below 1.52 gives EINVAL for that form.
function targetOf(file) {
  try {
    return readlinkSync(file, { encoding: 'buffer' })
  } catch (err) {
    if (err?.code !== 'EINVAL') throw err
    return null
  }
}

const LFS_POINTER = 'version https://git-lfs.github.com/spec/v1'
// A written file's size, git blob id (what git hash-object --no-filters gives), read a chunk at a time, and whether it is a Git LFS pointer. A symlink's
// blob is its target text, as git stores mode 120000, so a link is never followed; one that Node cannot read has no blob.
function blobOf(file, link, algorithm) {
  const target = link ? targetOf(file) : null
  if (link && target === null) return { size: 0, blob: null, isPointer: false }
  const size = link ? target.length : statSync(file).size
  const hash = createHash(algorithm).update(`blob ${size}\0`)
  let start = null
  const add = chunk => {
    start ??= chunk.toString('latin1', 0, LFS_POINTER.length)
    hash.update(chunk)
  }
  if (link) hash.update(target)
  else eachChunk(file, add)
  return { size, blob: hash.digest('hex'), isPointer: start === LFS_POINTER }
}

// Whether the link at file leads where the target git stored in blob does, by the two texts alone: nothing follows the link. On Windows tar writes a target
// that is there in Windows' own way (sub\in.txt for ./sub/in.txt), so its bytes differ from git's; elsewhere it writes the bytes git stored. A target that
// runs through another link it writes as the place that one leads to, so such a link keeps its label though it is as git has it.
function isSameTarget(top, file, blob) {
  if (process.platform !== 'win32') return false
  const leadsTo = target => resolve(dirname(file), target)
  return leadsTo(readlinkSync(file)) === leadsTo(git(top, ['cat-file', 'blob', blob]).stdout)
}

// The files below a folder as directory entries. A link is one entry and is never followed, which Node's own recursive listing does: a link to a folder
// above it would be walked again and again, and one that leads out of the packet would list files that are not in it.
const filesBelow = at => readdirSync(at, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? filesBelow(join(at, entry.name)) : [entry]))

// Each written file's blob against the tree's, and the two file sets. Gives labels, never an error: packet_bytes_mismatch (an eol attribute, a file the
// tree lacks, a link that Node cannot read) or packet_file_missing (export-ignore, or a Git LFS pointer that extract could get no content for).
function verify(top, dir, files, algorithm, pointers) {
  const want = new Map(files.map(file => [file.path, file.blob]))
  const written = filesBelow(dir)
    .map(entry => ({ path: relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'), link: entry.isSymbolicLink() }))
  const labels = []
  let bytes = 0
  for (const { path, link } of written) {
    const file = join(dir, path)
    const stored = want.get(path)
    const { size, blob, isPointer } = blobOf(file, link, algorithm)
    const isComparable = link && blob !== null && stored !== undefined
    bytes += size
    if (pointers && isPointer) labels.push({ label: 'packet_file_missing', path })
    else if (stored !== blob && !(isComparable && isSameTarget(top, file, stored))) labels.push({ label: 'packet_bytes_mismatch', path })
  }
  const present = new Set(written.map(file => file.path))
  for (const file of files) if (!present.has(file.path)) labels.push({ label: 'packet_file_missing', path: file.path })
  return { labels, bytes }
}

// Lines added plus lines deleted from base to tree in the files a packet holds; a binary file counts 0. Null when git cannot give the base tree,
// such as one this repository does not have.
function changedLines(top, base, hex) {
  const { status, stdout } = git(top, ['diff', '--numstat', '--ignore-submodules=all', `${base}^{tree}`, hex, '--', ...PATHSPECS], {}, [0, GIT_FATAL_STATUS])
  if (status !== 0) return null
  return stdout.split('\n').filter(Boolean)
    .reduce((sum, line) => sum + line.split('\t', 2).reduce((n, count) => n + (count === '-' ? 0 : Number(count)), 0), 0)
}

function gitInfo(top) {
  const version = run('git', ['--version'], 'git --version').stdout.trim().replace(/^git version /, '')
  const autocrlf = git(top, ['config', '--get', 'core.autocrlf'], {}, [0, 1])
  return { version, autocrlf: autocrlf.status === 0 ? autocrlf.stdout.trim() : null }
}

const writeRecord = (file, body) => {
  const record = { ...body, id: recordDigest(body) }
  writeFileSync(file, `${canonicalJson(record)}\n`)
  return record
}

function checkList(checks) {
  if (!Array.isArray(checks)) throw new PacketError('bad_input', 'checks must be a list of {cmd, args}')
  const isText = value => typeof value === 'string' && !value.includes('\0') // no command line can hold a NUL
  return checks.map(check => {
    const ok = isText(check?.cmd) && check.cmd !== '' && Array.isArray(check.args) && check.args.every(isText)
    if (!ok) throw new PacketError('bad_input', 'each check needs a command and a list of string arguments')
    return { cmd: check.cmd, args: [...check.args] }
  })
}

// Calls fn with the file's bytes in order, a chunk at a time, so a file of any size can be read.
function eachChunk(file, fn) {
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES)
    for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer)) fn(buffer.subarray(0, n))
  } finally {
    closeSync(fd)
  }
}

// spawnSync with stdout written to outFile and stderr to errFile, so no buffer caps the output.
function spawnToFiles(cmd, args, opts, outFile, errFile) {
  const outFd = openSync(outFile, 'w')
  try {
    const errFd = openSync(errFile, 'w')
    try {
      return spawnSync(cmd, args, { ...opts, shell: false, stdio: ['ignore', outFd, errFd], windowsHide: true })
    } finally {
      closeSync(errFd)
    }
  } finally {
    closeSync(outFd)
  }
}

// Appends errFile to outFile and gives the raw digest (rawDigest's raw-sha256:<hex>) of outFile's bytes then, hashed chunk by chunk.
function joinOutput(outFile, errFile) {
  const hash = createHash('sha256')
  eachChunk(outFile, chunk => hash.update(chunk))
  eachChunk(errFile, chunk => {
    hash.update(chunk)
    appendFileSync(outFile, chunk)
  })
  return `raw-sha256:${hash.digest('hex')}`
}

// Runs one check in the packet folder with no shell; its stdout then stderr bytes go to checks/<n>.out unchanged, at any size. A
// timeout gives a receipt with the signal; a check that cannot start at all throws.
function runCheck({ top, sliceDir, dir, tree, packet, timeoutMs, clock }, { cmd, args }, n) {
  const outFile = join(sliceDir, 'checks', `${n}.out`)
  const errFile = join(sliceDir, 'checks', `${n}.err`)
  try {
    const start = clock()
    const result = spawnToFiles(cmd, args, { cwd: dir, timeout: timeoutMs }, outFile, errFile)
    const ms = Math.round(clock() - start)
    if (result.error && result.error.code !== 'ETIMEDOUT') {
      throw new PacketError('check_failed_to_start', `check ${n} could not run (${result.error.code})`, { cause: result.error })
    }
    const receipt = {
      check: n, cmd: [cmd, ...args], exit: result.status, signal: result.signal, out: joinOutput(outFile, errFile),
      out_path: relative(top, outFile).split(sep).join('/'), ms, tree, packet,
    }
    return writeRecord(join(sliceDir, 'checks', `${n}.json`), receipt)
  } finally {
    rmSync(errFile, { force: true })
  }
}

// Whether path is a packet's folder: <area>/.team/tmp/<job>/<slice>/packet with a manifest.json beside it, where neither the packet, the slice nor the job
// is a link (.team/ may be one).
function isPacketFolder(path) {
  const [team, tmp, job, slice, name] = path.split(sep).slice(-5)
  if (name !== PACKET_FOLDER || team !== '.team' || tmp !== 'tmp') return false
  try {
    qualify(job, slice)
    return [path, join(path, '..'), join(path, '..', '..')].every(dir => lstatSync(dir).isDirectory()) && existsSync(join(path, '..', 'manifest.json'))
  } catch {
    return false // no job or slice ID, or a folder that is not there
  }
}

const entriesIn = dir => {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return [] // no such folder, or one that cannot be read
  }
}

// Empties a packet nobody needs any more, since it is a copy of the whole checkout: an empty file `cleared` goes beside its manifest.json first, so a
// run stopped half way shows and the packet is cited no more, then all that is inside packet/. The folder and the records beside it stay: the kit's
// receipt and gate read them. A link goes and its target stays, a folder that is no packet's is not touched, and a part that cannot be removed is no
// error. Two runs at once on one packet do no harm. Once performance.now() is past until the rest stays, for the next build.
export function emptyPacket(dir, until = Infinity) {
  const path = resolve(dir)
  if (!isPacketFolder(path)) return
  try {
    writeFileSync(join(path, '..', CLEARED), '', { flag: 'wx' }) // wx: a file of that name is left as it is, and a link is not written through
  } catch (err) {
    if (err?.code !== 'EEXIST') return
  }
  removeIn(path, until)
}

// Removes path, a link and not its target; what cannot be removed, such as a file in use, stays.
function tryRemove(path) {
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    // the next build tries again
  }
}

// Removes what is in dir, with a time limit one entry at a time, since a single rmSync of a large folder runs to its end.
function removeIn(dir, until) {
  for (const entry of entriesIn(dir)) {
    const path = join(dir, entry.name)
    if (until !== Infinity && entry.isDirectory()) removeIn(path, until)
    if (performance.now() > until) return
    tryRemove(path)
  }
}

const foldersIn = dir => entriesIn(dir).filter(entry => entry.isDirectory()).map(entry => entry.name)
// Whether a packet's copy is over: its emptying has begun, or its manifest was written more than KEEP_MS ago. A slice folder with no manifest has none.
function isOver(sliceDir) {
  try {
    const { mtimeMs } = statSync(join(sliceDir, 'manifest.json'))
    return existsSync(join(sliceDir, CLEARED)) || Date.now() - mtimeMs > KEEP_MS
  } catch {
    return false
  }
}
// Whether the folder of job/slice in area is what a build that was stopped left more than KEEP_MS ago: it has no manifest, the last thing a copy gets.
function isStopped(area, job, slice) {
  const sliceDir = join(area, job, slice)
  try {
    qualify(job, slice)
    return lstatSync(join(sliceDir, 'manifest.json'), { throwIfNoEntry: false }) === undefined && Date.now() - statSync(sliceDir).mtimeMs > KEEP_MS
  } catch {
    return false // no job or slice ID, or a folder that cannot be read
  }
}
// Empties the packets in area that are over and removes the slice folders of stopped builds, the slice folder own left out: what a review that never
// ended, a hook stopped half way or a build stopped half way left. foldersIn gives no link, so nothing behind one is removed.
function emptyOver(area, own) {
  for (const job of foldersIn(area)) {
    for (const slice of foldersIn(join(area, job))) {
      const sliceDir = join(area, job, slice)
      if (sliceDir === own) continue
      if (isOver(sliceDir)) emptyPacket(join(sliceDir, PACKET_FOLDER))
      else if (isStopped(area, job, slice)) tryRemove(sliceDir)
    }
  }
}

// What the packets' folder gets: a .gitignore that hides all of it, since not every checkout has .team/ in its exclude file, and an .ignore that undoes this
// for ripgrep, which obeys a .gitignore in every folder below it: a reviewer's search of its packet would find nothing. Git does not read an .ignore.
const AREA_FILES = Object.entries({ '.gitignore': '*\n', '.ignore': '!*\n' })

// Writes AREA_FILES. One that is there stays, and none goes through a link, .team/ or .team/tmp/, where it would hide somebody's own folder.
function ignoreArea(area) {
  for (const [name, text] of AREA_FILES) {
    try {
      if (![dirname(area), area].some(path => lstatSync(path).isSymbolicLink())) writeFileSync(join(area, name), text, { flag: 'wx' })
    } catch {
      // it has one, or it cannot be written: the packet is as good without it
    }
  }
}

// Builds the packet of the checkout that holds repo for job/slice (a new job ID when none is given), replacing an earlier build of
// that slice, then runs the checks. The packets of other slices that are over are emptied first. A job folder that is a link or junction is
// refused before anything is removed: the earlier build would be removed behind it, where any folder can lie. An error before the earlier build is
// replaced leaves it as it is, with its receipts.
// baseTree (git-tree:…) gives the changed-line count, null without one; card is the jcs-sha256 id of the job card
// the packet is built for. build_ms is the build's time before the checks, read from clock (milliseconds). It and the labels
// (packet_bytes_mismatch, packet_file_missing, base_tree_missing), which never stop the build, go into build.json, so one tree gives one
// manifest id.
export function buildPacket(repo, { job = jobId(), slice = 'S1', baseTree = null, card = null, checks = [], timeoutMs = CHECK_TIMEOUT_MS, clock = () => performance.now() } = {}) {
  try {
    qualify(job, slice)
    if (baseTree !== null) parseDigest(baseTree, 'git-tree')
    if (card !== null) parseDigest(card, 'jcs-sha256')
  } catch (err) {
    throw new PacketError('bad_input', 'the job must be a J-<UTC>-<6 hex> id, the slice S<n>, a base tree git-tree:<hex> and a card jcs-sha256:<hex>', { cause: err })
  }
  const commands = checkList(checks)
  const start = clock()
  const top = projectTop(repo)
  const area = join(top, '.team', 'tmp')
  const isLink = lstatSync(join(area, job), { throwIfNoEntry: false })?.isSymbolicLink()
  if (isLink) throw new PacketError('bad_input', `the job folder .team/tmp/${job} is a link; remove the link or use another job ID`)
  const sliceDir = join(area, job, slice)
  emptyOver(area, sliceDir)
  const tree = snapshot(top)
  const hex = parseDigest(tree, 'git-tree')
  const files = listFiles(top, hex)
  rmSync(sliceDir, { recursive: true, force: true })
  try {
    return fillSlice({ top, area, sliceDir, job, slice, tree, hex, files, baseTree, card, commands, timeoutMs, clock, start })
  } catch (err) {
    tryRemove(sliceDir)
    throw err
  }
}

// The part of buildPacket after the earlier build of the slice is gone: what it writes goes again when it throws.
function fillSlice({ top, area, sliceDir, job, slice, tree, hex, files, baseTree, card, commands, timeoutMs, clock, start }) {
  const dir = join(sliceDir, PACKET_FOLDER)
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(sliceDir, 'checks'))
  ignoreArea(area)
  const pointers = files.length > 0 && extract(top, hex, sliceDir, dir) // git archive refuses a pathspec that matches no file
  const { labels: fileLabels, bytes } = verify(top, dir, files, algorithmOf(hex), pointers)
  const changed = baseTree === null ? null : changedLines(top, parseDigest(baseTree, 'git-tree'), hex)
  const labels = baseTree !== null && changed === null ? [...fileLabels, { label: 'base_tree_missing', path: null }] : fileLabels
  const tokens = Math.floor(bytes / BYTES_PER_TOKEN)
  const manifest = {
    v: 1, kind: 'packet', job, slice, tree, base_tree: baseTree, git: gitInfo(top), files, exclude: [...EXCLUDE], checks: commands,
    card, size: { changed_lines: changed, tokens_est: tokens, warn: (changed ?? 0) >= WARN_LINES || tokens >= WARN_TOKENS },
  }
  const { id } = writeRecord(join(sliceDir, 'manifest.json'), manifest)
  const buildMs = Math.round(clock() - start)
  writeRecord(join(sliceDir, 'build.json'), { v: 1, kind: 'packet-build', packet: id, tree, build_ms: buildMs, labels })
  const context = { top, sliceDir, dir, tree, packet: id, timeoutMs, clock }
  const receipts = commands.map((check, i) => runCheck(context, check, i + 1))
  return { manifest, id, packet: `${tree} ${id}`, dir, labels, build_ms: buildMs, receipts }
}

// Compares the checkout's tree now with the packet's: a label, never an error, when it changed.
export function handback(repo, packet) {
  try {
    parseDigest(packet?.tree, 'git-tree')
  } catch (err) {
    throw new PacketError('bad_input', 'the packet has no git-tree:<hex> tree', { cause: err })
  }
  const treeNow = snapshot(projectTop(repo))
  return { label: treeNow === packet.tree ? 'ok' : 'packet_tree_mismatch', tree_now: treeNow }
}
