#!/usr/bin/env node
// Makes a builder head's job card from the job's plan file and prints it as JSON on stdout: { card, id, file, text, labels }.
//   node scripts/card.mjs make <J-…/S<n>> [<dir>] [--never-ship <text>]… [--check <command>]…
// The card is saved under ~/.claude/section-team/cards/made/; text, which starts with its JOB CARD line, goes into the head's spawn
// prompt, and the hooks hand the card to that head. base_tree is the tree of the checkout that holds <dir> as it is now, work not committed
// yet included and the packets under .team/tmp/ left out, so what a head changed is told from what was there before it; it is labelled
// base_dirty when it differs from HEAD's tree. Outside a repository, below a home folder that is the only one, or before its first commit, there is
// none (labelled no_base_tree). The checkout's top folder is saved beside the card, outside its id. Any failure, a git that is missing, fails or runs out
// of time included, prints one line on stderr, saves no card and exits 1.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { CardError, cardText, madePath, makeCard, saveMade, shortId } from '../hooks/lib/card.mjs'
import { gitEnv, parseId, treeId } from '../hooks/lib/digest.mjs'
import { GIT_FATAL_STATUS, PACKET_AREA_PATHSPEC, checkoutRefused, treeFailure } from '../hooks/lib/packet.mjs'
import { isMainModule, lineOf, projectRoot } from '../hooks/lib/paths.mjs'
import { planFile } from '../hooks/lib/plan-file.mjs'
import { placeOf } from '../hooks/lib/project-settings.mjs'

const USAGE = 'usage: card make <J-…/S<n>> [<dir>] [--never-ship <text>]… [--check <command>]…'
const OPTIONS = { 'never-ship': { type: 'string', multiple: true }, check: { type: 'string', multiple: true } }
const GIT_TIMEOUT_MS = 30 * 1000
const NO_COMMIT_STATUS = 1 // rev-parse --verify --quiet HEAD, in a repository with no commit yet

// What git rev-parse answers in dir, or what none makes of git's stderr (null by default) when it exits with noneStatus; any other failure throws a
// CardError that names no path.
function revParse(dir, args, timeout, noneStatus = null, none = () => null) {
  const { error, status, stdout, stderr } = spawnSync('git', ['-C', dir, 'rev-parse', ...args], {
    encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'], timeout, windowsHide: true,
  })
  if (error?.code === 'ENOENT') throw new CardError('git_missing', 'git was not found; install it or put it on PATH')
  if (error !== undefined) throw new CardError('git_failed', `git rev-parse did not finish (${error.code})`)
  if (status !== 0 && status === noneStatus) return none(stderr)
  if (status !== 0) throw new CardError('git_failed', `git rev-parse failed with exit ${status}`)
  return stdout.trim()
}

// The checkout's top folder, or null outside a repository; throws a CardError with git's reason and the folder of the .git entry when git refuses one.
const topOf = (dir, timeout) => revParse(dir, ['--show-toplevel'], timeout, GIT_FATAL_STATUS, stderr => {
  const refused = checkoutRefused(dir, stderr)
  if (refused !== null) throw new CardError('git_failed', refused)
  return null
})

// What a card made for dir starts from: { checkout, baseTree, labels }, the checkout's top folder (null outside a repository) and its tree
// now (null, labelled no_base_tree, outside a repository or before its first commit). A folder whose only repository is the home folder's own counts as
// outside (placeOf). timeout (ms) is the limit of each git step.
export function baseOf(dir, timeout = GIT_TIMEOUT_MS) {
  const top = placeOf(dir) === 'outside' ? null : topOf(dir, timeout)
  if (top === null) return { checkout: null, baseTree: null, labels: ['no_base_tree'] }
  const checkout = resolve(top)
  if (revParse(checkout, ['--verify', '--quiet', 'HEAD'], timeout, NO_COMMIT_STATUS) === null) return { checkout, baseTree: null, labels: ['no_base_tree'] }
  const head = `git-tree:${revParse(checkout, ['HEAD^{tree}'], timeout)}`
  let baseTree
  try {
    baseTree = treeId(checkout, { timeout, exclude: [PACKET_AREA_PATHSPEC] })
  } catch (err) {
    throw new CardError('git_failed', treeFailure(err))
  }
  return { checkout, baseTree, labels: baseTree === head ? [] : ['base_dirty'] }
}

function make(sliceId, dir, values) {
  let job
  try {
    job = parseId(sliceId).job
  } catch {
    throw new CardError('bad_input', 'the slice must be a J-…/S<n> id')
  }
  const root = projectRoot(dir)
  let file
  let planText
  try {
    file = planFile(root, job)
    planText = readFileSync(file, 'utf8')
  } catch (err) {
    // No file is known when the setting leads outside the project.
    const where = file === undefined ? '' : `: looked for ${relative(root, file).split(sep).join('/')} in the project folder ${root}`
    throw new CardError('plan_unreadable', `the plan file of ${job} could not be read (${lineOf(err)})${where}`)
  }
  const base = baseOf(dir)
  const { card, labels } = makeCard(planText, sliceId, { baseTree: base.baseTree, neverShip: values['never-ship'] ?? [], checks: values.check ?? [] })
  const saved = saveMade(homedir(), card, base.checkout)
  const { text, labels: textLabels } = cardText(card, madePath(shortId(card)))
  return { card: shortId(card), id: card.id, file: saved, text, labels: [...labels, ...textLabels, ...base.labels] }
}

function main(argv) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true })
  } catch {
    throw new CardError('usage', USAGE)
  }
  const [action, sliceId, dir = '.', ...extra] = parsed.positionals
  if (action !== 'make' || sliceId === undefined || extra.length > 0) throw new CardError('usage', USAGE)
  return make(sliceId, resolve(dir), parsed.values)
}

if (isMainModule(import.meta.url)) {
  try {
    process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)))}\n`)
  } catch (err) {
    process.stderr.write(err instanceof CardError && err.code === 'usage' ? `${USAGE}\n` : `card: ${err.code ?? 'error'}: ${lineOf(err.message ?? err)}\n`)
    process.exitCode = 1
  }
}
