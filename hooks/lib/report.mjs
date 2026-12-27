import { DEFAULT_MODE, GATES } from './mode.mjs'

export const PREFIX = 'section-team:'
export const BUILDER_IDS = ['frontend', 'backend', 'database', 'testing', 'security', 'devops', 'uiux', 'docs', 'ai-llm', 'mobile']
export const ADVISOR_IDS = ['ai-engineer', 'data-scientist', 'plan-advisor']
export const SECTION_IDS = [...BUILDER_IDS, ...ADVISOR_IDS]
export const ADVISOR_HELPERS = ['section-team:scout'] // bare names (architect, planner) can resolve to a user's or cloned repo's agent with write tools; so only the namespaced scout is allowed; scout is read-only (Read, Grep, Glob, Skill; no write or shell tools)

export function sectionIdFromType(type) {
  if (typeof type !== 'string') return null
  if (!type.startsWith(PREFIX)) return null
  const id = type.slice(PREFIX.length)
  return SECTION_IDS.includes(id) ? id : null
}

// The marks a code fence line starts with, or undefined for any other line. A line with a backtick after its backticks is a code span.
const fenceMarks = line => /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1]
const toLf = text => text.replace(/\r\n?/g, '\n')

const FIELDS = {
  status: 'status', job: 'job', changed: 'changed', tests: 'tests', coordination: 'coordination',
  'helpers used': 'helpers', helpers: 'helpers', problems: 'problems', next: 'next', quality: 'quality',
}

// The REPORT field a line gives, as { key, value }, or null for any other line. A label is no longer than 'helpers used' and the spaces after the colon
// are read in one way only, so a long run of spaces takes time in step with its length.
function fieldOf(raw) {
  const match = /^([A-Za-z][A-Za-z ]{0,11}?)\s*:\s*(?!\s)(.*)$/.exec(raw.replace(/\*\*/g, '').replace(/^\s*[-*]\s+/, '').trim())
  const key = match === null ? undefined : FIELDS[match[1].toLowerCase()]
  return key === undefined ? null : { key, value: match[2].trim() }
}

// The fields that show that the text under a heading is a REPORT. One with no value counts for nothing, as in parseReport.
const REPORT_KEYS = ['status', 'changed', 'quality']
function marksReport(raw) {
  const field = fieldOf(raw)
  return field !== null && field.value !== '' && REPORT_KEYS.includes(field.key)
}

// The lines of a text from a heading on; when that heading stands in a code fence (fence is the marks that open it), only those before that fence closes.
// A block inside it opens with a language word and closes at the next plain fence line. One that opens plain looks like the end of the REPORT, so it
// counts as an inner block only when it holds a line that is not blank, a field the REPORT has not given yet stands below it and another plain fence line
// closes the REPORT after that. A closed REPORT with other text and then a plain block that gives such a field reads just the same, so that block is taken
// into the REPORT: nothing in the text tells the two apart.
function blockLines(text, fence) {
  const lines = text.split('\n')
  if (fence === null) return lines
  const given = new Set()
  let [end, isInner, isNew, isEmpty] = [-1, false, false, false] // isEmpty: only blank lines so far below a plain fence line
  for (const [n, line] of lines.entries()) {
    const marks = fenceMarks(line)
    if (marks?.startsWith(fence)) {
      const isPlain = line.trim() === marks
      if (isInner && (isEmpty || (!isPlain && end >= 0))) break // a block opens here, so the fence was closed before it
      if (!isInner && isPlain && (end < 0 || isNew)) [end, isNew] = [n, false]
      isInner = !isInner || !isPlain
      isEmpty = isPlain
      continue
    }
    if (line.trim() !== '') isEmpty = false
    const field = isInner ? null : fieldOf(line)
    if (field === null || field.value === '' || given.has(field.key)) continue
    given.add(field.key)
    isNew = true
  }
  return end < 0 ? lines : lines.slice(0, end)
}

// The REPORT heading that counts, as { index, fence }, or undefined when there is none; fence is the marks of the code fence it stands in, or null. The
// contract ends the message with the report, so it is the last one with a Status, Changed or Quality line between it and the next: a mere title that
// starts with "Report" (## Report notes) hides no REPORT above it. With no such line under any of them, it is the last one.
function reportHeading(lf) {
  const starts = [...lf.matchAll(/^[ \t]*#{1,6}[ \t]*REPORT\b.*$/gim)].map(match => match.index)
  let [count, last] = [0, null]
  const headings = starts.map((index, n) => {
    const fences = lf.slice(starts[n - 1] ?? 0, index).split('\n').flatMap(line => fenceMarks(line) ?? [])
    count += fences.length
    last = fences.at(-1) ?? last
    const fence = count % 2 === 1 ? last : null
    return { index, fence, isReport: blockLines(lf.slice(index, starts[n + 1]), fence).some(marksReport) }
  })
  return headings.findLast(heading => heading.isReport) ?? headings.at(-1)
}

// The text above the REPORT heading that counts, in LF line ends and trimmed; null when there is no REPORT heading.
export function reportHead(text) {
  if (typeof text !== 'string') return null
  const lf = toLf(text)
  const heading = reportHeading(lf)
  return heading ? lf.slice(0, heading.index).trim() : null
}

// The REPORT of a message: from the heading that counts to the end, or to the end of the code fence it stands in; null when there is none.
export function extractReport(text) {
  if (typeof text !== 'string') return null
  const lf = toLf(text)
  const heading = reportHeading(lf)
  if (!heading) return null
  return blockLines(lf.slice(heading.index).replace(/^[ \t]+/, ''), heading.fence).join('\n').trimEnd() + '\n'
}

// A path starts where no path character comes before it, so a long run of them is tried once, not from each of its characters.
const PATH_LIKE = /(?<![\w./\\-])[\w./\\-]+\.[A-Za-z0-9]+/g
const DOC_FILE = /\.(md|mdx|txt|rst|adoc)$/i

// A path under .team/ (a note, a report, a -details.md file) is the team's own record, never a change to grade:
// a separator or the line start, any folders ending in a slash, then .team/ and the rest of that path, in path characters only,
// so a code path joined to it by | < + & stays on the line; letters and digits of any script count as path characters.
const TEAM_PATH = /(?:^|[\s,;(`'"])(?:[\p{L}\p{N}_.@~:/\\-]*[/\\])?\.team[/\\][\p{L}\p{N}_.@~/\\-]*/gu
const withoutTeamPaths = changed => changed.replace(TEAM_PATH, ' ')

// The file paths a REPORT's Changed line names outside .team/, with / between folders and no leading ./, each once.
export function changedPaths(changed) {
  if (typeof changed !== 'string') return []
  const paths = (withoutTeamPaths(changed).match(PATH_LIKE) ?? []).map(path => path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''))
  return [...new Set(paths)]
}

// Whether a REPORT's Changed line names any file that is not a doc. Free text without file names counts as no code.
export function changesCode(changed) {
  if (typeof changed !== 'string') return false
  return (withoutTeamPaths(changed).match(PATH_LIKE) ?? []).some(path => !DOC_FILE.test(path))
}

// The reviewer's pass mark for the overall grade in the default mode; the generated PASS_RULE uses it too.
export const PASS_OVERALL = GATES[DEFAULT_MODE].passOverall

// Whether a REPORT's Changed line names any file at all, docs included (a gate with gradeAll grades those too).
// The contract is `<files, or "none">`, so a line that does not open with a no-change value counts as files, however it is worded.
const NO_CHANGE = /^[\s`'"*_(]*(?:(?:none|nothing|n\/a|no|unchanged)\b|[-—–]|$)/i
// A no-change opener that still names a file counts too: a dotted name, a dotfile, a path with a directory or a well-known extensionless name.
const EXTRA_FILE = /(?:^|[\s,;(`'"])(?:\.[\w-][\w.-]*|(?![nN]\/[aA](?![\w-]))[\w.-]+[/\\][\w./\\-]+|(?:Dockerfile|Makefile|LICENSE|LICENCE|Procfile|Gemfile|Rakefile|Jenkinsfile|Vagrantfile|CODEOWNERS|NOTICE|COPYING)(?![\w-]))/
// A line that names a .team/ path is a file list, so only its other file names count, not the tags or words beside them.
export function changesFiles(changed) {
  if (typeof changed !== 'string') return false
  const rest = withoutTeamPaths(changed)
  const namesFile = rest.match(PATH_LIKE) !== null || EXTRA_FILE.test(rest)
  return namesFile || (rest === changed && !NO_CHANGE.test(changed))
}

// partial, blocked and ungraded are the honest ways out, so a section can never be stuck at the gate.
export const HONEST_STATUSES = ['blocked', 'partial', 'ungraded']
// gradeAll: the mode grades every changed file, not only code.
export const claimsDoneWithCode = (report, gradeAll = false) => !HONEST_STATUSES.includes(report.status) && (gradeAll ? changesFiles(report.changed) : changesCode(report.changed))

// A parsed REPORT that changed code but carries no reviewer grade must go through the gate first.
export function needsGate(report, gradeAll = false) {
  return claimsDoneWithCode(report, gradeAll) && report.quality === null
}

// A REPORT that claims done with a grade under the pass mark (the project mode's, Balanced's by default) skipped its fix rounds.
export function failsGate(report, passOverall = PASS_OVERALL, gradeAll = false) {
  return claimsDoneWithCode(report, gradeAll) && report.quality !== null && report.quality < passOverall
}

// A Quality line that opens with n/a gives no grade, whatever other count it holds ("n/a (docs only; 10/10 links resolve)").
const NO_GRADE = /^[\s`'"*_(]*n\/a(?![a-z0-9])/i

// A grade out of 10. It starts at the first digit of a number, so a long run of digits is tried once.
const GRADE = /(?<!\d)(\d+(?:\.\d+)?)\s*\/\s*10\b/

// A status word where it starts a word ("unblocked" and "un-blocked" hold none), alone or with the word right before it that denies it ("not blocked", "no
// longer blocked", "previously blocked"), which takes it off the line. The words that can deny are read with it, so a long run between them is tried once.
// A word of DENIES_BESIDE does that only beside another status word: "the deploy was blocked" alone says blocked. "was done" and "were done" say done.
const DENIES = String.raw`not?|none|nothing|never|no\s+longer|\p{L}+n['’]t`
const DENIES_BESIDE = String.raw`neither|nor|without|previously|(?:was|were)(?![\s\x60'"*_]+done)`
const WORD = 'ungraded|partial|blocked|done'
const STATUS_WORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}]-?)(?:(?:(?:${DENIES})|(?<beside>${DENIES_BESIDE}))[\s\x60'"*_]+(?<denied>${WORD})|(?<plain>${WORD}))`, 'giu')
function statusWord(status) {
  const found = [...status.matchAll(STATUS_WORD)].map(match => match.groups)
  return found.find(({ plain }) => plain !== undefined)?.plain ?? found.find(({ beside }) => beside !== undefined)?.denied
}

// The REPORT's fields as they are written; the first line that gives a field counts.
function fieldsIn(block) {
  const out = { status: '', job: '', changed: '', tests: '', coordination: '', helpers: '', problems: '', next: '', quality: '' }
  if (typeof block !== 'string') return out
  for (const raw of toLf(block).split('\n')) {
    const field = fieldOf(raw)
    if (field !== null && out[field.key] === '') out[field.key] = field.value
  }
  return out
}

// quality: the reviewer's overall grade as a number, or null for "n/a (no code)" and a missing line.
export function parseReport(block) {
  const out = fieldsIn(block)
  const grade = NO_GRADE.test(out.quality) ? null : GRADE.exec(out.quality)
  return {
    ...out,
    status: (statusWord(out.status) ?? out.status.split(/[\s|·,—-]+/)[0] ?? '').toLowerCase(),
    quality: grade ? Number(grade[1]) : null,
  }
}

// Whether a REPORT's Quality line opens with n/a and gives a grade after it, which counts for none.
export function hidesGrade(block) {
  const { quality } = fieldsIn(block)
  return NO_GRADE.test(quality) && GRADE.test(quality)
}
