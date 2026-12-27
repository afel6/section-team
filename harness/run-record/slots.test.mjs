import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalJson, verifyRecord } from '../../hooks/lib/digest.mjs'
import { AT, jcs, put, raw, runRecord, sealed, slotManifestInput, withDir } from './fixtures.mjs'
import { nextSlot, readSlotManifest, recordFile, rerunOf, verifyPulled, writeRecord, writeSlotManifest } from './slots.mjs'
import { RecordError } from './validate.mjs'

const NOW = new Date(AT)
const manifestIn = (dir, over = {}) => writeSlotManifest(dir, slotManifestInput(over), NOW)
// The record of one attempt at a slot of that manifest, by default the first at slot-01.
const recordOf = (slot_id = 'slot-01', attempt = 1, change = () => {}) => {
  const { arm, task_digest } = slotManifestInput().slots.find(slot => slot.slot_id === slot_id)
  return runRecord(arm, r => {
    Object.assign(r, { slot_id, attempt, task_digest, rerun_of: attempt === 1 ? null : jcs(9) })
    change(r)
  })
}
const written = (dir, record) => {
  writeRecord(recordFile(dir, record.slot_id, record.attempt), record)
  return record
}
const attemptOf = (dir, slot_id, attempt) => mkdirSync(join(dir, slot_id, `attempt-${attempt}`), { recursive: true })
const voided = r => Object.assign(r, { status: 'void', void_reason: 'init_mismatch' })

// wrong implementation: the default flag w, which writes over a record that is there
test('T11-3 a record is written once: a second write is EEXIST and changes nothing', () => withDir(dir => {
  const record = recordOf()
  const file = recordFile(dir, 'slot-01', 1)
  assert.equal(file, join(dir, 'slot-01', 'attempt-1', 'run-record.json'))
  writeRecord(file, record)
  assert.equal(readFileSync(file, 'utf8'), `${canonicalJson(record)}\n`)
  assert.throws(() => writeRecord(file, recordOf('slot-01', 1, voided)), { code: 'EEXIST' })
  assert.equal(readFileSync(file, 'utf8'), `${canonicalJson(record)}\n`)
}))

// wrong implementation: the file made before the record is checked, so a bad record leaves a file, or an empty one that blocks the good one
test('a record that does not validate is not written', () => withDir(dir => {
  const file = recordFile(dir, 'slot-01', 1)
  assert.throws(() => writeRecord(file, recordOf('slot-01', 1, r => { r.wall_ms = 0.5 })), RecordError)
  writeRecord(file, recordOf())
}))

// wrong implementation: only the folder looked at, only the last slot looked at, or a damaged record counted as one
test('T11-4 no next slot while an earlier one has an attempt without a good record; a void record is a good one', () => withDir(dir => {
  const manifest = manifestIn(dir)
  assert.equal(nextSlot(manifest, dir).slot_id, 'slot-01')
  attemptOf(dir, 'slot-01', 1)
  written(dir, recordOf('slot-02'))
  assert.throws(() => nextSlot(manifest, dir), err => err instanceof RecordError && /slot-01/.test(err.message) && !err.message.includes(dir))
  const file = recordFile(dir, 'slot-01', 1)
  for (const bad of ['', '{', canonicalJson({ ...recordOf(), wall_ms: 1 }), canonicalJson(recordOf('slot-03')), canonicalJson(recordOf('slot-01', 2)), canonicalJson(sealed({ v: 1 })), canonicalJson(recordOf('slot-01', 1, r => { r.task_digest = raw(8) }))]) {
    put(file, bad)
    assert.throws(() => nextSlot(manifest, dir), /slot-01/, bad.slice(0, 60))
  }
  put(file, `${canonicalJson(recordOf('slot-01', 1, voided))}\n`)
  assert.equal(nextSlot(manifest, dir).slot_id, 'slot-03')
  written(dir, recordOf('slot-03'))
  assert.equal(nextSlot(manifest, dir), null)
}))

// wrong implementation: the slot named last, or the slots after the next one checked too
test('the earliest slot at fault is named, and one after the next slot is not looked at', () => withDir(dir => {
  const manifest = manifestIn(dir)
  attemptOf(dir, 'slot-03', 1)
  assert.equal(nextSlot(manifest, dir).slot_id, 'slot-01')
  attemptOf(dir, 'slot-02', 1)
  attemptOf(dir, 'slot-01', 1)
  assert.throws(() => nextSlot(manifest, dir), /slot-01/)
}))

// wrong implementation: only the newest attempt read, so a first attempt that was lost is never missed
test('every attempt at a slot needs its record', () => withDir(dir => {
  const manifest = manifestIn(dir)
  written(dir, recordOf('slot-01', 2))
  assert.throws(() => nextSlot(manifest, dir), /slot-01/)
  written(dir, recordOf('slot-01', 1))
  assert.equal(nextSlot(manifest, dir).slot_id, 'slot-02')
  attemptOf(dir, 'slot-01', 3)
  assert.throws(() => nextSlot(manifest, dir), /slot-01/)
}))

// wrong implementation: the stored id trusted without working it out again, or the ids compared and not the bytes
test('T11-5 a pulled copy verifies; one byte changed in one copy fails, and so does the same change in both', () => {
  const bytes = Buffer.from(`${canonicalJson(recordOf())}\n`)
  const edit = (from, to) => Buffer.from(bytes.toString('utf8').replace(from, to))
  assert.equal(verifyPulled(bytes, Buffer.from(bytes)), true)
  assert.equal(verifyPulled(new Uint8Array(bytes), bytes), true)
  const changes = [edit('"wall_ms":90000', '"wall_ms":90001'), edit('{', '{ '), bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.from('\n')]), Buffer.from('{"id":1}\n'), Buffer.from('null\n'), Buffer.alloc(0)]
  for (const changed of changes) {
    assert.ok(!changed.equals(bytes))
    assert.deepEqual([verifyPulled(bytes, changed), verifyPulled(changed, bytes), verifyPulled(changed, Buffer.from(changed))], [false, false, false], changed.toString('utf8').slice(0, 40))
  }
})

// wrong implementation: rerun_of a path or the attempt's number, or null when the record of the attempt before is lost
test('T11-11 a second attempt names the record of the first', () => withDir(dir => {
  assert.equal(rerunOf(dir, 'slot-01', 1), null)
  assert.throws(() => rerunOf(dir, 'slot-01', 2), err => err instanceof RecordError && !err.message.includes(dir))
  const first = written(dir, recordOf('slot-01', 1, voided))
  assert.equal(rerunOf(dir, 'slot-01', 2), first.id)
  put(recordFile(dir, 'slot-01', 2), canonicalJson(first))
  assert.throws(() => rerunOf(dir, 'slot-01', 3), RecordError, 'the record of another attempt')
}))

// wrong implementation: a manifest that can be written again after the first run, or one read back without its digest checked
test('a round\'s slot manifest is written once and read back as it was', () => withDir(dir => {
  const round = join(dir, 'round-1')
  const manifest = manifestIn(round)
  assert.ok(verifyRecord(manifest))
  assert.deepEqual([manifest.v, manifest.kind, manifest.round, manifest.at, manifest.slots.length], [1, 'slot-manifest', 'round-1', AT, 3])
  assert.deepEqual(readSlotManifest(round), manifest)
  assert.throws(() => manifestIn(round), { code: 'EEXIST' })
  const file = join(round, 'slot-manifest.json')
  for (const bad of ['{', 'null', canonicalJson({ ...manifest, round: 'round-2' }), canonicalJson(sealed({ ...manifest, note: 'x' }))]) {
    put(file, bad)
    assert.throws(() => readSlotManifest(round), err => err instanceof RecordError && !err.message.includes(dir), bad.slice(0, 40))
  }
  assert.throws(() => readSlotManifest(dir), RecordError, 'none there')
}))

// wrong implementation: a manifest taken as it comes, with a slot twice or an arm nobody runs
test('a manifest lists at least one slot, each once, with an arm and a prompt digest', () => withDir(dir => {
  const [slot] = slotManifestInput().slots
  for (const slots of [[], [slot, slot], [{ ...slot, arm: 'both' }], [{ ...slot, slot_id: 'slot-1' }], [{ ...slot, task_digest: jcs(1) }], [{ ...slot, prompt: 'Build it' }]]) {
    assert.throws(() => manifestIn(dir, { slots }), RecordError, JSON.stringify(slots))
  }
  assert.throws(() => manifestIn(dir, { round: '../round' }), RecordError)
  assert.deepEqual(manifestIn(dir, { slots: [{ ...slot, task_digest: raw(7) }] }).slots[0].task_digest, raw(7))
}))
