import { test } from 'node:test'
import assert from 'node:assert/strict'
import childProcess, { spawnSync } from 'node:child_process'
import fs, { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { delimiter, join } from 'node:path'
import { citationRefusal } from '../hooks/lib/citation.mjs'
import { buildPacket, checkoutAbove, checkoutOf, treeFailure } from '../hooks/lib/packet.mjs'
import { CLI, ENOTDIR_STAT, JOB, cli, commitAll, newRepo, onlyGap, packetFiles, withTemp, write } from './packet-repo.mjs'

// A build that gives no packet: its message, its GAP record, and the line that starts a reviewer without one.

delete process.env.CLAUDE_PROJECT_DIR // each test says itself which project a build is run for

// An environment with one variable replaced in any letter case (Windows reads Path as PATH).
const envWith = (name, value) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== name)), [name]: value })
// The Packet line for a reviewer after the failed build whose one GAP record lies under root, and the build's own line, which ends with it.
const noneLine = root => {
  const { id } = onlyGap(root)
  return `Packet: none ${join(root, '.team', 'gaps', 'packet', `${id.slice('jcs-sha256:'.length)}.json`)} ${id}`
}
const failedLine = (message, root) => `packet: ${message}; start the reviewer with the line \`${noneLine(root)}\`\n`
// The line of a build outside git whose project is no checkout, and of one that cannot tell the project.
const OUTSIDE = 'packet: the folder is not inside a git checkout; outside git, start the reviewer without a Packet line'
const NO_PROJECT = `${OUTSIDE}; when the project is a git checkout, build the packet of that checkout and cite it instead\n`
// The Agent entry's refusal of a reviewer started from dir with this line in its prompt, or null when it lets it start.
function entryRefusal(dir, line = '') {
  const tool_input = { subagent_type: 'section-team:reviewer', prompt: `Grade a.txt.\n${line}\n` }
  return citationRefusal({ tool_name: 'Agent', tool_input, cwd: dir }, {}, join(dir, 'no-home'))
}

// wrong implementation: --ignore-errors, or the path left out, so what git cannot add is missing from the packet with no word; or a message that does not say
// which path it is, or prints a character of its name that turns the text after it around; or that path in the GAP record
test("a path git cannot add stops the build, and the message is git's own line, which names it; the GAP record holds the code alone", () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  newRepo(dir, false, { name: 'nested\u202Egnp' }) // a repository with no commit yet
  const result = cli(['build', dir, '--job', JOB], { cwd: root })
  assert.deepEqual([result.status, result.stdout], [1, ''])
  const [, reason] = /^packet: git could not record the checkout as a tree: ((?:error|fatal): .*nested\?gnp.*); start the reviewer /.exec(result.stderr) ?? []
  assert.equal(result.stderr, failedLine(`git could not record the checkout as a tree: ${reason}`, dir))
  const { at, id, ...gap } = onlyGap(dir)
  assert.deepEqual(gap, { v: 1, kind: 'gap', source: 'packet', action: 'build', code: 'git_failed', job: JOB })
}))

// wrong implementation: a reason looked for in error: and fatal: lines alone, so the message says that git failed and not why
test("a new file outside the cone of a sparse checkout stops the build, and the message has git's reason, which names the file", () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'src/a.txt', 'a\n')
  write(dir, 'docs/a.md', 'a\n')
  commitAll(git)
  git('sparse-checkout', 'set', '--cone', 'src')
  write(dir, 'docs/new.md', 'new\n')
  const result = cli(['build', dir, '--job', JOB], { cwd: root })
  assert.deepEqual([result.status, result.stdout], [1, ''])
  assert.match(result.stderr, /^packet: git could not record the checkout as a tree: [^\n]*sparse-checkout[^\n]*docs\/new\.md[^\n]*\n$/)
  assert.ok(result.stderr.endsWith(`; start the reviewer with the line \`${noneLine(dir)}\`\n`), result.stderr)
  assert.equal(onlyGap(dir).code, 'git_failed')
}))

// wrong implementation: digest.mjs's own 10 s for each git call, so a large checkout that takes longer to hash has no packet; or a git stopped at the limit
// told like any other failure
test('git gets the packet\'s own time limit to record the tree, and running out of it is the reason the error gives', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const limits = []
  const original = childProcess.execFileSync // the named import follows the stub
  t.mock.method(childProcess, 'execFileSync', (cmd, args, options) => {
    if (!args.includes('add')) return original(cmd, args, options)
    limits.push(options.timeout)
    throw Object.assign(new Error('late'), { code: 'ETIMEDOUT', stderr: 'error: not the reason\n' })
  })
  syncBuiltinESMExports()
  try {
    assert.throws(() => buildPacket(dir, { job: JOB }), { code: 'git_failed', message: 'git could not record the checkout as a tree: ran out of time' })
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.equal(limits.length, 1)
  assert.ok(limits[0] > 60_000 && limits[0] <= 120_000, String(limits[0]))
}))

// wrong implementation: git's first line whatever it is, a warning included; a text with no error: or fatal: line left out, printed on several lines or not
// cut; a line of any length; or its control characters, or those that turn text around or show nothing, printed to the terminal
test("the reason no tree was recorded is git's first error: or fatal: line, else its text on one line; at most 200 characters, none unprintable", () => {
  const message = 'git could not record the checkout as a tree'
  const failed = stderr => treeFailure(new Error('treeId: git add failed', { cause: Object.assign(new Error('x'), { status: 128, stderr }) }))
  assert.equal(failed('warning: w\nnot an error: x\nfatal: a \u001b[31mred\u0007 \u0085 file\r\nerror: later\n'), `${message}: fatal: a ?[31mred? ? file`)
  assert.equal(failed('error: \'a\u202Etxt.exe\u2069 \u200B\uFEFFb\'\n'), `${message}: error: 'a?txt.exe? ??b'`)
  const long = failed(`error: ${'é'.repeat(400)}\n`)
  assert.equal(long, `${message}: error: ${'é'.repeat(200 - 'error: '.length)}`)
  for (const err of [new Error('no cause'), new Error('no text', { cause: new Error('x') }), undefined]) assert.equal(treeFailure(err), message)
  for (const empty of ['', ' \r\n\n']) assert.equal(failed(empty), message)
  assert.equal(failed('These paths are left out:\r\n\tdocs/a\u202E.md\n\nhint: h\u0007\n'), `${message}: These paths are left out: docs/a?.md hint: h?`)
  assert.equal(failed(`${'é '.repeat(400)}\n`), `${message}: ${'é '.repeat(100)}`)
})

// The first PATH folder that holds git but no tar, or undefined.
const gitWithoutTar = () => {
  const exe = process.platform === 'win32' ? '.exe' : ''
  const path = Object.entries(process.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  return path.split(delimiter).find(folder => folder !== '' && existsSync(join(folder, `git${exe}`)) && !existsSync(join(folder, `tar${exe}`)))
}

// wrong implementation: a git that is missing told first, so a folder outside git, which needs no packet, asks for one; or a line for the reviewer that
// is not the one the Agent entry takes
test('P7-16 no checkout, no git, no tar and a packet folder that cannot be written each give one line, exit 1 and a GAP record', t => withTemp(root => {
  const expectOne = (result, line) => assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', line])
  for (const [name, env] of [['plain', process.env], ['plain-no-git', envWith('PATH', '')]]) {
    const plain = join(root, name)
    mkdirSync(plain)
    expectOne(cli(['build', plain], { cwd: root, env }), NO_PROJECT)
    const { at, id, ...gap } = onlyGap(plain)
    assert.deepEqual(gap, { v: 1, kind: 'gap', source: 'packet', action: 'build', code: 'not_a_repo', job: null })
    assert.equal(new Date(at).toISOString(), at)
  }

  const { dir: noGit } = newRepo(root, false, { name: 'no-git' })
  write(noGit, 'a.txt', 'a\n')
  const withoutGit = cli(['build', noGit, '--job', JOB], { cwd: root, env: envWith('PATH', '') })
  expectOne(withoutGit, failedLine('git was not found; install it or put it on PATH', noGit))
  const noGitGap = onlyGap(noGit)
  assert.deepEqual([noGitGap.code, noGitGap.job], ['git_missing', JOB])
  assert.notEqual(entryRefusal(noGit), null)
  assert.equal(entryRefusal(noGit, noneLine(noGit)), null)

  const { dir: blocked } = newRepo(root, false, { name: 'blocked' })
  write(blocked, 'a.txt', 'a\n')
  write(blocked, '.team/tmp', 'a file where the packet folders go\n')
  expectOne(cli(['build', blocked], { cwd: root }), failedLine('could not read or write a file (ENOTDIR)', blocked))
  assert.equal(onlyGap(blocked).code, 'ENOTDIR')

  const gitOnly = gitWithoutTar()
  if (!gitOnly) return t.diagnostic('no PATH folder here holds git without tar, so the missing-tar case did not run')
  const { dir: noTar } = newRepo(root, false, { name: 'no-tar' })
  write(noTar, 'a.txt', 'a\n')
  const noTarEnv = { ...envWith('PATH', gitOnly), GIT_EXEC_PATH: join(root, 'a', 'b', 'c') } // no tar of Git's own there either
  expectOne(cli(['build', noTar], { cwd: root, env: noTarEnv }), failedLine('tar was not found; install it or put it on PATH', noTar))
  assert.equal(onlyGap(noTar).code, 'tar_missing')
}))

// wrong implementation: the codes that give no line named one by one, so a mistyped check, which anybody can write, starts a reviewer without a packet; a
// folder that is not there read as git's failure; a character no command line can hold left to Node, whose error is no fault of the job; or the checkout
// around a file not found where Node throws ENOTDIR for a path under it, so the record is written nowhere
test('a build that fails for a reason of its own job gives no line for the reviewer, and the Agent entry refuses its record', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const checkOf = (...argv) => [dir, '--check', JSON.stringify(argv)]
  const causes = {
    'a folder that is not there': ['bad_input', [join(dir, 'nosuch')]],
    'a file in place of the folder': ['bad_input', [join(dir, 'a.txt')]],
    'a folder below a file': ['bad_input', [join(dir, 'a.txt', 'sub')]],
    'a job that is no id': ['bad_input', [dir, '--job', 'J-1']],
    'a check that is no list': ['bad_input', [dir, '--check', 'npm test']],
    'a check nobody has': ['check_failed_to_start', checkOf('no-such-program-here')],
    'a check with a NUL': ['bad_input', checkOf(process.execPath, 'a\u0000b')],
    'a card nobody made': ['no_card', [dir, '--card', 'C-000000000000']],
  }
  const runs = [[], ENOTDIR_STAT].flatMap(node => Object.entries(causes).map(([what, cause]) => [[what, ...node].join(' '), node, ...cause]))
  for (const [what, node, code, args] of runs) {
    const result = cli(['build', ...args], { cwd: root, env: { ...process.env, HOME: root, USERPROFILE: root }, node })
    assert.deepEqual([result.status, result.stdout], [1, ''], what)
    assert.match(result.stderr, /^packet: [^\n]+\n$/, what)
    assert.doesNotMatch(result.stderr, /Packet: none|no GAP record/, what)
    assert.equal(onlyGap(dir).code, code, what)
    assert.notEqual(entryRefusal(dir, noneLine(dir)), null, what)
    rmSync(join(dir, '.team', 'gaps'), { recursive: true })
  }
  const missing = join(root, 'missing')
  for (const nowhere of [missing, join(dir, 'n'.repeat(5000))]) {
    const result = cli(['build', nowhere], { cwd: root })
    assert.equal(result.status, 1)
    assert.doesNotMatch(result.stderr, /Packet: none|without a Packet line/)
  }
  assert.equal(existsSync(missing), false)
}))

// wrong implementation: a line that names a record nobody wrote; a message that does not say which folder to put right; or a stack trace in its place, where
// the clean-up after the failed write ends in an error of its own
test('when .team is a file the failed build says which folder its GAP record could not go in, and gives no line for the reviewer', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, '.team', 'a file\n')
  const gaps = join(dir, '.team', 'gaps', 'packet')
  for (const node of [[], ENOTDIR_STAT]) {
    const result = cli(['build', dir], { cwd: root, node })
    assert.deepEqual([result.status, result.stderr], [1, `packet: could not read or write a file (ENOTDIR); no GAP record could be written in ${gaps}\n`])
  }
}))

// wrong implementation: every error read as "no .git here", so a folder that cannot be read counts as outside git, where a reviewer needs no packet
test('the checkout above a path under a file is found where Node throws ENOTDIR for that path, and any other error is thrown', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  const file = join(dir, 'a.txt')
  write(dir, 'a.txt', 'a\n')
  const original = fs.statSync // the named import follows the stub
  let code
  t.mock.method(fs, 'statSync', (path, options) => {
    if (path === join(file, '.git')) throw Object.assign(new Error(code), { code })
    return original(path, options)
  })
  syncBuiltinESMExports()
  try {
    code = 'ENOTDIR'
    assert.equal(checkoutAbove(file), dir)
    code = 'EACCES'
    assert.throws(() => checkoutAbove(file), { code })
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
}))

// wrong implementation: every fatal error of git's read as "outside git", so the command says to leave out the Packet line that the Agent entry asks for;
// the .git entry looked for by the folder's path as written alone, or by its real path alone; git's reason with no word on which folder to repair; that
// folder's name with the characters in it that turn the text after them around; or a line for the reviewer that the Agent entry refuses
test("where git refuses a checkout, the error has git's reason and the .git's folder; only outside git is no packet needed", () => withTemp(root => {
  const own = { ...envWith('GIT_CONFIG_GLOBAL', join(root, 'no-config')), GIT_CONFIG_NOSYSTEM: '1' } // no safe.directory of this machine's own
  const { dir: shared } = newRepo(root, false, { name: 'shared' })
  mkdirSync(join(shared, 'sub'))
  const stray = join(root, 'stray')
  mkdirSync(join(stray, '.git'), { recursive: true })
  mkdirSync(join(stray, 'sub'))
  const { dir: main, git } = newRepo(root, false, { name: 'main' })
  write(main, 'a.txt', 'a\n')
  commitAll(git)
  const worktree = join(root, 'worktree')
  git('worktree', 'add', '-q', '--detach', worktree)
  renameSync(main, join(root, 'moved'))
  const plain = join(root, 'plain')
  mkdirSync(plain)
  const [outward, inward] = [join(shared, 'outward'), join(root, 'inward')]
  symlinkSync(plain, outward, 'junction') // in a checkout as written, outside every one by its real path
  symlinkSync(join(stray, 'sub'), inward, 'junction') // the other way round
  const turned = join(root, 'b\u202Egnp')
  mkdirSync(join(turned, '.git'), { recursive: true })
  const refused = [
    ['another owner', join(shared, 'sub'), shared, /fatal: detected dubious ownership in repository/, { ...own, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }],
    ['an empty .git folder', stray, stray, /fatal: not a git repository/],
    // git has two wordings for it: older ones name the folder in the repository that moved, newer ones (2.56.1) the .git file that points there
    ['a worktree whose repository moved', worktree, worktree,
      /fatal: (?:not a git repository: [^\n]*worktrees|gitfile does not point to a valid repository: [^\n]*\/worktree\/\.git;)/],
    ['a link that leads out of a checkout', outward, shared, /fatal: not a git repository/],
    ['a link that leads into one', inward, stray, /fatal: not a git repository/],
    ['a folder name with a format character', turned, join(root, 'b?gnp'), /fatal: not a git repository/],
  ]
  const holds = holder => `git gave no checkout for this folder, though ${holder} holds a .git: `
  for (const [what, dir, holder, reason, env = own] of refused) {
    const result = cli(['build', dir], { cwd: root, env })
    assert.deepEqual([result.status, result.stdout], [1, ''], what)
    assert.match(result.stderr, /^packet: [^\n]+\n$/, what)
    assert.match(result.stderr, reason, what)
    assert.ok(result.stderr.includes(holds(holder)), `${what}: ${result.stderr}`)
    assert.doesNotMatch(result.stderr, /without a Packet line/, what)
    assert.notEqual(entryRefusal(dir), null, what)
    const [, line] = /; start the reviewer with the line `(Packet: none [^\n`]+)`\n$/.exec(result.stderr) ?? []
    assert.equal(entryRefusal(dir, line), null, `${what}: ${line}`)
    rmSync(join(checkoutOf(dir), '.team'), { recursive: true })
  }
  assert.equal(cli(['build', '.'], { cwd: plain, env: own }).stderr, NO_PROJECT)
  assert.equal(entryRefusal(plain), null)
  const relative = cli(['build', 'sub'], { cwd: stray, env: own })
  assert.ok(relative.stderr.includes(holds(stray)), relative.stderr)
}))

// wrong implementation: "start the reviewer without a Packet line" for every folder outside git, which the Agent entry refuses while the project is a
// checkout; the project looked for in the shell's folder alone, or in CLAUDE_PROJECT_DIR alone; the shell's folder taken for the project where it is
// outside git, though a section runs the build in the folder to grade; or both ways given where the project is known
test("outside git a build says to cite the packet of the project's checkout, none where that is no checkout, both when it cannot tell", () => withTemp(root => {
  const { dir: project } = newRepo(root, false)
  write(project, 'src/a.txt', 'a\n')
  const [plain, noCheckout] = ['plain', 'no-checkout'].map(name => join(root, name))
  for (const folder of [plain, noCheckout]) mkdirSync(folder)
  const start = (CLAUDE_PROJECT_DIR, cwd, prompt) =>
    citationRefusal({ tool_name: 'Agent', tool_input: { subagent_type: 'section-team:reviewer', prompt }, cwd }, { CLAUDE_PROJECT_DIR }, join(root, 'no-home'))
  const citeProject = 'packet: the folder is not inside a git checkout, but the project is:'
    + " build the packet of the project's checkout and cite that one in the reviewer prompt\n"
  for (const [what, cwd, env] of [
    ["run in the project's folder", project, {}], ['run in a folder below it', join(project, 'src'), {}],
    ['run in the folder itself', plain, { CLAUDE_PROJECT_DIR: project }],
    ['a project folder that is no absolute path', project, { CLAUDE_PROJECT_DIR: 'plain' }],
  ]) {
    const result = cli(['build', plain], { cwd, env: { ...process.env, ...env } })
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', citeProject], what)
    assert.equal(onlyGap(plain).code, 'not_a_repo', what)
    rmSync(join(plain, '.team'), { recursive: true })
    assert.notEqual(start(project, cwd, 'Grade a.txt.'), null, `${what}: without a line`)
  }
  const { dir, packet } = JSON.parse(cli(['build', project], { cwd: plain }).stdout)
  for (const cwd of [project, plain]) assert.equal(start(project, cwd, `Grade a.txt.\nPacket: ${dir} ${packet}`), null, cwd)

  for (const cwd of [project, plain]) {
    assert.equal(cli(['build', plain], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: noCheckout } }).stderr, `${OUTSIDE}\n`, cwd)
  }
  assert.equal(start(noCheckout, plain, 'Grade a.txt.'), null)

  assert.equal(cli(['build'], { cwd: plain }).stderr, NO_PROJECT)
  assert.equal(cli(['build'], { cwd: plain, env: { ...process.env, CLAUDE_PROJECT_DIR: 'repo' } }).stderr, NO_PROJECT, 'no absolute path')
}))

// wrong implementation: the GAP written in the main checkout, whose files are not the ones to review; the checkout asked of git, which is what failed, so a
// build run in a subfolder leaves the record there, where the Agent entry does not look; or asked of a git that follows GIT_DIR, which a git hook or a
// project's settings can set, so the GAP lands in a repository the build has nothing to do with
test('a failed build leaves its one GAP in the checkout it was run for: a linked worktree, a subfolder, whatever GIT_DIR names', () => withTemp(root => {
  const { dir: other } = newRepo(root, false, { name: 'other' })
  for (const [name, env] of [['plain', process.env], ['git-dir', envWith('GIT_DIR', join(other, '.git'))], ['no-git', envWith('PATH', '')]]) {
    const { dir, git } = newRepo(root, false, { name })
    write(dir, 'src/a.txt', 'a\n')
    commitAll(git)
    const worktree = join(root, `${name}-worktree`)
    git('worktree', 'add', '-q', '--detach', worktree)
    newRepo(join(worktree, 'src'), false, { name: 'empty' }) // a repository with no commit yet, which git cannot add
    const result = cli(['build', '.'], { cwd: join(worktree, 'src'), env })
    assert.equal(result.status, 1, name)
    assert.equal(result.stderr.split('; start the reviewer with the line ')[1], `\`${noneLine(worktree)}\`\n`, name)
    assert.deepEqual([dir, other, join(worktree, 'src')].filter(folder => existsSync(join(folder, '.team'))), [], name)
    assert.equal(entryRefusal(join(worktree, 'src'), noneLine(worktree)), null, name)
  }
}))

// wrong implementation: an error with no system call told as a file that could not be read, or with no way on for the reviewer
test('an error that is no system error prints "unexpected error", not a file read or write, and gives the line for the reviewer', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const broken = code => `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'
    const read = fs.readdirSync, broken = Object.assign(new Error('x'), { code: ${JSON.stringify(code)} })
    fs.readdirSync = (dir, options) => { if (options?.withFileTypes) throw broken; return read(dir, options) }
    syncBuiltinESMExports()`
  for (const [code, told] of [['ERR_INVALID_ARG_VALUE', 'ERR_INVALID_ARG_VALUE'], [undefined, 'unexpected']]) {
    const args = ['--import', `data:text/javascript,${encodeURIComponent(broken(code))}`, CLI, 'build', dir]
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: root, timeout: 120_000 })
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', failedLine('unexpected error', dir)])
    assert.equal(onlyGap(dir).code, told)
    assert.equal(entryRefusal(dir, noneLine(dir)), null, told)
    rmSync(join(dir, '.team', 'gaps'), { recursive: true })
  }
}))

// wrong implementation: the slice folder removed on every error, so a rebuild that git stops takes the packet under review with it; or left there by a
// build that stopped after it had replaced the folder, a copy of the checkout nobody removes
test('a build that fails removes the slice folder it has begun to replace, and leaves an earlier packet when it fails before', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const { dir: packetDir } = buildPacket(dir, { job: JOB })
  const { dir: nested } = newRepo(dir, false, { name: 'nested' }) // a repository with no commit yet, which git cannot add
  assert.throws(() => buildPacket(dir, { job: JOB }), { code: 'git_failed' })
  assert.deepEqual([packetFiles(packetDir), existsSync(join(packetDir, '..', 'manifest.json'))], [['a.txt'], true])
  rmSync(nested, { recursive: true })
  assert.throws(() => buildPacket(dir, { job: JOB, checks: [{ cmd: 'no-such-program-here', args: [] }] }), { code: 'check_failed_to_start' })
  assert.deepEqual(readdirSync(join(dir, '.team', 'tmp', JOB)), [])
}))
