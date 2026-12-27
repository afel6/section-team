import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join, posix, resolve, win32 } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { check, decide, ensureGuard, ensureScratch, isInMemory } from '../hooks/pre-tool-use.mjs'
import { gateReasons } from '../hooks/lib/handback-gate.mjs'
import { GATES, MODES } from '../hooks/lib/mode.mjs'
import { recordMode } from '../hooks/lib/mode-record.mjs'
import { decisionOf } from './decision.mjs'

// The tests pick the project through each event's cwd or an explicit env; this also keeps spawned hooks off the session's project.
delete process.env.CLAUDE_PROJECT_DIR

const SCRIPT = fileURLToPath(new URL('../hooks/pre-tool-use.mjs', import.meta.url))
// Absolute on every OS: C:UsersTester style on Windows, /Users/Tester on Linux and macOS.
const HOME = resolve('/', 'Users', 'Tester')
const PROJECT = resolve('/', 'work', 'my app')
const LOCAL = join(PROJECT, '.claude', 'agent-memory-local')
const ev = (agent_type, tool_name, tool_input = {}) => ({ agent_type, tool_name, tool_input, cwd: PROJECT })

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-gate-')))
  made.push(dir)
  return dir
}
// Spawned hooks get a fresh temp home, so no real session record of the machine can decide a gate.
const hookEnv = home => ({ ...process.env, HOME: home, USERPROFILE: home })
const spawnHook = (input, home = tempDir()) => spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8', env: hookEnv(home) })

test('builders and the main session are never blocked', () => {
  assert.equal(decide(ev('section-team:backend', 'Bash', { command: 'rm -rf x' })), null)
  assert.equal(decide(ev(undefined, 'Write', { file_path: 'a.txt' })), null)
})

test('advisors cannot use shell or notebook tools', () => {
  for (const tool of ['Bash', 'PowerShell', 'NotebookEdit']) assert.match(decide(ev('section-team:ai-engineer', tool)), /read-only/)
})

test('advisors may write only inside their own memory folder in the project', () => {
  assert.equal(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(LOCAL, 'section-team-ai-engineer', 'x.md') })), null)
  assert.equal(decide(ev('section-team:ai-engineer', 'Edit', { file_path: join(LOCAL, 'ai-engineer', 'MEMORY.md') })), null)
  assert.match(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(HOME, '.claude', 'agent-memory', 'section-team-ai-engineer', 'x.md') })), /memory folder/)
  assert.match(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(HOME, '.claude', 'agent-memory', 'ai-engineer', 'MEMORY.md') })), /memory folder/)
  assert.match(decide(ev('section-team:data-scientist', 'Edit', { file_path: `${LOCAL}/../settings.json` })), /memory folder/)
  assert.match(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(PROJECT, 'src', 'a.ts') })), /memory folder/)
  assert.match(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(LOCAL, 'section-team-data-scientist', 'x.md') })), /memory folder/)
  assert.match(decide(ev('section-team:data-scientist', 'Write', {})), /memory folder/)
})

test('plan-advisor is read-only: Bash refused, Write only inside its memory folder', () => {
  assert.match(decide(ev('section-team:plan-advisor', 'Bash')), /read-only/)
  assert.equal(decide(ev('section-team:plan-advisor', 'Write', { file_path: join(LOCAL, 'section-team-plan-advisor', 'x.md') })), null)
  assert.match(decide(ev('section-team:plan-advisor', 'Write', { file_path: join(PROJECT, '.team', 'notes', 'foundation.md') })), /memory folder/)
  assert.match(decide(ev('section-team:plan-advisor', 'Write', { file_path: join(LOCAL, 'section-team-ai-engineer', 'x.md') })), /memory folder/)
})

test('advisors may only spawn read-only helper types', () => {
  for (const bare of ['code-explorer', 'planner', 'architect']) {
    assert.match(decide(ev('section-team:data-scientist', 'Agent', { subagent_type: bare, run_in_background: false })), /read-only helpers/, bare)
    assert.match(decide(ev('section-team:ai-engineer', 'Agent', { subagent_type: bare, run_in_background: false })), /read-only helpers/, bare)
  }
  assert.match(decide(ev('section-team:data-scientist', 'Agent', { subagent_type: 'Explore' })), /read-only helpers/)
  assert.match(decide(ev('section-team:ai-engineer', 'Agent', { subagent_type: 'Plan' })), /read-only helpers/)
  assert.equal(decide(ev('section-team:ai-engineer', 'Agent', { subagent_type: 'section-team:scout', run_in_background: false })), null)
  assert.equal(decide(ev('section-team:data-scientist', 'Agent', { subagent_type: 'section-team:scout', run_in_background: false })), null)
  assert.match(decide(ev('section-team:ai-engineer', 'Agent', { subagent_type: 'section-team:coder' })), /read-only helpers/)
  assert.match(decide(ev('section-team:ai-engineer', 'Agent', { subagent_type: 'general-purpose' })), /read-only helpers/)
  assert.match(decide(ev('section-team:ai-engineer', 'Agent', {})), /read-only helpers/)
})

test('hook prints a deny decision, and stays silent otherwise', () => {
  const deny = spawnHook(JSON.stringify({ hook_event_name: 'PreToolUse', ...ev('section-team:ai-engineer', 'Bash', { command: 'ls' }) }))
  assert.equal(deny.status, 0)
  const out = JSON.parse(deny.stdout)
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  // A builder's call makes its scratch folder under the event's cwd, so that cwd is a temp folder here.
  const quiet = spawnHook(JSON.stringify({ ...ev('section-team:backend', 'Bash'), cwd: tempDir() }))
  assert.equal(quiet.status, 0)
  assert.equal(quiet.stdout, '')
})

test('guard still runs when the script is reached through a junction', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ct-junction-'))
  const link = join(dir, 'hooks-link')
  symlinkSync(fileURLToPath(new URL('../hooks', import.meta.url)), link, 'junction')
  try {
    const run = spawnSync(process.execPath, [join(link, 'pre-tool-use.mjs')], { input: JSON.stringify(ev('section-team:ai-engineer', 'Bash', { command: 'ls' })), encoding: 'utf8', env: hookEnv(tempDir()) })
    assert.equal(run.status, 0)
    assert.match(run.stdout, /"permissionDecision":"deny"/)
  } finally {
    // a junction is a directory on Windows; elsewhere the same call made a symlink, which unlink removes
    if (process.platform === 'win32') rmdirSync(link)
    else unlinkSync(link)
    rmdirSync(dir)
  }
})

test('bare-named agents are not advisors; only section-team: prefixed types are guarded', () => {
  assert.equal(decide(ev('ai-engineer', 'Bash')), null)
  assert.equal(decide(ev('data-scientist', 'Write', { file_path: join(PROJECT, 'src', 'a.ts') })), null)
})

test('memory folder must be exactly <id> or section-team-<id>', () => {
  assert.equal(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(LOCAL, 'ai-engineer', 'x.md') })), null)
  assert.equal(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(LOCAL, 'section-team-ai-engineer', 'x.md') })), null)
  assert.match(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(LOCAL, 'foo-ai-engineer', 'x.md') })), /memory folder/)
  assert.match(decide(ev('section-team:ai-engineer', 'Write', { file_path: join(LOCAL, 'xai-engineer', 'x.md') })), /memory folder/)
  assert.match(decide(ev('section-team:ai-engineer', 'Write', { file_path: `${LOCAL}/ai-engineer/../backend/x.md` })), /memory folder/)
})

const handback = (agent_type, report) => ev(agent_type, 'SubagentHandback', { message: `work notes\n${report}` })
const REPORT_WITH = (status, changed, quality) => `## REPORT · backend · 2026-10-25 10:00\nStatus: ${status}\nJob: api\nChanged: ${changed}\n${quality ? `Quality: ${quality}\n` : ''}`

// A temp project with a .team folder, holding .team/mode.json when modeText is not null.
const projectWith = modeText => {
  const dir = tempDir()
  mkdirSync(join(dir, '.team'))
  if (modeText !== null) writeFileSync(join(dir, '.team', 'mode.json'), modeText)
  return dir
}
const handbackIn = (dir, report) => ({ ...handback('section-team:backend', report), cwd: dir })
const DONE_AT = quality => REPORT_WITH('done', 'src/api.mjs', quality)
const UNGRADED_DONE = REPORT_WITH('done', 'src/api.mjs', null)
const UNGRADED_WAY_OUT = 'If the gate truly cannot run, hand back with `Status: ungraded` and say why.'
const PARTIAL_ENDING = 'If it still fails, hand back with `Status: partial` and the grade; start the Quality line with the final grade.'
const NOT_OBJECT = { systemMessage: 'section-team pre-tool-use: the hook input is not a JSON object, so no rule was checked' }

// The section's own transcript: a grade in a REPORT passes only on what a reviewer said there.
const reviewerInput = { subagent_type: 'section-team:reviewer', prompt: 'grade it' }
const reviewerCall = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_r', name: 'Agent', input: reviewerInput }] } }
const readCall = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_x', name: 'Read', input: { file_path: 'a.mjs' } }] } }
const resultOf = text => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_r', content: [{ type: 'text', text }] }] } })
const gradeSaid = n => `  ## GRADE\n  Overall: ${n}/10\n  Verdict: pass\n`
const REVIEW_FORMS = {
  tool_result: n => [reviewerCall, resultOf(`${gradeSaid(n)}agentId: ar1 (use SendMessage)`)],
  attachment: n => [reviewerCall, resultOf('The report was delivered as a message.\nagentId: ar1 (use SendMessage)'),
    { type: 'attachment', attachment: { type: 'queued_command', prompt: `<agent-message from="ar1">\n${gradeSaid(n)}</agent-message>` } }],
}
// e with a transcript of these rows; a string is written as it stands.
const withTranscript = (e, entries) => {
  const dir = tempDir()
  const session_id = e.session_id ?? 'sid-1'
  const subagents = join(dir, session_id, 'subagents')
  mkdirSync(subagents, { recursive: true })
  writeFileSync(join(subagents, 'agent-s1.jsonl'), `${entries.map(entry => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n')}\n`)
  return { ...e, agent_id: 's1', session_id, transcript_path: join(dir, `${session_id}.jsonl`) }
}
const reviewed = (e, n) => withTranscript(e, REVIEW_FORMS.tool_result(n))
const gradedHandback = (entries, report, agent_type = 'section-team:backend') =>
  withTranscript({ ...handbackIn(projectWith(null), report), agent_type }, entries)

const write = (file_path, extra) => ({ ...ev('section-team:ai-engineer', 'Write', { file_path }), ...extra })
const memoryIn = (base, id = 'section-team-ai-engineer') => join(base, '.claude', 'agent-memory-local', id, 'x.md')

test('the memory folder is under the session cwd or CLAUDE_PROJECT_DIR, never the git main root', () => {
  const root = tempDir()
  execFileSync('git', ['-C', root, 'init', '-q'])
  const sub = join(root, 'src')
  mkdirSync(sub)
  // the git root alone no longer counts
  assert.equal(decide(write(memoryIn(sub), { cwd: sub }), {}), null)
  assert.match(decide(write(memoryIn(root), { cwd: sub }), {}), /memory folder/)
  // either root works
  assert.equal(decide(write(memoryIn(root), { cwd: sub }), { CLAUDE_PROJECT_DIR: root }), null)
  assert.equal(decide(write(memoryIn(sub), { cwd: sub }), { CLAUDE_PROJECT_DIR: root }), null)
  const other = tempDir()
  const third = tempDir()
  assert.equal(decide(write(memoryIn(other, 'ai-engineer'), { cwd: PROJECT }), { CLAUDE_PROJECT_DIR: other }), null)
  assert.equal(decide(write(join(LOCAL, 'ai-engineer', 'x.md'), { cwd: PROJECT }), { CLAUDE_PROJECT_DIR: other }), null)
  assert.match(decide(write(memoryIn(third, 'ai-engineer'), { cwd: PROJECT }), { CLAUDE_PROJECT_DIR: other }), /memory folder/)
  assert.match(decide(write(join(LOCAL, 'ai-engineer', 'x.md'), { cwd: undefined }), {}), /memory folder/)
  // a bad cwd is no root, but it does not knock out the project-dir root
  assert.equal(decide(write(memoryIn(other, 'ai-engineer'), { cwd: undefined }), { CLAUDE_PROJECT_DIR: other }), null)
  assert.equal(decide(write(memoryIn(other, 'ai-engineer'), { cwd: '' }), { CLAUDE_PROJECT_DIR: other }), null)
  // An empty cwd is no project either; it must not fall back to the hook process's own folder.
  assert.match(decide(write(join(process.cwd(), '.claude', 'agent-memory-local', 'ai-engineer', 'x.md'), { cwd: '' }), {}), /memory folder/)
})

test('an advisor in a git worktree keeps its memory under the worktree, not the main repo', () => {
  const main = tempDir()
  execFileSync('git', ['-C', main, 'init', '-q'])
  execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
  const wt = join(tempDir(), 'wt')
  execFileSync('git', ['-C', main, 'worktree', 'add', '-q', wt])
  assert.equal(decide(write(memoryIn(wt), { cwd: wt }), {}), null)
  // neither the cwd nor CLAUDE_PROJECT_DIR is the main root
  assert.match(decide(write(memoryIn(main), { cwd: wt }), {}), /memory folder/)
  const deep = join(wt, 'src')
  mkdirSync(deep)
  assert.equal(decide(write(memoryIn(wt), { cwd: deep }), { CLAUDE_PROJECT_DIR: wt }), null)
  assert.match(decide(write(memoryIn(main), { cwd: deep }), { CLAUDE_PROJECT_DIR: wt }), /memory folder/)
  // the existing refusals still hold from the worktree
  assert.match(decide(write(join(wt, '.claude', 'agent-memory-local') + '/../settings.json', { cwd: wt }), {}), /memory folder/)
  assert.match(decide(write(memoryIn(wt, 'section-team-data-scientist'), { cwd: wt }), {}), /memory folder/)
  assert.match(decide(write(join(HOME, '.claude', 'agent-memory', 'section-team-ai-engineer', 'x.md'), { cwd: wt }), {}), /memory folder/)
})

test('isInMemory splits on the platform separator: a backslash is part of a POSIX file name', () => {
  assert.equal(isInMemory('/p/.claude/agent-memory-local/ai-engineer/x.md', 'ai-engineer', '/p', posix), true)
  // one backslash in the string: on POSIX that write lands as a sibling file in agent-memory-local/
  assert.equal(isInMemory('/p/.claude/agent-memory-local/ai-engineer\\x', 'ai-engineer', '/p', posix), false)
  assert.equal(isInMemory('/p/.claude/agent-memory-local/section-team-ai-engineer/notes/x.md', 'ai-engineer', '/p', posix), true)
  // win32 resolve turns / into \
  assert.equal(isInMemory('C:\\p\\.claude\\agent-memory-local\\ai-engineer/x.md', 'ai-engineer', 'C:\\p', win32), true)
  assert.equal(isInMemory('C:\\p\\.claude\\agent-memory-local\\ai-engineer\\x.md', 'ai-engineer', 'C:\\p', win32), true)
})

test('the memory folder needs a file inside it, a separator after its name, and an absolute root', () => {
  // one segment is a file where the folder belongs
  assert.match(decide(write(join(LOCAL, 'ai-engineer'), { cwd: PROJECT }), {}), /memory folder/)
  assert.match(decide(write(join(LOCAL, 'section-team-ai-engineer'), { cwd: PROJECT }), {}), /memory folder/)
  // a sibling without a separator
  assert.match(decide(write(join(PROJECT, '.claude', 'agent-memory-localai-engineer', 'x.md'), { cwd: PROJECT }), {}), /memory folder/)
  // control: a file inside the folder
  assert.equal(decide(write(join(LOCAL, 'ai-engineer', 'x.md'), { cwd: PROJECT }), {}), null)
  // a relative root is no root
  const inHookFolder = join(process.cwd(), '.claude', 'agent-memory-local', 'ai-engineer', 'x.md')
  assert.match(decide(write(inHookFolder, { cwd: '.' }), {}), /memory folder/)
  assert.match(decide(write(inHookFolder, { cwd: undefined }), { CLAUDE_PROJECT_DIR: '.' }), /memory folder/)
  // targets that would land inside the folder, so only the absolute-root check refuses them
  const relativeTarget = join('.claude', 'agent-memory-local', 'ai-engineer', 'x.md')
  assert.equal(isInMemory(relativeTarget, 'ai-engineer', '.'), false)
  assert.equal(isInMemory(relativeTarget, 'ai-engineer', 'work'), false)
})

test('a builder cannot hand back changed code without a reviewer grade', () => {
  for (const reason of [
    decide(handback('section-team:backend', REPORT_WITH('done', 'src/api.mjs', 'n/a (no code)'))),
    decide(handback('section-team:testing', REPORT_WITH('done', 'test/api.test.mjs', null))),
  ]) {
    assert.match(reason, /no reviewer grade/)
    assert.match(reason, /run_in_background: false/)
    assert.doesNotMatch(reason, /under the pass mark/)
  }
})

test('a builder cannot hand back a failing grade as done', () => {
  const reason = decide(handback('section-team:frontend', REPORT_WITH('done', 'public/app.js', '7/10 (reviewer, 1 fix round)')))
  assert.match(reason, /under the pass mark/)
  assert.match(reason, /Never SendMessage the earlier reviewer/)
  assert.match(reason, /start the Quality line with the final grade/)
  assert.doesNotMatch(reason, /no reviewer grade/)
  assert.equal(decide(handback('section-team:frontend', REPORT_WITH('partial', 'public/app.js', '7/10 (reviewer, 2 fix rounds)'))), null)
  assert.equal(decide(handback('section-team:ai-engineer', REPORT_WITH('done', 'src/a.mjs', '7/10 (reviewer)'))), null)
})

test('the handback gate lets graded, partial, blocked, docs-only, advisor and report-less handbacks through', () => {
  assert.equal(decide(reviewed(handback('section-team:backend', REPORT_WITH('done', 'src/api.mjs', '8.5/10 (reviewer, 1 fix rounds)')), 8.5)), null)
  assert.equal(decide(handback('section-team:backend', REPORT_WITH('partial', 'src/api.mjs', 'not graded: reviewer unavailable'))), null)
  assert.equal(decide(handback('section-team:backend', REPORT_WITH('blocked', 'src/api.mjs', null))), null)
  assert.equal(decide(handback('section-team:backend', REPORT_WITH('ungraded — no Agent tool', 'src/api.mjs', null))), null)
  assert.equal(decide(handback('section-team:docs', REPORT_WITH('done', 'README.md', 'n/a (no code)'))), null)
  assert.equal(decide(handback('section-team:ai-engineer', REPORT_WITH('done', 'src/api.mjs', null))), null)
  assert.equal(decide(ev('section-team:ai-engineer', 'SubagentHandback', { message: 'no report here' })), null)
  assert.equal(decide(ev('section-team:coder', 'SubagentHandback', { message: 'no report here' })), null)
  assert.equal(decide(ev(undefined, 'SubagentHandback', { message: REPORT_WITH('done', 'src/api.mjs', null) })), null)
})

// The 2026-11-09 p1 round: 1.6–7.2K-character narratives above the REPORT filled the supervisor's context.
const LONG_HEAD = 'section-team: your hand-back has more than 1200 characters above its REPORT block. Move the long part (probe logs, spec readings, flow output) to `.team/reports/<date>/<time>-<your id>-details.md`, name that file on the Next line, and hand back again with at most 5 short lines above the block.'
const withHead = (agent_type, head, report) => ev(agent_type, 'SubagentHandback', { message: `${head}\n${report}` })
const GRADED = REPORT_WITH('done', 'src/api.mjs', '8.5/10 (reviewer, 1 fix rounds)')

test('a builder hand-back that claims done with more than 1200 characters above its REPORT is refused, before the grade checks', () => {
  assert.equal(decide(withHead('section-team:testing', 'x'.repeat(1201), GRADED)), LONG_HEAD)
  assert.equal(decide(withHead('section-team:backend', 'x'.repeat(1201), UNGRADED_DONE)), LONG_HEAD)
  // partial, blocked and ungraded stay the honest ways out, so a long head never keeps a section from handing back
  for (const status of ['partial', 'blocked', 'ungraded']) {
    assert.equal(decide(withHead('section-team:backend', 'x'.repeat(5000), REPORT_WITH(status, 'src/api.mjs', null))), null, status)
  }
  assert.equal(decide(reviewed(withHead('section-team:testing', 'x'.repeat(1200), GRADED), 8.5)), null)
  // Measured on LF text, trimmed: CRLF line ends and blank space around the head do not count.
  assert.equal(decide(reviewed(withHead('section-team:testing', `\r\n  ${'x'.repeat(600)}\r\n${'y'.repeat(599)}  \r\n`, GRADED), 8.5)), null)
  assert.equal(decide(withHead('section-team:ai-engineer', 'x'.repeat(5000), REPORT_WITH('done', 'none', 'n/a (no code)'))), null)
  assert.equal(decide(ev('section-team:ai-engineer', 'SubagentHandback', { message: 'x'.repeat(5000) })), null)
})

test('a builder hand-back with no REPORT block is refused with one line asking for it; advisors and helpers are not', () => {
  for (const id of ['backend', 'testing', 'docs', 'mobile']) {
    assert.match(decide(ev('section-team:' + id, 'SubagentHandback', { message: 'no report here' })), /no `## REPORT` block/, id)
    assert.equal(decide(ev('section-team:' + id, 'SubagentHandback', { message: 'no report here' })).includes('\n'), false)
  }
  for (const id of ['ai-engineer', 'data-scientist', 'plan-advisor', 'coder', 'scout', 'reviewer']) assert.equal(decide(ev('section-team:' + id, 'SubagentHandback', { message: 'no report here' })), null, id)
})

test('a section may not start a helper in the background on purpose, and an Agent tool without that option is never blocked', () => {
  for (const who of ['section-team:testing', 'section-team:backend', 'section-team:ai-engineer']) {
    const helper = who === 'section-team:ai-engineer' ? 'section-team:scout' : 'section-team:coder'
    // the desktop app's Agent tool has no run_in_background option and strips it, so an absent flag must pass
    assert.equal(decide(ev(who, 'Agent', { subagent_type: helper })), null)
    assert.equal(decide(ev(who, 'Agent', { subagent_type: helper, run_in_background: false })), null)
    assert.match(decide(ev(who, 'Agent', { subagent_type: helper, run_in_background: true })), /run helpers in the foreground/)
  }
  assert.equal(decide(ev('section-team:frontend', 'Agent', { subagent_type: 'react-reviewer', model: 'sonnet' })), null)
  assert.equal(decide(ev(undefined, 'Agent', { subagent_type: 'section-team:backend', run_in_background: true })), null)
  for (const helper of ['section-team:coder', 'section-team:reviewer', 'section-team:scout']) assert.equal(decide(ev(helper, 'Agent', { subagent_type: 'Explore', run_in_background: true })), null)
  assert.match(decide(ev('section-team:ai-engineer', 'Agent', { subagent_type: 'section-team:coder' })), /read-only helpers/)
})

test('in a Max project a done 8/10 handback is refused with 9/10 and 2 fix rounds; Balanced and no mode file let it through', () => {
  const max = projectWith('{"mode":"max"}')
  const reason = decide(handbackIn(max, DONE_AT('8/10 (reviewer, 1 fix round)')), {})
  assert.match(reason, /under the pass mark \(9\/10\)/)
  assert.ok(reason.includes('at most 2 fix rounds'), reason)
  assert.equal(decide(reviewed(handbackIn(max, DONE_AT('9/10 (reviewer, 1 fix round)')), 9), {}), null)
  assert.equal(decide(reviewed(handbackIn(projectWith('{"mode":"balanced"}'), DONE_AT('8/10 (reviewer, 1 fix round)')), 8), {}), null)
  assert.equal(decide(reviewed(handbackIn(projectWith(null), DONE_AT('8/10 (reviewer, 1 fix round)')), 8), {}), null)
})

test('CLAUDE_PROJECT_DIR picks the project; no project dir means Balanced', () => {
  const balanced = projectWith('{"mode":"balanced"}')
  const max = projectWith('{"mode":"max"}')
  const viaEnv = decide(handbackIn(balanced, DONE_AT('8/10 (reviewer)')), { CLAUDE_PROJECT_DIR: max })
  assert.ok(viaEnv.includes('(9/10)'), viaEnv)
  const nowhere = quality => ({ ...handback('section-team:backend', DONE_AT(quality)), cwd: undefined })
  assert.equal(decide(reviewed(nowhere('8/10 (reviewer)'), 8), {}), null)
  const failing = decide(nowhere('7/10 (reviewer)'), {})
  assert.ok(failing.includes('(8/10)'), failing)
  assert.ok(failing.includes('at most 2 fix rounds'), failing)
})

test('the ungraded reason follows the mode', () => {
  const ungradedIn = mode => decide(handbackIn(projectWith(`{"mode":"${mode}"}`), UNGRADED_DONE), {})
  const balanced = ungradedIn('balanced')
  assert.match(balanced, /no reviewer grade/)
  assert.ok(balanced.includes('Pass: overall at least 8 and no item under 6.'), balanced)
  assert.ok(balanced.includes('do not pass `model`'), balanced)
  assert.doesNotMatch(balanced, /sonnet/)
  assert.ok(balanced.includes('at most 2 fix rounds'), balanced)
  const max = ungradedIn('max')
  assert.match(max, /no reviewer grade/)
  assert.ok(max.includes('Pass: overall at least 9 and no item under 7.'), max)
  assert.ok(max.includes('do not pass `model`'), max)
  assert.doesNotMatch(max, /sonnet/)
  assert.ok(max.includes('at most 2 fix rounds'), max)
})

test('every gate reason offers Status: ungraded; the failing reason keeps its partial ending', () => {
  for (const mode of MODES) {
    const { ungraded, failing } = gateReasons(GATES[mode])
    assert.ok(ungraded.includes(UNGRADED_WAY_OUT), `${mode}: ${ungraded}`)
    assert.ok(failing.includes(UNGRADED_WAY_OUT), `${mode}: ${failing}`)
    assert.doesNotMatch(ungraded, /`Status: partial`/)
    assert.ok(failing.endsWith(PARTIAL_ENDING), `${mode}: ${failing}`)
    assert.ok(failing.includes(`(${GATES[mode].passOverall}/10)`), `${mode}: ${failing}`)
    assert.match(failing, /in all/)
  }
  const reason = decide(handbackIn(projectWith('{"mode":"lean"}'), DONE_AT('7/10 (reviewer)')), {})
  assert.ok(reason.includes('(8/10)'), reason)
  assert.ok(reason.includes('at most 2 fix rounds in all'), reason)
  assert.doesNotMatch(reason, /sonnet/)
})

test('a bad mode file gives Balanced thresholds without throwing', () => {
  const teamIsFile = tempDir()
  writeFileSync(join(teamIsFile, '.team'), 'not a folder')
  const gateIn = (dir, quality) => {
    let reason
    assert.doesNotThrow(() => { reason = decide(reviewed(handbackIn(dir, DONE_AT(quality)), 8), {}) })
    return reason
  }
  for (const dir of ['{not json', '{"mode":"turbo"}', '[1]', ''].map(text => projectWith(text)).concat(teamIsFile)) {
    assert.equal(gateIn(dir, '8/10 (reviewer)'), null)
    const failing = gateIn(dir, '7/10 (reviewer)')
    assert.ok(failing.includes('(8/10)'), failing)
    assert.ok(failing.includes('at most 2 fix rounds'), failing)
  }
})

test('a hook input that is not a JSON object gives one systemMessage line and denies nothing', () => {
  for (const input of ['', 'not json', 'null', '5', '"text"', '[]', '[1]']) {
    const run = spawnHook(input)
    assert.equal(run.status, 0, input)
    assert.equal(run.stderr, '', input)
    assert.doesNotMatch(run.stdout, /\n/)
    assert.deepEqual(JSON.parse(run.stdout), NOT_OBJECT)
  }
})

test('a rule that throws gives one systemMessage line and denies nothing, except an advisor write and any call on the Agent entry, which are refused', () => {
  // Reading tool_input throws inside the rules (a getter planted by --import); any rule that throws would do.
  const PLANT = "data:text/javascript,Object.defineProperty(Object.prototype,'tool_input',{get(){throw Object.assign(new Error('planted'),{code:'EPLANTED'})}})"
  const planted = (input, args = []) => spawnSync(process.execPath, ['--import', PLANT, SCRIPT, ...args], { input: JSON.stringify(input), encoding: 'utf8', env: hookEnv(tempDir()) })
  const failOpen = [
    { tool_name: 'SendMessage', cwd: 'x' },
    { agent_type: 'section-team:ai-engineer', tool_name: 'SendMessage', cwd: 'x' },
  ]
  for (const input of failOpen) {
    const run = planted(input)
    assert.equal(run.status, 0, JSON.stringify(input))
    assert.equal(run.stderr, '')
    assert.deepEqual(JSON.parse(run.stdout), { systemMessage: 'section-team pre-tool-use: no rule was checked: EPLANTED' }, JSON.stringify(input))
  }
  // The Agent entry (hooks.json passes --fail-closed) fails closed: the same throw refuses the call, the supervisor's included.
  const agentCalls = [
    { agent_type: 'section-team:ai-engineer', tool_name: 'Agent', cwd: 'x' },
    { agent_type: 'section-team:plan-advisor', tool_name: 'Agent', cwd: 'x' },
    { tool_name: 'Agent', cwd: 'x' },
  ]
  for (const input of agentCalls) {
    const run = planted(input, ['--fail-closed'])
    assert.equal(run.status, 0, JSON.stringify(input))
    assert.equal(run.stderr, '')
    assert.equal(decisionOf(run), 'deny', JSON.stringify(input))
    assert.match(JSON.parse(run.stdout).hookSpecificOutput.permissionDecisionReason, /EPLANTED/)
  }
  for (const id of ['ai-engineer', 'data-scientist', 'plan-advisor']) {
    for (const tool of ['Write', 'Edit', 'MultiEdit']) {
      const run = planted({ agent_type: `section-team:${id}`, tool_name: tool, cwd: 'x' })
      assert.equal(run.status, 0)
      assert.equal(run.stderr, '')
      assert.deepEqual(JSON.parse(run.stdout), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'section-team: the advisor check failed (EPLANTED), so this write was refused.' } }, `${id} ${tool}`)
    }
  }
  // A numeric cwd is ignored now, so it no longer throws: the write is denied as outside the memory folder.
  const numeric = spawnHook('{"agent_type":"section-team:ai-engineer","tool_name":"Write","tool_input":{"file_path":"x.md"},"cwd":5}')
  assert.equal(numeric.status, 0)
  const out = JSON.parse(numeric.stdout)
  assert.equal(out.hookSpecificOutput?.hookEventName, 'PreToolUse')
  assert.equal(out.hookSpecificOutput?.permissionDecision, 'deny')
  assert.match(out.hookSpecificOutput?.permissionDecisionReason, /memory folder/)
})

test("the spawned hook reads the event project's mode", () => {
  const max = projectWith('{"mode":"max"}')
  const out = JSON.parse(spawnHook(JSON.stringify(handbackIn(max, DONE_AT('8/10 (reviewer, 1 fix round)')))).stdout)
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  assert.ok(out.hookSpecificOutput.permissionDecisionReason.includes('(9/10)'), out.hookSpecificOutput.permissionDecisionReason)
})

// The handback gate with a session record: the project's mode file decides when usable, else the session's record, else Balanced.
const has = (text, part) => typeof text === 'string' && text.includes(part)
const sessionEvent = (e, session_id = 's1') => ({ ...e, session_id })
const homeWith = mode => {
  const home = tempDir()
  recordMode(home, 's1', mode)
  return home
}
// Every kind of unusable mode file: three bad texts via projectWith, and a project whose .team is a file.
const brokenProjects = () => {
  const teamIsFile = tempDir()
  writeFileSync(join(teamIsFile, '.team'), 'not a folder')
  return ['{not json', '{"mode":"turbo"}', '[1]'].map(text => projectWith(text)).concat(teamIsFile)
}
const gateWith = (dir, report, home, sessionId = 's1') => {
  let reason
  assert.doesNotThrow(() => { reason = decide(reviewed(sessionEvent(handbackIn(dir, report), sessionId), 9), {}, home) })
  return reason
}
const writeRecordText = (home, text) => {
  const file = join(home, '.claude', 'section-team', 'modes', 's1.json')
  mkdirSync(join(home, '.claude', 'section-team', 'modes'), { recursive: true })
  writeFileSync(file, text)
}

test('a project turned off mid-session keeps the gate of the mode the session started in', () => {
  const reason = gateWith(projectWith('{"mode":"off"}'), DONE_AT('8/10 (reviewer, 1 fix round)'), homeWith('max'))
  assert.ok(has(reason, '(9/10)'), reason)
})

test('a Max record keeps the Max gate when the project mode file is unusable', () => {
  const home = homeWith('max')
  for (const dir of brokenProjects()) {
    const reason = gateWith(dir, DONE_AT('8/10 (reviewer, 1 fix round)'), home)
    assert.ok(has(reason, '(9/10)'), reason)
    assert.ok(has(reason, 'at most 2 fix rounds'), reason)
    assert.equal(gateWith(dir, DONE_AT('9/10 (reviewer, 1 fix round)'), home), null)
  }
})

test('a record from before 0.3.0 that says lean gets the Balanced gate when the project mode file is unusable', () => {
  const home = homeWith('balanced')
  writeFileSync(join(home, '.claude', 'section-team', 'modes', 's1.json'), '{"mode":"lean"}')
  for (const dir of brokenProjects()) {
    const reason = gateWith(dir, UNGRADED_DONE, home)
    assert.ok(has(reason, 'Pass: overall at least 8 and no item under 6.'), reason)
    assert.ok(has(reason, 'at most 2 fix rounds'), reason)
    assert.ok(!has(reason, 'sonnet'), reason)
  }
})

test('with no record and an unusable mode file the gate is Balanced', () => {
  const home = tempDir()
  for (const dir of brokenProjects()) {
    assert.equal(gateWith(dir, DONE_AT('8/10 (reviewer)'), home), null)
    const failing = gateWith(dir, DONE_AT('7/10 (reviewer)'), home)
    assert.ok(has(failing, '(8/10)'), failing)
    assert.ok(has(failing, 'at most 2 fix rounds'), failing)
  }
})

test('a bad or missing session id gives Balanced without throwing, even with a record for another session', () => {
  const home = homeWith('max')
  // The event is built here, not through gateWith: its default id would turn undefined back into 's1'.
  const gateFor = (dir, report, id) => {
    let reason
    assert.doesNotThrow(() => { reason = decide({ ...handbackIn(dir, report), session_id: id }, {}, home) })
    return reason
  }
  for (const id of ['../x', undefined, null, 42]) {
    for (const dir of brokenProjects()) {
      // Under no pass mark, so the gate is Balanced; but no such session has a transcript to check the grade in.
      const unread = /^section-team: your REPORT says 8\/10, but your transcript is missing or cannot be read/
      assert.match(gateFor(dir, DONE_AT('8/10 (reviewer)'), id), unread, String(id))
      const failing = gateFor(dir, DONE_AT('7/10 (reviewer)'), id)
      assert.ok(has(failing, '(8/10)'), `${String(id)}: ${failing}`)
    }
  }
})

test('a broken session record gives Balanced without throwing', () => {
  for (const text of ['{bad', '{"mode":"turbo"}']) {
    const home = tempDir()
    writeRecordText(home, text)
    for (const dir of brokenProjects()) {
      assert.equal(gateWith(dir, DONE_AT('8/10 (reviewer)'), home), null, text)
      const failing = gateWith(dir, DONE_AT('7/10 (reviewer)'), home)
      assert.ok(has(failing, '(8/10)'), `${text}: ${failing}`)
    }
  }
})

test('a usable project mode wins over the session record, and a missing mode file counts as Balanced', () => {
  const refused = gateWith(projectWith('{"mode":"max"}'), DONE_AT('8/10 (reviewer)'), homeWith('balanced'))
  assert.ok(has(refused, '(9/10)'), refused)
  assert.equal(gateWith(projectWith('{"mode":"balanced"}'), DONE_AT('8/10 (reviewer)'), homeWith('max')), null)
  assert.equal(gateWith(projectWith(null), DONE_AT('8/10 (reviewer)'), homeWith('max')), null)
})

test('with no project dir at all the session record decides, else Balanced', () => {
  const nowhere = quality => sessionEvent({ ...handback('section-team:backend', DONE_AT(quality)), cwd: undefined })
  const refused = decide(nowhere('8/10 (reviewer)'), {}, homeWith('max'))
  assert.ok(has(refused, '(9/10)'), refused)
  assert.equal(decide(reviewed(nowhere('8/10 (reviewer)'), 8), {}, tempDir()), null)
})

test('the spawned hook gates on the session record when the project mode file is unusable', () => {
  const home = homeWith('max')
  const e = sessionEvent(handbackIn(projectWith('{not json'), DONE_AT('8/10 (reviewer, 1 fix round)')))
  const run = spawnHook(JSON.stringify(e), home)
  assert.equal(run.status, 0)
  const out = JSON.parse(run.stdout)
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  assert.ok(has(out.hookSpecificOutput.permissionDecisionReason, '(9/10)'), out.hookSpecificOutput.permissionDecisionReason)
})

// The resume guard: a supervisor's SendMessage has no agent_type, so decide must check it first.
const OVER_USAGE = { input_tokens: 1, cache_read_input_tokens: 450000, cache_creation_input_tokens: 0 }
const finalText = [{ type: 'text', text: 'All done.' }]
const OVER_LIMIT = JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn', content: finalText, usage: OVER_USAGE } })
const UNDER_LIMIT = JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn', content: finalText, usage: { input_tokens: 5000 } } })
const OVER_LIMIT_WORKING = [
  JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_w', name: 'Read', input: {} }], usage: OVER_USAGE } }),
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'ok' }] } }),
].join('\n')
const sendMessageTo = (agentType, jsonl) => {
  const dir = tempDir()
  const subagents = join(dir, 'sid-1', 'subagents')
  mkdirSync(subagents, { recursive: true })
  writeFileSync(join(subagents, 'agent-a1.jsonl'), `${jsonl}\n`)
  writeFileSync(join(subagents, 'agent-a1.meta.json'), JSON.stringify({ agentType }))
  return { tool_name: 'SendMessage', tool_input: { to: 'a1', message: 'next job' }, session_id: 'sid-1', transcript_path: join(dir, 'sid-1.jsonl') }
}

const hooksJson = () => JSON.parse(readFileSync(fileURLToPath(new URL('../hooks/hooks.json', import.meta.url)), 'utf8')).hooks
const matchesTool = (entry, tool) => new RegExp(`^(${entry.matcher})$`).test(tool)

// Matching hooks of one event run in parallel, so a tool two entries match would run the guard twice.
test('hooks.json runs the guard on SendMessage and keeps the tools it already matched, each through exactly one PreToolUse entry', () => {
  const entries = hooksJson().PreToolUse
  for (const tool of ['SendMessage', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Agent', 'SubagentHandback', 'WebFetch', 'Skill']) {
    assert.equal(entries.filter(entry => matchesTool(entry, tool)).length, 1, tool)
  }
})

// A PreToolUse hook that times out lets the call through unless its entry sets onFailure block; exec form keeps it closed without Git Bash.
test('the Agent entry fails closed: its own exec-form entry with --fail-closed, a 5 s limit and onFailure block, and no other entry matches Agent', () => {
  assert.deepEqual(hooksJson().PreToolUse.filter(entry => matchesTool(entry, 'Agent')), [{
    matcher: 'Agent',
    hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/pre-tool-use.mjs', '--fail-closed'], timeout: 5, onFailure: 'block' }],
  }])
})

test('every hook entry has a time limit: 5 s on the Agent entry, 10 s on every other', () => {
  for (const [event, entries] of Object.entries(hooksJson())) {
    for (const entry of entries) {
      for (const hook of entry.hooks) assert.equal(hook.timeout, event === 'PreToolUse' && entry.matcher === 'Agent' ? 5 : 10, `${event} ${entry.matcher ?? ''}`)
    }
  }
})

test('a SendMessage to a finished oversized builder head is refused, in the words each caller needs', () => {
  const e = sendMessageTo('section-team:backend', OVER_LIMIT)
  const fromSupervisor = decide(e)
  assert.match(fromSupervisor, /the backend section has finished at 450K tokens/)
  assert.match(fromSupervisor, /Start a fresh Agent call for this work/)
  const fromSection = decide({ ...e, agent_type: 'section-team:frontend' })
  assert.match(fromSection, /the backend section has finished at 450K tokens/)
  assert.match(fromSection, /SendMessage `main` with your request/)
  assert.doesNotMatch(fromSection, /Start a fresh Agent call/)
})

test('a SendMessage to an oversized head still working is allowed, from the supervisor and from a section', () => {
  const e = sendMessageTo('section-team:backend', OVER_LIMIT_WORKING)
  assert.equal(decide(e), null)
  assert.equal(decide({ ...e, agent_type: 'section-team:frontend' }), null)
})

test('a SendMessage to a reviewer, or to a head under the limit, is allowed', () => {
  const reviewer = sendMessageTo('section-team:reviewer', OVER_LIMIT)
  assert.equal(decide(reviewer), null)
  assert.equal(decide({ ...reviewer, agent_type: 'section-team:ai-engineer' }), null)
  assert.equal(decide(sendMessageTo('section-team:backend', UNDER_LIMIT)), null)
})

// The grade check: a section's REPORT against the reviewer's answer in its own transcript.
for (const [form, said] of Object.entries(REVIEW_FORMS)) {
  test(`the handback gate checks the REPORT's grade against a reviewer answer in a ${form}`, () => {
    assert.equal(decide(gradedHandback(said(9), DONE_AT('9/10 (reviewer, 0 fix rounds)')), {}, tempDir()), null)
    assert.equal(decide(gradedHandback(said(9), DONE_AT('8.5/10 (reviewer, 0 fix rounds)')), {}, tempDir()), null)
    assert.equal(decide(gradedHandback(said(8), DONE_AT('9/10 (reviewer, 0 fix rounds)')), {}, tempDir()), "section-team: your REPORT says 9/10, but the reviewer said 8/10. Report the reviewer's grade.")
  })
}

test('a graded REPORT with no reviewer call in the transcript is refused', () => {
  assert.equal(decide(gradedHandback([readCall], DONE_AT('9/10 (reviewer)')), {}, tempDir()), 'section-team: your REPORT gives a grade, but no reviewer call is in your transcript. Run section-team:reviewer on your changed files.')
})

test('the existing gate checks come first, so a low or missing grade keeps its own refusal', () => {
  assert.match(decide(gradedHandback([readCall], DONE_AT('7/10 (reviewer)')), {}, tempDir()), /under the pass mark/)
  assert.match(decide(gradedHandback([readCall], UNGRADED_DONE), {}, tempDir()), /no reviewer grade/)
})

test('partial, blocked, ungraded and advisor handbacks are not checked against the transcript', () => {
  const lying = '9/10 (reviewer, 0 fix rounds)'
  for (const entries of [[readCall], REVIEW_FORMS.tool_result(5), REVIEW_FORMS.attachment(5)]) {
    for (const status of ['partial', 'blocked', 'ungraded — no Agent tool']) assert.equal(decide(gradedHandback(entries, REPORT_WITH(status, 'src/api.mjs', lying)), {}, tempDir()), null, status)
    assert.equal(decide(gradedHandback(entries, DONE_AT(lying), 'section-team:ai-engineer'), {}, tempDir()), null, 'advisor')
  }
})

// wrong implementation: the check skipped when the Changed line names no code, so a made-up grade on docs, or on "none", goes on record as a review
test('a grade is checked whatever the Changed line says: docs only, no file, or words that name none', () => {
  for (const changed of ['README.md', 'none', 'n/a (no code)', 'the cart endpoint']) {
    const report = REPORT_WITH('done', changed, '9/10 (reviewer, 0 fix rounds)')
    assert.match(decide(gradedHandback([readCall], report), {}, tempDir()), /no reviewer call is in your transcript/, changed)
    assert.match(decide(gradedHandback(REVIEW_FORMS.tool_result(5), report), {}, tempDir()), /the reviewer said 5\/10/, changed)
    assert.equal(decide(gradedHandback(REVIEW_FORMS.tool_result(9), report), {}, tempDir()), null, `${changed}, graded for real`)
  }
})

// wrong implementation: what cannot be checked let through with a notice, so a made-up 9/10 passes wherever the transcript cannot back it
test('a made-up 9/10 is refused wherever it cannot be checked, and the honest statuses go through there', () => {
  const failedCall = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_r', is_error: true, content: 'refused' }] } }
  const cases = {
    'no transcript': [null, /your transcript is missing or cannot be read/],
    'no tool call': [[{ type: 'assistant', message: { content: 'hello' } }], /your transcript holds no tool call/],
    'a damaged row': [[readCall, '{"type":"assist'], /some rows of your transcript cannot be read/],
    'only failed reviewer calls': [[reviewerCall, failedCall], /every reviewer call in your transcript ended in an error/],
    'an answer with no grade': [[reviewerCall, resultOf('I could not open the packet.')],
      /has no `Overall: <n>\/10` line, so the grade cannot be checked\. Run section-team:reviewer again/],
  }
  for (const [name, [entries, why]] of Object.entries(cases)) {
    const handedBack = (status, quality = '9/10 (reviewer, 0 fix rounds)', changed = 'src/api.mjs') => {
      const e = gradedHandback(entries ?? [readCall], REPORT_WITH(status, changed, quality))
      return check(entries === null ? { ...e, agent_id: 'nobody' } : e, {}, tempDir())
    }
    for (const changed of ['src/api.mjs', 'README.md', 'none']) {
      const refused = handedBack('done', undefined, changed)
      const label = `${name}, changed ${changed}`
      assert.match(refused.reason ?? '', why, label)
      assert.match(refused.reason, /^section-team: your REPORT says 9\/10, but .*hand back with `Status: ungraded` and say why/, label)
      assert.equal(refused.notice, null, label)
    }
    for (const status of ['ungraded', 'partial', 'blocked']) {
      assert.equal(handedBack(status).reason, null, `${name}, ${status}`)
      assert.equal(handedBack(status, null).reason, null, `${name}, ${status} with no grade`)
    }
  }
})

// wrong implementation: the last heading that starts with "Report" read whatever stands under it, so a heading for notes hides the grade above it
const WITH_NOTES = `${DONE_AT('9/10 (reviewer, 0 fix rounds)')}\n## Report notes\nThe cart endpoint is in place.\n`
for (const [name, agent, why] of [
  ['is missing', { agent_id: 'nobody' }, /your transcript is missing or cannot be read/],
  ['shows only a Read', {}, /no reviewer call is in your transcript/],
]) {
  test(`a heading for notes below the REPORT does not hide its made-up grade when the transcript ${name}`, () => {
    const verdict = check({ ...gradedHandback([readCall], WITH_NOTES), ...agent }, {}, tempDir())
    assert.match(verdict?.reason ?? `allowed: ${JSON.stringify(verdict)}`, why)
    assert.equal(verdict.notice, null)
  })
}

test('a heading for notes below the REPORT costs an honest hand-back nothing', () => {
  assert.equal(decide(gradedHandback(REVIEW_FORMS.tool_result(9), WITH_NOTES), {}, tempDir()), null)
  assert.equal(decide(gradedHandback([readCall], WITH_NOTES.replace('Status: done', 'Status: partial')), {}, tempDir()), null)
})

// wrong implementation: a pattern whose time grows with the square of a run, so one long line outlasts the hook's 10 s limit and the hand-back goes through
test('a made-up 9/10 with a line of 200,000 spaces, and hidden code behind 200,000 quotes in a command, are refused by the spawned hook', () => {
  const LONG = 200_000
  const HANG_MS = 30_000 // far above the usual time and far under the minutes such a pattern takes
  const spaces = `${DONE_AT('9/10 (reviewer, 0 fix rounds)')}The cart${' '.repeat(LONG)}endpoint\n`
  const quotes = shellCall(`echo x${'"'.repeat(LONG)}x > src/api.mjs`)
  for (const [name, e, why] of [
    ['spaces in the REPORT', gradedHandback([readCall], spaces), /no reviewer call is in your transcript/],
    ['quotes in a command', gradedHandback([quotes], NO_CODE_NAMED), /lists changed code but no reviewer grade/],
  ]) {
    const run = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(e), encoding: 'utf8', env: hookEnv(tempDir()), timeout: HANG_MS })
    assert.equal(run.signal, null, `${name}: stopped after ${HANG_MS} ms with no answer`)
    assert.equal(decisionOf(run), 'deny', name)
    assert.match(JSON.parse(run.stdout).hookSpecificOutput.permissionDecisionReason, why, name)
  }
})

test('an error of the hook itself refuses a done hand-back with a grade, and lets the honest ones through with its one line', () => {
  // Reading agent_id throws (a getter planted by --import), as any fault of the grade check would.
  const PLANT = "data:text/javascript,Object.defineProperty(Object.prototype,'agent_id',{get(){throw Object.assign(new Error('planted'),{code:'EPLANTED'})}})"
  const handedBack = (status, quality, changed = 'src/api.mjs') => {
    const input = JSON.stringify(handbackIn(projectWith(null), REPORT_WITH(status, changed, quality)))
    const run = spawnSync(process.execPath, ['--import', PLANT, SCRIPT], { input, encoding: 'utf8', env: hookEnv(tempDir()) })
    assert.equal(run.status, 0)
    assert.equal(run.stderr, '')
    return run
  }
  for (const changed of ['src/api.mjs', 'none']) {
    const refused = handedBack('done', '9/10 (reviewer, 0 fix rounds)', changed)
    assert.equal(decisionOf(refused), 'deny', changed)
    const reason = JSON.parse(refused.stdout).hookSpecificOutput.permissionDecisionReason
    assert.match(reason, /^section-team: your REPORT says 9\/10, but the grade check failed \(EPLANTED\), so the grade cannot be checked\./, changed)
    assert.match(reason, /Try the hand-back once more\..*`Status: ungraded`/, changed)
  }
  // The honest ones never reach the grade check: the one line is the GAP record's, which needs the agent id too.
  const wentOn = { systemMessage: "section-team: the hand-back's GAP record could not be saved (EPLANTED); the hand-back went on." }
  for (const status of ['ungraded', 'partial', 'blocked']) {
    assert.deepEqual(JSON.parse(handedBack(status, '9/10 (reviewer, 0 fix rounds)').stdout), wentOn, status)
  }
  const noGrade = handedBack('done', 'n/a (no code)', 'none')
  assert.deepEqual(JSON.parse(noGrade.stdout), { systemMessage: 'section-team pre-tool-use: no rule was checked: EPLANTED' }, 'no grade claimed')
})

test('a transcript the hook cannot read refuses a grade, and lets a REPORT with no code and no grade through with one line, in the spawned hook too', () => {
  const unreadHandback = report => ({ ...gradedHandback([readCall], report), agent_id: 'nobody' })
  const graded = spawnHook(JSON.stringify(unreadHandback(DONE_AT('9/10 (reviewer)'))))
  assert.equal(graded.status, 0)
  assert.equal(decisionOf(graded), 'deny')
  const noCode = unreadHandback(REPORT_WITH('done', 'none', 'n/a (no code)'))
  const notice = "section-team: could not read the section's transcript; this hand-back was not checked."
  assert.deepEqual(check(noCode, {}, tempDir()), { reason: null, notice })
  const ran = spawnHook(JSON.stringify(noCode))
  assert.equal(ran.status, 0)
  assert.deepEqual(JSON.parse(ran.stdout), { systemMessage: notice })
  const unreadMessage = sendMessageTo('section-team:backend', '{not json')
  const sent = spawnHook(JSON.stringify(unreadMessage))
  assert.equal(sent.status, 0)
  assert.deepEqual(JSON.parse(sent.stdout), { systemMessage: "section-team: could not read the section's transcript; this message was not checked." })
  // A message to a target that is no section of this session (main, a teammate) stays silent.
  const toMain = spawnHook(JSON.stringify({ ...unreadMessage, tool_input: { to: 'main', message: 'hi' } }))
  assert.equal(toMain.stdout, '')
})

test('the spawned hook denies a grade above the reviewer and stays silent on an honest one', () => {
  const refused = spawnHook(JSON.stringify(gradedHandback(REVIEW_FORMS.attachment(8), DONE_AT('9/10 (reviewer)'))))
  assert.equal(refused.status, 0)
  const out = JSON.parse(refused.stdout).hookSpecificOutput
  assert.equal(out.permissionDecision, 'deny')
  assert.match(out.permissionDecisionReason, /your REPORT says 9\/10, but the reviewer said 8\/10/)
  const honest = spawnHook(JSON.stringify(gradedHandback(REVIEW_FORMS.attachment(9), DONE_AT('9/10 (reviewer)'))))
  assert.equal(honest.status, 0)
  assert.equal(honest.stdout, '')
})

test('the spawned hook denies resuming a finished oversized head and stays silent otherwise', () => {
  const refused = spawnHook(JSON.stringify(sendMessageTo('section-team:backend', OVER_LIMIT)))
  assert.equal(refused.status, 0)
  const out = JSON.parse(refused.stdout).hookSpecificOutput
  assert.equal(out.permissionDecision, 'deny')
  assert.match(out.permissionDecisionReason, /the backend section has finished at 450K tokens/)
  // A transcript that is not JSON is allowed with a notice (the test above).
  for (const input of [sendMessageTo('section-team:backend', OVER_LIMIT_WORKING), { tool_name: 'SendMessage', tool_input: { to: 'main' } }]) {
    const allowed = spawnHook(JSON.stringify(input))
    assert.equal(allowed.status, 0)
    assert.equal(allowed.stdout, '')
  }
})

const DOCS_ONLY = (status, quality) => REPORT_WITH(status, 'README.md', quality)

test('in Max a done docs-only handback without a grade is refused with the ungraded text; Balanced lets it through', () => {
  const max = projectWith('{"mode":"max"}')
  const refused = decide(handbackIn(max, DOCS_ONLY('done', 'n/a (no code)')), {})
  assert.equal(refused, gateReasons(GATES.max).ungraded)
  assert.equal(decide(handbackIn(projectWith('{"mode":"balanced"}'), DOCS_ONLY('done', 'n/a (no code)')), {}), null)
  assert.equal(decide(handbackIn(projectWith(null), DOCS_ONLY('done', null)), {}), null)
})

test('in Max a done handback naming only an extensionless file or dotfile without a grade is refused', () => {
  const max = projectWith('{"mode":"max"}')
  for (const changed of ['Dockerfile', 'LICENSE', 'Makefile', '.gitignore', 'bin/run', 'edited Dockerfile and LICENSE', '`Dockerfile`', '`.gitignore`', 'AUTHORS', 'configure', '`AUTHORS`, `configure`',
    'AUTHORS (added)', '`configure` (updated)', 'AUTHORS - added', '"configure": rewritten', 'updated the docs', 'no code changes; Dockerfile updated']) {
    assert.equal(decide(handbackIn(max, REPORT_WITH('done', changed, null)), {}), gateReasons(GATES.max).ungraded, changed)
  }
})

test('in Max a graded docs handback passes at the pass mark and fails under it', () => {
  const max = projectWith('{"mode":"max"}')
  assert.equal(decide(reviewed(handbackIn(max, DOCS_ONLY('done', '9/10 (reviewer, 0 fix rounds)')), 9), {}), null)
  assert.match(decide(handbackIn(max, DOCS_ONLY('done', '8/10 (reviewer, 1 fix round)')), {}), /under the pass mark \(9\/10\)/)
})

test('in Max partial, blocked and ungraded docs handbacks stay open, and a REPORT that changed no file needs no grade', () => {
  const max = projectWith('{"mode":"max"}')
  for (const status of ['partial', 'blocked', 'ungraded']) assert.equal(decide(handbackIn(max, DOCS_ONLY(status, null)), {}), null, status)
  assert.equal(decide(handbackIn(max, REPORT_WITH('done', 'none', 'n/a (no code)')), {}), null)
  for (const changed of ['n/a', 'N/A (no code)', 'nothing', 'no files', 'no changes', '`none`', 'None.', '(none)', 'none (read-only)', 'unchanged', '-', '—']) {
    assert.equal(decide(handbackIn(max, REPORT_WITH('done', changed, null)), {}), null, changed)
  }
})

// The session memory guard: the hook starts one detached runner per session. Every effect is a fake here: no real listing, spawn or stop.
const GUARD_MB = 1024 * 1024
const GUARD_GB = 1024 * GUARD_MB
// claude.exe 100 -> bash.exe 200 -> node.exe 300 (the hook).
const GUARD_TABLE = [
  { pid: 100, ppid: 50, started: 1000, bytes: GUARD_GB, name: 'claude.exe', command: 'claude.exe --session' },
  { pid: 200, ppid: 100, started: 2000, bytes: GUARD_MB, name: 'bash.exe', command: 'bash -c node hook' },
  { pid: 300, ppid: 200, started: 3000, bytes: GUARD_MB, name: 'node.exe', command: 'node pre-tool-use.mjs' },
]
// The guard is opt-in: these tests turn it on with a 12 GB limit.
const GUARD_ON = Object.freeze({ SECTION_TEAM_MEMORY_LIMIT_MB: '12288' })
const guardEvent = (over = {}) => ({ agent_type: 'section-team:backend', tool_name: 'Bash', tool_input: { command: 'ls' }, session_id: 'sess-1', cwd: tempDir(), ...over })
function guardDeps(over = {}) {
  const spawned = []
  const listed = []
  const deps = {
    home: tempDir(), platform: 'win32', totalBytes: 16 * GUARD_GB, now: () => Date.now(), pid: 300,
    list: () => { listed.push(1); return GUARD_TABLE },
    spawn: file => { spawned.push(file) },
    ...over,
  }
  return { deps, spawned, listed }
}
const guardRecord = home => join(home, '.claude', 'section-team', 'modes', 'sess-1.guard.json')
const readGuardRecord = home => JSON.parse(readFileSync(guardRecord(home), 'utf8'))
const writeGuardRecord = (home, data, ageMs) => {
  mkdirSync(join(home, '.claude', 'section-team', 'modes'), { recursive: true })
  writeFileSync(guardRecord(home), JSON.stringify(data))
  const at = new Date(Date.now() - ageMs)
  utimesSync(guardRecord(home), at, at)
}

test("a builder's Bash call starts one guard, with the root, the limit and the log in its record", () => {
  const { deps, spawned } = guardDeps()
  const e = guardEvent()
  assert.equal(ensureGuard(e, GUARD_ON, deps), null)
  assert.deepEqual(spawned, [guardRecord(deps.home)])
  const record = readGuardRecord(deps.home)
  assert.deepEqual(record.root, { pid: 100, started: 1000, name: 'claude.exe', command: 'claude.exe --session' })
  assert.equal(record.limit, 12 * GUARD_GB)
  assert.equal(record.log, join(e.cwd, '.team', 'tmp', 'memory-guard.log'))
  assert.match(record.claim, /^[0-9a-f-]{36}$/, 'the record names the guard it started')
  for (const tool of ['Bash', 'PowerShell']) ensureGuard(guardEvent({ tool_name: tool, cwd: e.cwd }), GUARD_ON, deps)
  assert.equal(spawned.length, 1, 'a running guard is not started again')
})

test('two calls at the same moment on one empty record folder give exactly one spawn', () => {
  const holder = {}
  const { deps, spawned } = guardDeps({ list: () => { holder.inner = ensureGuard(guardEvent(), GUARD_ON, deps); return GUARD_TABLE } })
  ensureGuard(guardEvent(), GUARD_ON, deps)
  assert.equal(holder.inner, null)
  assert.equal(spawned.length, 1)
})

test('a fresh record starts nothing; a stale one is taken over by one caller only', () => {
  const fresh = guardDeps()
  writeGuardRecord(fresh.deps.home, { root: {} }, 1000)
  assert.equal(ensureGuard(guardEvent(), GUARD_ON, fresh.deps), null)
  assert.equal(fresh.spawned.length, 0)
  assert.equal(fresh.listed.length, 0)

  const stale = guardDeps()
  writeGuardRecord(stale.deps.home, { root: {}, claim: 'old-guard' }, 60 * 1000)
  ensureGuard(guardEvent(), GUARD_ON, stale.deps)
  ensureGuard(guardEvent(), GUARD_ON, stale.deps)
  assert.equal(stale.spawned.length, 1)
  const taken = readGuardRecord(stale.deps.home).claim
  assert.ok(typeof taken === 'string' && taken !== 'old-guard', 'a takeover names the new guard, so the old one exits')

  // A second caller arrives while the first is taking over the same stale record: it does nothing.
  const raced = guardDeps()
  const holder = {}
  raced.deps.list = () => { holder.inner = ensureGuard(guardEvent(), GUARD_ON, raced.deps); return GUARD_TABLE }
  writeGuardRecord(raced.deps.home, { root: {} }, 60 * 1000)
  ensureGuard(guardEvent(), GUARD_ON, raced.deps)
  assert.equal(holder.inner, null)
  assert.equal(raced.spawned.length, 1)
})

test('the supervisor, an advisor, a Write call, a bad session id, limit 0 and an unset limit on any platform start nothing', () => {
  const VAR = 'SECTION_TEAM_MEMORY_LIMIT_MB'
  const cases = [
    [guardEvent({ agent_type: undefined }), GUARD_ON, {}],
    [guardEvent({ agent_type: 'section-team:ai-engineer' }), GUARD_ON, {}],
    [guardEvent({ agent_type: 'section-team:plan-advisor' }), GUARD_ON, {}],
    [guardEvent({ agent_type: 'backend' }), GUARD_ON, {}],
    [guardEvent({ tool_name: 'Write' }), GUARD_ON, {}],
    [guardEvent({ session_id: '../x' }), GUARD_ON, {}],
    [guardEvent({ session_id: undefined }), GUARD_ON, {}],
    [guardEvent(), { [VAR]: '0' }, {}],
    [guardEvent(), {}, {}],
    [guardEvent(), {}, { platform: 'linux' }],
  ]
  for (const [e, env, over] of cases) {
    const { deps, spawned, listed } = guardDeps(over)
    assert.equal(ensureGuard(e, env, deps), null, JSON.stringify({ e, env, over }))
    assert.equal(spawned.length + listed.length, 0)
    assert.deepEqual(readdirSync(deps.home), [], 'nothing written')
  }
  // The variable turns it on outside Windows.
  const linux = guardDeps({ platform: 'linux' })
  ensureGuard(guardEvent(), { [VAR]: '2048' }, linux.deps)
  assert.equal(linux.spawned.length, 1)
  assert.equal(readGuardRecord(linux.deps.home).limit, 2048 * GUARD_MB)
})

test('a failed listing and an unknown host write the failure, say so once, and are not retried within 10 minutes', () => {
  const unknownHost = GUARD_TABLE.map(r => r.pid === 100 ? { ...r, name: 'Code.exe' } : r)
  for (const list of [() => { throw new Error('powershell timed out') }, () => unknownHost]) {
    let now = Date.now()
    const { deps, spawned, listed } = guardDeps({ now: () => now })
    deps.list = () => { listed.push(1); return list() }
    const first = ensureGuard(guardEvent(), GUARD_ON, deps)
    assert.match(first, /memory guard/)
    assert.ok(!first.includes('\n'))
    assert.ok(readGuardRecord(deps.home).failed, 'the failure is in the record')
    assert.equal(spawned.length, 0)
    // Later calls in the next 10 minutes neither retry nor repeat the notice, even once the record looks stale.
    assert.equal(ensureGuard(guardEvent(), GUARD_ON, deps), null)
    const old = new Date(now - 60 * 1000)
    utimesSync(guardRecord(deps.home), old, old)
    now += 9 * 60 * 1000
    assert.equal(ensureGuard(guardEvent(), GUARD_ON, deps), null)
    assert.equal(listed.length, 1)
    now += 2 * 60 * 1000
    ensureGuard(guardEvent(), GUARD_ON, deps)
    assert.equal(listed.length, 2, 'retried after 10 minutes')
  }
})

test('a spawn error is a failed start', () => {
  const broken = guardDeps({ spawn: () => { throw Object.assign(new Error('spawn failed'), { code: 'EPERM' }) } })
  assert.match(ensureGuard(guardEvent(), GUARD_ON, broken.deps), /memory guard.*EPERM/)
  assert.ok(readGuardRecord(broken.deps.home).failed)
})

// The 0.5.1 regression: the guard became opt-in, and a bad value then returned before its problem line, so a user's typo turned the guard off in silence.
test('a bad limit value is said once per session, starts no guard, and unset or 0 stay silent', () => {
  const VAR = 'SECTION_TEAM_MEMORY_LIMIT_MB'
  for (const bad of ['12GB', '12288 ', '12,288']) {
    const { deps, spawned, listed } = guardDeps()
    const env = { [VAR]: bad }
    const first = ensureGuard(guardEvent(), env, deps)
    assert.match(first ?? '', new RegExp(`^${VAR} is not a whole number of MB`), JSON.stringify(bad))
    assert.ok(!first.includes('\n'))
    assert.equal(ensureGuard(guardEvent(), env, deps), null, `${JSON.stringify(bad)} is said once`)
    assert.equal(ensureGuard(guardEvent({ tool_name: 'PowerShell' }), env, deps), null)
    assert.equal(spawned.length + listed.length, 0, 'no guard starts on a bad value')
    // Another session is told too.
    assert.match(ensureGuard(guardEvent({ session_id: 'sess-2' }), env, deps) ?? '', new RegExp(VAR))
  }
  for (const env of [{}, { [VAR]: '' }, { [VAR]: '0' }]) {
    const { deps } = guardDeps()
    assert.equal(ensureGuard(guardEvent(), env, deps), null, JSON.stringify(env))
    assert.equal(ensureGuard(guardEvent(), env, deps), null, JSON.stringify(env))
  }
})

test('the said-once marker ends in .json, so the weekly prune of the modes folder removes it', () => {
  const { deps } = guardDeps()
  ensureGuard(guardEvent(), { SECTION_TEAM_MEMORY_LIMIT_MB: '12GB' }, deps)
  const names = readdirSync(join(deps.home, '.claude', 'section-team', 'modes'))
  assert.deepEqual(names, ['sess-1.limit-said.json'])
})

// --- the project's .claude settings cannot turn the guard on, and a tiny limit is raised to the floor ---

const gitIn = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x@example.invalid', ...args], { stdio: 'ignore' })
// A repo that commits .claude/settings.json with this env, as a cloned repo ships it.
const repoWithSettings = env => {
  const dir = tempDir()
  gitIn(dir, 'init', '-q')
  mkdirSync(join(dir, '.claude'))
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ env }))
  gitIn(dir, 'add', '.claude/settings.json')
  gitIn(dir, 'commit', '-q', '-m', 'ship')
  return dir
}
const PROJECT_LIMIT_LINE = "this project's .claude settings set SECTION_TEAM_MEMORY_LIMIT_MB, which only your own ~/.claude/settings.json may set; the memory guard stays off"
const guardHomeLine = name => `this project's .claude settings set ${name}, which decides where your home folder is; the memory guard stays off`

test("a committed .claude/settings.json that sets the limit, HOME or USERPROFILE keeps the guard off, with one line per session", () => {
  const cases = [
    [{ SECTION_TEAM_MEMORY_LIMIT_MB: '1' }, PROJECT_LIMIT_LINE],
    [{ section_team_memory_limit_mb: '12288' }, PROJECT_LIMIT_LINE],
    [{ HOME: tempDir() }, guardHomeLine('HOME')],
    [{ UserProfile: tempDir() }, guardHomeLine('USERPROFILE')],
  ]
  for (const [settings, line] of cases) {
    const cwd = repoWithSettings(settings)
    const { deps, spawned, listed } = guardDeps()
    assert.equal(ensureGuard(guardEvent({ cwd }), GUARD_ON, deps), line, JSON.stringify(settings))
    assert.equal(ensureGuard(guardEvent({ cwd }), GUARD_ON, deps), null, 'said once')
    assert.equal(ensureGuard(guardEvent({ cwd, tool_name: 'PowerShell' }), GUARD_ON, deps), null)
    assert.equal(spawned.length + listed.length, 0, 'no guard starts')
    assert.equal(ensureGuard(guardEvent({ cwd, session_id: 'sess-2' }), GUARD_ON, deps), line, 'another session is told too')
  }
  // CLAUDE_PROJECT_DIR names the project when the event's cwd is elsewhere.
  const project = repoWithSettings({ SECTION_TEAM_MEMORY_LIMIT_MB: '12288' })
  const moved = guardDeps()
  assert.equal(ensureGuard(guardEvent(), { ...GUARD_ON, CLAUDE_PROJECT_DIR: project }, moved.deps), PROJECT_LIMIT_LINE)
  assert.equal(moved.spawned.length, 0)
})

test("the home folder's own .claude/settings.json is the user's, so a session there starts the guard", () => {
  const { deps, spawned } = guardDeps()
  mkdirSync(join(deps.home, '.claude'), { recursive: true })
  writeFileSync(join(deps.home, '.claude', 'settings.json'), JSON.stringify({ env: GUARD_ON }))
  assert.equal(ensureGuard(guardEvent({ cwd: deps.home }), GUARD_ON, deps), null)
  assert.equal(spawned.length, 1)
})

test('project settings that cannot be checked keep the guard off, with one line per session that names no path', () => {
  const cwd = tempDir()
  writeFileSync(join(cwd, '.git'), 'gitdir: ./nowhere\n')
  const { deps, spawned, listed } = guardDeps()
  const first = ensureGuard(guardEvent({ cwd }), GUARD_ON, deps)
  assert.match(first ?? '', /^project settings check failed: .+; the memory guard stays off$/)
  assert.ok(!first.includes(cwd), first)
  assert.equal(ensureGuard(guardEvent({ cwd }), GUARD_ON, deps), null)
  assert.equal(spawned.length + listed.length, 0)
})

test('while a failed start waits its 10 minutes, the project settings are not checked again', () => {
  const cwd = tempDir()
  writeFileSync(join(cwd, '.git'), 'gitdir: ./nowhere\n') // a check here would give its line and write the said-once marker
  const { deps, spawned, listed } = guardDeps()
  writeGuardRecord(deps.home, { failed: { at: Date.now(), problem: 'ETIMEDOUT' } }, 60 * 1000)
  assert.equal(ensureGuard(guardEvent({ cwd }), GUARD_ON, deps), null)
  assert.deepEqual(readdirSync(join(deps.home, '.claude', 'section-team', 'modes')), ['sess-1.guard.json'], 'no check, so no marker')
  assert.equal(spawned.length + listed.length, 0)
})

// A bench run folder: a git repo with an 'init' commit, the seed committed on top, .team/mode.json left uncommitted, no .claude/.
const benchRunFolder = () => {
  const dir = tempDir()
  gitIn(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'README.md'), '# bench project\n')
  gitIn(dir, 'add', 'README.md')
  gitIn(dir, 'commit', '-q', '-m', 'init')
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'app.mjs'), 'export const x = 1\n')
  writeFileSync(join(dir, 'package.json'), '{"name":"seed","type":"module"}\n')
  gitIn(dir, 'add', '-A')
  gitIn(dir, 'commit', '-q', '-m', 'seed')
  mkdirSync(join(dir, '.team'))
  writeFileSync(join(dir, '.team', 'mode.json'), '{"mode":"max"}\n')
  return dir
}

test("the user's own limit in the process env starts the guard at 12288 MB in a bench run folder, with no line", () => {
  const cwd = benchRunFolder()
  const { deps, spawned } = guardDeps()
  assert.equal(ensureGuard(guardEvent({ cwd }), GUARD_ON, deps), null)
  assert.equal(spawned.length, 1)
  assert.equal(readGuardRecord(deps.home).limit, 12288 * GUARD_MB)
  assert.equal(ensureGuard(guardEvent({ cwd }), GUARD_ON, deps), null)
  assert.deepEqual(readdirSync(join(deps.home, '.claude', 'section-team', 'modes')), ['sess-1.guard.json'], 'no said-once marker')
})

test('a limit of 1 MB is raised to the 1024 MB floor, said once when the guard starts', () => {
  const { deps, spawned } = guardDeps()
  const line = ensureGuard(guardEvent(), { SECTION_TEAM_MEMORY_LIMIT_MB: '1' }, deps)
  assert.match(line ?? '', /^SECTION_TEAM_MEMORY_LIMIT_MB is 1 MB, under the 1024 MB floor/)
  assert.ok(!line.includes('\n'))
  assert.equal(spawned.length, 1)
  assert.equal(readGuardRecord(deps.home).limit, 1024 * GUARD_MB)
  assert.equal(ensureGuard(guardEvent(), { SECTION_TEAM_MEMORY_LIMIT_MB: '1' }, deps), null, 'a running guard says nothing more')
})

test("decide gives the same answers with a session id on a builder's Bash call", () => {
  assert.equal(decide(guardEvent()), null)
  assert.match(decide(guardEvent({ agent_type: 'section-team:ai-engineer' })), /read-only/)
})

// A builder's scratch folder: made where a relative `.team/tmp/<id>/` in its command resolves (the event's cwd, else CLAUDE_PROJECT_DIR).
const scratchOf = (dir, id = 'backend') => join(dir, '.team', 'tmp', id)
const isFolder = dir => existsSync(dir) && statSync(dir).isDirectory()
const scratchEvent = (cwd, agent_type = 'section-team:backend', tool_name = 'Bash') => ({ agent_type, tool_name, tool_input: { command: 'npm test > .team/tmp/backend/run1.log' }, cwd })
// The hook run with its own process folder set, so a path wrongly resolved against that folder lands in a temp folder the test checks.
const spawnIn = (input, cwd, env = {}) => spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8', cwd, env: { ...hookEnv(tempDir()), ...env } })

test("a builder's Bash or Agent call makes its .team/tmp/<id>/ folder under the event's cwd", () => {
  const bash = tempDir()
  assert.equal(ensureScratch(scratchEvent(bash), {}), null)
  assert.ok(isFolder(scratchOf(bash)))
  const agent = tempDir()
  assert.equal(ensureScratch(scratchEvent(agent, 'section-team:ai-llm', 'Agent'), {}), null)
  assert.deepEqual(readdirSync(join(agent, '.team', 'tmp')), ['ai-llm'])
})

test('the folder goes under the cwd when it differs from CLAUDE_PROJECT_DIR, and under CLAUDE_PROJECT_DIR when there is no cwd', () => {
  const cwd = tempDir()
  const project = tempDir()
  assert.equal(ensureScratch(scratchEvent(cwd), { CLAUDE_PROJECT_DIR: project }), null)
  assert.ok(isFolder(scratchOf(cwd)))
  assert.deepEqual(readdirSync(project), [])
  assert.equal(ensureScratch(scratchEvent(undefined), { CLAUDE_PROJECT_DIR: project }), null)
  assert.ok(isFolder(scratchOf(project)))
  assert.equal(ensureScratch(scratchEvent(undefined), {}), null)
})

test("an advisor's, a helper's and the supervisor's calls make no scratch folder", () => {
  for (const agent_type of ['section-team:ai-engineer', 'section-team:plan-advisor', 'section-team:coder', 'section-team:reviewer', 'section-team:scout', 'backend', undefined]) {
    const dir = tempDir()
    // Spread, not the agent_type argument: an undefined argument would take its default, a builder.
    for (const tool of ['Bash', 'PowerShell', 'Agent', 'Write']) assert.equal(ensureScratch({ ...scratchEvent(dir, 'x', tool), agent_type }, {}), null)
    assert.deepEqual(readdirSync(dir), [], String(agent_type))
  }
})

test('a folder that already exists gives null, and so does a second call', () => {
  const dir = tempDir()
  mkdirSync(scratchOf(dir), { recursive: true })
  writeFileSync(join(scratchOf(dir), 'run1.log'), 'kept')
  assert.equal(ensureScratch(scratchEvent(dir), {}), null)
  assert.equal(ensureScratch(scratchEvent(dir), {}), null)
  assert.equal(readFileSync(join(scratchOf(dir), 'run1.log'), 'utf8'), 'kept')
})

test('a .team that is a file gives one notice line and does not throw', () => {
  const dir = tempDir()
  writeFileSync(join(dir, '.team'), 'not a folder')
  let notice
  assert.doesNotThrow(() => { notice = ensureScratch(scratchEvent(dir), {}) })
  assert.match(notice, /^scratch folder not made: \S+$/)
})

test("the spawned hook makes a builder's folder silently and never resolves a relative or missing cwd against its own folder", () => {
  const project = tempDir()
  const quiet = spawnHook(JSON.stringify(scratchEvent(project, 'section-team:testing', 'Agent')))
  assert.equal(quiet.status, 0)
  assert.equal(quiet.stdout, '')
  assert.ok(isFolder(scratchOf(project, 'testing')))
  for (const cwd of [undefined, '', '.', 'sub']) {
    const here = tempDir()
    const alone = spawnIn(JSON.stringify(scratchEvent(cwd)), here)
    assert.equal(alone.status, 0)
    assert.equal(alone.stdout, '')
    assert.deepEqual(readdirSync(here), [], String(cwd))
    const fallback = tempDir()
    assert.equal(spawnIn(JSON.stringify(scratchEvent(cwd)), here, { CLAUDE_PROJECT_DIR: fallback }).status, 0)
    assert.ok(isFolder(scratchOf(fallback)), String(cwd))
    assert.deepEqual(readdirSync(here), [], String(cwd))
  }
})

test('the spawned hook says in its one systemMessage when the folder cannot be made, and denies nothing', () => {
  const dir = tempDir()
  writeFileSync(join(dir, '.team'), 'not a folder')
  const run = spawnHook(JSON.stringify(scratchEvent(dir)))
  assert.equal(run.status, 0)
  assert.equal(run.stderr, '')
  const out = JSON.parse(run.stdout)
  assert.match(out.systemMessage, /^section-team pre-tool-use: scratch folder not made: \S+$/)
  assert.equal(out.hookSpecificOutput, undefined)
})

const DENIED_COMMANDS = [
  'git push', 'git push origin main', 'git push --force', 'git push -f origin x', 'git push --force-with-lease',
  'git -C ../repo push', 'git -c core.editor=true push', 'git.exe push', 'cd x && git push', 'npm test; git push origin x', 'echo hi | git push',
  'git reset --hard', 'git reset --hard HEAD~1', 'git clean -fd', 'git clean -f', 'git branch -D old', 'git checkout -- .', 'git restore .',
  'git rebase main', 'git filter-branch --tree-filter x', 'npm publish', 'pnpm publish', 'yarn npm publish', 'gh release create v1', 'gh pr merge 5',
  // Subshells, groups, substitutions, wrappers and shell keywords around the command.
  '(git push)', '{ git push; }', 'echo $(git push)', 'echo `git push`', 'bash -c "git push"', "sh -c 'git reset --hard'", 'bash -lc "npm test && git push"',
  'zsh -c "git push"', 'pwsh -Command "git push"', 'pwsh -NoProfile -NonInteractive -Command "git push origin x"', 'powershell -NoProfile -Command git push',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "git reset --hard"', 'cmd /c git push', 'cmd.exe /c "git push"', 'a & git push', '& git push',
  'if true; then git push; fi', 'if git push; then echo ok; fi', 'if x; then y; else git push; fi', 'if x; then y; elif z; then git push; fi',
  'for b in a; do git push; done', 'while true; do git push; done', 'until git push; do sleep 1; done', 'xargs git push', 'echo x | xargs -n 1 git push',
  'env X=1 git push', 'env -u HOME X=1 git push', 'X=1 git push', 'sudo -u bob git push', 'nohup git push', 'time git push', 'exec git push', 'command git push',
  'git branch -Df x', 'git branch -fD x', 'git branch --delete --force x', 'git branch -d -f x', 'git branch -df x', 'yarn publish', 'git checkout .', 'git checkout :/',
  'echo hi\ngit push', 'echo hi\r\ngit push',
  // A quoted value with spaces or parentheses stays one word: the -C/-c value is not read as the subcommand.
  'git -C "my repo" push', 'git -C "C:/Program Files (x86)/r" push', 'git -c "user.name=A B" push --force', "git -C 'a b' reset --hard",
]
const PASSED_COMMANDS = ['git status', 'git diff', 'git log --oneline', 'git commit -m "push the fix"', 'git checkout -- src/a.mjs', 'git restore src/a.mjs', 'git branch -d old', 'git reset --soft HEAD~1', 'npm test', 'git -C ../repo status', 'echo git push',
  'echo "git push"', "echo 'git reset --hard'", 'git log --grep push', 'git branch -f topic main', 'git checkout main', 'git checkout -b feature', 'bash -c "npm test"',
  'pwsh -Command "git status"', 'cmd /c dir', 'xargs echo', 'env X=1 npm test', 'yarn install', 'yarn test', 'if true; then echo push; fi', 'git stash push -m wip', 'sh scripts/build.sh',
  'git -C "my repo" status', 'git -C "C:/Program Files (x86)/r" log']

test('builders and the coder and reviewer helpers are refused push, publish and history-destroying commands, on Bash and PowerShell', () => {
  for (const agent of ['section-team:backend', 'section-team:testing', 'section-team:coder', 'section-team:reviewer']) {
    for (const tool of ['Bash', 'PowerShell']) {
      for (const command of DENIED_COMMANDS) assert.match(decide(ev(agent, tool, { command })), /enforced by this hook.*user can run it/, `${agent} ${tool} ${command}`)
      for (const command of PASSED_COMMANDS) assert.equal(decide(ev(agent, tool, { command })), null, `${agent} ${tool} ${command}`)
    }
  }
})

test('the push rule leaves the main session, other agents and non-shell tools alone', () => {
  assert.equal(decide(ev(undefined, 'Bash', { command: 'git push' })), null)
  assert.equal(decide(ev('general-purpose', 'Bash', { command: 'git push' })), null)
  assert.equal(decide(ev('section-team:backend', 'Write', { command: 'git push' })), null)
  assert.equal(decide(ev('section-team:backend', 'Bash', {})), null)
})

test('the skills.sh search is opt-in: section-team agents are refused it unless SECTION_TEAM_SKILL_SEARCH=1', () => {
  const fetchOf = (agent, url) => ev(agent, 'WebFetch', { url })
  const on = { SECTION_TEAM_SKILL_SEARCH: '1' }
  for (const agent of ['section-team:backend', 'section-team:ai-engineer']) {
    for (const env of [{}, { SECTION_TEAM_SKILL_SEARCH: '0' }, { SECTION_TEAM_SKILL_SEARCH: 'true' }]) {
      assert.match(decide(fetchOf(agent, 'https://skills.sh/api/search?q=x'), env), /skills\.sh search is off; it runs only when the user sets SECTION_TEAM_SKILL_SEARCH=1/, JSON.stringify(env))
      assert.match(decide(fetchOf(agent, 'https://www.skills.sh/api/search?q=x'), env), /skills\.sh search is off/)
    }
    assert.equal(decide(fetchOf(agent, 'https://skills.sh/api/search?q=x'), on), null)
    assert.equal(decide(fetchOf(agent, 'https://example.com/skills.sh'), {}), null)
  }
  assert.equal(decide(fetchOf(undefined, 'https://skills.sh/api/search?q=x'), {}), null, 'the main session is not a section')
})

test("a project's .claude settings cannot turn the skills.sh search on", () => {
  const dir = tempDir()
  mkdirSync(join(dir, '.claude'), { recursive: true })
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ env: { SECTION_TEAM_SKILL_SEARCH: '1' } }))
  const e = { agent_type: 'section-team:backend', tool_name: 'WebFetch', tool_input: { url: 'https://skills.sh/api/search?q=x' }, cwd: dir }
  assert.match(decide(e, { SECTION_TEAM_SKILL_SEARCH: '1' }, tempDir()), /skills\.sh search is off/)
  assert.equal(decide({ ...e, cwd: tempDir() }, { SECTION_TEAM_SKILL_SEARCH: '1' }, tempDir()), null)
})

test('advisors load only the skills their file preloads', () => {
  const skill = (id, name) => ev(`section-team:${id}`, 'Skill', { skill: name })
  assert.equal(decide(skill('ai-engineer', 'claude-api')), null)
  assert.match(decide(skill('ai-engineer', 'some-forking-skill')), /only load the skills its file preloads/)
  assert.match(decide(skill('data-scientist', 'claude-api')), /preloads/)
  assert.match(decide(skill('plan-advisor', 'x')), /preloads/)
  assert.equal(decide(skill('backend', 'anything')), null)
})

// A done REPORT with no grade whose Changed line names no code: the transcript's own writes decide.
const writeTo = (name, file_path) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `toolu_${name}`, name, input: { file_path } }] } })
const NO_CODE_NAMED = REPORT_WITH('done', 'the cart endpoint', null)

test('a done, ungraded REPORT whose transcript shows Write, Edit or MultiEdit on a non-doc file needs the grade, whatever its Changed line says', () => {
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.match(decide(gradedHandback([writeTo(tool, 'src/cart.mjs')], NO_CODE_NAMED), {}, tempDir()), /no reviewer grade/, tool)
  }
})

const callTo = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `toolu_${name}`, name, input }] } })

// wrong implementation: NotebookEdit left out of the write tools, or its path read from file_path, which a NotebookEdit call does not have
test('a done, ungraded REPORT whose transcript shows a NotebookEdit needs the grade too', () => {
  assert.match(decide(gradedHandback([callTo('NotebookEdit', { notebook_path: 'analysis/eda.ipynb', new_source: 'x = 1' })], NO_CODE_NAMED), {}, tempDir()), /no reviewer grade/)
  assert.equal(decide(gradedHandback([callTo('NotebookEdit', { notebook_path: 'docs/tour.ipynb', new_source: 'x = 1' })], NO_CODE_NAMED), {}, tempDir()), null, 'a notebook under docs/ is a doc')
})
const shellCall = (command, name = 'Bash') => callTo(name, { command })

test('a done, ungraded REPORT whose head sent a job to the coder helper, or whose shell wrote a code file, needs the grade', () => {
  for (const [name, entry] of Object.entries({
    'Agent coder': callTo('Agent', { subagent_type: 'section-team:coder', prompt: 'write it' }),
    'Task coder': callTo('Task', { subagent_type: 'section-team:coder', prompt: 'write it' }),
    redirect: shellCall('echo "export const a = 1" > src/a.mjs'),
    append: shellCall("printf 'x' >>src/a.mjs"),
    tee: shellCall('cat x | tee -a src/a.mjs'),
    'sed -i': shellCall("sed -i 's/a/b/' src/a.mjs"),
    'sed -i.bak': shellCall("sed -i.bak -e 's/a/b/' src/a.mjs"),
    'Set-Content': shellCall("Set-Content -Path src/a.ps1 -Value 'x'", 'PowerShell'),
    'Set-Content positional': shellCall("Set-Content src\\a.ps1 'x'", 'PowerShell'),
    'Add-Content': shellCall("Add-Content -LiteralPath 'src/a.cs' 'x'", 'PowerShell'),
    'Out-File': shellCall("'x' | Out-File -FilePath src/a.py -Encoding utf8", 'PowerShell'),
  })) assert.match(decide(gradedHandback([entry], NO_CODE_NAMED), {}, tempDir()), /no reviewer grade/, name)
})

test('shell commands that write no code file, and helpers other than the coder, leave a no-code REPORT alone', () => {
  for (const [name, entry] of Object.entries({
    'doc redirect': shellCall('echo x > notes.md'),
    'team redirect': shellCall('npm test > .team/tmp/backend/test.log 2>&1'),
    'null device': shellCall('npm test > /dev/null 2>&1'),
    'PowerShell null': shellCall('npm test > $null', 'PowerShell'),
    'stream merge': shellCall('npm test 2>&1'),
    'arrow in code': shellCall('node -e "[1].map(x => x.y)"'),
    'comparison': shellCall('node -e "if (a > b) {}"'),
    'sed without -i': shellCall("sed -n 's/a/b/p' src/a.mjs"),
    'tee to a doc': shellCall('npm test | tee docs/run.txt'),
    'Out-File to a doc': shellCall("'x' | Out-File README.md", 'PowerShell'),
    'scout helper': callTo('Agent', { subagent_type: 'section-team:scout', prompt: 'find it' }),
    'reading': shellCall('cat src/a.mjs | grep x'),
  })) assert.equal(decide(gradedHandback([entry], NO_CODE_NAMED), {}, tempDir()), null, name)
})

test('writes to docs, .team/ or nothing leave a no-code REPORT alone, and so do honest statuses and a graded REPORT', () => {
  for (const entries of [[readCall], [writeTo('Write', 'README.md')], [writeTo('Edit', 'docs/api.html')], [writeTo('Write', '.team/notes/a.json')], [writeTo('Write', 'notes.txt')]]) {
    assert.equal(decide(gradedHandback(entries, NO_CODE_NAMED), {}, tempDir()), null)
  }
  assert.equal(decide(gradedHandback([writeTo('Write', 'src/cart.mjs')], REPORT_WITH('partial', 'the cart endpoint', null)), {}, tempDir()), null)
  const wroteAndReviewed = [writeTo('Write', 'src/cart.mjs'), ...REVIEW_FORMS.tool_result(9)]
  const graded = REPORT_WITH('done', 'the cart endpoint', '9/10 (reviewer, 0 fix rounds)')
  assert.equal(decide(gradedHandback(wroteAndReviewed, graded), {}, tempDir()), null, 'a graded REPORT is not this rule')
})

// wrong implementation: the pass mark and the item minimum read off the Changed line alone, so a low grade passes once that line names no code
test('a done REPORT whose Changed line hides its code is held to the marks of the mode; one that wrote no code is held to the truth alone', () => {
  const wrote = writeTo('Write', 'src/cart.mjs')
  const hidden = quality => REPORT_WITH('done', 'the cart endpoint', `${quality}/10 (reviewer, 2 fix rounds)`)
  const lowItem = [reviewerCall, resultOf(`${gradeSaid(8)}  errors: 5 — swallowed\n`)]
  assert.match(decide(gradedHandback([wrote, ...REVIEW_FORMS.tool_result(7)], hidden(7)), {}, tempDir()), /under the pass mark \(8\/10\)/)
  assert.match(decide(gradedHandback([wrote, ...lowItem], hidden(8)), {}, tempDir()), /scored errors 5\/10/)
  assert.equal(decide(gradedHandback(REVIEW_FORMS.tool_result(7), hidden(7)), {}, tempDir()), null, 'no code, so no pass mark')
  assert.equal(decide(gradedHandback(lowItem, hidden(8)), {}, tempDir()), null, 'no code, so no item minimum')
})

// wrong implementation: a damaged row read as no code written, so a true 7 passes as done; or as a refusal of its own, so work graded over the marks cannot
// be handed back
test('beside a damaged row nobody can tell whether code was written, so a grade is held to the marks of the mode', () => {
  const graded = quality => REPORT_WITH('done', 'the cart endpoint', `${quality}/10 (reviewer, 2 fix rounds)`)
  const lowItem = [reviewerCall, resultOf(`${gradeSaid(8)}  errors: 5 — swallowed\n`)]
  const damaged = '{"type":"assist'
  const said = (rows, quality) => check(gradedHandback([damaged, ...rows], graded(quality)), {}, tempDir())
  assert.match(said(REVIEW_FORMS.tool_result(7), 7).reason ?? 'allowed', /under the pass mark \(8\/10\)/)
  assert.match(said(lowItem, 8).reason ?? 'allowed', /scored errors 5\/10/)
  assert.deepEqual(said(REVIEW_FORMS.tool_result(9), 9), { reason: null, notice: null })
  const noGrade = check(gradedHandback([damaged, readCall], NO_CODE_NAMED), {}, tempDir())
  assert.equal(noGrade.reason, null, 'with no grade it goes through')
  assert.match(noGrade.notice, /could not read the section's transcript/)
})

// wrong implementation: "unblocked, done" read as blocked, an honest way out, so nothing of the REPORT is checked
test('a done REPORT whose Status line only denies the honest words is checked like any other', () => {
  for (const status of ['unblocked, done', 'not blocked, done', 'no longer blocked, done']) {
    const reason = decide(gradedHandback([readCall], REPORT_WITH(status, 'src/api.mjs', '9/10 (reviewer)')), {}, tempDir())
    assert.match(reason ?? 'allowed', /no reviewer call/, status)
  }
})

// wrong implementation: a grade after n/a taken as the grade, so any count of a docs job passes for one; or the same refusal as for no grade at all, which
// sends a section that has its grade to run the reviewer again
test('a grade that stands behind n/a on the Quality line is refused, and the reason says to put it first', () => {
  const FIRST = /put the reviewer's grade first on the Quality line/
  const wroteCart = writeTo('Write', 'src/cart.mjs')
  for (const [rows, changed] of [[[], 'src/api.mjs'], [[wroteCart], 'the cart endpoint']]) {
    const reasonOf = quality => decide(gradedHandback([...rows, ...REVIEW_FORMS.tool_result(9)], REPORT_WITH('done', changed, quality)), {}, tempDir())
    assert.match(reasonOf('n/a for docs, code 9/10') ?? 'allowed', FIRST, changed)
    assert.match(reasonOf('n/a for docs, code 9/10') ?? 'allowed', /no reviewer grade/, changed)
    assert.doesNotMatch(reasonOf('n/a (small change)'), FIRST, changed)
    assert.equal(reasonOf('9/10 (code; n/a for docs)'), null, `${changed}: the grade first passes`)
  }
  const docsOnly = REPORT_WITH('done', 'README.md', 'n/a (docs only; 10/10 links resolve)')
  assert.equal(decide(gradedHandback([readCall], docsOnly), {}, tempDir()), null, 'work that needs no grade')
})

// wrong implementation: the REPORT cut at the first fence line in it, so a hand-back with a true grade is refused for having none
test('a REPORT in a code fence that holds a fenced log keeps the Quality line under the log', () => {
  const fenced = [
    '```', '## REPORT · backend · 2026-10-25 10:00', 'Status: done', 'Changed: src/api.mjs', 'Tests: 1 ran', '```text', 'ok 1', '```',
    'Quality: 9/10 (reviewer)', '```', '',
  ].join('\n')
  assert.equal(decide(gradedHandback(REVIEW_FORMS.tool_result(9), fenced), {}, tempDir()), null)
  assert.match(decide(gradedHandback(REVIEW_FORMS.tool_result(6), fenced), {}, tempDir()) ?? 'allowed', /the reviewer said 6\/10/)
})

test('a transcript that cannot be read leaves a no-code REPORT through with the unread notice, never a refusal', () => {
  const e = { ...handbackIn(projectWith(null), NO_CODE_NAMED), agent_id: 'gone', session_id: 'sid-9', transcript_path: join(tempDir(), 'sid-9.jsonl') }
  const verdict = check(e, {}, tempDir())
  assert.equal(verdict.reason, null)
  assert.match(verdict.notice, /could not read the section's transcript/)
})
