import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gitEnv } from '../../hooks/lib/digest.mjs'
import { groupFor, timeGroup } from './hook-run.mjs'
import { ST_KEY } from './record.mjs'

// The events the harness replays: what each hook is sent, and the project, transcripts and job card behind it.

export const ST_SOURCE = `plugin:${ST_KEY}`
export const BUILDER = 'section-team:docs'
const NO_BUILDER = { agent_id: 'hook-latency-agent', agent_type: 'general-purpose' }
const HANDBACK_TOOL = 'SubagentHandback'
const SCRATCH_FILES = 50
const GIT_LIMIT_MS = 120_000 // only ends a git that hangs: on a busy computer staging the files can take many seconds
const CHANGED_DOC = 'docs/page-01.md'
const COMMIT_DATE = '1767225600 +0000' // 2026-01-01 00:00 UTC, so the commit has one id on every computer
const COMMITTER = { NAME: 'Hook Latency', EMAIL: 'hook-latency@example.invalid', DATE: COMMIT_DATE }
const JOB = 'J-20260101T000000Z-0000aa'
const PLAN = `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S1 Docs | docs | \`docs/**\` | R1 |

## Numbered requirements
| R | Requirement | Source | Tag | Risk |
|---|---|---|---|---|
| R1 | The first page says two | U1 | local | low |
`
const REPORT = `## REPORT · docs · 2026-01-01 00:00
Status:       done
Job:          Update the first page
Changed:      ${CHANGED_DOC}
Tests:        none
Quality:      n/a (no code)
Coordination: none
Helpers used: none
Skills loaded: none
Problems:     none
Next:         none
Slice: ${JOB}/S1
R1: ${CHANGED_DOC}:1
`
const TOOL_INPUTS = {
  Bash: () => ({ command: 'git status', description: 'Show working tree status' }),
  Edit: cwd => ({ file_path: join(cwd, 'notes.txt'), old_string: 'one', new_string: 'two' }),
  Write: cwd => ({ file_path: join(cwd, 'notes.txt'), content: 'one\n' }),
  Read: cwd => ({ file_path: join(cwd, 'notes.txt') }),
  Grep: cwd => ({ pattern: 'one', path: cwd }),
  // No builder: section-team refuses the second start of one builder, so every call from the second on would be a refused one.
  Agent: () => ({ description: 'Look around', prompt: 'List the files in this folder.', subagent_type: 'general-purpose' }),
}
export const KINDS = Object.keys(TOOL_INPUTS)

const baseInput = (event, { cwd, sessionId, transcript = join(cwd, `${sessionId}.jsonl`) }) => ({
  session_id: sessionId, transcript_path: transcript, cwd, hook_event_name: event, permission_mode: 'default',
})

// What a tool call's PreToolUse or PostToolUse hook is sent.
export function fixtureInput({ event, name, cwd, sessionId }) {
  const input = { ...baseInput(event, { cwd, sessionId }), tool_name: name, tool_input: TOOL_INPUTS[name]?.(cwd) ?? {}, tool_use_id: `toolu_${sessionId}` }
  return event === 'PostToolUse' ? { ...input, tool_response: {} } : input
}

const writeText = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile() === true

// Makes cwd a git repository with one commit of SCRATCH_FILES small files and one page changed since, and returns the commit's tree. Names,
// content, author and dates are fixed and git runs with execHome as its home, so no user setting reaches it: the same commit in every capture.
export function makeScratchProject(cwd, execHome, run) {
  const pages = Array.from({ length: SCRATCH_FILES - 1 }, (_, i) => `docs/page-${String(i + 1).padStart(2, '0')}.md`)
  for (const file of ['notes.txt', ...pages]) writeText(join(cwd, file), `one\n${file}\n`)
  const who = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap(role => Object.entries(COMMITTER).map(([key, value]) => [`GIT_${role}_${key}`, value])))
  const env = { ...gitEnv(), HOME: execHome, USERPROFILE: execHome, GIT_CONFIG_GLOBAL: join(execHome, '.gitconfig'), ...who }
  const git = (...args) => run('git', ['-C', cwd, ...args], { env, timeout: GIT_LIMIT_MS })
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'Scratch project')
  const tree = git('rev-parse', 'HEAD^{tree}').trim()
  writeText(join(cwd, CHANGED_DOC), 'two\n')
  return `git-tree:${tree}`
}

// One run of an entry: the capture's own session, or for an entry with a setup a session and an agent no other run has, so no run finds the
// state of another. Its transcript is then in the execution home, as Claude Code keeps it, so it never shows in the project's own tree.
export function newRun(entry, { cwd, execHome, sessionId }) {
  if (entry.setup === null) return { cwd, execHome, sessionId }
  const own = randomUUID()
  return { cwd, execHome, sessionId: own, agentId: `a${randomBytes(8).toString('hex')}`, transcript: join(execHome, '.claude', 'projects', 'hook-latency', `${own}.jsonl`) }
}

const agentFiles = ({ transcript, sessionId, agentId }) => {
  const base = join(dirname(transcript), sessionId, 'subagents', `agent-${agentId}`)
  return { meta: `${base}.meta.json`, transcript: `${base}.jsonl` }
}
const builderOf = ({ agentId }) => ({ agent_id: agentId, agent_type: BUILDER })
const handbackInput = run => ({ ...builderOf(run), tool_name: HANDBACK_TOOL, tool_input: { message: REPORT }, tool_response: {}, tool_use_id: `toolu_${run.agentId}` })
const stopInput = run => ({ ...builderOf(run), agent_transcript_path: agentFiles(run).transcript, stop_hook_active: false })

// Binds a job card for the docs slice to the run's agent, as section-team does before a builder starts: without one its hand-back record
// makes no tree and no diff, and would read as cheaper than it is. Does nothing for a section-team that has no cards. Returns the files it wrote.
async function bindCard({ cwd, execHome, sessionId, agentId, transcript }, { stRoot, baseTree }) {
  const library = stRoot === null ? null : join(stRoot, 'hooks', 'lib', 'card.mjs')
  if (library === null || !isFile(library)) return []
  const cards = await import(pathToFileURL(library).href)
  const plan = join(cwd, '.team', 'plans', `${JOB}.md`)
  writeText(plan, PLAN)
  const { card } = cards.makeCard(PLAN, `${JOB}/S1`, { baseTree })
  const made = cards.saveMade(execHome, card, cwd)
  cards.bindCard(execHome, { agent_id: agentId, session_id: sessionId, transcript_path: transcript }, { ...card, checkout: cwd })
  return [plan, made, join(cards.cardsDir(execHome), `${agentId}.json`)]
}

// A builder that has written the changed page and ended on its REPORT: its meta file, its transcript and its card. Returns the files.
async function builderSetup(run, timed) {
  const files = agentFiles(run)
  const said = content => ({ type: 'assistant', timestamp: new Date().toISOString(), cwd: run.cwd, message: { role: 'assistant', content: [content] } })
  const rows = [
    { type: 'user', timestamp: new Date().toISOString(), cwd: run.cwd, message: { role: 'user', content: 'Update the first page.' } },
    said({ type: 'tool_use', id: 'toolu_page', name: 'Write', input: { file_path: join(run.cwd, CHANGED_DOC), content: 'two\n' } }),
    { type: 'user', timestamp: new Date().toISOString(), cwd: run.cwd, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_page', content: 'ok' }] } },
    said({ type: 'text', text: REPORT }),
  ]
  writeText(files.meta, JSON.stringify({ agentType: BUILDER, toolUseId: `toolu_${run.agentId}` }))
  writeText(files.transcript, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
  return [files.meta, files.transcript, ...await bindCard(run, timed)]
}

// The same builder after its hand-back: section-team's own hand-back hook has written its record. Null when section-team has no such hook.
async function recordSetup(run, timed) {
  const writer = groupFor(timed.rows.filter(r => r.source === ST_SOURCE), 'PostToolUse', HANDBACK_TOOL).blocking
  if (writer.length === 0) return null
  const made = await builderSetup(run, timed)
  const { perHook } = await timeGroup(writer, { ...baseInput('PostToolUse', run), ...handbackInput(run) }, timed.opts)
  const record = join(run.cwd, '.team', 'records', run.sessionId, `handback-${run.agentId}.json`)
  if (!isFile(record)) {
    const ended = perHook.map(h => `${h.command_id} decided ${h.decision}`).join(', ')
    throw new Error(`SubagentStop:builder:record cannot be timed: section-team's hand-back hook wrote no record (${ended})`)
  }
  return [...made, record]
}

// The per-session events: { key, event, matcher, setup, input }. matcher is what a registration's matcher is held against. setup is null, or
// prepares one run's files before the clock starts and returns their paths, or null when the timed hooks have no such event. input gives
// the event's own fields.
export const SESSION_EVENTS = [
  { key: 'SessionStart:startup', event: 'SessionStart', matcher: 'startup', setup: null, input: () => ({ source: 'startup' }) },
  { key: 'SessionStart:compact', event: 'SessionStart', matcher: 'compact', setup: null, input: () => ({ source: 'compact' }) },
  { key: 'UserPromptSubmit', event: 'UserPromptSubmit', matcher: '', setup: null, input: () => ({ prompt: 'Say hello.' }) },
  { key: 'Stop', event: 'Stop', matcher: '', setup: null, input: () => ({ stop_hook_active: false }) },
  { key: 'SubagentStop', event: 'SubagentStop', matcher: '', setup: null, input: () => ({ stop_hook_active: false }) },
  { key: 'SubagentStart', event: 'SubagentStart', matcher: NO_BUILDER.agent_type, setup: null, input: () => NO_BUILDER },
  { key: 'PreCompact', event: 'PreCompact', matcher: 'auto', setup: null, input: () => ({ ...NO_BUILDER, trigger: 'auto', custom_instructions: '' }) },
  { key: 'PostToolUse:SubagentHandback:builder', event: 'PostToolUse', matcher: HANDBACK_TOOL, setup: builderSetup, input: handbackInput },
  { key: 'SubagentStop:builder:no-record', event: 'SubagentStop', matcher: BUILDER, setup: builderSetup, input: stopInput },
  { key: 'SubagentStop:builder:record', event: 'SubagentStop', matcher: BUILDER, setup: recordSetup, input: stopInput },
]

export const sessionInput = (entry, run) => ({ ...baseInput(entry.event, run), ...entry.input(run) })
