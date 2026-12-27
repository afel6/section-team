// SubagentStop hook: when a reviewer of the run's session ends (kit:reviewer, or the section-team:reviewer a section head runs), its grade and the packet its prompt cited become one receipt in
// .kit/reviews.jsonl. The receipt passes only with a readable grade at the pass mark (overall 8 or more, no item under 6) of a packet of the run's
// repository that passes the citation checks and has the build.json of its own build, whose list of files the packet left out goes into the receipt
// (not_in_packet); an unreadable grade or packet is also noted as a GAP in .kit/gaps.jsonl. Then, with a run or with none, the packet the reviewer
// cited is emptied (emptyCited): it is a copy of the checkout, and its review is over.
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { emptyCited, isSameRepository, stoppedCitation } from './lib/citation.mjs'
import { verifyRecord } from './lib/digest.mjs'
import { REVIEWER_TYPES, gradeOf } from './lib/grade.mjs'
import { DEFAULT_MODE, GATES } from './lib/mode.mjs'
import { isMainModule, projectDirOf, readStdinJson } from './lib/paths.mjs'
import { currentJob } from './lib/transcript.mjs'
import { topFor } from '../lib/judge.mjs'
import { appendRecord, codeOf, readRun, sealed } from '../lib/store.mjs'

const GATE = GATES[DEFAULT_MODE]
const NO_GRADE = Object.freeze({ overall: null, min_item: null })

const passes = grade => grade !== null && grade.overall >= GATE.passOverall && (grade.min_item === null || grade.min_item >= GATE.minItem)

// The run's checkout for the event, when .kit/run.json there names the event's session; else null.
function runTop(e, env) {
  const dir = projectDirOf(e, env)
  if (dir === null) return null
  const top = topFor(dir)
  try {
    return readRun(top)?.session_id === e.session_id ? top : null
  } catch {
    return null // a run file that cannot be read is the stop gate's GAP to record
  }
}

// The changed files the reviewer cannot have read in a cited packet: those its build.json says git archive left out of the folder (export-ignore).
// Null when that file is missing, does not match its own id or belongs to another manifest or tree.
function leftOut({ folder, tree, id }) {
  try {
    const build = JSON.parse(readFileSync(join(dirname(realpathSync.native(folder)), 'build.json'), 'utf8'))
    if (!verifyRecord(build) || build.kind !== 'packet-build' || build.packet !== id || build.tree !== tree) return null
    return build.labels.filter(({ label }) => label === 'packet_file_missing').map(({ path }) => path)
  } catch {
    return null
  }
}

// { receipt, gaps } for a reviewer's stop in the run's session, else null. A packet of another repository is recorded as one that is not verified: this
// checkout does not hold its tree, and a failing review whose tree git cannot give counts against every changed file.
export function reviewReceipt(e, { env = process.env, now = new Date() } = {}) {
  if (e?.hook_event_name !== 'SubagentStop' || !REVIEWER_TYPES.includes(e.agent_type)) return null
  const top = runTop(e, env)
  if (top === null) return null
  const job = currentJob(e.agent_transcript_path)
  const answer = typeof e.last_assistant_message === 'string' && e.last_assistant_message !== '' ? e.last_assistant_message : job.final
  const citation = stoppedCitation(e, job, env)
  const isOfRun = citation?.folder !== undefined && isSameRepository(citation.checkout, top)
  const notInPacket = isOfRun ? leftOut(citation) : null
  const cited = notInPacket !== null
  const grade = gradeOf(answer)
  const at = now.toISOString()
  const who = { session_id: e.session_id, agent_id: typeof e.agent_id === 'string' ? e.agent_id : null }
  const receipt = appendRecord(top, 'reviews.jsonl', sealed({
    v: 1, kind: 'review', ...who, reviewer_type: e.agent_type, packet: cited ? citation.tree : null, manifest: cited ? citation.id : null,
    not_in_packet: notInPacket, grade: grade ?? NO_GRADE, pass: cited && passes(grade), at,
  }))
  const codes = [...(grade === null ? ['grade-unparseable'] : []), ...(cited ? [] : ['packet-unverified'])]
  const gaps = codes.map(code => appendRecord(top, 'gaps.jsonl', sealed({ v: 1, kind: 'gap', source: 'review', code, ...who, at })))
  return { receipt, gaps }
}

if (isMainModule(import.meta.url)) {
  const e = await readStdinJson()
  try {
    if (e !== null) reviewReceipt(e)
  } catch (err) {
    process.stderr.write(`kit review receipt: not written (${codeOf(err)}).\n`)
  }
  try {
    emptyCited(e)
  } catch (err) {
    process.stderr.write(`kit review receipt: the reviewed packet was not emptied (${codeOf(err)}).\n`)
  }
}
