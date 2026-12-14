import { readFileSync } from 'node:fs'
import { OFF_UNIGNORED, finalAgentText, keepsOut } from './subagent-stop.mjs'
import { regradeLine } from './lib/regrade.mjs'
import { isMainModule, latestSummary, lineOf, projectDirOf, projectRoot, readStdinJson, writeReport } from './lib/paths.mjs'

const MESSAGE_PREFIX = 'section-team stop'
// The brief tells the supervisor to start its summary under this line: its own mark that the message is the summary.
const SUMMARY_HEADING = /^#{1,3} Team summary$/m

const isSection = e => typeof e?.agent_type === 'string' && e.agent_type.startsWith('section-team:')
const messageOf = e => (typeof e?.last_assistant_message === 'string' && e.last_assistant_message !== '' ? e.last_assistant_message : finalAgentText(e?.transcript_path))
const holds = (file, text) => {
  const saved = readFileSync(file, 'utf8')
  return saved === text || saved === `${text}\n`
}

// Saves the main session's last message as the supervisor summary when it has the heading, unless the newest summary already holds it.
// Checked in this order so an ordinary stop starts no git process. Returns the file, or null when nothing was saved; say gets the one
// line for the user when a summary is held back (keepsOut). write saves the file (writeReport; tests pass one that fails).
// ponytail: reads the whole transcript when the event carries no text; read only its tail if a stop ever gets slow.
export function saveSummary(e, now = new Date(), env = process.env, say = () => {}, write = writeReport) {
  if (isSection(e)) return null
  const text = messageOf(e)
  if (!SUMMARY_HEADING.test(text)) return null
  const dir = projectDirOf(e, env)
  if (dir === null) return null
  const root = projectRoot(dir)
  if (keepsOut(root)) {
    say(OFF_UNIGNORED)
    return null
  }
  const last = latestSummary(root, now)
  if (last !== null && holds(last, text)) return null
  // A notice, never a refusal: the supervisor passed fixes on without a testing re-grade (the 0.6.0 known gate hole). Fails open.
  try {
    const line = regradeLine(root, last)
    if (line !== null) say(line)
  } catch {
    // the notice is optional: an unreadable report folder must not cost the summary
  }
  return write(root, 'supervisor-summary', text, now)
}

// The line the hook shows when it cannot do its job, or null: input that is not JSON, or a summary with no usable project folder.
// The folder is checked before the text, so a stop with a usable folder reads its transcript only once, in saveSummary.
function skipNotice(e, env = process.env) {
  if (e === null) return 'skipped: the hook input is not JSON, so no summary was saved'
  if (isSection(e) || projectDirOf(e, env) !== null) return null
  return SUMMARY_HEADING.test(messageOf(e)) ? 'skipped: the hook input has no absolute cwd, so the summary was not saved' : null
}

// Everything the hook has to tell the user, joined into one line, or null: Claude Code reads one JSON object from a hook's output,
// so a notice and a failed save must not print two.
export function stopMessage(e, now = new Date(), env = process.env, write = writeReport) {
  const lines = []
  try {
    const skipped = skipNotice(e, env)
    if (skipped === null) saveSummary(e, now, env, line => lines.push(line), write)
    else lines.push(`${MESSAGE_PREFIX}: ${skipped}`)
  } catch (err) {
    lines.push(`${MESSAGE_PREFIX}: the summary was not saved: ${lineOf(err)}`)
  }
  return lines.length === 0 ? null : lines.join(' ')
}

const print = message => process.stdout.write(JSON.stringify({ systemMessage: message }))

if (isMainModule(import.meta.url)) {
  readStdinJson()
    .then(e => {
      const message = stopMessage(e)
      if (message !== null) print(message)
    })
    .catch(err => print(`${MESSAGE_PREFIX}: the summary was not saved: ${lineOf(err)}`))
}
