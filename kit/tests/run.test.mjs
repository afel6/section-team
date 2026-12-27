import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { treeId, verifyRecord } from '../hooks/lib/digest.mjs'
import { KitError } from '../lib/store.mjs'
import { startRun } from '../scripts/run.mjs'
import { BROKEN_CHECK, KIT, MINUTE_MS, NOW, OTHER_SESSION, SESSION, kitJson, newRepo, readKit, start, withTemp, write } from './helpers.mjs'

const RUN_CLI = join(KIT, 'scripts', 'run.mjs')
const cli = (...args) => spawnSync(process.execPath, [RUN_CLI, ...args], { encoding: 'utf8', timeout: 5 * MINUTE_MS })

// wrong implementation: the start tree taken before .kit/ is excluded, the exclude line added on every start, or the counter of an
// earlier run kept
test('start names the session and its start tree, resets the stop counter and adds .kit/ to the git exclude file once', () => withTemp(root => {
  const { dir, git } = newRepo(root)
  const exclude = join(dir, '.git', 'info', 'exclude')
  writeFileSync(exclude, '# local\r\n*.log')
  writeFileSync(join(dir, 'x.log'), 'log\n')
  writeFileSync(join(dir, '.kit-state'), 'not the kit\n') // a name that only starts like .kit stays visible to git
  write(dir, '.kit/state.json', '{"left":"from an earlier run"}')
  const run = start(dir, { session: OTHER_SESSION })
  const again = start(dir)
  assert.equal(readFileSync(exclude, 'utf8'), '# local\r\n*.log\r\n.kit/\r\n')
  assert.deepEqual(kitJson(dir, 'run.json'), again)
  assert.ok(verifyRecord(again))
  const { id, ...rest } = again
  assert.deepEqual(rest, { v: 1, kind: 'run', session_id: SESSION, start_tree: treeId(dir), checks: [], at: NOW.toISOString() })
  assert.equal(run.start_tree, again.start_tree)
  assert.deepEqual([kitJson(dir, 'state.json').session_id, kitJson(dir, 'state.json').blocks], [SESSION, 0])
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '?? .kit-state')
}))

// wrong implementation: the copy of the checkout that the checks ran in kept for the whole run; or its checks folder removed with it, which the gate reads to
// tell a check that failed at the start from one that fails now
test('start empties the packet its tracked checks ran in once they have run, and keeps their receipts', () => withTemp(root => {
  const { dir } = newRepo(root)
  const run = start(dir, { checks: [BROKEN_CHECK] })
  assert.deepEqual(run.checks, [{ cmd: BROKEN_CHECK, exit: 0 }])
  const area = join(dir, '.team', 'tmp')
  const [job, ...others] = readdirSync(area).filter(name => !name.startsWith('.'))
  assert.deepEqual(others, [])
  const slice = join(area, job, 'S1')
  assert.deepEqual([readdirSync(join(slice, 'packet')), readdirSync(slice).sort()], [[], ['build.json', 'checks', 'cleared', 'manifest.json', 'packet']])
  assert.equal(JSON.parse(readFileSync(join(slice, 'checks', '1.json'), 'utf8')).exit, 0)
}))

// wrong implementation: any text accepted as the session id, which becomes part of the records and is compared with the hook's
test('start refuses a session id that is not letters, digits, - and _, and a folder outside git', () => withTemp(root => {
  const { dir } = newRepo(root)
  for (const sessionId of [undefined, '', '../x', 'a b', 'a/b']) {
    assert.throws(() => startRun(dir, { sessionId, now: NOW }), err => err instanceof KitError && err.code === 'bad-session-id', String(sessionId))
  }
  assert.throws(() => startRun(root, { sessionId: SESSION, now: NOW }), err => err instanceof KitError && err.code === 'not-a-repo')
  assert.deepEqual(readKit(dir, 'run.json'), [])
}))

// wrong implementation: the home folder's own repository taken for the project's, so the start copies the whole home folder to run a check; or the home folder
// itself refused with the folders below it
test('start refuses a folder whose only repository is the home folder, and copies nothing', () => withTemp(root => {
  const { dir: home } = newRepo(root, 'home')
  write(home, 'project/a.txt', 'a\n')
  const env = { ...process.env, HOME: home, USERPROFILE: home }
  const args = dir => [RUN_CLI, 'start', '--session-id', SESSION, '--check', JSON.stringify(BROKEN_CHECK), dir]
  const startIn = dir => spawnSync(process.execPath, args(dir), { encoding: 'utf8', env, timeout: 5 * MINUTE_MS })
  const refused = startIn(join(home, 'project'))
  assert.deepEqual([refused.status, refused.stderr], [1, 'kit run: the folder is not inside a git checkout\n'])
  assert.deepEqual([existsSync(join(home, '.kit')), existsSync(join(home, '.team'))], [false, false])
  assert.equal(startIn(home).status, 0)
}))

// wrong implementation: the CLI's --check ignored, or its records printed in another form than the ones written
test('the runner command: start with a tracked check and check after the run each print the record they wrote; a bad call exits 1', () => withTemp(root => {
  const { dir } = newRepo(root)
  const started = cli('start', '--session-id', SESSION, '--check', JSON.stringify(BROKEN_CHECK), dir)
  assert.equal(started.status, 0, started.stderr)
  const run = JSON.parse(started.stdout)
  assert.deepEqual([run, run.checks], [kitJson(dir, 'run.json'), [{ cmd: BROKEN_CHECK, exit: 0 }]])
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const checked = cli('check', dir)
  assert.equal(checked.status, 0, checked.stderr)
  const record = JSON.parse(checked.stdout)
  assert.deepEqual(record, readKit(dir, 'gates.jsonl').at(-1))
  assert.deepEqual([record.trigger, record.verdict, record.uncovered], ['after-run', 'unverified', ['src/a.mjs']])
  for (const args of [['go', dir], ['start', dir], ['start', '--session-id', SESSION, '--check', 'npm test', dir], ['check', join(root, 'none')], ['check', dir, dir]]) {
    const bad = cli(...args)
    assert.equal(bad.status, 1, args.join(' '))
    assert.equal(bad.stdout, '')
    assert.match(bad.stderr, /^kit run: [^\r\n]+\n$/, args.join(' '))
  }
}))

// wrong implementation: a packet with no base, whose manifest says nothing about how much the run changed
test("the kit's packet script takes the start tree of the started run as the packet's base", () => withTemp(root => {
  const { dir } = newRepo(root)
  const run = start(dir)
  write(dir, 'src/a.mjs', 'export const a = 3\n')
  const out = spawnSync(process.execPath, [join(KIT, 'scripts', 'packet.mjs'), 'build', dir], { encoding: 'utf8', timeout: 5 * MINUTE_MS })
  assert.equal(out.status, 0, out.stderr)
  const { base_tree, size } = JSON.parse(readFileSync(JSON.parse(out.stdout).manifest, 'utf8'))
  assert.deepEqual([base_tree, size.changed_lines], [run.start_tree, 2])
}))

// wrong implementation: the packet code's error told by its name, which is Error, so the line gives a code in place of the reason
test('start with a check whose program cannot be started says so in one line, and nothing is started', () => withTemp(root => {
  const { dir } = newRepo(root)
  const out = cli('start', '--session-id', SESSION, '--check', '["no-such-program-of-the-kit"]', dir)
  assert.deepEqual([out.status, out.stdout, out.stderr], [1, '', 'kit run: check 1 could not run (ENOENT)\n'])
  assert.equal(existsSync(join(dir, '.kit', 'run.json')), false)
}))

// wrong implementation: any JSON accepted as a check, so '"npm test"' is split into characters and runs n, and {} fails later as an error
test('a --check that is not a non-empty JSON array of strings is refused with one line, and nothing is started', () => withTemp(root => {
  const { dir } = newRepo(root)
  for (const bad of ['"npm test"', '{}', '[]', '[1]', '["a",null]', 'npm test', '']) {
    const out = cli('start', '--session-id', SESSION, '--check', bad, dir)
    assert.equal(out.status, 1, bad)
    assert.match(out.stderr, /^kit run: each --check is a non-empty JSON array of strings, such as \["node","-e","process.exit\(0\)"\]\n$/, bad)
  }
  assert.equal(existsSync(join(dir, '.kit', 'run.json')), false)
  assert.equal(cli('start', '--session-id', SESSION, '--check', JSON.stringify(BROKEN_CHECK), dir).status, 0)
}))
