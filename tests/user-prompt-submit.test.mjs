import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import childProcess, { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BOARD_GRACE_MS, KEEP_REQUESTS, modeSwitch, mtimeOf, promptCheck, pruneRequests, saveRequest } from '../hooks/user-prompt-submit.mjs'
import { readBriefHash, recordBriefHash, recordMode } from '../hooks/lib/mode-record.mjs'
import { briefHash, modeRules } from '../hooks/lib/brief.mjs'
import { MODES, modeName } from '../hooks/lib/mode.mjs'

const SCRIPT = fileURLToPath(new URL('../hooks/user-prompt-submit.mjs', import.meta.url))
const HOOKS = fileURLToPath(new URL('../hooks/', import.meta.url))
const HOOKS_JSON = fileURLToPath(new URL('../hooks/hooks.json', import.meta.url))
const PREFIX = 'section-team user-prompt-submit: '
const BAD_SKILLS = '.team/mode.json: autoInstallSkills must be true or false, so it is ignored'
const NO_ID = 'mode switch check skipped: no usable session id (letters, digits, - and _ only)'
const { CLAUDE_PROJECT_DIR: _ignored, CLAUDE_CODE_EXECPATH: _cli, ...HOOK_ENV } = process.env
const tempDir = prefix => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
const tempHome = () => tempDir('ct-home-')
// A project folder (its path has a space) with .team/ and, when text is given, .team/mode.json.
const project = text => {
  const dir = join(tempDir('ct-ups-'), 'with space')
  mkdirSync(join(dir, '.team'), { recursive: true })
  if (text !== undefined) setMode(dir, text)
  return dir
}
const setMode = (dir, text) => writeFileSync(join(dir, '.team', 'mode.json'), text)
const recordPath = (home, id) => join(home, '.claude', 'section-team', 'modes', `${id}.json`)
const recordText = (home, id) => readFileSync(recordPath(home, id), 'utf8')
const REPLACES_LINE = "These sections replace the ones with the same headings in your brief; your next job message to a section states this mode's gate."
const notice = (from, to) => `Mode is now ${modeName(to)} (was ${modeName(from)}). From your next step on:\n${REPLACES_LINE}\n\n${modeRules(to)}`
const staysIn = (reason, mode) => `mode switch check skipped: .team/mode.json: ${reason}, so this session stays in ${modeName(mode)} mode`
const run = (input, home, script = SCRIPT) => spawnSync(process.execPath, [script], { input, encoding: 'utf8', env: { ...HOOK_ENV, HOME: home, USERPROFILE: home } })
const promptInput = (cwd, extra = {}) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd, session_id: 's1', prompt: 'hi', ...extra })
const ageFile = (file, days) => {
  const when = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  utimesSync(file, when, when)
}
const isFresh = file => statSync(file).mtimeMs > Date.now() - 60_000
const event = (dir, id = 's1') => ({ cwd: dir, session_id: id })

test('a switch from Balanced to Max is announced once with the Max rules and recorded', () => {
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const e = event(project('{"mode":"max"}'))
  const text = modeSwitch(e, h)
  assert.equal(text, 'Mode is now Max (was Balanced). From your next step on:\nThese sections replace the ones with the same headings in your brief; your next job message to a section states this mode\'s gate.\n\n' + modeRules('max'))
  assert.equal(text.split('\n')[1], "These sections replace the ones with the same headings in your brief; your next job message to a section states this mode's gate.")
  assert.equal(recordText(h, 's1'), '{"mode":"max"}')
  assert.equal(modeSwitch(e, h), null)
  assert.deepEqual(promptCheck(e, h), { notice: null, warnings: [] })
})

test('two sessions on one project are each told once', () => {
  const h = tempHome()
  recordMode(h, 's-a', 'balanced')
  recordMode(h, 's-b', 'balanced')
  const dir = project('{"mode":"max"}')
  assert.equal(modeSwitch(event(dir, 's-a'), h), notice('balanced', 'max'))
  assert.equal(modeSwitch(event(dir, 's-b'), h), notice('balanced', 'max'))
  assert.equal(modeSwitch(event(dir, 's-a'), h), null)
  assert.equal(modeSwitch(event(dir, 's-b'), h), null)
  assert.equal(recordText(h, 's-a'), '{"mode":"max"}')
  assert.equal(recordText(h, 's-b'), '{"mode":"max"}')
})

test('a session with no record is recorded silently', () => {
  const h = tempHome()
  const dir = project('{"mode":"max"}')
  assert.deepEqual(promptCheck(event(dir, 'old'), h), { notice: null, warnings: [] })
  assert.equal(recordText(h, 'old'), '{"mode":"max"}')
  assert.equal(modeSwitch(event(dir, 'old'), h), null)
  assert.deepEqual(promptCheck(event(project(), 'old2'), h), { notice: null, warnings: [] })
  assert.equal(recordText(h, 'old2'), '{"mode":"balanced"}')
})

// wrong implementation: a Max that git had no time to check taken as the project's mode, so a slow git tells a session that started in Balanced
// that it is now Max; or one that never comes back to it, so the user's own Max is lost for the session
test('a Max that git had no time to check changes nothing, and is announced at the first prompt git answers', t => {
  const h = tempHome()
  const dir = project('{"mode":"max"}')
  recordMode(h, 's1', 'balanced')
  const git = t.mock.method(childProcess, 'execFileSync', () => { throw Object.assign(new Error('git ran past its time'), { code: 'ETIMEDOUT' }) })
  assert.deepEqual(promptCheck(event(dir), h), { notice: null, warnings: [] })
  assert.equal(recordText(h, 's1'), '{"mode":"balanced"}')
  assert.deepEqual(promptCheck(event(dir, 'new'), h), { notice: null, warnings: [] })
  assert.equal(existsSync(recordPath(h, 'new')), false)
  git.mock.mockImplementation(() => '')
  assert.equal(modeSwitch(event(dir), h), notice('balanced', 'max'))
})

test('every prompt rewrites the record, so a quiet session is not pruned', () => {
  const h = tempHome()
  recordMode(h, 's1', 'max')
  ageFile(recordPath(h, 's1'), 8)
  assert.equal(modeSwitch(event(project('{"mode":"max"}')), h), null)
  assert.equal(recordText(h, 's1'), '{"mode":"max"}')
  assert.ok(isFresh(recordPath(h, 's1')))
})

test('an unusable mode announces nothing, keeps and refreshes the record, and the fixed file is announced against it', () => {
  const h = tempHome()
  const file = recordPath(h, 's1')
  recordMode(h, 's1', 'max')
  boardLoaded(h) // the aged record would otherwise also bring the board-load line
  const dir = project('{not json')
  const e = event(dir)
  const cases = [
    ['{not json', 'mode switch check skipped: .team/mode.json: not valid JSON, so this session stays in Max mode'],
    ['{"mode":"turbo"}', 'mode switch check skipped: .team/mode.json: unknown mode "turbo", so this session stays in Max mode'],
    ['[1]', 'mode switch check skipped: .team/mode.json: not a JSON object, so this session stays in Max mode'],
  ]
  for (const [text, warning] of cases) {
    setMode(dir, text)
    ageFile(file, 8)
    assert.deepEqual(promptCheck(e, h), { notice: null, warnings: [warning] }, text)
    assert.equal(recordText(h, 's1'), '{"mode":"max"}', text)
    assert.ok(isFresh(file), text)
  }
  setMode(dir, '{"mode":"balanced"}')
  assert.equal(modeSwitch(e, h), notice('max', 'balanced'))
  setMode(dir, '{not json')
  assert.deepEqual(promptCheck(event(dir, 'new'), h), { notice: null, warnings: ['mode switch check skipped: .team/mode.json: not valid JSON, so Balanced is used'] })
  assert.equal(existsSync(recordPath(h, 'new')), false)
})

test('a saved lean is Balanced: no notice for a Balanced session, one for a Max session, and never a warning', () => {
  const h = tempHome()
  recordMode(h, 's-a', 'balanced')
  recordMode(h, 's-b', 'max')
  const dir = project('{"mode":"lean"}')
  assert.deepEqual(promptCheck(event(dir, 's-a'), h), { notice: null, warnings: [] })
  assert.equal(modeSwitch(event(dir, 's-b'), h), notice('max', 'balanced'))
  assert.equal(recordText(h, 's-a'), '{"mode":"balanced"}')
  assert.equal(recordText(h, 's-b'), '{"mode":"balanced"}')
})

test('a Max record with .team as a file keeps the session in Max mode', () => {
  const h = tempHome()
  recordMode(h, 's1', 'max')
  const dir = join(tempDir('ct-ups-'), 'with space')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.team'), 'not a folder')
  assert.deepEqual(promptCheck(event(dir), h), { notice: null, warnings: [staysIn('.team is not a folder', 'max')] })
  assert.equal(recordText(h, 's1'), '{"mode":"max"}')
})

test('a Balanced record with an unknown mode and a bad autoInstallSkills names both problems', () => {
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const dir = project('{"mode":"turbo","autoInstallSkills":"yes"}')
  assert.deepEqual(promptCheck(event(dir), h), {
    notice: null,
    warnings: ['mode switch check skipped: .team/mode.json: unknown mode "turbo", so this session stays in Balanced mode; autoInstallSkills must be true or false, so it is ignored'],
  })
  assert.equal(recordText(h, 's1'), '{"mode":"balanced"}')
})

test('a broken record plus a broken mode file falls back to Balanced and reports both', () => {
  const h = tempHome()
  mkdirSync(dirname(recordPath(h, 's1')), { recursive: true })
  writeFileSync(recordPath(h, 's1'), 'not json')
  const dir = project('{not json')
  assert.deepEqual(promptCheck(event(dir), h), {
    notice: null,
    warnings: ['mode record read failed: mode record is not valid', 'mode switch check skipped: .team/mode.json: not valid JSON, so Balanced is used'],
  })
})

test('a valid mode with a bad autoInstallSkills is announced and still warned', () => {
  const h = tempHome()
  recordMode(h, 's1', 'max')
  const dir = project('{"mode":"balanced","autoInstallSkills":"yes"}')
  assert.deepEqual(promptCheck(event(dir), h), { notice: notice('max', 'balanced'), warnings: [BAD_SKILLS] })
  assert.equal(recordText(h, 's1'), '{"mode":"balanced"}')
  assert.deepEqual(promptCheck(event(dir), h), { notice: null, warnings: [BAD_SKILLS] })
  assert.deepEqual(promptCheck(event(dir, 'fresh'), h), { notice: null, warnings: [BAD_SKILLS] })
  assert.equal(recordText(h, 'fresh'), '{"mode":"balanced"}')
})

test('hook: a valid mode with a bad autoInstallSkills prints the notice and the warning', () => {
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const r = run(promptInput(project('{"mode":"max","autoInstallSkills":"yes"}')), h)
  assert.equal(r.status, 0)
  assert.equal(r.stderr, '')
  assert.deepEqual(JSON.parse(r.stdout), {
    systemMessage: PREFIX + BAD_SKILLS,
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: notice('balanced', 'max') },
  })
})

test('hook: a bad mode file gives one systemMessage line and no context', () => {
  const h = tempHome()
  recordMode(h, 's1', 'max')
  const r = run(promptInput(project('{not json')), h)
  assert.equal(r.status, 0)
  assert.equal(r.stderr, '')
  assert.deepEqual(JSON.parse(r.stdout), { systemMessage: PREFIX + 'mode switch check skipped: .team/mode.json: not valid JSON, so this session stays in Max mode' })
})

test('an unwritable record folder announces nothing and says so in one systemMessage line', () => {
  const h = tempHome()
  mkdirSync(join(h, '.claude', 'section-team'), { recursive: true })
  writeFileSync(join(h, '.claude', 'section-team', 'modes'), 'not a folder')
  const dir = project('{"mode":"max"}')
  assert.equal(modeSwitch(event(dir), h), null)
  const r = run(promptInput(dir), h)
  assert.equal(r.status, 0)
  assert.equal(r.stderr, '')
  const out = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(out), ['systemMessage'])
  // Windows reports ENOENT for a path under a file, so the read part is optional.
  assert.match(out.systemMessage, /^section-team user-prompt-submit: (mode record read failed: E[A-Z]+; )?mode record failed: E[A-Z]+$/)
})

test('a record that cannot be rewritten holds the notice back, so it is not repeated', { skip: process.getuid?.() === 0 && 'root ignores file permissions' }, () => {
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const file = recordPath(h, 's1')
  const e = event(project('{"mode":"max"}'))
  chmodSync(file, 0o444)
  try {
    const r = promptCheck(e, h)
    assert.equal(r.notice, null)
    assert.equal(r.warnings.length, 1)
    assert.match(r.warnings[0], /^mode record failed: E[A-Z]+$/)
    assert.equal(recordText(h, 's1'), '{"mode":"balanced"}')
  } finally {
    chmodSync(file, 0o644)
  }
  assert.equal(modeSwitch(e, h), notice('balanced', 'max'))
})

test('a broken record is replaced by the current mode without a notice', () => {
  const h = tempHome()
  const e = event(project('{"mode":"max"}'))
  mkdirSync(dirname(recordPath(h, 's1')), { recursive: true })
  for (const broken of ['not json', '{"mode":"turbo"}']) {
    writeFileSync(recordPath(h, 's1'), broken)
    assert.deepEqual(promptCheck(e, h), { notice: null, warnings: ['mode record read failed: mode record is not valid'] }, broken)
    assert.equal(recordText(h, 's1'), '{"mode":"max"}', broken)
  }
})

test('a missing or unusable session id writes nothing and says so', () => {
  const h = tempHome()
  const dir = project('{"mode":"max"}')
  for (const id of [undefined, null, '../x', 'a/b', '', 42]) {
    assert.deepEqual(promptCheck({ cwd: dir, session_id: id }, h), { notice: null, warnings: [NO_ID] }, String(id))
  }
  assert.equal(existsSync(join(h, '.claude')), false)
  const r = run(promptInput(dir, { session_id: undefined }), h)
  assert.equal(r.status, 0)
  assert.equal(r.stderr, '')
  assert.deepEqual(JSON.parse(r.stdout), { systemMessage: PREFIX + NO_ID })
})

test('hook: a switch prints only the notice as UserPromptSubmit context; no switch prints nothing', () => {
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const input = promptInput(project('{"mode":"max"}'))
  const first = run(input, h)
  assert.equal(first.status, 0)
  assert.equal(first.stderr, '')
  assert.deepEqual(JSON.parse(first.stdout), {
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: notice('balanced', 'max') },
  })
  const second = run(input, h)
  assert.equal(second.status, 0)
  assert.equal(second.stdout, '')
})

test('hook: input without an absolute cwd says so in one line', () => {
  const h = tempHome()
  for (const input of ['{}', 'not json', JSON.stringify({ session_id: 's1' }), JSON.stringify({ session_id: 's1', cwd: '.' })]) {
    const r = run(input, h)
    assert.equal(r.status, 0, input)
    assert.deepEqual(JSON.parse(r.stdout), { systemMessage: PREFIX + 'mode switch check skipped: the hook input has no absolute cwd' }, input)
  }
})

test('hook: a brief part that cannot be read keeps the old record and says so in one line', () => {
  const copyDir = tempDir('ct-copy-')
  cpSync(HOOKS, join(copyDir, 'hooks'), { recursive: true })
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const r = run(promptInput(project('{"mode":"max"}')), h, join(copyDir, 'hooks', 'user-prompt-submit.mjs'))
  assert.equal(r.status, 0)
  assert.equal(r.stderr, '')
  assert.deepEqual(JSON.parse(r.stdout), { systemMessage: PREFIX + 'mode switch check failed: brief part core.md could not be read (ENOENT)' })
  assert.equal(recordText(h, 's1'), '{"mode":"balanced"}')
})

for (const to of MODES) {
  for (const from of MODES.filter(mode => mode !== to)) {
    test(`${from} → ${to}: the notice stays under 10,000 characters`, () => {
      const h = tempHome()
      recordMode(h, 's1', from)
      const text = modeSwitch(event(project(`{"mode":"${to}"}`)), h)
      assert.equal(text, notice(from, to))
      assert.ok(text.length < 10000, `${text.length} characters`)
    })
  }
}

// --- a long pasted request is saved, so the supervisor points sections to it instead of re-typing it ---

const LONG = `${'a'.repeat(2998)}é\n` // 3000 characters
// "recognised secrets", as README.md says: the redactor knows set shapes, not every secret.
const POINTER = path => `The user's message is saved word for word, with recognised secrets shown as [redacted], in \`${path}\`: point sections to that file instead of re-typing it, and quote only the lines a job needs.`
const SAVED_PATH = /`(\.team\/reports\/\d{4}-\d{2}-\d{2}\/\d{6}-user-request\.md)`/
const gitInit = dir => {
  execFileSync('git', ['-C', dir, 'init', '-q'])
  return dir
}
// session-start adds .team/ to .git/info/exclude; a saved request needs git to ignore it
const excludeTeam = (dir, line = '.team/') => {
  writeFileSync(join(dir, '.git', 'info', 'exclude'), `${line}
`)
  return dir
}
const gitProject = text => excludeTeam(gitInit(project(text)))
const withPrompt = (dir, prompt, id = 's1') => ({ ...event(dir, id), prompt })
const reportsOf = dir => join(dir, '.team', 'reports')

test('a 3000-character prompt in a git repo with .team/ is saved word for word and pointed to', () => {
  const dir = gitProject()
  const r = promptCheck(withPrompt(dir, LONG), tempHome())
  assert.deepEqual(r.warnings, [])
  const path = SAVED_PATH.exec(r.notice)?.[1]
  assert.ok(path, r.notice)
  assert.equal(r.notice, POINTER(path))
  assert.equal(readFileSync(join(dir, path), 'utf8'), LONG)
  assert.equal(saveRequest(dir, LONG, true, new Date(2026, 10, 10, 12, 0, 0)), '.team/reports/2026-11-10/120000-user-request.md')
  assert.equal(saveRequest(dir, LONG, true, new Date(2026, 10, 10, 12, 0, 0)), '.team/reports/2026-11-10/120000-user-request-2.md')
})

test('a saved long prompt has its secrets redacted; the rest stays word for word', () => {
  const dir = gitProject()
  // Made-up values.
  const prompt = `${LONG}Deploy with DEPLOY_TOKEN=abc123def and this key:\n-----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----\nthen run it.\n`
  const r = promptCheck(withPrompt(dir, prompt), tempHome())
  const saved = readFileSync(join(dir, SAVED_PATH.exec(r.notice)[1]), 'utf8')
  assert.equal(saved, `${LONG}Deploy with DEPLOY_TOKEN=[redacted] and this key:\n[redacted]\nthen run it.\n`)
})

test('a long prompt that is a harness frame (a hand-back, a task notification) is not saved as a user request', () => {
  const dir = gitProject()
  const tags = { 'task-notification': '<task-notification>', 'agent-message': '<agent-message from="a1">', 'teammate-message': '<teammate-message from="a1">', 'side-sessions-event': '<side-sessions-event>', 'ci-monitor-event': '<ci-monitor-event>', 'cross-session-message': '<cross-session-message from="bridge:s1" from-name="peer">' }
  for (const [name, tag] of Object.entries(tags)) {
    for (const lead of ['', '\n  ']) {
      const prompt = `${lead}${tag}${'a'.repeat(3000)}</${name}>`
      assert.deepEqual(promptCheck(withPrompt(dir, prompt), tempHome()), { notice: null, warnings: [] }, name)
      assert.equal(saveRequest(dir, prompt, true), null, name)
      assert.equal(existsSync(reportsOf(dir)), false, name)
    }
  }
})

test('a long user prompt that only mentions a frame tag, or starts with another tag, is still saved', () => {
  const dir = gitProject()
  for (const prompt of [`please fix this:\n<task-notification>${'a'.repeat(3000)}</task-notification>`, `<html>${'a'.repeat(3000)}</html>`]) {
    assert.match(saveRequest(dir, prompt, true), /^\.team\/reports\/.+-user-request(-\d+)?\.md$/)
  }
})

test('a prompt under 3000 characters, or not a string, is not saved', () => {
  const dir = gitProject()
  assert.deepEqual(promptCheck(withPrompt(dir, LONG.slice(1)), tempHome()), { notice: null, warnings: [] })
  for (const prompt of [undefined, null, 42, ['x'.repeat(3000)]]) assert.equal(saveRequest(dir, prompt, true), null, String(prompt))
  assert.equal(existsSync(reportsOf(dir)), false)
})

test('a long prompt is not saved without .team/, with .team/keep-in-git, or outside git', () => {
  const noTeam = gitInit(tempDir('ct-ups-'))
  assert.deepEqual(promptCheck(withPrompt(noTeam, LONG), tempHome()), { notice: null, warnings: [] })
  assert.equal(existsSync(join(noTeam, '.team')), false)
  const kept = excludeTeam(gitInit(project()), '.team/near-miss/')
  writeFileSync(join(kept, '.team', 'keep-in-git'), '')
  assert.deepEqual(promptCheck(withPrompt(kept, LONG), tempHome()), { notice: null, warnings: [] })
  assert.equal(existsSync(reportsOf(kept)), false)
  const plain = project()
  assert.deepEqual(promptCheck(withPrompt(plain, LONG), tempHome()), { notice: null, warnings: [] })
  assert.equal(existsSync(reportsOf(plain)), false)
  assert.equal(saveRequest(gitProject(), LONG, false), null)
})

test('a long prompt is not saved in a git repo that does not ignore .team/ itself', () => {
  const open = gitInit(project())
  assert.deepEqual(promptCheck(withPrompt(open, LONG), tempHome()), { notice: null, warnings: [] })
  assert.equal(existsSync(reportsOf(open)), false)
  // a rule that ignores only some report files does not cover the dated file the request would go to
  const partly = excludeTeam(gitInit(project()), '.team/reports/*.md')
  assert.deepEqual(promptCheck(withPrompt(partly, LONG), tempHome()), { notice: null, warnings: [] })
  assert.equal(existsSync(reportsOf(partly)), false)
})

test("a mode notice records the new mode's brief hash, so a later resume in that mode leaves the brief out", () => {
  const h = tempHome()
  recordMode(h, 's1', 'max')
  recordBriefHash(h, 's1', briefHash('max'))
  const r = promptCheck(event(project('{"mode":"balanced"}'), 's1'), h)
  assert.ok(r.notice.startsWith('Mode is now Balanced (was Max)'), r.notice)
  assert.equal(readBriefHash(h, 's1'), briefHash('balanced'))
})

test('after a mode change the notice comes first, then a blank line and the pointer', () => {
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const r = promptCheck(withPrompt(gitProject('{"mode":"max"}'), LONG), h)
  assert.deepEqual(r.warnings, [])
  assert.equal(r.notice, `${notice('balanced', 'max')}\n\n${POINTER(SAVED_PATH.exec(r.notice)[1])}`)
})

test('an unwritable .team/reports gives one request save warning and the mode check still works', () => {
  const h = tempHome()
  recordMode(h, 's1', 'balanced')
  const dir = gitProject('{"mode":"max"}')
  writeFileSync(reportsOf(dir), 'a file where the reports folder should be')
  const r = promptCheck(withPrompt(dir, LONG), h)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /^request save failed: E[A-Z]+$/)
  assert.equal(r.notice, notice('balanced', 'max'))
  assert.equal(recordText(h, 's1'), '{"mode":"max"}')
})

test('hook: the prompt from the hook input is saved and pointed to', () => {
  const h = tempHome()
  const dir = gitProject()
  const r = run(promptInput(dir, { prompt: LONG }), h)
  assert.equal(r.status, 0)
  assert.equal(r.stderr, '')
  const out = JSON.parse(r.stdout)
  const path = SAVED_PATH.exec(out.hookSpecificOutput.additionalContext)[1]
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: POINTER(path) } })
  assert.equal(readFileSync(join(dir, path), 'utf8'), LONG)
})

test('hooks.json runs the hook on UserPromptSubmit like the other hooks', () => {
  const hooks = JSON.parse(readFileSync(HOOKS_JSON, 'utf8')).hooks
  assert.deepEqual(hooks.UserPromptSubmit, [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/user-prompt-submit.mjs"', timeout: 10 }] }])
})

// The board-load notice: a session whose Team Board never wrote its status file is told once, after the board had BOARD_GRACE_MS to write it.
const BOARD_LINE = "section-team: the Team Board did not load or is failing in this session (Claude Code's early-access Mods API); /team and the Mode picker are unavailable, and .team/mode.json still sets the mode."
const statusFile = (home, id) => join(home, '.claude', 'section-team', 'sessions', `${id}.json`)
const markerFile = (home, id) => join(home, '.claude', 'section-team', 'modes', `${id}.board-checked.json`)
const boardLoaded = (home, id = 's1') => {
  mkdirSync(dirname(statusFile(home, id)), { recursive: true })
  writeFileSync(statusFile(home, id), '{}')
}
// The session's record as session start (or the last prompt) left it, ms ago.
const recordedAgo = (home, ms, id = 's1') => {
  recordMode(home, id, 'balanced')
  const at = new Date(Date.now() - ms)
  utimesSync(recordPath(home, id), at, at)
}

test('a session whose board wrote no status file is told once, after the grace', () => {
  assert.equal(BOARD_GRACE_MS, 30000)
  const home = tempHome()
  const dir = project()
  recordedAgo(home, BOARD_GRACE_MS + 1000)
  assert.deepEqual(promptCheck(event(dir), home), { notice: null, warnings: [BOARD_LINE] })
  assert.ok(existsSync(markerFile(home, 's1')), 'the marker ends in .json, so the weekly prune removes it')
  recordedAgo(home, BOARD_GRACE_MS + 1000)
  assert.deepEqual(promptCheck(event(dir), home), { notice: null, warnings: [] }, 'once per session')
  recordedAgo(home, BOARD_GRACE_MS + 1000, 's2')
  assert.deepEqual(promptCheck(event(dir, 's2'), home), { notice: null, warnings: [BOARD_LINE] }, 'another session is told too')
})

test('no board line inside the grace, with a status file, without a record or without a usable session id', () => {
  const home = tempHome()
  const dir = project()
  recordedAgo(home, 1000)
  assert.deepEqual(promptCheck(event(dir), home), { notice: null, warnings: [] }, 'inside the grace')
  assert.equal(existsSync(markerFile(home, 's1')), false, 'a check that waits claims nothing, so a later prompt checks')
  recordedAgo(home, BOARD_GRACE_MS + 1000)
  assert.deepEqual(promptCheck(event(dir), home), { notice: null, warnings: [BOARD_LINE] })

  const loaded = tempHome()
  boardLoaded(loaded)
  recordedAgo(loaded, BOARD_GRACE_MS + 1000)
  assert.deepEqual(promptCheck(event(dir), loaded), { notice: null, warnings: [] }, 'the board wrote its file')
  assert.ok(existsSync(markerFile(loaded, 's1')), 'checked once either way')

  assert.deepEqual(promptCheck(event(dir, 'fresh'), tempHome()), { notice: null, warnings: [] }, 'no record yet')
  assert.deepEqual(promptCheck(event(dir, '../s1'), home), { notice: null, warnings: [NO_ID] })
})

test('hook: the board line is shown word for word, after the hook\'s own warnings', () => {
  const home = tempHome()
  recordedAgo(home, BOARD_GRACE_MS + 1000)
  const alone = run(promptInput(project()), home)
  assert.equal(alone.status, 0)
  assert.equal(alone.stderr, '')
  assert.deepEqual(JSON.parse(alone.stdout), { systemMessage: BOARD_LINE })
  const withWarning = tempHome()
  recordedAgo(withWarning, BOARD_GRACE_MS + 1000)
  const both = run(promptInput(project('{not json')), withWarning)
  assert.deepEqual(JSON.parse(both.stdout), { systemMessage: `${PREFIX}mode switch check skipped: .team/mode.json: not valid JSON, so this session stays in Balanced mode ${BOARD_LINE}` })
})

// Node 20 and 22 throw ENOTDIR for a record under a file even with throwIfNoEntry: false; Windows says ENOENT, so stubs stand in for both.
test('mtimeOf reads a missing record, or one under a file, as undefined and throws any other error', () => {
  const failing = code => () => { throw Object.assign(new Error(code), { code }) }
  assert.equal(mtimeOf('x', failing('ENOENT')), undefined)
  assert.equal(mtimeOf('x', failing('ENOTDIR')), undefined)
  assert.throws(() => mtimeOf('x', failing('EACCES')), { code: 'EACCES' })
  const file = join(tempDir('mtime-'), 'record.json')
  writeFileSync(file, '{}')
  assert.equal(mtimeOf(file), statSync(file).mtimeMs)
})

test('an off project announces nothing, records nothing and saves no long prompt', () => {
  const dir = project('{"mode":"off"}')
  execFileSync('git', ['-C', dir, 'init', '-q'])
  writeFileSync(join(dir, '.git', 'info', 'exclude'), '.team/' + String.fromCharCode(10))
  const home = tempHome()
  assert.deepEqual(promptCheck({ cwd: dir, session_id: 's1', prompt: 'x'.repeat(3000) }, home), { notice: null, warnings: [] })
  assert.equal(existsSync(join(dir, '.team', 'reports')), false, 'no saved request')
  assert.equal(existsSync(recordPath(home, 's1')), false, 'no mode record')
  assert.equal(run(promptInput(dir), home).stdout, '')
})

test('only the newest KEEP_REQUESTS (20) saved requests are kept; older ones and nothing else are deleted', () => {
  assert.equal(KEEP_REQUESTS, 20)
  const dir = gitProject()
  const day = (d, name) => {
    mkdirSync(join(reportsOf(dir), d), { recursive: true })
    writeFileSync(join(reportsOf(dir), d, name), 'x')
  }
  // 30 old requests over two days (one a collision), plus files the prune must leave alone: with the new one, the 11 oldest go.
  for (let i = 0; i < 12; i++) day('2026-11-09', `1000${String(i).padStart(2, '0')}-user-request.md`)
  day('2026-11-09', '100011-user-request-2.md')
  for (let i = 0; i < 17; i++) day('2026-11-10', `0900${String(i).padStart(2, '0')}-user-request.md`)
  day('2026-11-09', '090000-backend.md')
  day('2026-11-09', '090000-supervisor-summary.md')
  day('2026-11-09', 'notes-user-request.md')
  const r = promptCheck(withPrompt(dir, LONG), tempHome())
  assert.deepEqual(r.warnings, [])
  const left = readdirSync(reportsOf(dir)).flatMap(d => readdirSync(join(reportsOf(dir), d)).map(name => `${d}/${name}`))
  const requests = left.filter(f => /^\d{4}-\d{2}-\d{2}\/\d{6}-user-request(-\d+)?\.md$/.test(f)).sort()
  assert.equal(requests.length, 20)
  assert.ok(requests.includes(SAVED_PATH.exec(r.notice)[1].replace('.team/reports/', '')), 'the new request is kept')
  assert.deepEqual(requests.filter(f => f.startsWith('2026-11-09/')), ['2026-11-09/100011-user-request-2.md', '2026-11-09/100011-user-request.md'], 'the oldest go first; a collision number counts after its time')
  for (const kept of ['2026-11-09/090000-backend.md', '2026-11-09/090000-supervisor-summary.md', '2026-11-09/notes-user-request.md']) assert.ok(left.includes(kept), kept)
  pruneRequests(dir, 3)
  assert.equal(readdirSync(join(reportsOf(dir), '2026-11-10')).filter(n => n.includes('user-request')).length, 2, 'with 3 kept: the new one and the 2 newest of the day before')
})
