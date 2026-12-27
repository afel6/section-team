// The files of a round. <round>/slot-manifest.json lists its slots, each an arm and a task, and is written before the first run; every attempt at a slot has
// its one record, <round>/<slot>/attempt-<n>/run-record.json. Both are written once and never changed, so a run that went wrong is a new attempt.
// A RecordError names no path. The errors of the file system (EEXIST for a file that is there already) come through as they are, and their messages do.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { canonicalJson, verifyRecord } from '../../hooks/lib/digest.mjs'
import { sealed } from '../../kit/lib/store.mjs'
import { RecordError, validateManifest, validateRecord } from './validate.mjs'

const MANIFEST_FILE = 'slot-manifest.json'
const ATTEMPT_FOLDER = /^attempt-([1-9]\d*)$/

const fileText = record => `${canonicalJson(record)}\n`
function writeOnce(file, record) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, fileText(record), { flag: 'wx' })
}

// The record in a file, checked. what names it in the error of one that is missing or damaged.
function readChecked(file, validate, what) {
  try {
    return validate(JSON.parse(readFileSync(file, 'utf8')))
  } catch (cause) {
    throw new RecordError(`${what} is ${cause.code === 'ENOENT' ? 'missing' : 'damaged'}`, { cause })
  }
}

export function writeSlotManifest(dir, { round, slots }, now = new Date()) {
  const manifest = validateManifest(sealed({ v: 1, kind: 'slot-manifest', round, slots, at: now.toISOString() }))
  writeOnce(join(dir, MANIFEST_FILE), manifest)
  return manifest
}
export const readSlotManifest = dir => readChecked(join(dir, MANIFEST_FILE), validateManifest, 'the slot manifest')

export const recordFile = (roundDir, slotId, attempt) => join(roundDir, slotId, `attempt-${attempt}`, 'run-record.json')

function readAttempt(roundDir, slotId, attempt) {
  const what = `the record of ${slotId}, attempt ${attempt},`
  const record = readChecked(recordFile(roundDir, slotId, attempt), validateRecord, what)
  if (record.slot_id !== slotId || record.attempt !== attempt) throw new RecordError(`${what} is the one of another run`)
  return record
}

// The number of the last attempt at a slot that has a folder, 0 with none.
function lastAttempt(roundDir, slotId) {
  try {
    return Math.max(0, ...readdirSync(join(roundDir, slotId)).map(name => Number(ATTEMPT_FOLDER.exec(name)?.[1] ?? 0)))
  } catch (err) {
    if (err.code === 'ENOENT') return 0
    throw err
  }
}

// The first slot of the manifest that nobody ran yet, null when all have run. Every attempt at a slot before it needs its record, final or void: the first
// one that is missing, damaged or another run's is a RecordError that names the slot, so a round never goes on over a run it lost.
export function nextSlot(manifest, roundDir) {
  for (const slot of manifest.slots) {
    const last = lastAttempt(roundDir, slot.slot_id)
    if (last === 0) return slot
    for (let attempt = 1; attempt <= last; attempt++) {
      const { arm, task_digest } = readAttempt(roundDir, slot.slot_id, attempt)
      if (arm !== slot.arm || task_digest !== slot.task_digest) throw new RecordError(`the record of ${slot.slot_id}, attempt ${attempt}, has another arm or task`)
    }
  }
  return null
}

// What rerun_of of an attempt is: the id of the record of the attempt before it, null for the first.
export const rerunOf = (roundDir, slotId, attempt) => (attempt === 1 ? null : readAttempt(roundDir, slotId, attempt - 1).id)

// Writes the record of one attempt; one that does not validate leaves no file.
export const writeRecord = (file, record) => writeOnce(file, validateRecord(record))

// Whether the key side's copy of a record is the run side's, and is the record that was written: its id is worked out again, so a change made to both
// copies shows too, and the bytes are compared with the ones writeRecord would write, which shows a change that JSON does not see (a space, a key twice).
export function verifyPulled(runBytes, keyBytes) {
  const bytes = Buffer.from(runBytes)
  if (!bytes.equals(keyBytes)) return false
  try {
    const record = JSON.parse(bytes.toString('utf8'))
    return verifyRecord(record) && bytes.equals(Buffer.from(fileText(record)))
  } catch {
    return false // not JSON, or a value a record cannot hold
  }
}
