// GAP records of the hand-back schema check: one per head and slice, <project root>/.team/gaps/<job id>/<agent_id>.<S n>.json, or
// no-job/<agent_id>.json when no slice is known, so a head that hands a slice back again (after a refusal) replaces its record and each
// hand-back counts once. A record holds IDs and codes only.
import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { canonicalJson, parseId, recordId } from './digest.mjs'

export const NO_JOB = 'no-job'

// The code of an error, for a GAP's error:<code> and a reason line: its code or name when that is a short word, else 'unknown'. Never its message.
export const errorCode = err => /^[A-Za-z0-9_]{1,64}$/.exec(String(err?.code ?? err?.name ?? ''))?.[0] ?? 'unknown'
export const gapsDir = root => join(root, '.team', 'gaps')
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/

// The folder and file name (without .json) of the agent's record about a slice, a qualified ID or null for none. Both IDs become part
// of a path, so anything else throws.
function placeOf(agentId, slice) {
  if (!AGENT_ID.test(agentId)) throw new Error('gaps: not an agent id')
  if (slice === null) return { folder: NO_JOB, key: agentId }
  const { job, local } = parseId(slice)
  return { folder: job, key: `${agentId}.${local}` }
}

// Removes the agent's record about slice (null: the one with no slice), and with a slice its record with no slice too: that one came
// before the slice was known. Its record about another slice stays.
export function clearGap(root, agentId, slice) {
  for (const { folder, key } of [placeOf(agentId, slice), placeOf(agentId, null)]) {
    try {
      unlinkSync(join(gapsDir(root), folder, `${key}.json`))
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err // no such record, or a stray file where a folder goes
    }
  }
}

// Writes text to file (its folder must exist) through a temp file in the same folder, then a rename, so a reader sees the old file or
// the new one, never half.
export function writeAtomic(file, text) {
  const temp = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`)
  try {
    writeFileSync(temp, text, { flag: 'wx' })
    renameSync(temp, file)
  } catch (err) {
    rmSync(temp, { force: true })
    throw err
  }
}

// Writes fields as one canonical-JSON record whose id is its digest to <gaps>/<folder>/<key>.json (key: the id's hex when none is
// given), through writeAtomic. Returns the file.
export function writeGapRecord(root, folder, fields, key = null) {
  const record = { ...fields, id: recordId(fields) }
  const name = key ?? record.id.slice(record.id.indexOf(':') + 1)
  const dir = join(gapsDir(root), folder)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${name}.json`)
  writeAtomic(file, `${canonicalJson(record)}\n`)
  return file
}

// Writes a hand-back GAP record, fields with agent_id and slice (null for none), in place of the agent's earlier one about that slice.
// With a slice the agent's record with no slice goes. Returns the file.
export function writeGap(root, fields) {
  const { folder, key } = placeOf(fields.agent_id, fields.slice)
  const file = writeGapRecord(root, folder, fields, key)
  if (fields.slice !== null) clearGap(root, fields.agent_id, null)
  return file
}
