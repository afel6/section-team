// SubagentStart: binds the job card the supervisor's Agent call named (kept in the head's reservation, lib/heads.mjs) to the builder
// head that call started, and names it to the head once. It never blocks a start: on its own error it says so in one line.
import { homedir } from 'node:os'
import { bindCard, isAgentId, pruneCards, readMade, shortId } from './lib/card.mjs'
import { reservedCard } from './lib/heads.mjs'
import { isMainModule, lineOf, readStdinJson } from './lib/paths.mjs'
import { BUILDER_IDS, PREFIX, sectionIdFromType } from './lib/report.mjs'

const MESSAGE_PREFIX = 'section-team subagent-start'

// The line the head gets, or null when it gets no card: not a builder, no usable agent id, or no card named for it.
export function bindStart(e, home = homedir()) {
  const type = sectionIdFromType(e?.agent_type)
  if (!BUILDER_IDS.includes(type) || !isAgentId(e.agent_id)) return null
  const ref = reservedCard(e, type, home)
  if (ref === null) return null
  const card = readMade(home, ref)
  if (card === null) throw Object.assign(new Error(`card ${ref} was named but not found`), { code: 'card_missing' })
  if (card.agent_type !== `${PREFIX}${type}`) throw Object.assign(new Error(`card ${ref} is for another section`), { code: 'card_wrong_type' })
  bindCard(home, e, card)
  return `JOB CARD ${shortId(card)} ${card.id}`
}

if (isMainModule(import.meta.url)) {
  const e = await readStdinJson()
  const problems = []
  let line = null
  try {
    line = e === null ? null : bindStart(e)
  } catch (err) {
    problems.push(`the job card was not bound (${lineOf(err)}); the head starts without it`)
  }
  try {
    pruneCards(homedir())
  } catch (err) {
    problems.push(`old job cards were not deleted (${lineOf(err)})`)
  }
  const notice = problems.length === 0 ? {} : { systemMessage: `${MESSAGE_PREFIX}: ${problems.join('; ')}` }
  const output = line === null ? {} : { hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: line } }
  if (line !== null || problems.length > 0) process.stdout.write(JSON.stringify({ ...notice, ...output }))
}
