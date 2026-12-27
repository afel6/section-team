import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { BUILDER_IDS, PREFIX, extractReport, sectionIdFromType } from './lib/report.mjs'
import { emptyCited } from './lib/citation.mjs'
import { startHookClock } from './lib/deadline.mjs'
import { REVIEWER_TYPE, handedBack } from './lib/grade.mjs'
import { escapeLine, recordHandback } from './lib/handback-diff.mjs'
import { brokenGateReason, handbackGate, handbackSchema, refuse } from './lib/handback-gate.mjs'
import { ALLOW, HANDBACK_TOOL } from './lib/head-context.mjs'
import { finalAgentText } from './lib/transcript.mjs'
import { clearRefusals, countRefusal, markStopped, release } from './lib/heads.mjs'
import { OFF_MODE, readMode } from './lib/mode.mjs'
import { isIgnored, isMainModule, lineOf, projectDirOf, readStdinJson, recordRoot, writeReport } from './lib/paths.mjs'

const MESSAGE_PREFIX = 'section-team subagent-stop'
const PLUGIN_FILE = new URL('../.claude-plugin/plugin.json', import.meta.url)

// Session start excludes .team/ from git only in a project that is not off, so a file saved in an off project can land in the user's tree.
export const OFF_UNIGNORED = 'section-team: this project is off and git does not ignore .team/, so no report was saved.'

// Whether nothing may be saved under root's .team/: the project is off and git does not ignore the folder. Outside git counts as not ignored,
// as for a saved request. git is asked only for an off project.
export const keepsOut = (root, setting = readMode(root)) => setting.off === true && !isIgnored(root, '.team/')

// The plugin's version, or 'unknown': the stamp is a label, so a file it cannot read must not cost the REPORT.
export function pluginVersion(file = PLUGIN_FILE) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

// A saved REPORT ends with what produced it, so a later audit can tell. parseReport ignores the field.
function stamped(block, setting) {
  const mode = setting.off ? OFF_MODE : setting.mode
  return `${block}Plugin:       section-team ${pluginVersion()}, mode ${setting.modeUsable ? mode : 'unknown'}\n`
}

export { finalAgentText }

// What a section says as it stops: the event's own text, else its transcript's.
const closingText = e => e.last_assistant_message || finalAgentText(e.agent_transcript_path)

// The project root of a section's event, worked out once so the REPORT and the hand-back record go under the same folder; null for any other
// agent's event and for one with no usable project folder.
export const rootOf = (e, env = process.env) => (typeof e?.agent_type === 'string' && e.agent_type.startsWith(PREFIX) ? recordRoot(e, env) : null)

// Every section REPORT is saved, ungraded ones too, at the root of the session's project (CLAUDE_PROJECT_DIR, else the event's cwd).
// The clean-code gate comes before it: on the SubagentHandback call (pre-tool-use.mjs), or at the stop itself (judgeStop).
// Returns the file, or null when nothing was saved; say gets the one line for the user when a REPORT is held back (keepsOut). root is
// the event's project root when the caller has worked it out already (rootOf).
export function saveFromEvent(e, now = new Date(), env = process.env, say = () => {}, root = rootOf(e, env)) {
  const id = sectionIdFromType(e?.agent_type)
  if (!id || root === null) return null
  const block = extractReport(closingText(e))
  if (!block) return null
  const setting = readMode(root)
  if (keepsOut(root, setting)) {
    say(OFF_UNIGNORED)
    return null
  }
  return writeReport(root, id, stamped(block, setting), now)
}

// The line the hook shows when it cannot do its job, or null: input that is not JSON, or a section event with no usable project dir.
// Any other event is not a section's, so there is nothing to save and nothing to say.
export function skipNotice(e, env = process.env) {
  if (e === null) return 'skipped: the hook input is not JSON, so no REPORT was saved'
  const id = sectionIdFromType(e?.agent_type)
  return id && projectDirOf(e, env) === null ? `skipped: the hook input has no absolute cwd, so the ${id} REPORT was not saved` : null
}

// The line for the user when a step of a head's stop failed, else null.
function failureOf(what, step) {
  try {
    step()
    return null
  } catch (err) {
    return `${what}: ${lineOf(err)}`
  }
}

// How often a section is sent back for one hand-back before its stop goes through; Claude Code itself lets one through after 8 in a row.
const MAX_SEND_BACKS = 3

// Why a refused stop is not sent back once more: null when it is.
function endsSendBacks(e, home) {
  try {
    return countRefusal(e, MAX_SEND_BACKS, home) ? null : `already sent back ${MAX_SEND_BACKS} times`
  } catch (err) {
    return `its refusals cannot be counted: ${lineOf(err)}`
  }
}
const wentThrough = (id, why, reason) =>
  `section-team: the ${id} section's hand-back went through without a backed grade (${why}). The refusal was: ${reason.replace(/^section-team: /, '')}`

const NOT_JUDGED = Object.freeze({ handback: null, ...ALLOW })

// Claude Code offers the SubagentHandback tool in auto mode only: in the other permission modes a builder's closing text is its hand-back, and it is judged
// here as that call is (lib/handback-gate.mjs). The mode can change while a section runs, so one that handed back by the tool is not judged again. Nor is
// one that handed back by the StructuredOutput tool, as a workflow with an output schema asks: its closing text is no hand-back.
// Gives { handback, reason, notice }: the hand-back judged, as the event of such a call, null when none was; why the section is sent back, null when its
// stop goes through; and then the line for the user, or null. An error of the check refuses what the tool call's would.
function judgeStop(e, env = process.env, home = homedir()) {
  const id = sectionIdFromType(e?.agent_type)
  if (!BUILDER_IDS.includes(id) || e.permission_mode === 'auto') return NOT_JUDGED
  let handback = null
  let verdict
  try {
    handback = { ...e, tool_name: HANDBACK_TOOL, tool_input: { message: closingText(e) } }
    if (handedBack(e)) return NOT_JUDGED
    verdict = handbackGate(id, handback, env, home)
  } catch (err) {
    const reason = brokenGateReason(handback, err)
    verdict = reason === null ? { reason, notice: `${MESSAGE_PREFIX}: no rule was checked: ${lineOf(err)}` } : refuse(reason)
  }
  const why = verdict.reason === null ? null : endsSendBacks(e, home)
  return why === null ? { handback, ...verdict } : { handback, reason: null, notice: wentThrough(id, why, verdict.reason) }
}

// A builder head that stops has its stop noted, so it counts as over however its transcript ends, and gives up its type's reservation
// (lib/heads.mjs), so the next head of that type starts without waiting for it to expire. The count of its refused stops ends too. Internal stops
// (agent_type '') and other agents hold none. Each is tried whether or not another failed. Returns a line for the user when one did, else null.
export function releaseHead(e, home = homedir()) {
  const id = sectionIdFromType(e?.agent_type)
  if (!BUILDER_IDS.includes(id)) return null
  const failures = [
    failureOf(`the ${id} section's stop was not noted`, () => markStopped(e, home)),
    failureOf(`the ${id} section's reservation was not released`, () => release(e, id, home)),
    failureOf(`the count of the ${id} section's refused stops was not removed`, () => clearRefusals(e, home)),
  ].filter(line => line !== null)
  return failures.length === 0 ? null : failures.join('; ')
}

// A section that stops without a SubagentHandback call still gets its hand-back diff record (lib/handback-diff.mjs), with trigger stop,
// so it never drops out of the escape count; one that handed back has its record already. startedAt is the hook clock's start and root the
// event's project root, when the caller has them. Returns the escape line, or null.
export function stopRecord(e, env = process.env, home = homedir(), startedAt, root) {
  if (e === null) return null
  return escapeLine(recordHandback(e, { trigger: 'stop', report: closingText(e), env, home, startedAt, root }))
}

const sendBack = reason => process.stdout.write(JSON.stringify({ decision: 'block', reason }))
export const sayLine = line => process.stdout.write(JSON.stringify({ systemMessage: line }))

if (isMainModule(import.meta.url)) {
  const startedAt = startHookClock() // the git work of the gate, the REPORT and the record shares one budget from here (deadline.mjs)
  const lines = []
  readStdinJson()
    .then(e => {
      // First: a stop that is sent back is no stop yet, so nothing below is done for it.
      const { handback, reason, notice } = judgeStop(e)
      if (reason !== null) return sendBack(reason)
      if (notice !== null) lines.push(notice)
      const unreleased = releaseHead(e)
      if (unreleased !== null) lines.push(`${MESSAGE_PREFIX}: ${unreleased}`)
      const skipped = skipNotice(e)
      const root = rootOf(e)
      const unsaved = handback === null ? null : handbackSchema(sectionIdFromType(e.agent_type), handback, process.env, homedir(), root)
      if (unsaved !== null) lines.push(unsaved)
      if (skipped === null) saveFromEvent(e, new Date(), process.env, line => lines.push(line), root)
      else lines.push(`${MESSAGE_PREFIX}: ${skipped}`)
      try {
        const escapes = stopRecord(e, process.env, homedir(), startedAt, root)
        if (escapes !== null) lines.push(escapes)
      } catch (err) {
        process.stderr.write(`${MESSAGE_PREFIX}: the hand-back record was not saved: ${lineOf(err)}\n`)
      }
      if (lines.length > 0) sayLine(lines.join(' '))
      // Last, since a large packet takes time: nothing above waits for it, and what a stopped hook leaves goes at the next build (packet.mjs).
      try {
        if (e?.agent_type === REVIEWER_TYPE) emptyCited(e)
      } catch (err) {
        process.stderr.write(`${MESSAGE_PREFIX}: the reviewed packet was not emptied: ${lineOf(err)}\n`)
      }
    })
    .catch(err => sayLine([...lines, `${MESSAGE_PREFIX}: the REPORT was not saved: ${lineOf(err)}`].join(' ')))
}
