// Repositories for the tests of the packet code: a temp folder, a repository in it, a file, what a packet folder holds, and a run of the packet command.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyRecord } from '../hooks/lib/digest.mjs'

export const JOB = 'J-20261221T120000Z-abc123'
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const CLI = join(ROOT, 'scripts', 'packet.mjs')
// Node's arguments for a script that is to run with the fs answers of enotdir-stat.mjs.
export const ENOTDIR_STAT = Object.freeze(['--import', new URL('./enotdir-stat.mjs', import.meta.url).href])

// A temp folder for one test, removed when it ends.
export const withTemp = fn => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'st-packet-test-')))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// A repository whose core.autocrlf is set in its own config, which the packet code's git calls read, and with -c on each of the
// fixture's git commands, so no result hangs on this machine's system config. .team/ is ignored, as session start sets it, unless
// ignoreTeam is false.
export const newRepo = (root, autocrlf, { name = 'repo', ignoreTeam = true } = {}) => {
  const dir = join(root, name)
  mkdirSync(dir)
  const git = (...args) => execFileSync('git', [
    '-C', dir, '-c', `core.autocrlf=${autocrlf}`, '-c', 'core.safecrlf=false', '-c', 'user.name=packet', '-c', 'user.email=packet@local', ...args,
  ], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  git('config', 'core.autocrlf', String(autocrlf))
  git('config', 'core.safecrlf', 'false') // a system safecrlf=true would refuse some of the files these tests add
  if (ignoreTeam) appendFileSync(join(dir, '.git', 'info', 'exclude'), '\n.team/\n')
  return { dir, git }
}
export const write = (dir, rel, data) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true })
  writeFileSync(join(dir, rel), data)
}
export const commitAll = git => {
  git('add', '-A')
  git('commit', '-q', '-m', 'commit')
}
// The packet command run with these arguments, by a Node with the arguments node.
export const cli = (args, { env = process.env, cwd = ROOT, node = [] } = {}) =>
  spawnSync(process.execPath, [...node, CLI, ...args], { encoding: 'utf8', env, cwd, timeout: 120_000 })
// The one GAP record the packet command wrote under root, checked against its id.
export const onlyGap = root => {
  const dir = join(root, '.team', 'gaps', 'packet')
  const names = readdirSync(dir)
  assert.equal(names.length, 1, names.join(','))
  const record = JSON.parse(readFileSync(join(dir, names[0]), 'utf8'))
  assert.ok(verifyRecord(record))
  assert.equal(names[0], `${record.id.slice('jcs-sha256:'.length)}.json`)
  return record
}
const filesBelow = at => readdirSync(at, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? filesBelow(join(at, entry.name)) : [entry]))
// Every file under a packet folder, as tree paths, sorted; a link is one of them and is not followed.
export const packetFiles = dir => filesBelow(dir).map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/')).sort()
