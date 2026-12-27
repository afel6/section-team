// Stop hook: the run's main session may end only when a passing reviewer grade covers every path it changed and no tracked check
// newly fails. Otherwise the stop is blocked, at most once for the review and once for each fix round; after that, or on any error, the
// stop is allowed and recorded (unverified, or a GAP). A stop that waits for background work is allowed and recorded as deferred, uncounted. Only
// the session .kit/run.json names is judged.
import { performance } from 'node:perf_hooks'
import { PACKET_CLI } from './lib/citation.mjs'
import { GIT_BUDGET_MS } from './lib/deadline.mjs'
import { isMainModule, projectDirOf, readStdinJson } from './lib/paths.mjs'
import { MAX_BLOCKS, stopVerdict } from '../lib/coverage.mjs'
import { judgeRun, topFor, treeNow } from '../lib/judge.mjs'
import { appendRecord, blocksOf, codeOf, gateRecord, readRecords, readRun, readState, sealed, writeRecord } from '../lib/store.mjs'

const NOTHING = Object.freeze({ output: null, record: null })
const DEFERRED = 'deferred'
const MAX_SHOWN_PATHS = 50
const say = line => process.stderr.write(`${line}\n`)

// Whether background work of the session still runs: its Stop then waits for a later turn.
export const hasBackgroundTasks = tasks => (Array.isArray(tasks) ? tasks.length > 0 : tasks !== null && typeof tasks === 'object' && Object.keys(tasks).length > 0)

// The checkout the event's project folder is in, else that folder itself; null when the event names no folder.
function kitTop(e, env, deadline) {
  const dir = projectDirOf(e, env)
  return dir === null ? null : topFor(dir, deadline)
}

// A tracked check as --check takes it (a JSON array), and what became of it: not run in the packet (exit null) or its exit status.
const checkLine = ({ cmd, exit }) => `${JSON.stringify(cmd)} ${exit === null ? 'was not run there' : `exited ${exit} there`}`

// A changed path after how it changed. A name that holds a control character is quoted, so the reason stays one line.
const pathLine = ({ path, change, nested }) => `${change} ${/\p{Cc}/u.test(path) ? JSON.stringify(path) : path}${nested ? ' (a nested repository, which no packet can cover)' : ''}`

// The uncovered paths, at most MAX_SHOWN_PATHS of them and then how many more there are.
function pathList({ changed, uncovered }) {
  const open = new Set(uncovered)
  const rows = changed.filter(({ path }) => open.has(path))
  const more = rows.length > MAX_SHOWN_PATHS ? ` and ${rows.length - MAX_SHOWN_PATHS} more` : ''
  return `${rows.slice(0, MAX_SHOWN_PATHS).map(pathLine).join(', ')}${more}`
}

// One line naming what is not covered and how to cover it. result is judgeRun's.
export function blockReason(result, blocks) {
  const parts = []
  const listed = result.uncovered.length > 0
  if (listed) parts.push(`no passing kit:reviewer grade covers ${pathList(result)}`)
  if (result.newly_failing.length > 0) parts.push(`tracked checks that passed at the start do not pass in the newest passing packet that holds every file as it is now: ${result.newly_failing.map(checkLine).join('; ')}`)
  return `kit: ${parts.join('; and ')}. Build a packet with node "${PACKET_CLI}" build, adding --check '<JSON command>' for each tracked check, then have Agent kit:reviewer grade it with ${listed ? 'this list of paths in its prompt beside ' : ''}the one line Packet: <dir> <packet> the script prints; a pass is overall 8 or more with no item under 6. Stop ${blocks} of ${MAX_BLOCKS} before this run ends unverified.`
}

const recordOf = (e, run, fields, now, ms) => gateRecord({ session_id: e.session_id, start_tree: run?.start_tree ?? null, ...fields }, now, ms)

// Whether this stop is the one to note a run file that cannot be read (the run is then unknown): not when the stop counter, if it can still
// be read, names another session, and not when the newest gate record is already that GAP of a stop, so a corrupt file gets one GAP.
function ownsCorruptGap(top, e, gap) {
  let owner = null
  try {
    owner = readState(top)?.session_id ?? null
  } catch {
    // the counter is unreadable too: no session to go by
  }
  if (owner !== null && owner !== e.session_id) return false
  try {
    const last = readRecords(top, 'gates.jsonl').at(-1)
    return !(last?.trigger === 'stop' && last.gap === gap)
  } catch {
    return true // the gate file cannot be read; the append that follows says so
  }
}

// The tree a deferred stop is recorded with: the checkout's now, null when git cannot give it.
function treeOrNull(top, deadline) {
  try {
    return treeNow(top, deadline)
  } catch {
    return null
  }
}

// A stop that waits for background work is not judged; its record says so, once for each tree the checkout has meanwhile. Null when the newest gate
// record already does.
function deferral(top, e, run, { blocks, deadline, now, ms }) {
  const tree = treeOrNull(top, deadline)
  const last = readRecords(top, 'gates.jsonl').at(-1)
  if (last?.session_id === run.session_id && last.verdict === DEFERRED && last.tree === tree) return null
  return appendRecord(top, 'gates.jsonl', recordOf(e, run, { tree, verdict: DEFERRED, gap: 'background-tasks', blocks }, now, ms()))
}

// The stop's verdict: { output, record }. output is the block decision or null (the stop goes on); record is what was added to
// .kit/gates.jsonl, null when nothing was (no run, another session, a wait for background work that is recorded already).
export function stopGate(e, { env = process.env, now = new Date(), budgetMs = GIT_BUDGET_MS, warn = say } = {}) {
  if (e?.hook_event_name !== 'Stop') return NOTHING
  const started = performance.now()
  const deadline = started + budgetMs
  const top = kitTop(e, env, deadline)
  if (top === null) return NOTHING
  const ms = () => Math.round(performance.now() - started)
  let run = null
  let blocks = 0
  try {
    run = readRun(top)
    if (run === null || run.session_id !== e.session_id) return NOTHING
    blocks = blocksOf(top, run)
    if (hasBackgroundTasks(e.background_tasks)) return { output: null, record: deferral(top, e, run, { blocks, deadline, now, ms }) }
    const result = judgeRun(top, run, deadline)
    const { verdict, block } = stopVerdict(result, blocks)
    const counted = block ? blocks + 1 : blocks
    if (block) writeRecord(top, 'state.json', sealed({ v: 1, kind: 'state', session_id: run.session_id, blocks: counted, at: now.toISOString() }))
    const { tree, uncovered, newly_failing } = result
    const record = appendRecord(top, 'gates.jsonl', recordOf(e, run, { tree, verdict, uncovered, newly_failing, blocks: counted }, now, ms()))
    return { output: block ? { decision: 'block', reason: blockReason(result, counted) } : null, record }
  } catch (err) {
    const gap = codeOf(err)
    if (run === null && !ownsCorruptGap(top, e, gap)) return NOTHING
    warn(`kit stop gate: no verdict (${gap}); the stop is allowed and recorded as a GAP.`)
    try {
      return { output: null, record: appendRecord(top, 'gates.jsonl', recordOf(e, run, { gap, blocks }, now, ms())) }
    } catch (writeErr) {
      warn(`kit stop gate: the GAP record could not be written (${codeOf(writeErr)}).`)
      return NOTHING
    }
  }
}

if (isMainModule(import.meta.url)) {
  const e = await readStdinJson()
  const { output } = e === null ? NOTHING : stopGate(e)
  if (output !== null) process.stdout.write(JSON.stringify(output))
}
