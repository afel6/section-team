// The kit's own records in <checkout>/.kit/: the run (run.json), the stop counter (state.json), review receipts (reviews.jsonl), gate
// records (gates.jsonl) and GAP notes (gaps.jsonl). Each record carries its own digest as its id.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { canonicalJson, parseDigest, recordId, verifyRecord } from '../hooks/lib/digest.mjs'
import { isPathPart } from '../hooks/lib/head-context.mjs'

export const KIT_DIR = '.kit'
export const EXCLUDE_LINE = '.kit/'
const CODE = /^[a-z][a-z0-9-]{0,63}$/

// An error with a short code and a one-line message that names no path and no value.
export class KitError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.code = code
  }
}

// The short code an error is recorded by: a KitError's own, else a code-like system code, else error.
export const codeOf = err => (err instanceof KitError ? err.code : typeof err?.code === 'string' && CODE.test(err.code.toLowerCase()) ? err.code.toLowerCase() : 'error')

export const sealed = fields => ({ ...fields, id: recordId(fields) })
const kitFile = (top, name) => join(top, KIT_DIR, name)

// A .kit/ JSON file as written, null when there is none; a KitError <name>-corrupt when it is no record of this kind.
function readRecord(top, name, kind, valid) {
  let text
  try {
    text = readFileSync(kitFile(top, name), 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') return null
    throw new KitError(`${kind}-unreadable`, `the kit's ${kind} file cannot be read`, { cause: err })
  }
  let record
  try {
    record = JSON.parse(text)
  } catch (err) {
    throw new KitError(`${kind}-corrupt`, `the kit's ${kind} file is not JSON`, { cause: err })
  }
  if (!verifyRecord(record) || record.kind !== kind || !valid(record)) throw new KitError(`${kind}-corrupt`, `the kit's ${kind} file is not a ${kind} record`)
  return record
}

const isTree = text => {
  try {
    parseDigest(text, 'git-tree')
    return true
  } catch {
    return false
  }
}
const isCheck = check => Array.isArray(check?.cmd) && check.cmd.length > 0 && check.cmd.every(part => typeof part === 'string') && (check.exit === null || Number.isInteger(check.exit))
const validRun = run => isPathPart(run.session_id) && isTree(run.start_tree) && Array.isArray(run.checks) && run.checks.every(isCheck)
const validState = state => typeof state.session_id === 'string' && Number.isInteger(state.blocks) && state.blocks >= 0

export const readRun = top => readRecord(top, 'run.json', 'run', validRun)
export const readState = top => readRecord(top, 'state.json', 'state', validState)

// How many stops of the run's session were blocked so far: the stop counter, 0 when it is another session's or there is none.
export function blocksOf(top, run) {
  const state = readState(top)
  return state?.session_id === run.session_id ? state.blocks : 0
}

// Writes a whole .kit/ file at once, so a reader never sees half of it.
export function writeRecord(top, name, record) {
  mkdirSync(join(top, KIT_DIR), { recursive: true })
  const file = kitFile(top, name)
  writeFileSync(`${file}.tmp`, `${canonicalJson(record)}\n`)
  renameSync(`${file}.tmp`, file)
  return record
}

export function appendRecord(top, name, record) {
  mkdirSync(join(top, KIT_DIR), { recursive: true })
  appendFileSync(kitFile(top, name), `${canonicalJson(record)}\n`)
  return record
}

// The records of a .kit/ JSON-lines file, oldest first; a line that is not JSON is no record and is left out.
export function readRecords(top, name) {
  const file = kitFile(top, name)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim() !== '').flatMap(line => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
}

// Adds the .kit/ line to a git exclude file once, in the file's own line ending, so the kit's records stay out of git.
export function excludeKit(file) {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (text.split(/\r?\n/).some(line => line.trim() === EXCLUDE_LINE || line.trim() === `/${EXCLUDE_LINE}`)) return false
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  mkdirSync(dirname(file), { recursive: true }) // a repository made without git's templates has no info/ folder
  appendFileSync(file, `${text === '' || text.endsWith('\n') ? '' : eol}${EXCLUDE_LINE}${eol}`)
  return true
}

// A gate record: the verdict of a stop (trigger stop) or of the check after the run (trigger after-run), with what it saw.
export const gateRecord = (fields, now, ms) => sealed({
  v: 1, kind: 'gate', trigger: 'stop', session_id: null, start_tree: null, tree: null, verdict: 'gap', uncovered: [], newly_failing: [],
  blocks: 0, gap: null, ...fields, ms, at: now.toISOString(),
})
