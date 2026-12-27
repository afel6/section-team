import { cardFor } from './card.mjs'
import { clearGap, errorCode, writeGap } from './gaps.mjs'
import { gradeCheck, uncheckedReason, wroteCode } from './grade.mjs'
import { ALLOW, HANDBACK_TOOL, unread } from './head-context.mjs'
import { headSlice } from './head-slice.mjs'
import { DEFAULT_MODE, GATES, activeMode, readMode } from './mode.mjs'
import { readRecord } from './mode-record.mjs'
import { lineOf, projectDirOf, projectRoot, recordRoot } from './paths.mjs'
import { readPlan, unanswered } from './plan-file.mjs'
import {
  BUILDER_IDS, HONEST_STATUSES, claimsDoneWithCode, extractReport, failsGate, hidesGrade, needsGate, parseReport, reportHead, sectionIdFromType,
} from './report.mjs'

// What a builder section's hand-back is judged by, wherever it is made: on its SubagentHandback call (pre-tool-use.mjs), a tool Claude Code offers in
// auto mode only, and in the other permission modes at the section's stop (subagent-stop.mjs), which hands its closing text on as such a call.

const CANNOT_RUN = 'If the gate truly cannot run, hand back with `Status: ungraded` and say why.'
const fixRounds = n => `${n} fix round${n === 1 ? '' : 's'}`
const passRule = gate => `Pass: overall at least ${gate.passOverall}${gate.minItem === null ? '' : ` and no item under ${gate.minItem}`}.`
// A gate that sets reviewerModel names it; none does now, so every mode leaves it to the reviewer's own file.
const reviewerCall = gate => `\`run_in_background: false\` ${gate.reviewerModel === null ? '(do not pass `model`)' : `and \`model: "${gate.reviewerModel}"\``}`

// The handback gate's two refusals, worded from one mode's GATES entry.
export function gateReasons(gate) {
  return {
    ungraded: `section-team: your REPORT lists changed code but no reviewer grade, so it cannot be handed back yet. Run Agent \`section-team:reviewer\` on your changed files with ${reviewerCall(gate)} and wait for its GRADE. ${passRule(gate)} If it fails, have a coder apply the fix list and grade again, at most ${fixRounds(gate.fixRounds)}. Then hand back with \`Quality: <overall>/10 (reviewer, <n> fix rounds)\`. The testing section's final review does not replace your own gate. ${CANNOT_RUN}`,
    failing: `section-team: your REPORT says done, but its reviewer grade is under the pass mark (${gate.passOverall}/10). Give the fix list to a coder and grade again with a new Agent \`section-team:reviewer\` call with ${reviewerCall(gate)}, at most ${fixRounds(gate.fixRounds)} in all. Never SendMessage the earlier reviewer: that resumes it in the background and you are made to hand back unfinished. ${CANNOT_RUN} If it still fails, hand back with \`Status: partial\` and the grade; start the Quality line with the final grade.`,
  }
}

// The mode the session runs in, from its record; null when there is none to use (no record, a bad session id, a broken record).
// Falling back is the rule here, not a lost error: user-prompt-submit reports a broken record on every prompt.
function recordedMode(home, sessionId) {
  try {
    return activeMode(readRecord(home, sessionId))
  } catch {
    return null
  }
}

// The gate of the session's project (CLAUDE_PROJECT_DIR, else the event's cwd): its mode file's mode when usable (no file is Balanced),
// else the session's recorded mode, so a file that breaks mid-session keeps the gate the supervisor works to, else Balanced.
function projectGate(e, env, home) {
  const dir = projectDirOf(e, env)
  const setting = dir === null ? null : readMode(projectRoot(dir))
  // A project switched off mid-session keeps the recorded mode's gate until the next session start, as an unusable file does.
  if (setting?.modeUsable && !setting.off) return GATES[setting.mode]
  return GATES[recordedMode(home, e.session_id) ?? DEFAULT_MODE]
}

// The 2026-11-09 p1 round: 1.6–7.2K-character narratives above builder REPORTs filled the supervisor's context.
const HANDBACK_HEAD_MAX = 1200
const LONG_HEAD_REASON = `section-team: your hand-back has more than ${HANDBACK_HEAD_MAX} characters above its REPORT block. Move the long part (probe logs, spec readings, flow output) to \`.team/reports/<date>/<time>-<your id>-details.md\`, name that file on the Next line, and hand back again with at most 5 short lines above the block.`

export const refuse = reason => ({ reason, notice: null })

const NO_REPORT_REASON = 'section-team: your hand-back has no `## REPORT` block, so it cannot be handed back yet. End with your REPORT block (Status: done, partial, blocked or ungraded) and nothing after it.'
const UNREAD_HANDBACK_NOTE = unread('hand-back')
const GRADE_NOT_FIRST = " Your Quality line opens with n/a, so a grade after it is not read: put the reviewer's grade first on the Quality line."

// The clean-code gate, enforced where the REPORT leaves the section: a code REPORT that is ungraded, claims done under the mode's pass mark,
// claims a grade its own transcript does not back, or claims done while the reviewer scored an item under the mode's item minimum is refused.
// So is any done claim with a grade that cannot be checked, whatever its Changed line says (grade.mjs).
// A hand-back that claims done with a long text above its REPORT is refused first; partial, blocked and ungraded stay the
// honest ways out, and one with no REPORT is asked for it. Returns a verdict, or null when this is no builder hand-back.
export function handbackGate(id, e, env, home) {
  if (e.tool_name !== HANDBACK_TOOL || !BUILDER_IDS.includes(id)) return null
  const message = e.tool_input?.message
  const block = extractReport(message)
  if (!block) return refuse(NO_REPORT_REASON)
  const report = parseReport(block)
  if (HONEST_STATUSES.includes(report.status)) return ALLOW
  if (reportHead(message).length > HANDBACK_HEAD_MAX) return refuse(LONG_HEAD_REASON)
  const gate = projectGate(e, env, home)
  const gradeAll = gate.gradeAll === true
  const ungraded = gateReasons(gate).ungraded + (hidesGrade(block) ? GRADE_NOT_FIRST : '')
  if (needsGate(report, gradeAll)) return refuse(ungraded)
  if (failsGate(report, gate.passOverall, gradeAll)) return refuse(gateReasons(gate).failing)
  if (claimsDoneWithCode(report, gradeAll)) return gradeCheck(e, report.quality, gate)
  // A done claim whose Changed line names no code: the section's own transcript says whether it wrote some.
  const wrote = wroteCode(e)
  if (report.quality === null) return wrote === null ? UNREAD_HANDBACK_NOTE : wrote ? refuse(ungraded) : ALLOW
  // A grade on work that needed none is checked for its truth alone, not against the marks of the mode. When rows of the transcript cannot be read,
  // nobody can tell whether the work needed one, so the marks hold as they do for code.
  const marks = wrote === false ? null : gate
  if (marks !== null && report.quality < marks.passOverall) return refuse(gateReasons(gate).failing)
  return gradeCheck(e, report.quality, marks)
}

// The hand-back schema check: each R-n of the head's slice in the job's plan file (plan-file.mjs) is answered on a REPORT line
// with evidence. A miss, a plan it cannot use, no slice, a slice with no R-n, or its own error writes one GAP record for the head and
// slice (gaps.mjs). It never denies: a refused hand-back is retried 3 times, then lost. No oversize threshold is set for hand-backs, so
// warn_oversize stays null and size_chars carries the length.
const ID_PART = /^[A-Za-z0-9_-]{1,128}$/
const idOrNull = value => (typeof value === 'string' && ID_PART.test(value) ? value : null)
const GAP_NOT_SAVED = why => `section-team: the hand-back's GAP record could not be saved (${why}); the hand-back went on.`

// The job card bound to the head, or null; one that cannot be read counts as none here, and the hand-back record says so.
function boundCard(e, home) {
  try {
    return cardFor(home, e)
  } catch {
    return null
  }
}

// What the hand-back lacks, as the GAP's own fields; reason is null when every R-n of the head's slice (head-slice.mjs) is answered.
function schemaFinding(e, root, env, home) {
  const message = e.tool_input?.message
  const report = extractReport(message) ?? ''
  const { id: slice, job, local } = headSlice(e, boundCard(e, home), report)
  const finding = (reason, missing = null) => ({ job, slice, missing, reason, size_chars: typeof message === 'string' ? message.length : null })
  if (slice === null) return finding('no-slice')
  const { plan, reason } = root === null ? { plan: null, reason: 'plan-unreadable' } : readPlan(root, job, env)
  if (plan === null) return finding(reason)
  const row = plan.slices.find(candidate => candidate.id === local)
  if (row === undefined) return finding('no-slice')
  if (row.rids.length === 0) return finding('no-rids') // nothing to answer proves nothing
  const missing = unanswered(report, row.rids)
  return missing.length === 0 ? finding(null) : finding('no-evidence', missing)
}

// Runs on a builder's hand-back, before the grade gate on the tool call and after it at a stop that goes through: writes the head's GAP about its
// slice, or removes it when this hand-back is complete, since the last hand-back counts. knownRoot is the event's project root when the caller has
// worked it out already. Returns one line for the user when the record cannot be saved, else null; never a reason to deny.
export function handbackSchema(id, e, env, home, knownRoot = null) {
  if (e.tool_name !== HANDBACK_TOOL || !BUILDER_IDS.includes(id)) return null
  const at = new Date().toISOString()
  let root = null
  let finding
  try {
    root = knownRoot ?? recordRoot(e, env)
    if (root !== null && readMode(root).off) return null // like every other writer: nothing in a project that is off
    finding = schemaFinding(e, root, env, home)
  } catch (err) {
    finding = { job: null, slice: null, missing: null, reason: `error:${errorCode(err)}`, size_chars: null }
  }
  try {
    const agent = idOrNull(e.agent_id)
    if (finding.reason === null) {
      if (root !== null && agent !== null) clearGap(root, agent, finding.slice)
      return null
    }
    if (root === null || agent === null) throw new Error(root === null ? 'no project folder' : 'no agent id')
    const { agent_type } = e
    const tool_use_id = idOrNull(e.tool_use_id)
    writeGap(root, { kind: 'GAP', check: 'handback-schema', ...finding, agent_id: agent, agent_type, tool_use_id, warn_oversize: null, at })
    return null
  } catch (err) {
    return GAP_NOT_SAVED(lineOf(err))
  }
}

// The grade of a builder's hand-back that claims done, or null: no such hand-back, no grade, or a call that cannot be read.
function claimedGrade(e) {
  try {
    if (e.tool_name !== HANDBACK_TOOL || !BUILDER_IDS.includes(sectionIdFromType(e.agent_type))) return null
    const report = parseReport(extractReport(e.tool_input?.message))
    return HONEST_STATUSES.includes(report.status) ? null : report.quality
  } catch {
    return null
  }
}

// The refusal of a hand-back whose check broke with err: a grade that nothing checked does not pass either, so a done hand-back with one is refused as
// when its transcript cannot back it. null for any other hand-back or call, which goes on.
export function brokenGateReason(e, err) {
  const quality = claimedGrade(e)
  return quality === null ? null : uncheckedReason(quality, `the grade check failed (${lineOf(err)})`)
}
