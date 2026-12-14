import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gateAgainst, versionGate } from '../scripts/version-gate.mjs'

test('files outside the behaviour folders never need a bump', () => {
  for (const files of [[], ['README.md', 'docs/a.md', 'tests/a.test.mjs', '.github/workflows/test.yml', 'bench/x.mjs', '.claude-plugin/plugin.json']]) {
    assert.equal(versionGate(files, '0.6.0', '0.6.0').ok, true)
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

test('a different version passes, up or down', () => {
  assert.equal(versionGate(['hooks/a.mjs'], '0.5.1', '0.6.0').ok, true)
  assert.equal(versionGate(['hooks/a.mjs'], '0.6.0', '0.5.1').ok, true)
})

test('a folder name that only starts alike is not a behaviour folder', () => {
  assert.equal(versionGate(['hooks-notes.md', 'scripts.md', 'agentsmith/x.md'], '1.0.0', '1.0.0').ok, true)
})

test('gateAgainst reads the three-dot diff and both manifests', () => {
  const calls = []
  const run = (...args) => {
    calls.push(args.join(' '))
    if (args[0] === 'diff') return 'hooks/a.mjs\nREADME.md\n'
    return JSON.stringify({ version: args[1].startsWith('origin/main') ? '0.5.1' : '0.6.0' })
  }
  assert.deepEqual(gateAgainst('origin/main', run).ok, true)
  assert.deepEqual(calls, ['diff --name-only origin/main...HEAD', 'show origin/main:.claude-plugin/plugin.json', 'show HEAD:.claude-plugin/plugin.json'])
  const same = (...args) => (args[0] === 'diff' ? 'agents/x.md\n' : JSON.stringify({ version: '0.6.0' }))
  assert.equal(gateAgainst('origin/main', same).ok, false)
})
