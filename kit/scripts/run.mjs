#!/usr/bin/env node
// The kit's runner commands.
//   start --session-id <id> [--check '["cmd","arg"]']... [dir]   names the session the harness starts (claude --session-id <id>) as the
//       run's main session and records the checkout's tree as the start tree; each --check is a tracked check, run once on that tree.
//   check [dir]   after the run, judges the checkout as the Stop gate does and records the verdict (covered, unverified or gap).
// Each prints its record as one JSON line.
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { jobId } from '../hooks/lib/digest.mjs'
import { isPathPart } from '../hooks/lib/head-context.mjs'
import { PacketError, buildPacket, emptyPacket } from '../hooks/lib/packet.mjs'
import { excludeFile, isMainModule } from '../hooks/lib/paths.mjs'
import { placeOf } from '../hooks/lib/project-settings.mjs'
import { afterRunVerdict } from '../lib/coverage.mjs'
import { checkoutTop, judgeRun, treeNow } from '../lib/judge.mjs'
import { KitError, appendRecord, blocksOf, codeOf, excludeKit, gateRecord, readRun, sealed, writeRecord } from '../lib/store.mjs'

// No hook limits these commands; the limit only stops a git call that hangs.
const COMMAND_BUDGET_MS = 5 * 60_000
const USAGE = 'usage: run.mjs start --session-id <id> [--check \'["cmd","arg"]\']... [dir] | run.mjs check [dir]'

const notARepo = () => new KitError('not-a-repo', 'the folder is not inside a git checkout')

function topOf(dir, deadline) {
  const top = checkoutTop(dir, deadline)
  if (top === null) throw notARepo()
  return top
}

// Starts a run: the .kit/ exclude line, a fresh stop counter and .kit/run.json naming the session, its start tree and the tracked
// checks' exits on that tree. checks are commands as argument lists, [cmd, ...args]. Gives the run record. A folder whose only repository is the home
// folder's own counts as outside git (placeOf), so no run copies the home folder.
export function startRun(dir, { sessionId, checks = [], now = new Date() } = {}) {
  if (!isPathPart(sessionId)) throw new KitError('bad-session-id', 'the session id must be letters, digits, - and _ only')
  if (placeOf(dir) === 'outside') throw notARepo()
  const deadline = performance.now() + COMMAND_BUDGET_MS
  const top = topOf(dir, deadline)
  const exclude = excludeFile(top)
  if (exclude === null) throw new KitError('git-failed', 'git did not name the checkout\'s exclude file')
  excludeKit(exclude)
  const base = checks.length === 0 ? null : buildPacket(top, { job: jobId(now), checks: checks.map(([cmd, ...args]) => ({ cmd, args })) })
  if (base !== null) emptyPacket(base.dir) // its checks have run, and the gate reads their receipts only
  const startTree = base === null ? treeNow(top, deadline) : base.manifest.tree
  const tracked = base === null ? [] : base.receipts.map(receipt => ({ cmd: receipt.cmd, exit: receipt.exit }))
  const at = now.toISOString()
  writeRecord(top, 'state.json', sealed({ v: 1, kind: 'state', session_id: sessionId, blocks: 0, at }))
  return writeRecord(top, 'run.json', sealed({ v: 1, kind: 'run', session_id: sessionId, start_tree: startTree, checks: tracked, at }))
}

// Judges the checkout after the run as the Stop gate does (B); what is not covered is unverified now. Gives the gate record it added.
export function afterRun(dir, { now = new Date() } = {}) {
  const started = performance.now()
  const deadline = started + COMMAND_BUDGET_MS
  const top = topOf(dir, deadline)
  const ms = () => Math.round(performance.now() - started)
  let run = null
  let fields
  try {
    run = readRun(top)
    if (run === null) throw new KitError('no-run', 'no run was started in this checkout')
    const blocks = blocksOf(top, run)
    const { tree, verdict, uncovered, newly_failing } = judgeRun(top, run, deadline)
    fields = { tree, verdict: afterRunVerdict({ verdict }), uncovered, newly_failing, blocks }
  } catch (err) {
    if (err?.code === 'no-run') throw err
    fields = { gap: codeOf(err) }
  }
  return appendRecord(top, 'gates.jsonl', gateRecord({ trigger: 'after-run', session_id: run?.session_id ?? null, start_tree: run?.start_tree ?? null, ...fields }, now, ms()))
}

// A tracked check as the argument list [cmd, ...args] its --check text holds: a non-empty JSON array of strings, nothing else.
function parseCheck(text) {
  let cmd
  try {
    cmd = JSON.parse(text)
  } catch {
    cmd = null
  }
  if (!Array.isArray(cmd) || cmd.length === 0 || !cmd.every(part => typeof part === 'string')) {
    throw new KitError('bad-check', 'each --check is a non-empty JSON array of strings, such as ["node","-e","process.exit(0)"]')
  }
  return cmd
}

export function main(argv) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { 'session-id': { type: 'string' }, check: { type: 'string', multiple: true } } })
  } catch (err) {
    throw new KitError('usage', USAGE, { cause: err })
  }
  const { values, positionals } = parsed
  const [command, dir = '.', ...rest] = positionals
  if (rest.length > 0 || !['start', 'check'].includes(command)) throw new KitError('usage', USAGE)
  if (command === 'check') return afterRun(resolve(dir))
  return startRun(resolve(dir), { sessionId: values['session-id'], checks: (values.check ?? []).map(parseCheck) })
}

if (isMainModule(import.meta.url)) {
  try {
    process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)))}\n`)
  } catch (err) {
    process.stderr.write(`kit run: ${err instanceof KitError || err instanceof PacketError ? err.message : `failed (${codeOf(err)})`}\n`)
    process.exitCode = 1
  }
}
