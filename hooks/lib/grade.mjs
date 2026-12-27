import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { HANDBACK_TOOL, contentOf, transcriptOf } from './head-context.mjs'
import { citationIn } from './packet.mjs'
import { readRows, startsJob } from './transcript.mjs'

export const REVIEWER_TYPE = 'section-team:reviewer'
// The kit's reviewer: the same agent and pass mark, installed by the kit plugin, so its type carries the kit's namespace.
export const KIT_REVIEWER_TYPE = 'kit:reviewer'
export const REVIEWER_TYPES = Object.freeze([REVIEWER_TYPE, KIT_REVIEWER_TYPE])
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
// Whether a part of a row's content, whatever it holds, is a call that starts a reviewer.
const isReviewerCall = part =>
  part?.type === 'tool_use' && (part.name === 'Agent' || part.name === 'Task') && REVIEWER_TYPES.includes(part.input?.subagent_type)
const textOf = content => (Array.isArray(content) ? content.map(part => part?.text ?? '').join('\n') : String(content ?? ''))
// The ids of the calls whose result is an error.
const failedCalls = rows =>
  new Set(rows.flatMap(contentOf).filter(part => part?.type === 'tool_result' && part.is_error === true).map(part => part.tool_use_id))
// What stands before the last /.team/ of a path.
const CHECKOUT_OF = /^(.+)[\\/]\.team[\\/]/is

// The checkout as one word, however a path names it: its real path, on Windows in lower case; one that is no longer there, as written.
function checkoutKey(checkout) {
  let real = checkout
  try {
    real = realpathSync.native(checkout)
  } catch { /* not there: as written */ }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

// The reviews a hand-back stands on, oldest first: the newest reviewer call for each checkout that a Packet line cites (the part of its path before
// /.team/), and one that cites none only when it is the last of all. Each is { id, at, cited, checkout, key }: the call's id and row, what its prompt cites
// (citationIn) and that checkout, null without one. A call whose result is an error, one the Agent entry refused, started no reviewer.
export function reviewsOf(rows) {
  const failed = failedCalls(rows)
  const calls = rows.flatMap((row, at) => toolUsesOf(row).filter(part => isReviewerCall(part) && !failed.has(part.id)).map(({ id, input }) => {
    const cited = citationIn(input.prompt)
    const path = cited.folder ?? cited.gap
    const checkout = path === undefined ? null : CHECKOUT_OF.exec(resolve(path))?.[1] ?? null
    return { id, at, cited, checkout, key: checkout === null ? null : checkoutKey(checkout) }
  }))
  return calls.filter((call, n) => (call.key === null ? n === calls.length - 1 : calls.findLastIndex(({ key }) => key === call.key) === n))
}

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

// The grade a reviewer's answer gives: its last Overall line and the lowest item score of the block after it (null when the block scores
// no item), or null when the answer has no Overall line.
export function gradeOf(answer) {
  const overall = lastMatch(OVERALL_LINE, String(answer ?? ''))
  if (overall === undefined) return null
  const scores = itemScores(String(answer)).map(item => item.score)
  return { overall: Number(overall), min_item: scores.length === 0 ? null : Math.min(...scores) }
}

const lowItemReason = (item, min) => `section-team: the reviewer scored ${item.name} ${item.score}/10${item.where}, under the ${min}/10 minimum for an item.`
  + ' Give the fix list to a coder and grade again with a new Agent `section-team:reviewer` call, or hand back with `Status: partial` once the fix rounds'
  + ' are used.'

const LOWEST_GRADE = 'Report the lowest grade. When it is under the pass mark, have that review done again with a new Agent `section-team:reviewer` call, or'
  + ' hand back with `Status: partial`.'

const DECIDED = reason => ({ reason, notice: null })

// The refusal of a grade that could not be checked: why it could not, and the way on. A section can always hand back as ungraded, and what kept the check
// from working may be over at the next try; an answer with no grade in it stays as it is, so that review is done again.
const TRY_AGAIN = 'Try the hand-back once more. If it is refused again, hand back with `Status: ungraded` and say why: the supervisor has the work graded.'
const REVIEW_AGAIN = 'Run section-team:reviewer again with a new Agent call and report the grade it gives, or hand back with `Status: ungraded` and say why.'
export const uncheckedReason = (quality, why, next = TRY_AGAIN) =>
  `section-team: your REPORT says ${quality}/10, but ${why}, so the grade cannot be checked. ${next}`

// Why no review stands behind a grade, when the rows hold none that started. skipped: rows that were not JSON, which may have held the call.
function noReviewReason(entries, quality, skipped) {
  const calls = entries.flatMap(toolUsesOf)
  if (calls.some(isReviewerCall)) return uncheckedReason(quality, 'every reviewer call in your transcript ended in an error')
  if (skipped > 0) return uncheckedReason(quality, 'some rows of your transcript cannot be read and the others hold no reviewer call')
  return calls.length === 0 ? uncheckedReason(quality, 'your transcript holds no tool call') : NO_REVIEWER_CALL
}

// The verdict on a section's rows: the REPORT is held to the lowest grade of the reviews it stands on (reviewsOf), and each item of each to the minimum.
// A shape this code does not know (no tool call at all, or a reviewer answer with no Overall line) proves nothing, so it backs no grade.
function refusal(entries, quality, gate, skipped) {
  const reviews = reviewsOf(entries)
  if (reviews.length === 0) return DECIDED(noReviewReason(entries, quality, skipped))
  const isOne = reviews.length === 1
  const answers = reviews.map(({ id, at, checkout }) => ({
    answer: reviewerAnswers(entries.slice(at + 1), id).findLast(text => lastMatch(OVERALL_LINE, text) !== undefined),
    where: isOne || checkout === null ? '' : ` for ${checkout}`,
  }))
  const graded = answers.filter(({ answer }) => answer !== undefined)
    .map(({ answer, where }) => ({ answer, where, said: Number(lastMatch(OVERALL_LINE, answer)) }))
  const over = graded.filter(({ said }) => quality > said).sort((a, b) => a.said - b.said)[0]
  if (over !== undefined) {
    const next = isOne ? "Report the reviewer's grade." : LOWEST_GRADE
    return DECIDED(`section-team: your REPORT says ${quality}/10, but the reviewer said ${over.said}/10${over.where}. ${next}`)
  }
  const min = gate?.minItem ?? null
  const items = min === null ? [] : graded.flatMap(({ answer, where }) => itemScores(answer).map(item => ({ ...item, where })))
  const low = items.find(item => item.score < min)
  if (low !== undefined) return DECIDED(lowItemReason(low, min))
  const silent = answers.find(({ answer }) => answer === undefined)
  if (silent === undefined) return DECIDED(null)
  return DECIDED(uncheckedReason(quality, `the reviewer's answer${silent.where} in your transcript has no \`Overall: <n>/10\` line`, REVIEW_AGAIN))
}

// The transcript's rows (readRows), or null when the file cannot be read.
function transcriptEntries(file) {
  try {
    return readRows(file)
  } catch {
    return null
  }
}

// The section's own transcript as { entries, skipped }, or null when it cannot be found or read.
function ownRows(e) {
  const file = transcriptOf(e, e?.agent_id)
  return file === null ? null : transcriptEntries(file)
}

// The tools a section hands back by: SubagentHandback, and StructuredOutput when a workflow started it with an output schema.
const HANDBACK_TOOLS = Object.freeze([HANDBACK_TOOL, 'StructuredOutput'])

// Whether the section has handed back its current job by one of these tools: its own transcript shows such a call since the job began, and no error as its
// result (that one was refused). A transcript that cannot be read shows none.
export function handedBack(e) {
  const rows = ownRows(e)?.entries ?? []
  const job = rows.slice(rows.findLastIndex(startsJob) + 1)
  const failed = failedCalls(job)
  return job.flatMap(toolUsesOf).some(part => HANDBACK_TOOLS.includes(part.name) && !failed.has(part.id))
}

// The verdict for a REPORT whose grade the section's own transcript does not back. quality is the REPORT's grade;
// gate is the mode's, and its minItem is the lowest score the reviewer may have given any item (null: the grade alone is checked).
// A grade passes only on what the transcript shows, so one that cannot be found, read or decided on refuses it and says so.
// The whole file is read, unlike the resume guard's tail: a missing call refuses here, and real reviewer calls sit up to megabytes
// from the end. It runs once per graded handback, not on every message.
export function gradeCheck(e, quality, gate) {
  const rows = ownRows(e)
  return rows === null ? DECIDED(uncheckedReason(quality, 'your transcript is missing or cannot be read')) : refusal(rows.entries, quality, gate, rows.skipped)
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const fileOf = part => part.input?.file_path ?? part.input?.notebook_path // NotebookEdit names its file by notebook_path
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const DOC_PATH = /(?:\.(?:md|mdx|txt|rst|adoc)$|(?:^|[\\/])(?:docs|\.team)[\\/])/i
export const isCodeFile = path => typeof path === 'string' && !DOC_PATH.test(path)

// A shell write's target counts when it looks like a file path (a dot or a slash, not a number) and is no null device.
const pathLike = w => /[./\\]/.test(w) && !/^[\d.]+$/.test(w) && !/^(?:\/dev\/null|\$null|nul)$/i.test(w)
// The quotes at both ends of a word go. Those at its end start where no quote comes before them, so a long run inside the word is tried once.
const unquote = w => w.replace(/^["']+|(?<!["'])["']+$/g, '')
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

// The code files (no docs, no null device) a shell command writes.
const codeTargets = command => shellTargets(command).filter(t => pathLike(t) && isCodeFile(t))

// A call that writes code: Write, Edit, MultiEdit or NotebookEdit on a file that is no doc, a job for the section-team coder helper, or a Bash or
// PowerShell command that writes a file that is no doc.
const writesCode = part => (WRITE_TOOLS.has(part.name) && isCodeFile(fileOf(part)))
  || ((part.name === 'Agent' || part.name === 'Task') && /coder$/.test(String(part.input?.subagent_type ?? '')))
  || (SHELL_TOOLS.has(part.name) && typeof part.input?.command === 'string' && codeTargets(part.input.command).length > 0)

// Whether the section's own transcript shows it wrote code (writesCode; a doc is .md, .txt and the like, or under docs/ or .team/):
// true or false, or null when the transcript cannot be read. For a REPORT whose Changed line names no code.
export function wroteCode(e) {
  const rows = ownRows(e)
  if (rows === null) return null
  const wrote = rows.entries.some(entry => toolUsesOf(entry).some(writesCode))
  return wrote ? true : rows.skipped > 0 ? null : false
}

// A path of Git Bash, the Bash tool's shell on Windows, as the Windows path it names: /c/dir/file is C:/dir/file.
const fromGitBash = path => path.replace(/^\/([a-z])\//i, (_, drive) => `${drive.toUpperCase()}:/`)
// ~ and $HOME at the start of a shell path; no other variable is followed.
const HOME_PREFIX = /^(?:~|\$HOME|\$\{HOME\})(?=[\\/])/

// The files the section's own transcript shows it wrote, docs included: { paths, since }, or null when the transcript cannot be read. paths are
// the Write, Edit, MultiEdit and NotebookEdit paths and the shell write targets that look like a file, as written there (a shell target under ~/ or
// $HOME/ as one under home, and on Windows a Bash target as its Windows path), each once in the order first written (a coder helper's writes are in
// the helper's own transcript); isCodeFile tells the code files among them. since is the time (ms) of the transcript's first dated row, when the
// section started, or NaN when no row is dated.
export function writesOf(e, platform = process.platform, home = homedir()) {
  const rows = ownRows(e)
  if (rows === null) return null
  const shellPaths = ({ name, input }) => (typeof input?.command === 'string' ? shellTargets(input.command).filter(pathLike) : [])
    .map(path => path.replace(HOME_PREFIX, () => home))
    .map(path => (platform === 'win32' && name === 'Bash' ? fromGitBash(path) : path))
  const pathsOf = part => (WRITE_TOOLS.has(part.name) ? [fileOf(part)] : SHELL_TOOLS.has(part.name) ? shellPaths(part) : [])
  const paths = rows.entries.flatMap(entry => toolUsesOf(entry).flatMap(pathsOf)).filter(path => typeof path === 'string')
  return { paths: [...new Set(paths)], since: Date.parse(rows.entries.find(entry => typeof entry?.timestamp === 'string')?.timestamp) }
}

// The refusal alone, or null.
export const gradeRule = (e, quality, gate) => gradeCheck(e, quality, gate).reason
