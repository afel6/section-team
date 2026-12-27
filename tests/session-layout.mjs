// A session laid out as Claude Code writes it, for tests: <dir>/<session>.jsonl, and per subagent <dir>/<session>/subagents/
// agent-<id>.meta.json and agent-<id>.jsonl. heads maps an agent id to { type, rows, toolUseId, parentAgentId } (parentAgentId only for an
// agent another agent started); no rows writes no transcript (a head just started). Returns dir.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function writeSession(dir, session, heads = {}) {
  const subagents = join(dir, session, 'subagents')
  mkdirSync(subagents, { recursive: true })
  for (const [id, { type, rows, toolUseId = `toolu_${id}`, parentAgentId }] of Object.entries(heads)) {
    writeFileSync(join(subagents, `agent-${id}.meta.json`), JSON.stringify({ agentType: type, toolUseId, parentAgentId }))
    if (rows) writeFileSync(join(subagents, `agent-${id}.jsonl`), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  }
  return dir
}

// A head's transcript that ended its turn, and one waiting on a tool call.
export const FINISHED = [{ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'All done.' }] } }]
export const WORKING = [
  { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_w', name: 'Read', input: {} }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'ok' }] } },
]
