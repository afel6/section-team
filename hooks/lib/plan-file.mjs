// The plan file v0: one hand-written Markdown file per job, <project root>/.team/plans/<job id>.md unless SECTION_TEAM_PLAN_FILE
// says otherwise, made of two tables. Its "Area slices" table has a Slice column whose cell starts with S<n>, a Head (or Section)
// column, a Lease (or Paths) column whose backticked spans are the path globs (any other text there is prose, kept but never
// matched), and an R column; its "Numbered requirements" table has an R and a Requirement column, and may have Source, Tag and
// Risk columns.
// Slices and requirements are named inside the job (S2, R9); a qualified ID adds the job: J-20261221T100000Z-a1b2c3/S2.
import { readFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

// Where the plan file is, relative to the project root, with {job} standing for the job ID. Without {job} it names one file for
// every job. Every reader of the plan (the schema check, the job card, the hand-back record) takes it from planFile below.
export const PLAN_FILE_ENV = 'SECTION_TEAM_PLAN_FILE'
export const DEFAULT_PLAN_FILE = '.team/plans/{job}.md'
export const OUTSIDE_PROJECT = 'plan-path-outside-project'

// The job's plan file under root, or null when the setting needs a job and none is known. Throws an error whose code is
// OUTSIDE_PROJECT when the setting is an absolute path or leads outside root.
export function planFile(root, job, env = process.env) {
  const template = env[PLAN_FILE_ENV] ?? DEFAULT_PLAN_FILE
  if (template.includes('{job}') && typeof job !== 'string') return null
  const name = template.replaceAll('{job}', job)
  const file = join(root, name)
  const rel = relative(root, file)
  if (isAbsolute(name) || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw Object.assign(new Error('the plan file setting leads outside the project'), { code: OUTSIDE_PROJECT })
  }
  return file
}

const SLICE_ID = /J-\d{8}T\d{6}Z-[0-9a-f]{6}\/S[1-9]\d*(?!\w)/g
const SLICE_LINE = /^[ \t]*(?:[-*][ \t]+)?Slice[ \t]*:(.*)$/gim
// An R-ID, or a range of them such as R16-R18, which names every R-ID from the first to the last.
const R_IDS = /\bR([1-9]\d*)(?:[ \t]*[-–][ \t]*R?([1-9]\d*))?\b/g

const cellsOf = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
const unbold = cell => cell.replace(/\*\*/g, '')
const isRule = cells => cells.every(cell => /^:?-{3,}:?$/.test(cell))

// The rows of the first table under a heading that starts with title, each keyed by its lowercased header; null when there is none.
function tableUnder(lines, title) {
  const start = lines.findIndex(line => new RegExp(`^#{1,6}[ \\t]*${title}\\b`, 'i').test(line))
  if (start < 0) return null
  const rows = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break
    if (line.trim().startsWith('|')) rows.push(cellsOf(line))
    else if (rows.length > 0) break
  }
  const [header, ...body] = rows
  if (header === undefined) return null
  const keys = header.map(name => unbold(name).toLowerCase())
  return body.filter(cells => !isRule(cells)).map(cells => Object.fromEntries(keys.map((key, i) => [key, cells[i] ?? ''])))
}

const columnOf = (rows, names) => names.find(name => rows.length > 0 && Object.hasOwn(rows[0], name)) ?? null

// The widest range of R-IDs a plan may name. A plan is one hand-written file and its R column is read on every hand-back, so a range
// wider than any real job (R1-R99999999) makes the plan unreadable instead of being expanded.
export const MAX_RANGE_IDS = 1000

// The R-IDs a cell names, or null when it names a range wider than MAX_RANGE_IDS.
function ridsIn(text) {
  const ids = []
  for (const [, from, to] of text.matchAll(R_IDS)) {
    const [a, b] = [Number(from), Number(to)]
    if (to === undefined || b <= a) ids.push(`R${a}`, ...(to === undefined ? [] : [`R${b}`]))
    else if (b - a + 1 > MAX_RANGE_IDS) return null
    else ids.push(...Array.from({ length: b - a + 1 }, (_, i) => `R${a + i}`)) // by index: a counting loop never ends past 2**53
  }
  return [...new Set(ids)]
}

// The text of a lease cell outside its backticked spans, its pieces (split at commas and semicolons) joined by ', '; '' when none.
const proseOf = cell => cell.replace(/`[^`]+`/g, '').split(/[,;]/).map(piece => piece.trim()).filter(Boolean).join(', ')

// { slices: [{ id, section, paths, prose, rids }], requirements: [{ id, text, tag, risk }] } (tag and risk '' with no such column), or null when the text has no Area slices table with a
// Slice and an R column, or when a slice row's R cell names a range wider than MAX_RANGE_IDS. A slice row whose Slice cell does not start with S<n> is left out.
export function parsePlan(text) {
  if (typeof text !== 'string') return null
  const lines = text.split(/\r?\n/)
  const rows = tableUnder(lines, 'Area slices') ?? []
  const [slice, rids] = [columnOf(rows, ['slice']), columnOf(rows, ['r', 'r-ids'])]
  if (slice === null || rids === null) return null
  const [section, paths] = [columnOf(rows, ['head', 'section']), columnOf(rows, ['lease', 'paths'])]
  const slices = rows.flatMap(row => {
    const id = /^S[1-9]\d*(?!\w)/.exec(unbold(row[slice]))?.[0]
    if (id === undefined) return []
    const pathList = paths === null ? [] : [...row[paths].matchAll(/`([^`]+)`/g)].map(match => match[1])
    return [{ id, section: section === null ? '' : row[section], paths: pathList, prose: paths === null ? '' : proseOf(row[paths]), rids: ridsIn(row[rids]) }]
  })
  if (slices.some(slice => slice.rids === null)) return null
  const reqRows = tableUnder(lines, 'Numbered requirements') ?? []
  const [rid, requirement, tag, risk] = ['r', 'requirement', 'tag', 'risk'].map(name => columnOf(reqRows, [name]))
  const cell = (row, column) => (column === null ? '' : row[column])
  const requirements = rid === null ? [] : reqRows.flatMap(row => {
    const id = /^R[1-9]\d*$/.exec(unbold(row[rid]))?.[0]
    return id === undefined ? [] : [{ id, text: cell(row, requirement), tag: cell(row, tag), risk: cell(row, risk) }]
  })
  return { slices, requirements }
}

// The lowercased headers of the plan's two tables (none for a table that is missing or has no rows), for a reader that refuses a
// column it does not know.
export function planColumns(text) {
  const lines = typeof text === 'string' ? text.split(/\r?\n/) : []
  const keysOf = title => Object.keys((tableUnder(lines, title) ?? [])[0] ?? {})
  return { slices: keysOf('Area slices'), requirements: keysOf('Numbered requirements') }
}

// The job's plan: { file, plan, reason }. plan is the parsed plan, or null with reason OUTSIDE_PROJECT (file null), no-job (the
// setting needs a job and none is known; file null) or plan-unreadable (a file that cannot be read or holds no usable Area slices table).
export function readPlan(root, job, env = process.env) {
  let file
  try {
    file = planFile(root, job, env)
  } catch (err) {
    if (err.code === OUTSIDE_PROJECT) return { file: null, plan: null, reason: OUTSIDE_PROJECT }
    throw err
  }
  if (file === null) return { file: null, plan: null, reason: 'no-job' }
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { file, plan: null, reason: 'plan-unreadable' } // missing, a folder, not readable: the caller records it
  }
  const plan = parsePlan(text)
  return { file, plan, reason: plan === null ? 'plan-unreadable' : null }
}

// The qualified slice ID on the first Slice line that holds one; with anywhere, else the one slice ID the text names (two or more
// name no slice). null when there is none.
export function sliceIdIn(text, anywhere = false) {
  if (typeof text !== 'string') return null
  const plain = text.replace(/\*\*/g, '')
  for (const [, value] of plain.matchAll(SLICE_LINE)) {
    const id = value.match(SLICE_ID)?.[0]
    if (id !== undefined) return id
  }
  if (!anywhere) return null
  const ids = new Set(plain.match(SLICE_ID) ?? [])
  return ids.size === 1 ? [...ids][0] : null
}

// Whether the text names a qualified slice ID at all, one or several.
export const namesSlice = text => typeof text === 'string' && text.replace(/\*\*/g, '').search(SLICE_ID) >= 0

// The evidence grammar, kept here so every reader of hand-backs uses the same one: an evidence token is a file:line (src/api.mjs:12), the word test
// then a backticked test name, or a backticked command then exit <n> or exit=<n> (one separator such as "(" may come between).
// A path starts where no path character comes before it, so a long run of them is tried once, not from each of its characters; the spaces after the
// separator belong to it, so a long run of spaces is not split in every way.
const EVIDENCE = /(?<![\w./\\-])[\w./\\-]+\.[A-Za-z][A-Za-z0-9]*:\d+|\btest[ \t]+`[^`\n]+`|`[^`\n]+`[ \t]*(?:[(:,→—–-][ \t]*)?exit(?:[ \t]+|=)\d+/i

// The REPORT line that answers a requirement, in words, for the two places that ask a head for it: its agent file and its job card.
export const REQUIREMENT_LINES = 'one line per requirement, `R<n>: <evidence>`, the evidence being `file:line`, test `name`, or `command` exit <n> (name and command in backticks)'

// An R-ID in a REPORT line, or a range of them. Unlike a plan's cell a range needs the R at both ends: `R1 - 3 tests pass` names R1 alone.
const REPORT_IDS = /\bR([1-9]\d*)(?:[ \t]*[-–][ \t]*R([1-9]\d*))?\b/g

// The numbers of the R-IDs that a REPORT's lines with evidence name, as [first, last] pairs; an R-ID by itself is both.
const namedIn = report => report.split(/\r?\n/).filter(line => EVIDENCE.test(line))
  .flatMap(line => [...line.matchAll(REPORT_IDS)].map(([, from, to = from]) => [BigInt(from), BigInt(to)]))

// Whether such a pair holds number n. A range is compared, never expanded; one wider than MAX_RANGE_IDS holds nothing, its two ends included.
const holds = ([first, last], n) => (last <= first ? n === first || n === last : n >= first && n <= last && last - first < BigInt(MAX_RANGE_IDS))

// The requirements among rids (R<n>) that a REPORT leaves without an answer: no line of it names the R-ID as a whole word (R1 is not R10), alone or
// in a range such as R16-R18, and carries evidence. The REPORT is read once, however many there are.
export function unanswered(report, rids) {
  const named = namedIn(report)
  return rids.filter(rid => {
    if (!/^R[1-9]\d*$/.test(rid)) return true // a number too long for the plan's reader, such as R1e+23
    const n = BigInt(rid.slice(1))
    return !named.some(pair => holds(pair, n))
  })
}

// Whether a REPORT answers requirement rid.
export const answers = (report, rid) => typeof report === 'string' && typeof rid === 'string' && unanswered(report, [rid]).length === 0
