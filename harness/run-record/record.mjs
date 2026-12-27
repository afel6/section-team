// The run record of one benchmark run, put together after the run from the files it left: the runner's own file, the session's transcripts, the kit's records
// and packets in the checkout, section-team's hand-back records and GAP files. Order of a run: kit/scripts/run.mjs start, the run, kit/scripts/run.mjs
// check, then this script. It starts nothing and calls no model. Two arms are compared on these records, so a number is a measurement: what
// was not measured is null, never 0. A run that is void has its record too, with everything that could be measured.
// Limits, beside those in agents.mjs and usage.mjs:
// - Packets name no session, so a run starts in a checkout with no .team/tmp/.
// - Starting and stopping the run, a cost cap for one, is the runner's work. This script only copies the end_reason it is given.
import { readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { projectRoot } from '../../kit/hooks/lib/paths.mjs'
import { checkoutTop } from '../../kit/lib/judge.mjs'
import { KitError, codeOf, sealed } from '../../kit/lib/store.mjs'
import { headKeys, joinHeads, readGapHeads, readHandbacks, readSession, transcriptsOf, withNamedAgents } from './agents.mjs'
import { readSlotManifest, recordFile, rerunOf, writeRecord } from './slots.mjs'
import { runUsage } from './usage.mjs'
import { RecordError, validateRecord, validateRunData } from './validate.mjs'
import { judgeSlices, readCheckout } from './verdict.mjs'

const USAGE = 'usage: record.mjs --round <dir> --slot slot-NN --attempt <n> --evidence <dir> --checkout <dir> --run-data <file> [--dry]'
const VALUES = ['round', 'slot', 'attempt', 'evidence', 'checkout', 'run-data']
const ATTEMPT = /^[1-9]\d*$/
const GIT_BUDGET_MS = 5 * 60_000 // for all git calls together, as run.mjs has it: it only stops a git that hangs

function readRunData(file, arm) {
  let data
  try {
    data = JSON.parse(readFileSync(file, 'utf8'))
  } catch (cause) {
    throw new RecordError(`the run data is ${cause.code === 'ENOENT' ? 'missing' : 'damaged'}`, { cause })
  }
  return validateRunData(data, arm)
}

// The first reason why a run does not count; null when it does.
function voidReason(main, data, gateReceipt) {
  if (main === null) return 'evidence_missing'
  return data.void_reason ?? (gateReceipt === null ? 'no_gate_receipt' : null)
}

// What the evidence lost: each source counts its own part.
const evidenceOf = ({ usage, checkout, handbacks, gapHeads, unjoined }) => ({
  ...usage, unverified_records: checkout.unverified_records + handbacks.unverified + gapHeads.unverified, unreadable_lines: usage.unreadable_lines + checkout.unreadable_lines,
  unjoined_reviews: unjoined, checks_disagree: checkout.checks_disagree,
})

// The keys that are measured: from the session's transcripts under evidence, from the checkout, and from section-team's records, which are in the
// project's main checkout when this one is a linked worktree.
function measure({ evidence, checkout: dir, arm, data }) {
  const deadline = performance.now() + GIT_BUDGET_MS
  const top = checkoutTop(dir, deadline)
  if (top === null) throw new RecordError('the checkout is in no git repository')
  const root = projectRoot(top)
  const checkout = readCheckout(top, data.session_id, deadline)
  const handbacks = readHandbacks(root, data.session_id)
  const session = withNamedAgents(readSession(evidence, data.session_id), { handbacks, receipts: checkout.reviews })
  const usage = runUsage(transcriptsOf(session))
  const gapHeads = readGapHeads(root)
  const { heads, unjoined } = joinHeads({ arm, session, handbacks, receipts: checkout.reviews })
  const void_reason = voidReason(session.main, data, checkout.keys.gate_receipt)
  return {
    ...checkout.keys, ...usage.fields, cache_ttl: { configured: data.cache_ttl, ...usage.cache_writes },
    ...headKeys(heads, { arm, changed: checkout.grades === null ? null : [...checkout.grades.keys()], gapHeads }), ...judgeSlices(checkout, heads),
    status: void_reason === null ? 'final' : 'void', void_reason, evidence: evidenceOf({ usage: usage.evidence, checkout: checkout.evidence, handbacks, gapHeads, unjoined }),
  }
}

// The checked record of one attempt at a slot; nothing is written.
export function makeRecord({ round, slot, attempt, evidence, checkout, runData }, now = new Date()) {
  const { arm, task_digest } = readSlotManifest(round).slots.find(({ slot_id }) => slot_id === slot) ?? {}
  if (arm === undefined) throw new RecordError('the slot is not in the slot manifest')
  const rerun_of = rerunOf(round, slot, attempt)
  const data = readRunData(runData, arm)
  return validateRecord(sealed({
    v: 1, kind: 'run-record', at: now.toISOString(), slot_id: slot, attempt, rerun_of, arm, task_digest, ...data, ...measure({ evidence, checkout, arm, data }),
  }))
}

function parseOptions(argv) {
  let values
  try {
    ({ values } = parseArgs({ args: argv, options: { ...Object.fromEntries(VALUES.map(name => [name, { type: 'string' }])), dry: { type: 'boolean', default: false } } }))
  } catch (cause) {
    throw new RecordError(USAGE, { cause }) // its own message repeats the argument, which may be a path
  }
  if (!VALUES.every(name => values[name]) || !ATTEMPT.test(values.attempt)) throw new RecordError(USAGE)
  return { ...values, attempt: Number(values.attempt), runData: values['run-data'] }
}

// Writes the record of the run argv names. With --dry nothing is written: the line for stdout is given back instead, that the record is valid and its counts.
export function main(argv) {
  const { dry, ...options } = parseOptions(argv)
  const record = makeRecord(options)
  if (!dry) return void writeRecord(recordFile(options.round, options.slot, options.attempt), record)
  const { status, void_reason, gate_verdict, outcome, counts, evidence } = record
  return JSON.stringify({ valid: true, status, void_reason, gate_verdict, outcome, counts, evidence })
}

// One line that names no path: the messages of the file system and of git may, so of any other error only its code is shown.
export function errorLine(err) {
  if (err instanceof RecordError) return err.message
  if (err instanceof KitError) return `run record: ${err.message}`
  return err?.code === 'EEXIST' ? 'run record: this attempt has a record already' : `run record: failed (${codeOf(err)})`
}

function isMain() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return false // node -e, or an entry that is no file
  }
}
if (isMain()) {
  try {
    const line = main(process.argv.slice(2))
    if (line !== undefined) process.stdout.write(`${line}\n`)
  } catch (err) {
    process.stderr.write(`${errorLine(err)}\n`)
    process.exitCode = 1
  }
}
