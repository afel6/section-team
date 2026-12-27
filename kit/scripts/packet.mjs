#!/usr/bin/env node
// Builds a slice's packet, or compares a hand-back's checkout with a packet's tree, and prints the result as JSON on stdout.
//   node scripts/packet.mjs build [<dir>] [--card C-<12 hex> | [--job J-…] [--slice S<n>] [--base-tree git-tree:…]] [--check '["cmd","arg",…]']…
//   node scripts/packet.mjs handback <dir> <manifest.json>
// --card takes the job, slice and base tree of a job card (~/.claude/section-team/cards/made/); outside the checkout the card was made for there is no
// base. With neither --card nor --base-tree the base is the start tree of the kit's run in that checkout (<project>/.kit/run.json), when there is one.
// A build with no base of a checkout that is as HEAD has it says so in one line on stderr, with exit 0: its reviewer has no diff to grade.
// A changed tree at hand-back is a label with exit 0. Any other failure prints one line on stderr, writes a GAP record to
// .team/gaps/packet/ in the checkout it ran for, found from its .git and not by git, which may be what failed, and exits 1. When a build failed for a
// reason outside its job, the line ends with the Packet line that starts the reviewer without a packet: it names that record.
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { canonicalJson, parseDigest, parseId, recordDigest, verifyRecord } from '../hooks/lib/digest.mjs'
import { OUTSIDE_GIT, PacketError, buildPacket, checkoutOf, handback, headTree, isOutsideFailure, projectTop } from '../hooks/lib/packet.mjs'
import { projectDirOf } from '../hooks/lib/paths.mjs'
import { placeOf } from '../hooks/lib/project-settings.mjs'

const USAGE = 'usage: packet build [<dir>] [--card C-<12 hex> | [--job J-…] [--slice S<n>] [--base-tree git-tree:…]] [--check \'["cmd","arg"]\']… | packet handback <dir> <manifest.json>'
const OPTIONS = { card: { type: 'string' }, job: { type: 'string' }, slice: { type: 'string' }, 'base-tree': { type: 'string' }, check: { type: 'string', multiple: true } }

const CARD_REF = /^C-[0-9a-f]{12}$/
const CITE_PROJECT = 'the folder is not inside a git checkout, but the project is: build the packet of the project\'s checkout'
  + ' and cite that one in the reviewer prompt'
const OR_CITE_PROJECT = 'when the project is a git checkout, build the packet of that checkout and cite it instead'
const NOTHING_TO_REVIEW = 'the checkout is as HEAD has it, so with no base there is nothing to review; if the work is committed already, build again with'
  + ' --base-tree git-tree:<hex> and no --card: the tree the work started from (git rev-parse "<commit>^{tree}")'

const parseCheck = text => {
  let argv
  try {
    argv = JSON.parse(text)
  } catch {
    throw new PacketError('bad_input', 'a --check must be a JSON list of strings')
  }
  if (!Array.isArray(argv) || argv.length === 0) throw new PacketError('bad_input', 'a --check must be a JSON list of strings')
  return { cmd: argv[0], args: argv.slice(1) }
}

const readManifest = file => {
  const text = readFileSync(file, 'utf8')
  try {
    return JSON.parse(text)
  } catch {
    throw new PacketError('bad_input', 'the manifest file is not JSON')
  }
}

// Whether a card's checkout is this one, by their real paths; false for a card that names none and for a checkout that is gone.
function isCheckout(checkout, top) {
  try {
    return relative(realpathSync.native(checkout), realpathSync.native(top)) === ''
  } catch {
    return false
  }
}

// The packet options a made job card gives a build in dir: { job, slice, baseTree, card }. checkout, which the card's file holds beside the card, is no
// part of the card's id. The base tree is the one the card's checkout started from and says nothing about another, a linked worktree of the same
// repository included, so any other build has no base.
function fromCard(ref, dir) {
  if (!CARD_REF.test(ref)) throw new PacketError('bad_input', 'the card must be a C-<12 hex> id')
  let text
  try {
    text = readFileSync(join(homedir(), '.claude', 'section-team', 'cards', 'made', `${ref}.json`), 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') throw new PacketError('no_card', `there is no card ${ref}`)
    throw new PacketError('card_unreadable', `card ${ref} cannot be read (${err?.code})`, { cause: err })
  }
  let made
  try {
    const { checkout, ...card } = JSON.parse(text)
    if (!verifyRecord(card) || card.kind !== 'card' || !card.id.startsWith(`jcs-sha256:${ref.slice(2)}`)) throw new Error('not this card')
    made = { checkout, card, slice: parseId(card.slice) }
  } catch (err) {
    throw new PacketError('card_unreadable', `card ${ref} cannot be read or does not match its id`, { cause: err })
  }
  const { checkout, card, slice: { job, local } } = made
  return { job, slice: local, baseTree: isCheckout(checkout, projectTop(dir)) ? card.base_tree : null, card: card.id }
}

// The start tree of the kit's run in dir's checkout, null when there is none or its file cannot be used, which the kit's stop gate records.
function kitStartTree(dir) {
  try {
    const run = JSON.parse(readFileSync(join(projectTop(dir), '.kit', 'run.json'), 'utf8'))
    if (!verifyRecord(run) || run.kind !== 'run') return null
    parseDigest(run.start_tree, 'git-tree')
    return run.start_tree
  } catch {
    return null
  }
}

function sourceOf(dir, values) {
  if (values.card === undefined) return { job: values.job, slice: values.slice, baseTree: values['base-tree'] ?? kitStartTree(dir) }
  if (['job', 'slice', 'base-tree'].some(name => values[name] !== undefined)) {
    throw new PacketError('bad_input', '--card gives the job, slice and base tree, so it goes with none of --job, --slice and --base-tree')
  }
  return fromCard(values.card, dir)
}

const isFolder = path => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false // not there, or a path no folder can have
  }
}

// What a build for a folder outside git says to do, which the Agent entry takes: it starts a reviewer with no Packet line only where the project is no
// checkout either (needsNone in hooks/lib/citation.mjs). The project is the folder CLAUDE_PROJECT_DIR names, else the shell's own when that is a checkout.
// When the variable names none and the shell stands outside git, as for a build run in the folder to grade, nothing tells which folder the project is, so
// the line gives both ways.
function outsideAdvice() {
  const named = projectDirOf({})
  if (placeOf(named ?? process.cwd()) === 'checkout') return CITE_PROJECT
  return named === null ? `${OUTSIDE_GIT}; ${OR_CITE_PROJECT}` : OUTSIDE_GIT
}

function run(action, dir, positionals, values) {
  if (!isFolder(dir)) throw new PacketError('bad_input', 'the folder to run for is not there or is no folder')
  if (placeOf(dir) === 'outside') throw new PacketError('not_a_repo', outsideAdvice())
  if (action === 'build') {
    const result = buildPacket(dir, { ...sourceOf(dir, values), checks: (values.check ?? []).map(parseCheck) })
    const { manifest, ...rest } = result
    if (manifest.base_tree === null && manifest.tree === headTree(dir)) process.stderr.write(`packet: ${NOTHING_TO_REVIEW}\n`)
    return { ...rest, manifest: join(result.dir, '..', 'manifest.json'), warn: manifest.size.warn }
  }
  return handback(dir, readManifest(positionals[1]))
}

// The folder a failure for dir has its GAP records in: of the checkout that holds dir, or of dir itself outside git.
function gapFolder(dir) {
  let root
  try {
    root = placeOf(dir) === 'outside' ? null : checkoutOf(dir)
  } catch {
    root = null // a folder on the way up cannot be read
  }
  return join(root ?? dir, '.team', 'gaps', 'packet')
}

// IDs and codes only, one file per record named by its id; a temp file then a rename, so a reader never sees half a record. Gives the file and the id,
// or null when it cannot be written. Writes nothing when the folder that .team/ goes in is not there, so a mistyped path leaves no new folders behind.
function writeGapRecord(folder, fields) {
  const id = recordDigest(fields)
  const file = join(folder, `${id.slice('jcs-sha256:'.length)}.json`)
  const temp = `${file}.tmp`
  try {
    if (!isFolder(join(folder, '..', '..', '..'))) return null
    mkdirSync(folder, { recursive: true })
    writeFileSync(temp, `${canonicalJson({ ...fields, id })}\n`)
    renameSync(temp, file)
    return { file, id }
  } catch {
    try {
      rmSync(temp, { force: true })
    } catch { /* what kept the record from being written can keep this from working too */ }
    return null
  }
}

// A system error (one with a syscall) is a file read or write here; any other error, Node's own ERR_* codes included, is unexpected.
const lineFor = err => err instanceof PacketError ? err.message : typeof err?.syscall === 'string' ? `could not read or write a file (${err.code})` : 'unexpected error'

// What the line of a failure ends with: how to start the reviewer after a build that failed for a reason outside its job, or where no record could go.
function nextStep(action, code, gap, folder) {
  if (gap === null) return `; no GAP record could be written in ${folder}`
  return action === 'build' && isOutsideFailure(code) ? `; start the reviewer with the line \`Packet: none ${gap.file} ${gap.id}\`` : ''
}

function main(argv) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch {
    parsed = null
  }
  const [action, ...positionals] = parsed?.positionals ?? []
  const usable = (action === 'build' && positionals.length <= 1) || (action === 'handback' && positionals.length === 2 && parsed.values.check === undefined && parsed.values.card === undefined)
  if (!usable) {
    process.stderr.write(`${USAGE}\n`)
    return 1
  }
  const dir = resolve(positionals[0] ?? '.')
  try {
    process.stdout.write(`${JSON.stringify(run(action, dir, positionals, parsed.values))}\n`)
    return 0
  } catch (err) {
    const code = err instanceof PacketError ? err.code : typeof err?.code === 'string' ? err.code : 'unexpected'
    const folder = gapFolder(dir)
    const gap = writeGapRecord(folder, { v: 1, kind: 'gap', source: 'packet', action, code, job: parsed.values.job ?? null, at: new Date().toISOString() })
    process.stderr.write(`packet: ${lineFor(err)}${nextStep(action, code, gap, folder)}\n`)
    return 1
  }
}

process.exitCode = main(process.argv.slice(2))
