// An agent's own transcript, read for its jobs: the rows that started them, and what the agent said last in the current one.
import { existsSync, readFileSync } from 'node:fs'

// A job starts at a coordinator message (even though the harness flags it isMeta) or at a real user row.
// Harness rows (isMeta: skill loads, hook feedback, system reminders; a background task's notification; the summary a compaction leaves) and tool
// results arrive mid-job and never start one.
const isToolResultOnly = content => Array.isArray(content) && content.every(part => part == null || part.type === 'tool_result')
const isHarnessRow = row => row.isMeta === true || row.isCompactSummary === true || row.origin?.kind === 'task-notification'
export const startsJob = row => row?.type === 'user' && (row.origin?.kind === 'coordinator' || (!isHarnessRow(row) && !isToolResultOnly(row.message?.content)))
// The text of a row's message content: its text parts, one per line, or the content itself when it is a string.
export const textOf = content => (Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : String(content ?? ''))

// The current job of a transcript: { prompt, final }. prompt is the text of the row that started the job, null when no row did; final is
// the job's last handback message, else its last assistant text, else ''. Neither reaches back past the job's first row.
export function currentJob(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !existsSync(transcriptPath)) return { prompt: null, final: '' }
  const rows = readFileSync(transcriptPath, 'utf8').split(/\r?\n/).filter(Boolean)
  let handback
  let lastText = ''
  for (let i = rows.length - 1; i >= 0; i--) {
    let row
    try {
      row = JSON.parse(rows[i])
    } catch {
      // A row cut off mid-write or not JSON holds no hand-back; the rows before it still do.
      continue
    }
    if (startsJob(row)) return { prompt: textOf(row.message?.content), final: handback ?? lastText }
    if (row?.type !== 'assistant' || !Array.isArray(row.message?.content)) continue
    const said = row.message.content.find(part => part?.type === 'tool_use' && part.name === 'SubagentHandback')?.input?.message
    if (handback === undefined && typeof said === 'string') handback = said
    const text = textOf(row.message.content)
    if (lastText === '' && text !== '') lastText = text
  }
  return { prompt: null, final: handback ?? lastText }
}

// Every row of a transcript, oldest first, and how many lines were left out because they are not JSON (a row cut off mid-write, a damaged one):
// { entries, skipped }. A blank line is neither. Throws when the file cannot be read.
export function readRows(transcriptPath) {
  const lines = readFileSync(transcriptPath, 'utf8').split('\n').filter(line => line.trim() !== '')
  const entries = lines.flatMap(line => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
  return { entries, skipped: lines.length - entries.length }
}

export const rowsOf = transcriptPath => readRows(transcriptPath).entries

// The text of each row that started a job, oldest first; the last is the prompt currentJob gives. Throws when the file cannot be read.
export const jobPrompts = transcriptPath => rowsOf(transcriptPath).filter(startsJob).map(row => textOf(row.message?.content))

// The current job's last handback, else its last assistant text, else ''.
export const finalAgentText = transcriptPath => currentJob(transcriptPath).final
