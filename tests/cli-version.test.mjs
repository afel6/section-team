import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TESTED_MAX, TESTED_MIN, detectCliVersion, driftLine, driftLineOnce } from '../hooks/lib/cli-version.mjs'
import { startContext } from '../hooks/session-start.mjs'

test('the notice names a version outside the tested range, and nothing inside it or when none is known', () => {
  assert.equal(TESTED_MIN, '2.1.318')
  assert.equal(TESTED_MAX, '2.1.345')
  for (const v of ['2.1.318', '2.1.330', '2.1.345']) assert.equal(driftLine(v), null, v)
  for (const v of ['2.1.317', '2.0.999', '2.1.346', '2.2.0', '3.0.0']) assert.match(driftLine(v), new RegExp(`^Claude Code ${v.replaceAll('.', '\\.')} is outside the range section-team was tested on \\(2\\.1\\.318 to 2\\.1\\.345\\)`), v)
  assert.equal(driftLine('2.1.350 (Claude Code)').includes('2.1.350'), true)
  for (const v of [null, undefined, '', 'unknown']) assert.equal(driftLine(v), null)
})

test('the version comes from the running binary: its folder names first, then --version, never a node binary', () => {
  const never = () => assert.fail('no spawn expected')
  assert.equal(detectCliVersion({ CLAUDE_CODE_EXECPATH: 'C:\\x\\claude-code\\2.1.345\\abc\\claude.exe' }, never), '2.1.345')
  assert.equal(detectCliVersion({ CLAUDE_CODE_EXECPATH: '/home/u/.local/share/claude/versions/2.1.330' }, never), '2.1.330')
  assert.equal(detectCliVersion({ CLAUDE_CODE_EXECPATH: '/usr/bin/claude' }, (file, args) => { assert.deepEqual([file, args], ['/usr/bin/claude', ['--version']]); return '2.1.322 (Claude Code)\n' }), '2.1.322')
  assert.equal(detectCliVersion({ CLAUDE_CODE_EXECPATH: '/usr/bin/node' }, never), null)
  assert.equal(detectCliVersion({ CLAUDE_CODE_EXECPATH: '/usr/bin/claude' }, () => { throw new Error('slow') }), null)
  assert.equal(detectCliVersion({}, never), null)
})

test('session start adds the drift line to its warnings only for a version outside the range', () => {
  const dir = mkdtempSync(join(tmpdir(), 'st-cli-'))
  try {
    const warn = cliVersion => startContext(dir, dir, {}, undefined, { cliVersion }).warnings.filter(w => w.includes('Claude Code'))
    assert.deepEqual(warn(null), [])
    assert.deepEqual(warn('2.1.330'), [])
    assert.equal(warn('2.1.346').length, 1)
    assert.deepEqual(warn('2.1.346'), [], 'the notice is shown once per version')
    assert.equal(warn('2.1.347').length, 1, 'a new version outside the range is told again')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('driftLineOnce tells each out-of-range version once, remembers it in its file, and still tells when the file cannot be written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'st-cli-once-'))
  try {
    const file = join(dir, 'modes', 'cli-notice.txt')
    assert.equal(driftLineOnce('2.1.330', file), null)
    assert.match(driftLineOnce('2.1.400 (Claude Code)', file), /^Claude Code 2\.1\.400 is outside/)
    assert.equal(readFileSync(file, 'utf8'), '2.1.400')
    assert.equal(driftLineOnce('2.1.400', file), null)
    assert.match(driftLineOnce('2.1.317', file), /^Claude Code 2\.1\.317 is outside/)
    assert.equal(driftLineOnce(null, file), null)
    const blocked = join(file, 'under-a-file.txt')
    assert.match(driftLineOnce('2.1.401', blocked), /2\.1\.401/)
    assert.match(driftLineOnce('2.1.401', blocked), /2\.1\.401/, 'nothing could be saved, so it is told again')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
