import { readFileSync } from 'node:fs'
import { contentOf, subagentBase, unread } from './head-context.mjs'

const REVIEWER_TYPE = 'section-team:reviewer'
const NO_REVIEWER_CALL = 'section-team: your REPORT gives a grade, but no reviewer call is in your transcript. Run section-team:reviewer on your changed files.'
const AGENT_ID = /agentId:\s*([\w-]+)/g
// A line of the GRADE block: the harness indents it and a model may bold it. Prose that only mentions an overall grade does not start with it.
const OVERALL_LINE = /^[ \t*_#>-]*Overall[ \t*_]*:[ \t*_]*(\d+(?:\.\d+)?)[ \t]*\/[ \t]*10\b/gim

// An item line of the GRADE block, decorated the same way; `n/a` has no digits and so is no score.
const ITEM_LINE = /^[ \t*_#>-]*(structure|naming|duplication|size|errors|tests|security|leftovers)[ \t*_]*:[ \t*_]*(\d+(?:\.\d+)?)\b/i
const FIXES_LINE = /^[ \t*_#>-]*Fixes[ \t*_]*:/i

const lastMatch = (pattern, text) => [...text.matchAll(pattern)].at(-1)?.[1]
// Assistant turns only: transcripts also keep copies of API requests, later in the file than the results of the calls they copy.
const toolUsesOf = entry => (entry?.type === 'assistant' ? contentOf(entry).filter(part => part?.type === 'tool_use') : [])
const isReviewerCall = part => (part.name === 'Agent' || part.name === 'Task') && part.input?.subagent_type === REVIEWER_TYPE
const textOf = content => (Array.isArray(content) ? content.map(part => part?.text ?? '').join('\n') : String(content ?? ''))

// Who a queued hand-back comes from. Anything else queued (a message from the supervisor) has no sender.
export function senderOf(prompt) {
  const from = /^<agent-message from="([^"]*)">/.exec(prompt)?.[1]
  return from ?? (prompt.startsWith('<task-notification>') ? /<task-id>([^<]*)<\/task-id>/.exec(prompt)?.[1] : undefined)
}

const queuedPrompts = entries => entries.filter(entry => entry?.type === 'attachment' && entry.attachment?.type === 'queued_command').map(entry => String(entry.attachment.prompt ?? ''))

// What the reviewer said after its last ask, oldest first: the tool_result, then what came as queued_command attachments from the
// agent id it names, because the desktop app delivers helper results that way. Nobody else's text can pass as its grade.
// A section that resumed the reviewer asked it again, and a supervisor may relay that answer in words, so the earlier grade no longer counts.
function reviewerAnswers(later, callId) {
  const result = textOf(later.flatMap(contentOf).find(part => part?.type === 'tool_result' && part.tool_use_id === callId)?.content)
  const reviewer = lastMatch(AGENT_ID, result)
  if (reviewer === undefined) return [result]
  const resumedAt = later.findLastIndex(entry => toolUsesOf(entry).some(part => part.name === 'SendMessage' && part.input?.to === reviewer))
  const delivered = queuedPrompts(later.slice(resumedAt + 1)).filter(prompt => senderOf(prompt) === reviewer)
  return resumedAt < 0 ? [result, ...delivered] : delivered
}

// The item scores of the block after the answer's last Overall line, up to its Fixes: line. Earlier prose is not a score.
function itemScores(answer) {
  const last = [...answer.matchAll(OVERALL_LINE)].at(-1)
  const block = answer.slice(last.index).split('\n').slice(1)
  const end = block.findIndex(line => FIXES_LINE.test(line))
  return (end < 0 ? block : block.slice(0, end)).flatMap(line => {
    const found = ITEM_LINE.exec(line)
    return found ? [{ name: found[1].toLowerCase(), score: Number(found[2]) }] : []
  })
}

const lowItemReason = (item, min) => `section-team: the reviewer scored ${item.name} ${item.score}/10, under the ${min}/10 minimum for an item. Give the fix list to a coder and grade again with a new Agent \`section-team:reviewer\` call, or hand back with \`Status: partial\` once the fix rounds are used.`

const UNREAD_HANDBACK = unread('hand-back')
const DECIDED = reason => ({ reason, notice: null })

// The verdict on a section's rows. A shape this code does not know (no tool call at all, or a reviewer answer with no Overall line) proves
// nothing, so the gate allows it with the one-line notice. skipped: rows that were not JSON, which may have held the call.
function refusal(entries, quality, gate, skipped) {
  const at = entries.findLastIndex(entry => toolUsesOf(entry).some(isReviewerCall))
  if (at < 0) {
    if (!entries.some(entry => toolUsesOf(entry).length > 0) || skipped > 0) return UNREAD_HANDBACK
    return DECIDED(NO_REVIEWER_CALL)
  }
  const answers = reviewerAnswers(entries.slice(at + 1), toolUsesOf(entries[at]).findLast(isReviewerCall).id)
  const answer = answers.findLast(text => lastMatch(OVERALL_LINE, text) !== undefined)
  if (answer === undefined) return UNREAD_HANDBACK
  const said = Number(lastMatch(OVERALL_LINE, answer))
  if (quality > said) return DECIDED(`section-team: your REPORT says ${quality}/10, but the reviewer said ${said}/10. Report the reviewer's grade.`)
  const min = gate?.minItem ?? null
  const low = min === null ? undefined : itemScores(answer).find(item => item.score < min)
  return DECIDED(low ? lowItemReason(low, min) : null)
}

// The rows of a transcript that are JSON, and how many were not (a half-written last line, a damaged row); null when the file cannot be read.
function transcriptEntries(file) {
  let lines
  try {
    lines = readFileSync(file, 'utf8').split('\n').filter(line => line.trim() !== '')
  } catch {
    return null
  }
  const entries = []
  for (const line of lines) {
    try {
      entries.push(JSON.parse(line))
    } catch { /* skipped, and counted below */ }
  }
  return { entries, skipped: lines.length - entries.length }
}

// The verdict for a REPORT whose grade the section's own transcript does not back. quality is the REPORT's grade;
// gate is the mode's, and its minItem is the lowest score the reviewer may have given any item.
// Hooks fail open, so a transcript that cannot be found, read or decided on denies nothing, and the user is told the hand-back went unchecked.
// The whole file is read, unlike the resume guard's tail: a missing call refuses here, and real reviewer calls sit up to megabytes
// from the end. It runs once per graded handback, not on every message.
export function gradeCheck(e, quality, gate) {
  const base = subagentBase(e, e?.agent_id)
  const rows = base === null ? null : transcriptEntries(`${base}.jsonl`)
  return rows === null ? UNREAD_HANDBACK : refusal(rows.entries, quality, gate, rows.skipped)
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const DOC_PATH = /(?:\.(?:md|mdx|txt|rst|adoc)$|(?:^|[\\/])(?:docs|\.team)[\\/])/i
const isCodeFile = path => typeof path === 'string' && !DOC_PATH.test(path)

// A shell write's target counts when it looks like a file path (a dot or a slash, not a number) and is no null device.
const pathLike = w => /[./\\]/.test(w) && !/^[\d.]+$/.test(w) && !/^(?:\/dev\/null|\$null|nul)$/i.test(w)
const unquote = w => w.replace(/^["']+|["']+$/g, '')
// A > or >> redirect and its target; => and -> are arrows, and >&1 names a stream.
const REDIRECT = /(?<![-=])>>?[ \t]*([^\s;&|<>()`]+)/g
const WRITE_VERB = /^(?:tee|sed|set-content|add-content|out-file)$/i
const PS_PATH_FLAG = /^-(?:path|literalpath|filepath)$/i

// The files a shell command writes, as far as its text says: redirects, tee, sed -i (its last word), and PowerShell's Set-Content,
// Add-Content and Out-File (the -Path, -LiteralPath or -FilePath value, else the first word that is no flag).
// ponytail: a text heuristic; a script, an interpreter's own file calls or a quoted path with spaces is not seen.
function shellTargets(command) {
  const targets = [...command.matchAll(REDIRECT)].map(m => m[1])
  for (const segment of command.split(/[;&|\r\n]+/)) {
    const words = segment.trim().split(/\s+/).map(unquote)
    const at = words.findIndex(w => WRITE_VERB.test(w))
    if (at < 0) continue
    const verb = words[at].toLowerCase()
    const rest = words.slice(at + 1)
    if (verb === 'tee') targets.push(...rest.filter(w => !w.startsWith('-')))
    else if (verb === 'sed') targets.push(...(rest.some(w => /^-[A-Za-z]*i|^--in-place/.test(w)) ? rest.slice(-1) : []))
    else {
      const flag = rest.findIndex(w => PS_PATH_FLAG.test(w))
      targets.push(flag >= 0 ? rest[flag + 1] : rest.find(w => !w.startsWith('-')))
    }
  }
  return targets.filter(w => typeof w === 'string').map(unquote)
}

// A call that writes code: Write, Edit or MultiEdit on a file that is no doc, a job for the section-team coder helper, or a Bash or
// PowerShell command that writes a file that is no doc.
const writesCode = part => (WRITE_TOOLS.has(part.name) && isCodeFile(part.input?.file_path))
  || ((part.name === 'Agent' || part.name === 'Task') && /coder$/.test(String(part.input?.subagent_type ?? '')))
  || (SHELL_TOOLS.has(part.name) && typeof part.input?.command === 'string' && shellTargets(part.input.command).some(t => pathLike(t) && isCodeFile(t)))

// Whether the section's own transcript shows it wrote code (writesCode; a doc is .md, .txt and the like, or under docs/ or .team/):
// true or false, or null when the transcript cannot be read. For a REPORT whose Changed line names no code.
export function wroteCode(e) {
  const base = subagentBase(e, e?.agent_id)
  const rows = base === null ? null : transcriptEntries(`${base}.jsonl`)
  if (rows === null) return null
  const wrote = rows.entries.some(entry => toolUsesOf(entry).some(writesCode))
  return wrote ? true : rows.skipped > 0 ? null : false
}

// The refusal alone, or null.
export const gradeRule = (e, quality, gate) => gradeCheck(e, quality, gate).reason
