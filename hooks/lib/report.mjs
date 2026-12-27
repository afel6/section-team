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

const isFenceLine = line => /^[ \t]*(```|~~~)/.test(line)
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

// The lines of a text from a heading on; when that heading stands in a code fence, only those before the fence closes.
function blockLines(text, isFenced) {
  const lines = text.split('\n')
  const close = isFenced ? lines.findIndex(isFenceLine) : -1
  return close > 0 ? lines.slice(0, close) : lines
}

// The REPORT heading that counts, as { index, isFenced }, or undefined when there is none. The contract ends the message with the report, so it is the
// last one with a Status, Changed or Quality line between it and the next: a mere title that starts with "Report" (## Report notes) hides no REPORT
// above it. With no such line under any of them, it is the last one.
function reportHeading(lf) {
  const starts = [...lf.matchAll(/^[ \t]*#{1,6}[ \t]*REPORT\b.*$/gim)].map(match => match.index)
  let fences = 0
  const headings = starts.map((index, n) => {
    fences += lf.slice(starts[n - 1] ?? 0, index).split('\n').filter(isFenceLine).length
    const isFenced = fences % 2 === 1
    return { index, isFenced, isReport: blockLines(lf.slice(index, starts[n + 1]), isFenced).some(marksReport) }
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
  return blockLines(lf.slice(heading.index).replace(/^[ \t]+/, ''), heading.isFenced).join('\n').trimEnd() + '\n'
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

// quality: the reviewer's overall grade as a number, or null for "n/a (no code)" and a missing line.
export function parseReport(block) {
  const out = { status: '', job: '', changed: '', tests: '', coordination: '', helpers: '', problems: '', next: '', quality: '' }
  if (typeof block !== 'string') return { ...out, quality: null }
  for (const raw of block.replace(/\r\n?/g, '\n').split('\n')) {
    const field = fieldOf(raw)
    if (field !== null && out[field.key] === '') out[field.key] = field.value
  }
  out.status = (/(ungraded|partial|blocked|done)/i.exec(out.status)?.[1] ?? out.status.split(/[\s|·,—-]+/)[0] ?? '').toLowerCase()
  const grade = NO_GRADE.test(out.quality) ? null : GRADE.exec(out.quality)
  out.quality = grade ? Number(grade[1]) : null
  return out
}
