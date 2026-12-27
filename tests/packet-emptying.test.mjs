import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { buildPacket, emptyPacket } from '../hooks/lib/packet.mjs'
import { JOB, newRepo, packetFiles, withTemp, write } from './packet-repo.mjs'

// A packet is a copy of the checkout: its files go once it has been read, and its records stay.

const CHECK = { cmd: process.execPath, args: ['-e', 'console.log(1)'] }
// The files of a slice folder that are not in packet/, name -> text, `cleared` included when it is there.
const besidePacket = sliceDir => Object.fromEntries(['cleared', 'manifest.json', 'build.json', 'checks/1.json', 'checks/1.out']
  .filter(name => existsSync(join(sliceDir, name))).map(name => [name, readFileSync(join(sliceDir, name), 'utf8')]))
// Whether this packet has been emptied: packet/ is there with nothing in it, and `cleared` is beside it.
const isEmptied = packetDir => existsSync(join(packetDir, '..', 'cleared')) && readdirSync(packetDir).length === 0

// wrong implementation: packet/ or the slice folder removed with its files, so the citation and the receipts that read them fail; no `cleared` file,
// so nothing tells an emptied packet from one that holds no file; or a second run that fails on what the first one did
test('emptying a packet removes everything inside packet/ and leaves the folder, the records beside it and an empty file cleared', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  for (const path of ['a.txt', '.hidden/x', 'sub/deep/b.txt', 'sp ace/é ü.txt', '日本/語.md']) write(dir, path, `${path}\n`)
  const { dir: packetDir } = buildPacket(dir, { job: JOB, checks: [CHECK] })
  const before = besidePacket(dirname(packetDir))
  assert.equal(Object.keys(before).length, 4)
  for (const time of ['first', 'second']) {
    emptyPacket(packetDir)
    assert.deepEqual(readdirSync(packetDir), [], time)
    assert.deepEqual(besidePacket(dirname(packetDir)), { cleared: '', ...before }, time)
  }
  assert.ok(existsSync(join(dir, 'sub', 'deep', 'b.txt')), 'the checkout keeps its files')
}))

// wrong implementation: `cleared` written after the files are gone, so a run stopped half way leaves a part of the copy that looks whole; or the first
// file that cannot be removed ends it, or is an error
test('cleared is written before the first file goes, and a part that cannot be removed stays without an error while the rest goes', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  for (const path of ['a.txt', 'busy/x.txt', 'z.txt']) write(dir, path, `${path}\n`)
  const { dir: packetDir } = buildPacket(dir, { job: JOB })
  const marked = []
  const original = fs.rmSync // the named import follows the stub
  t.mock.method(fs, 'rmSync', (path, options) => {
    marked.push(existsSync(join(packetDir, '..', 'cleared')))
    if (path === join(packetDir, 'busy')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return original(path, options)
  })
  syncBuiltinESMExports()
  try {
    emptyPacket(packetDir)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.deepEqual(marked, [true, true, true])
  assert.deepEqual(readdirSync(packetDir), ['busy'])
}))

// wrong implementation: a link's target emptied with it; a link is a junction here, which Windows lets every user make
test('a link inside a packet goes and its target stays, at the top of packet/ and below', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'sub/a.txt', 'a\n')
  write(root, 'target/keep.txt', 'k\n')
  const { dir: packetDir } = buildPacket(dir, { job: JOB })
  for (const at of ['link', 'sub/link']) symlinkSync(join(root, 'target'), join(packetDir, at), 'junction')
  emptyPacket(packetDir)
  assert.ok(isEmptied(packetDir))
  assert.deepEqual(readdirSync(join(root, 'target')), ['keep.txt'])
}))

// wrong implementation: whatever folder is given emptied; or only its name looked at, or a packet's name and place with no manifest beside it; or a link in
// the packet's place followed into a folder that is somebody's own
test('a folder that is no packet in a packet area with a manifest beside it is not touched, nor is one behind a link in its place', () => withTemp(root => {
  const area = join(root, 'repo', '.team', 'tmp')
  const asPacket = slice => {
    write(slice, 'packet/keep.txt', 'k\n')
    write(slice, 'manifest.json', '{}')
    return join(slice, 'packet')
  }
  const noManifest = join(area, JOB, 'S2', 'packet')
  write(noManifest, 'keep.txt', 'k\n')
  const other = asPacket(join(root, 'other', '.team', 'tmp', JOB, 'S1'))
  write(area, `${JOB}/S3/manifest.json`, '{}')
  symlinkSync(other, join(area, JOB, 'S3', 'packet'), 'junction')
  symlinkSync(dirname(other), join(area, JOB, 'S4'), 'junction')
  const linkedJob = 'J-20261221T120000Z-abc124'
  symlinkSync(join(root, 'other', '.team', 'tmp', JOB), join(area, linkedJob), 'junction')
  write(area, `${JOB}/S5/files/keep.txt`, 'k\n')
  write(area, `${JOB}/S5/manifest.json`, '{}')
  const folders = {
    'a folder named packet in the sources': asPacket(join(root, 'repo', 'src')), 'a job and slice outside .team/tmp': asPacket(join(root, 'repo', JOB, 'S1')),
    "a section's scratch folder": asPacket(join(area, 'backend', 'S1')), 'a folder that is no slice': asPacket(join(area, JOB, 'notes')),
    'no manifest beside it': noManifest, 'another folder of the slice': join(area, JOB, 'S5', 'files'), 'the slice folder': join(area, JOB, 'S5'),
    'packet/ is a link': join(area, JOB, 'S3', 'packet'), 'the slice is a link': join(area, JOB, 'S4', 'packet'),
    'the job is a link': join(area, linkedJob, 'S1', 'packet'),
  }
  const seen = () => readdirSync(root, { recursive: true, withFileTypes: true }).map(entry => join(entry.parentPath, entry.name)).sort()
  const before = seen()
  for (const [what, folder] of Object.entries(folders)) {
    emptyPacket(folder)
    assert.deepEqual(seen(), before, what)
  }
  emptyPacket(join(area, JOB, 'S9', 'packet'))
  assert.deepEqual(seen(), before, 'a folder that is not there')
  const real = asPacket(join(area, JOB, 'S6'))
  emptyPacket(real)
  assert.ok(isEmptied(real), 'the same files in the right place are a packet')
}))

// wrong implementation: the area told by its real path alone, so with .team/ kept elsewhere by a link no packet is ever emptied
test('a packet is emptied also when .team/ itself is a link to another folder', () => withTemp(root => {
  mkdirSync(join(root, 'store'))
  mkdirSync(join(root, 'repo'))
  symlinkSync(join(root, 'store'), join(root, 'repo', '.team'), 'junction')
  const slice = join(root, 'repo', '.team', 'tmp', JOB, 'S1')
  write(slice, 'packet/a.txt', 'a\n')
  write(slice, 'manifest.json', '{}')
  emptyPacket(join(slice, 'packet'))
  assert.ok(isEmptied(join(slice, 'packet')))
}))

// wrong implementation: a build into the slice folder as it is, so the new packet keeps the mark of the old one and no reviewer can cite it
test('building an emptied packet again gives it its files back and takes the mark away', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const first = buildPacket(dir, { job: JOB })
  emptyPacket(first.dir)
  assert.ok(isEmptied(first.dir))
  const again = buildPacket(dir, { job: JOB })
  assert.deepEqual([again.packet, packetFiles(again.dir), existsSync(join(again.dir, '..', 'cleared'))], [first.packet, ['a.txt'], false])
}))

const HOUR_MS = 60 * 60 * 1000
// wrong implementation: another age (12 hours, a week), or one taken from the job's ID, which is days old here in every packet; other jobs left out; a hook
// stopped half way never made good; the packets that are still read emptied with the old ones; or a section's scratch folder taken for a packet
test('a build first empties the packets of other slices that are over 24 hours old or were left half emptied, and no other', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  write(dir, 'b.txt', 'b\n')
  const otherJob = 'J-20261221T120000Z-abc124'
  const area = join(dir, '.team', 'tmp')
  const built = (job, slice, hours) => {
    const { dir: packetDir } = buildPacket(dir, { job, slice, checks: [CHECK] })
    const at = new Date(Date.now() - hours * HOUR_MS)
    utimesSync(join(packetDir, '..', 'manifest.json'), at, at)
    return packetDir
  }
  const fresh = [built(JOB, 'S1', 1), built(JOB, 'S2', 23), built(otherJob, 'S1', 1)]
  const halfWay = built(JOB, 'S3', 1)
  writeFileSync(join(halfWay, '..', 'cleared'), '')
  rmSync(join(halfWay, 'a.txt'))
  const old = [built(JOB, 'S4', 25), built(otherJob, 'S2', 25)] // last, since each build above would empty them
  write(area, 'backend/S1/packet/keep.txt', 'k\n')
  write(area, 'backend/S1/cleared', '')
  write(area, 'notes.txt', 'n\n')
  const records = besidePacket(dirname(old[0]))
  const { dir: next } = buildPacket(dir, { job: JOB, slice: 'S9' })
  assert.deepEqual([halfWay, ...old].map(isEmptied), [true, true, true])
  assert.deepEqual(besidePacket(dirname(old[0])), { cleared: '', ...records })
  for (const packetDir of [...fresh, next]) {
    assert.deepEqual([packetFiles(packetDir), existsSync(join(packetDir, '..', 'cleared'))], [['a.txt', 'b.txt'], false], packetDir)
  }
  assert.deepEqual([packetFiles(join(area, 'backend')), readFileSync(join(area, 'notes.txt'), 'utf8')], [['S1/cleared', 'S1/packet/keep.txt'], 'n\n'])
}))

// wrong implementation: only what is in packet/ removed, so the archive of a build stopped before its manifest, a second copy of the checkout, stays for
// good; a build that still runs taken for one that was stopped; a folder with another name removed with it; or what lies behind a link
test('a build removes the slice folder that a stopped build left over 24 hours ago, whole, and no other folder without a manifest', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const area = join(dir, '.team', 'tmp')
  const stopped = (folder, hours) => {
    for (const path of ['packet/a.txt', 'packet.tar', 'checks/1.out']) write(folder, path, `${path}\n`)
    const at = new Date(Date.now() - hours * HOUR_MS)
    utimesSync(folder, at, at)
    return folder
  }
  const linkedJob = 'J-20261221T120000Z-abc124'
  const old = [stopped(join(area, JOB, 'S1'), 25), stopped(join(area, 'J-20261221T120000Z-abc125', 'S1'), 25)]
  const kept = [
    stopped(join(area, JOB, 'S2'), 23), stopped(join(area, JOB, 'notes'), 25), stopped(join(area, 'backend', 'S1'), 25),
    stopped(join(root, 'elsewhere', 'S1'), 25), stopped(join(root, 'slice'), 25),
  ]
  symlinkSync(join(root, 'elsewhere'), join(area, linkedJob), 'junction')
  symlinkSync(join(root, 'slice'), join(area, JOB, 'S3'), 'junction')
  buildPacket(dir, { job: JOB, slice: 'S9' })
  assert.deepEqual(old.map(folder => existsSync(folder)), [false, false])
  for (const folder of kept) assert.deepEqual(packetFiles(folder), ['checks/1.out', 'packet.tar', 'packet/a.txt'], folder)
}))

// wrong implementation: the time looked at between the entries of packet/ alone, so one large folder in it takes as long as it takes; or a packet whose
// emptying ran out of time counted as emptied, so nothing removes the rest
test('emptying with a time limit stops in the middle of a folder once the time is up, and the next build removes the rest', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  for (const path of ['big/1', 'big/2', 'big/3', 'big/4', 'big/5', 'z.txt']) write(dir, path, `${path}\n`)
  const { dir: packetDir } = buildPacket(dir, { job: JOB })
  let reading = 0
  t.mock.method(performance, 'now', () => ++reading)
  emptyPacket(packetDir, 3)
  t.mock.restoreAll()
  assert.deepEqual([packetFiles(packetDir), existsSync(join(packetDir, '..', 'cleared'))], [['big/4', 'big/5', 'z.txt'], true])
  buildPacket(dir, { job: JOB, slice: 'S9' })
  assert.ok(isEmptied(packetDir))
}))
