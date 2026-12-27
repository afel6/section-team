// Nested repositories in the checkout a run is judged in: git stores one as a commit, not as files, so no packet holds what is in it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { MAX_BLOCKS } from '../lib/coverage.mjs'
import { afterRun } from '../scripts/run.mjs'
import { NOW, gate as gateOf, newRepo, readKit, review, start, withTemp, write } from './helpers.mjs'

const INNER = 'lib/inner'
const gate = (dir, options = {}) => gateOf(dir, {}, options)

// A repository of its own at path in dir, with one commit (newRepo's files).
function nest(dir, path = INNER) {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  return newRepo(join(dir, path, '..'), path.split('/').at(-1))
}

// A started run in a checkout that holds the nested repository already.
function startNested(root, name, before = () => {}) {
  const { dir, git } = newRepo(root, name)
  const inner = nest(dir)
  before({ dir, git, inner })
  start(dir)
  return { dir, git, inner }
}

// The nested repository keeps the run uncovered, before a passing review of the checkout and after it, and the reason says why.
function uncoverable(dir, change, what) {
  for (const reviewed of [false, true]) {
    if (reviewed) review(dir)
    const { output, record } = gate(dir)
    assert.deepEqual([record.verdict, record.uncovered.includes(INNER)], ['uncovered', true], what)
    assert.ok(output.reason.includes(`${change} ${INNER} (a nested repository, which no packet can cover)`), `${what}: ${output.reason}`)
  }
}

// wrong implementation: the diff's gitlinks dropped, as a packet drops them, so what a run does inside a nested repository ends as covered; or only the
// ones the diff shows, so an edit that is not committed there is missed
test('a nested repository that was added, removed, committed to or edited keeps the run uncovered, whatever a review says', () => withTemp(root => {
  const added = newRepo(root, 'added')
  start(added.dir)
  nest(added.dir)
  uncoverable(added.dir, 'new', 'added')
  const changes = {
    'a tracked file edited': ['changed', ({ inner }) => write(inner.dir, 'src/a.mjs', 'export const a = 3\n')],
    'an untracked file': ['changed', ({ inner }) => write(inner.dir, 'src/new.mjs', 'x\n')],
    'a change staged': ['changed', ({ inner }) => { write(inner.dir, 'src/a.mjs', 'export const a = 3\n'); inner.git('add', '-A') }],
    'a new commit': ['changed', ({ inner }) => { write(inner.dir, 'src/a.mjs', 'export const a = 3\n'); inner.git('commit', '-q', '-a', '-m', 'two') }],
    'a repository inside it': ['changed', ({ inner }) => nest(inner.dir, 'deep/er')],
    removed: ['deleted', ({ inner }) => rmSync(inner.dir, { recursive: true, force: true })],
    'its .git folder removed': ['deleted', ({ inner }) => rmSync(join(inner.dir, '.git'), { recursive: true, force: true })],
  }
  for (const [i, [what, [change, act]]] of Object.entries(changes).entries()) {
    const made = startNested(root, `r${i}`)
    act(made)
    uncoverable(made.dir, change, what)
  }
}))

// wrong implementation: every nested repository counted as a change, so a project with one can never be covered; or one under a folder the gate does not judge
test('a nested repository as it was at the start, or under a folder the gate does not judge, leaves the run covered', () => withTemp(root => {
  const { dir } = startNested(root, 'repo')
  assert.equal(gate(dir).record.verdict, 'covered')
  for (const path of ['.claude/worktrees/one', 'sub/.Team']) write(nest(dir, path).dir, 'src/a.mjs', 'edited\n')
  assert.equal(gate(dir).record.verdict, 'covered')
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  review(dir)
  assert.deepEqual([gate(dir).record.verdict, readKit(dir, 'gates.jsonl').at(-1).uncovered], ['covered', []])
}))

// wrong implementation: git's own settings trusted, so a .gitmodules line, or the nested repository's status setting, hides the change
test('settings that make git ignore a submodule or its untracked files do not hide a change in it', () => withTemp(root => {
  const ignored = ({ dir, git }) => {
    write(dir, '.gitmodules', `[submodule "inner"]\n\tpath = ${INNER}\n\turl = ./inner\n\tignore = all\n`)
    git('add', '-A')
    git('commit', '-q', '-m', 'submodule')
  }
  const committed = startNested(root, 'committed', ignored)
  assert.equal(gate(committed.dir).record.verdict, 'covered')
  committed.inner.git('commit', '-q', '--allow-empty', '-m', 'two')
  uncoverable(committed.dir, 'changed', 'committed')
  const untracked = startNested(root, 'untracked', made => { ignored(made); made.inner.git('config', 'status.showUntrackedFiles', 'no') })
  write(untracked.inner.dir, 'src/new.mjs', 'x\n')
  uncoverable(untracked.dir, 'changed', 'untracked')
}))

// wrong implementation: git asked in a submodule folder that holds no repository, where it answers for the checkout around it: a run with a submodule
// nobody fetched is then never covered, or files put there are never seen
test('a submodule folder with no repository in it is as it was while it is empty, and changed once it holds a file', () => withTemp(root => {
  const { dir } = startNested(root, 'repo', ({ dir, git, inner }) => {
    git('add', '-A')
    git('commit', '-q', '-m', 'submodule')
    rmSync(inner.dir, { recursive: true, force: true })
    mkdirSync(inner.dir)
  })
  assert.equal(gate(dir).record.verdict, 'covered')
  write(dir, `${INNER}/new.mjs`, 'x\n')
  uncoverable(dir, 'changed', 'a file in it')
}))

// wrong implementation: a nested repository git cannot read taken as clean
test('a nested repository with no commit, or one git cannot read, makes the verdict a gap: never covered, and the stop is allowed', () => withTemp(root => {
  const quiet = { warn: () => {} }
  const noCommit = newRepo(root, 'no-commit')
  start(noCommit.dir)
  mkdirSync(join(noCommit.dir, 'fresh'))
  noCommit.git('init', '-q', 'fresh')
  write(noCommit.dir, 'fresh/x.mjs', 'x\n')
  const damaged = startNested(root, 'damaged')
  writeFileSync(join(damaged.inner.dir, '.git', 'index'), 'damaged\n')
  for (const { dir } of [noCommit, damaged]) {
    const { output, record } = gate(dir, quiet)
    assert.deepEqual([output, record.verdict, record.gap], [null, 'gap', 'git-failed'])
  }
}))

// wrong implementation: an uncovered nested repository blocking past the cap, though no review can ever cover it; or the check after the run not seeing it
test('a run that only a nested repository keeps uncovered still ends: unverified after the cap, and in the check after the run', () => withTemp(root => {
  const { dir, inner } = startNested(root, 'repo')
  write(inner.dir, 'src/a.mjs', 'export const a = 3\n')
  for (let i = 0; i < MAX_BLOCKS; i++) assert.equal(gate(dir).output.decision, 'block')
  const { output, record } = gate(dir)
  assert.deepEqual([output, record.verdict, record.uncovered], [null, 'unverified', [INNER]])
  const after = afterRun(dir, { now: NOW })
  assert.deepEqual([after.verdict, after.uncovered], ['unverified', [INNER]])
}))

// wrong implementation: git asked about each folder, or the tree listed once for the diff and once more for the nested repositories
test('with no nested repository a stop starts one git process more than its top folder, its tree and the diff need', t => withTemp(root => {
  const { dir } = newRepo(root)
  start(dir)
  const original = childProcess.spawnSync // the named imports follow the stub
  const calls = []
  t.mock.method(childProcess, 'spawnSync', (...args) => { calls.push(args[1].find(arg => /^[a-z]+(?:-[a-z]+)*$/.test(arg))); return original(...args) })
  syncBuiltinESMExports()
  try {
    assert.equal(gate(dir).record.verdict, 'covered')
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.deepEqual(calls, ['rev-parse', 'diff-tree', 'ls-tree'])
}))
