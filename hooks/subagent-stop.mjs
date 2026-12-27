import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { BUILDER_IDS, PREFIX, extractReport, sectionIdFromType } from './lib/report.mjs'
import { emptyCited } from './lib/citation.mjs'
import { startHookClock } from './lib/deadline.mjs'
import { REVIEWER_TYPE } from './lib/grade.mjs'
import { escapeLine, recordHandback } from './lib/handback-diff.mjs'
import { finalAgentText } from './lib/transcript.mjs'
import { markStopped, release } from './lib/heads.mjs'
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

// The project root of a section's event, worked out once so the REPORT and the hand-back record go under the same folder; null for any other
// agent's event and for one with no usable project folder.
export const rootOf = (e, env = process.env) => (typeof e?.agent_type === 'string' && e.agent_type.startsWith(PREFIX) ? recordRoot(e, env) : null)

// Every section REPORT is saved, ungraded ones too, at the root of the session's project (CLAUDE_PROJECT_DIR, else the event's cwd).
// The clean-code gate is enforced earlier, when the REPORT is handed back (pre-tool-use.mjs): by the time a section stops, the supervisor already has its REPORT.
// Returns the file, or null when nothing was saved; say gets the one line for the user when a REPORT is held back (keepsOut). root is
// the event's project root when the caller has worked it out already (rootOf).
export function saveFromEvent(e, now = new Date(), env = process.env, say = () => {}, root = rootOf(e, env)) {
  const id = sectionIdFromType(e?.agent_type)
  if (!id || root === null) return null
  const block = extractReport(e.last_assistant_message || finalAgentText(e.agent_transcript_path))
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

// A builder head that stops has its stop noted, so it counts as over however its transcript ends, and gives up its type's reservation
// (lib/heads.mjs), so the next head of that type starts without waiting for it to expire. Internal stops (agent_type '') and other agents hold
// none. Each is tried whether or not the other failed. Returns a line for the user when one did, else null.
export function releaseHead(e, home = homedir()) {
  const id = sectionIdFromType(e?.agent_type)
  if (!BUILDER_IDS.includes(id)) return null
  const failures = [
    failureOf(`the ${id} section's stop was not noted`, () => markStopped(e, home)),
    failureOf(`the ${id} section's reservation was not released`, () => release(e, id, home)),
  ].filter(line => line !== null)
  return failures.length === 0 ? null : failures.join('; ')
}

// A section that stops without having handed back still gets its hand-back diff record (lib/handback-diff.mjs), with trigger stop,
// so it never drops out of the escape count; one that handed back has its record already. startedAt is the hook clock's start and root the
// event's project root, when the caller has them. Returns the escape line, or null.
export function stopRecord(e, env = process.env, home = homedir(), startedAt, root) {
  if (e === null) return null
  return escapeLine(recordHandback(e, { trigger: 'stop', report: e.last_assistant_message || finalAgentText(e.agent_transcript_path), env, home, startedAt, root }))
}

const notice = text => process.stdout.write(JSON.stringify({ systemMessage: `${MESSAGE_PREFIX}: ${text}` }))
export const sayLine = line => process.stdout.write(JSON.stringify({ systemMessage: line }))

if (isMainModule(import.meta.url)) {
  const startedAt = startHookClock() // the REPORT's and the record's git work share one budget from here (deadline.mjs)
  readStdinJson()
    .then(e => {
      const unreleased = releaseHead(e)
      const lines = unreleased === null ? [] : [`${MESSAGE_PREFIX}: ${unreleased}`]
      const skipped = skipNotice(e)
      const root = rootOf(e)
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
    .catch(err => notice(`the REPORT was not saved: ${lineOf(err)}`))
}
