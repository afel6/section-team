// PostToolUse on SubagentHandback: writes the hand-back diff record of the section that handed back (lib/handback-diff.mjs). Report
// only: the hand-back has already happened, and this hook never asks to block anything. It prints one line only when the record
// lists escapes; when the record cannot be written it says so in one line on stderr. It always exits 0.
import { startHookClock } from './lib/deadline.mjs'
import { escapeLine, recordHandback } from './lib/handback-diff.mjs'
import { isMainModule, lineOf, readStdinJson } from './lib/paths.mjs'

const MESSAGE_PREFIX = 'section-team post-tool-use'

if (isMainModule(import.meta.url)) {
  const startedAt = startHookClock() // all the git work of this process is counted from here (deadline.mjs)
  try {
    const e = await readStdinJson()
    const result = e?.tool_name === 'SubagentHandback' ? recordHandback(e, { trigger: 'handback', report: e.tool_input?.message, startedAt }) : null
    const line = escapeLine(result)
    if (line !== null) process.stdout.write(JSON.stringify({ systemMessage: line }))
  } catch (err) {
    process.stderr.write(`${MESSAGE_PREFIX}: the hand-back record was not saved: ${lineOf(err)}\n`)
  }
}
