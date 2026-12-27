import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { gateAgainst, versionGate } from '../scripts/version-gate.mjs'
import { ROOT, commitAll, newRepo, withTemp, write } from './packet-repo.mjs'

const SCRIPT = join(ROOT, 'scripts', 'version-gate.mjs')
const MINUTE_MS = 60_000

test('files outside the behaviour folders never need a bump', () => {
  for (const files of [[], ['README.md', 'docs/a.md', 'tests/a.test.mjs', '.github/workflows/test.yml', 'bench/x.mjs', '.claude-plugin/plugin.json']]) {
    assert.equal(versionGate(files, '0.6.0', '0.6.0').ok, true)
    assert.equal(versionGate(files, '0.6.0', '0.6.1').ok, true)
  }
})

// wrong implementation: the versions compared only once a file in a behaviour folder changed; a version that differs refused though it is higher; or one line
// for both cases, which names files that did not change
test('a version that differs from the base version and is not above it fails, whatever changed', () => {
  for (const files of [[], ['README.md'], ['.claude-plugin/plugin.json'], ['hooks/a.mjs', '.claude-plugin/plugin.json']]) {
    for (const version of ['0.6.5', '0.6.6-rc.1', '0.6.6+build.2', '0.6', 'v0.6.7', '0.06.7', '', undefined]) {
      const { ok, line } = versionGate(files, '0.6.6', version)
      assert.equal(ok, false, `${files} ${version}`)
      assert.ok(line.includes(`.claude-plugin/plugin.json is at ${version}, not above 0.6.6, the base branch's version`), line)
      assert.equal(line.includes('first: hooks/a.mjs'), files.includes('hooks/a.mjs'), line)
    }
  }
})

test('a change under hooks/, agents/, brief/, skills/ or scripts/ with the base version fails, and names the file', () => {
  for (const file of ['hooks/a.mjs', 'hooks/lib/b.mjs', 'agents/backend.md', 'brief/core.md', 'skills/node-http/SKILL.md', 'scripts/gen-agents.mjs']) {
    const verdict = versionGate(['README.md', file], '0.6.0', '0.6.0')
    assert.equal(verdict.ok, false, file)
    assert.match(verdict.line, new RegExp(`first: ${file.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`))
    assert.match(verdict.line, /still at 0\.6\.0/)
  }
})

// wrong implementation: any other version accepted, so one that goes down passes; the versions compared as text, where 0.6.10 comes before 0.6.9; the parts
// compared each by itself, where 1.0.0 is not above 0.9.9; a pre-release taken for its release; its parts compared as one text, where rc.5 comes after
// rc-1.4; text compared as a dictionary has it, where RC comes after alpha; or a long number that loses its last digits
test('only a higher version passes, in the order semver gives', () => {
  for (const [lower, higher] of [
    ['0.5.1', '0.6.0'], ['0.6.5', '0.6.6'], ['0.6.9', '0.6.10'], ['0.9.9', '0.10.0'], ['0.9.9', '1.0.0'], ['0.6.6', '0.7.0-rc.1'], ['0.7.0-rc.1', '0.7.0'],
    ['0.7.0-rc.9', '0.7.0-rc.10'], ['1.0.0-alpha', '1.0.0-alpha.1'], ['1.0.0-alpha.1', '1.0.0-alpha.beta'], ['1.0.0-alpha.beta', '1.0.0-beta'],
    ['1.0.0-beta', '1.0.0-beta.2'], ['1.0.0-beta.2', '1.0.0-beta.11'], ['1.0.0-beta.11', '1.0.0-rc.1'], ['0.7.0-99', '0.7.0--'], ['0.7.0-RC', '0.7.0-alpha'],
    ['0.7.0-rc.1.1', '0.7.0-rc.2'], ['0.7.0-rc.5', '0.7.0-rc-1.4'], ['0.7.0-rc10', '0.7.0-rc9'], ['0.6.9007199254740992', '0.6.9007199254740993'],
  ]) {
    assert.equal(versionGate(['hooks/a.mjs'], lower, higher).ok, true, `${lower} to ${higher}`)
    const down = versionGate(['hooks/a.mjs'], higher, lower)
    assert.equal(down.ok, false, `${higher} to ${lower}`)
    assert.ok(down.line.includes(`is at ${lower}, not above ${higher}, the base branch's version`), down.line)
  }
})

// wrong implementation: a text that is no version taken for a higher one, such as one with a leading zero or an empty part; or a version refused for what
// semver allows: a leading zero in a part with a letter, and any part after the +; or any version taken for higher than a base version that cannot be read
test('a version that cannot be read does not pass, nor does any over a base version that cannot be read, and one that semver allows does', () => {
  const unreadable = [
    'next', '', '0.7', 'v0.7.0', undefined, 7, null, ['0.7.0'], '00.7.0', '0.07.0', '0.7.01', '0.7.0-', '0.7.0-.rc', '0.7.0-rc.', '0.7.0-rc..1', '0.7.0-rc.01',
    '0.7.0-rc_1', '0.7.0+', '0.7.0+a..b', ' 0.7.0', '0.7.0\n',
  ]
  for (const version of unreadable) {
    assert.equal(versionGate(['hooks/a.mjs'], '0.6.5', version).ok, false, JSON.stringify(version))
    assert.equal(versionGate(['README.md'], version, '0.7.0').ok, false, `above ${JSON.stringify(version)}`)
  }
  const readable = ['0.7.0-0', '0.7.0-0a.x-y', '0.7.0+001.a', '0.7.0-rc.1+001']
  for (const version of readable) assert.equal(versionGate(['hooks/a.mjs'], '0.6.5', version).ok, true, version)
})

test('a folder name that only starts alike is not a behaviour folder', () => {
  assert.equal(versionGate(['hooks-notes.md', 'scripts.md', 'agentsmith/x.md'], '1.0.0', '1.0.0').ok, true)
})

test('gateAgainst reads the three-dot diff and both manifests', () => {
  const calls = []
  const run = (...args) => {
    calls.push(args.join(' '))
    if (args[0] === 'diff') return 'hooks/a.mjs\0README.md\0'
    return JSON.stringify({ version: args[1].startsWith('origin/main') ? '0.5.1' : '0.6.0' })
  }
  assert.deepEqual(gateAgainst('origin/main', run).ok, true)
  assert.deepEqual(calls, [
    'diff --name-only --no-renames -z origin/main...HEAD', 'show origin/main:.claude-plugin/plugin.json', 'show HEAD:.claude-plugin/plugin.json',
  ])
  const same = (...args) => (args[0] === 'diff' ? 'README.md\0agents/x.md\0' : JSON.stringify({ version: '0.6.0' }))
  assert.equal(gateAgainst('origin/main', same).ok, false)
  const lowered = (...args) => (args[0] === 'diff' ? 'README.md\0' : JSON.stringify({ version: args[1].startsWith('origin/main') ? '0.6.6' : '0.6.5' }))
  assert.equal(gateAgainst('origin/main', lowered).ok, false)
})

// wrong implementation: git's plain list of names, which gives a moved file by its new path alone and puts a path with a letter outside ASCII in quotes, so
// neither starts with a shipped folder; or every moved file taken for a shipped one
test('with the base version the script refuses a file moved out of a shipped folder and one with a letter outside ASCII in its path', () => withTemp(root => {
  const lines = 'export const tool = 1\n'.repeat(20)
  for (const [name, change, first] of [
    ['moved', (dir, git) => git('mv', 'scripts/tool.mjs', 'docs/tool.mjs'), 'scripts/tool.mjs'],
    ['moved-and-edited', (dir, git) => {
      git('mv', 'scripts/tool.mjs', 'docs/tool.mjs')
      write(dir, 'docs/tool.mjs', `${lines}export const more = 2\n`)
    }, 'scripts/tool.mjs'],
    ['accent', dir => write(dir, 'skills/café/SKILL.md', 'A skill.\n'), 'skills/café/SKILL.md'],
    ['docs-only', (dir, git) => {
      git('mv', 'docs/note.md', 'docs/hooks.md')
      write(dir, 'docs/café.md', 'A note.\n')
    }, null],
  ]) {
    const { dir, git } = newRepo(root, false, { name })
    write(dir, '.claude-plugin/plugin.json', '{"version": "0.6.6"}\n')
    write(dir, 'scripts/tool.mjs', lines)
    write(dir, 'docs/note.md', 'Some words.\n')
    commitAll(git)
    git('branch', 'base')
    change(dir, git)
    commitAll(git)
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, 'base'], { cwd: dir, encoding: 'utf8', timeout: MINUTE_MS })
    assert.deepEqual([status, stderr], [first === null ? 0 : 1, ''], `${name}: ${stdout}`)
    assert.ok(first === null ? stdout.includes('no version bump needed') : stdout.includes(`changed (first: ${first})`), stdout)
  }
}))
