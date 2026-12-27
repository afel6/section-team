// Reading the files a run left behind. The kit's own readers drop a damaged record without a word; here it is counted, since what is lost must show in
// the run record (evidence).
import { readFileSync, readdirSync } from 'node:fs'
import { verifyRecord } from '../../hooks/lib/digest.mjs'
import { jsonLines } from './usage.mjs'

const NOT_THERE = ['ENOENT', 'ENOTDIR']

// The names in a folder, sorted; none when there is no such folder.
export function namesIn(dir, options) {
  try {
    return readdirSync(dir, options).sort()
  } catch (err) {
    if (NOT_THERE.includes(err.code)) return []
    throw err
  }
}

// The text of a file, null when it is not there or cannot be read.
export function textOf(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

// Whether a value carries its own digest as its id. verifyRecord throws on what canonical JSON has no form for, such as half a surrogate pair.
export function isSealed(value) {
  try {
    return verifyRecord(value)
  } catch {
    return false
  }
}

// The records of a JSON-lines file, { records, unreadable, damaged }: records are the sealed ones, oldest first, null when the file is there and cannot be
// read; unreadable counts the lines that are not JSON, damaged those that are and are not sealed.
export function readLines(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    return { records: NOT_THERE.includes(err.code) ? [] : null, unreadable: 0, damaged: 0 }
  }
  const { rows, unreadable } = jsonLines(text)
  const records = rows.filter(isSealed)
  return { records, unreadable, damaged: rows.length - records.length }
}

// The record in a JSON file, { record, damaged }: record is null when there is no file (damaged 0), and when it is not JSON, not sealed or not of the kind
// isKind knows (damaged 1).
export function readSealed(file, isKind) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    return { record: null, damaged: NOT_THERE.includes(err.code) ? 0 : 1 }
  }
  try {
    const record = JSON.parse(text)
    if (isSealed(record) && isKind(record)) return { record, damaged: 0 }
  } catch { /* not JSON: damaged, as a record that fails its check is */ }
  return { record: null, damaged: 1 }
}
