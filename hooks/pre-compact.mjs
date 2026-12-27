// PreCompact: inside a builder head with a job card, prints one plain line that asks the summary to keep the card's ID (plain stdout
// with exit 0 becomes compaction instructions). It prints nothing otherwise, never JSON and never a decision, and always exits 0, so it
// never blocks a compaction; on its own error it writes one line to stderr.
import { homedir } from 'node:os'
import { cardFor, keepLine } from './lib/card.mjs'
import { isMainModule, lineOf, readStdinJson } from './lib/paths.mjs'

if (isMainModule(import.meta.url)) {
  const e = await readStdinJson()
  try {
    const card = e === null ? null : cardFor(homedir(), e)
    if (card !== null) process.stdout.write(`${keepLine(card)}\n`)
  } catch (err) {
    process.stderr.write(`section-team pre-compact: the job card could not be read (${lineOf(err)})\n`)
  }
}
