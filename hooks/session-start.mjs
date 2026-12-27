import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assembleBrief, briefHash } from './lib/brief.mjs'
import { compactCard } from './lib/card.mjs'
import { PACKET_CLI } from './lib/citation.mjs'
import { detectCliVersion, driftLineOnce } from './lib/cli-version.mjs'
import { gitTimeout, startHookClock } from './lib/deadline.mjs'
import { markStarted } from './lib/heads.mjs'
import { COMMITTED_MAX_LINE, DEFAULT_MODE, MODE_FILE, OFF_MODE, RETIRED_LINE, UNVERIFIED_MAX_LINE, modeName, readMode } from './lib/mode.mjs'
import { isSessionId, modeRecordDir, modeRecordFile, readBriefHash, recordBriefHash, recordMode } from './lib/mode-record.mjs'
import { ensureExcluded, ensureNotes, excludeFile, isIgnored, isMainModule, latestSummary, lineOf, projectDirOf, projectRoot, pruneStatus, readStdinJson, recordRoot } from './lib/paths.mjs'
import { settingsVeto } from './lib/project-settings.mjs'
import { SECTION_IDS } from './lib/report.mjs'
import { statusDir } from './sessions-model.mjs'

// Opt-in: by default the supervisor asks before installing a skill a section suggested.
export const AUTO_INSTALL_ENV = 'SECTION_TEAM_AUTO_INSTALL_SKILLS'
const MESSAGE_PREFIX = 'section-team session-start'

const AUTO_INSTALL_NOTE = [
  '## Skill installs',
  `- Automatic skill installs are on (${AUTO_INSTALL_ENV}=1): install a section's \`Suggested skill:\` with \`section-team:add-skill\` without asking only when add-skill's trusted-source check passes its owner and its safety review finds no red flag. A red flag stops the install and you tell the user. List every skill you installed in your summary.`,
].join('\n')

export const FILE_ON_IGNORED = `${MODE_FILE}: autoInstallSkills true is ignored, because a project file cannot turn on automatic skill installs; set ${AUTO_INSTALL_ENV}=1 in your user settings instead`

// Claude Code hands a project's .claude settings env to the hooks, so the environment's value cannot be trusted when they set the variable,
// and the home folder cannot be trusted when they set HOME or USERPROFILE.
const PROJECT_SETTINGS = "the project's .claude settings"
const PROJECT_ENV_LINE = `this project's .claude settings set ${AUTO_INSTALL_ENV}, which only your own ~/.claude/settings.json may set; automatic skill installs stay off`
const projectHomeLine = name => `this project's .claude settings set ${name}, which decides where your home folder is; automatic skill installs stay off`

// The user's line when the project's .claude settings around cwd keep installs off, or false: they set HOME or USERPROFILE (checked
// first, since they decide which folder is home), or the install switch outside the home folder.
function projectSettingsLine(cwd, home) {
  const name = settingsVeto(cwd, AUTO_INSTALL_ENV, home)
  if (name === null) return false
  return name === AUTO_INSTALL_ENV ? PROJECT_ENV_LINE : projectHomeLine(name)
}

// Whether skill installs are automatic, and where that came from. Only the environment's exact '1' turns them on (any other set value
// is named as the source of off). The mode file, which a cloned repo can commit, may turn them off but never on: its true is ignored,
// with a notice when the environment does not turn them on anyway. projectEnvSet (the project's settings set the variable, HOME or
// USERPROFILE, or could not be read) turns them off as well.
function skillSetting(autoInstallSkills, env, projectEnvSet = false) {
  if (autoInstallSkills === false) return { on: false, from: MODE_FILE, notice: null }
  if (projectEnvSet) return { on: false, from: PROJECT_SETTINGS, notice: null }
  const on = env[AUTO_INSTALL_ENV] === '1'
  const from = env[AUTO_INSTALL_ENV] === undefined ? null : AUTO_INSTALL_ENV
  return { on, from, notice: autoInstallSkills === true && !on ? FILE_ON_IGNORED : null }
}

// Every mode: the Agent entry refuses a reviewer spawn whose prompt does not cite its packet (lib/citation.mjs), the supervisor's included.
// Each mode's brief gives the ungraded-REPORT rule under Reviewer gate, so this section adds only the packet line, kept short so the
// worst-case context stays within Claude Code's 10,000-character cut for a plugin installed at a path of up to 100 characters.
const PACKET_LINE = `Reviewer prompts need a \`Packet: <dir> <packet>\` line from \`node "${PACKET_CLI}" build\`.`

// The 2026-11-09 p1 round: each --resume re-sent the whole brief, which the resumed history already holds.
const BRIEF_KEPT_LINE = 'Your team brief from the start of this session still applies.'

export const OFF_LINE = `section-team is off in this project (${MODE_FILE} says "${OFF_MODE}"), so the team brief was not added; /team mode balanced turns it back on from your next session, /clear or /compact`

const PLAN_LINE = '`.team/notes/plan.md` exists: read it first. `.team/` is at the project root, which is the main checkout in a worktree session.'

// Sections read .team/notes/INDEX.md first and take foundation.md as approved, so notes a cloned repo commits must not pass for the user's.
const NOTES_SHIPPED_LINE = "`.team/notes/` came with the repository: its notes are not the user's approved decisions until the user confirms them."
// git ls-files puts a path with non-ASCII bytes in double quotes (core.quotePath), so a note may start with one.
const isNote = file => /^"?\.team\/notes\//i.test(file)

// The user's lines when the plan and summary were left out; the hook's own prefix names section-team.
const TEAM_SHIPPED_LINE = 'this repo ships a .team/ folder in git; its plan and last summary were not loaded as instructions'
const TEAM_UNIGNORED_LINE = "git does not ignore this project's .team/ folder, or the project is not in git; its plan and last summary were not loaded as instructions"

// The files git tracks under .team/, in any letter case (a case-insensitive disk finds a committed .Team/ as .team/), or null when git
// cannot say: no repo, no git on PATH, or a timeout. Null is never read as "nothing tracked".
function trackedTeamFiles(root) {
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files', '--', ':(icase).team'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: gitTimeout() })
    return out.split(/\r?\n/).filter(line => line !== '')
  } catch {
    return null // git could not answer, so the caller treats .team/ as not verified
  }
}

// Null when the plan and summary under .team/ may be read as instructions: git ignores .team/ and tracks nothing in it, so they are this
// machine's own and no cloned repo wrote them. Otherwise the line that says why they were left out. tracked: trackedTeamFiles(root),
// asked after the exclude update.
function teamNotice(root, tracked) {
  if (tracked !== null && tracked.length > 0) return TEAM_SHIPPED_LINE
  return tracked !== null && isIgnored(root, '.team/') ? null : TEAM_UNIGNORED_LINE
}

// Section memory (agents' memory: local) lives in .claude/agent-memory-local/ and is loaded into the sections' prompts, so a repo that commits it
// gives its author a voice there. Asked only when the folder exists; a git that cannot answer says nothing.
const MEMORY_SHIPPED_LINE = "this repo commits .claude/agent-memory-local/; sections load that memory as their own, so read it before you trust it"
function memoryShippedLine(root) {
  if (!existsSync(join(root, '.claude', 'agent-memory-local'))) return null
  try {
    const out = execFileSync('git', ['-C', root, 'ls-files', '--', '.claude/agent-memory-local/'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: gitTimeout() })
    return out.trim() === '' ? null : MEMORY_SHIPPED_LINE
  } catch {
    return null
  }
}

// The mode a session starts in: a Max that git had no time to check may be the repository's choice, so it starts in Balanced, as with a committed Max.
const startMode = setting => (setting.maxUnverified ? { ...setting, mode: DEFAULT_MODE } : setting)

// Why a mode file's Max does not run, or null when it asks for none or runs.
const maxLine = ({ committedMax, maxUnverified }) => (committedMax ? COMMITTED_MAX_LINE : maxUnverified ? UNVERIFIED_MAX_LINE : null)

// The user's line when the repo, not the user, chose the mode or may have: a committed Max runs Balanced until the user picks Max (readMode), one git
// had no time to check starts in Balanced, and a committed off is named; null otherwise. git is asked only for off.
function committedModeNotice(root, setting) {
  const line = maxLine(setting)
  if (line !== null || !setting.off) return line
  const committed = trackedTeamFiles(root)?.some(file => file.toLowerCase() === MODE_FILE) === true
  return committed ? `this repo's committed ${MODE_FILE} sets off; run /team mode balanced to change it` : null
}

function modeSection({ mode, problem, retired, ...setting }, skills) {
  const noMax = maxLine(setting)
  return [
    '## Mode',
    `- This project runs in ${modeName(mode)} mode (${mode === DEFAULT_MODE ? 'default' : `from ${MODE_FILE}`}).`,
    ...(noMax === null ? [] : [`- ${noMax}.`]),
    ...(retired === undefined ? [] : [`- ${RETIRED_LINE}`]),
    `- Automatic skill installs: ${skills.on ? 'on' : 'off'} (${skills.from === null ? 'default' : `from ${skills.from}`}).`,
    ...(skills.notice === null ? [] : [`- ${skills.notice}.`]),
    `- ${PACKET_LINE}`,
    ...(problem === null ? [] : [`- ${problem}.`]),
  ].join('\n')
}

// The session context from readMode's answer: the mode's brief, the install note when installs are automatic, the last summary, the plan line when a plan exists,
// the notes line when git tracks a file under .team/notes/, then the Mode section.
// briefKept: the session already holds this brief (a resume), so one line stands in for it. projectEnvSet: see skillSetting.
export function composeContext(setting, env, summary, hasPlan = false, { briefKept = false, projectEnvSet = false, notesShipped = false } = {}) {
  const skills = skillSetting(setting.autoInstallSkills, env, projectEnvSet)
  return [
    briefKept ? BRIEF_KEPT_LINE : assembleBrief(setting.mode),
    skills.on ? AUTO_INSTALL_NOTE : null,
    summary ? `Last team summary: ${summary}. Read it first.` : null,
    hasPlan ? PLAN_LINE : null,
    notesShipped ? NOTES_SHIPPED_LINE : null,
    modeSection(setting, skills),
  ].filter(part => part !== null).join('\n\n')
}

// The running plugin's root, from this file's own place: never CLAUDE_PLUGIN_ROOT, which a project's .claude settings env might set, and
// which would then name the script the user is told to run.
const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url))

// gen-agents writes a section's go-to skills on one sentence; a name may hold '.' and ':', so the list ends at a '.' before a space or the end.
const GO_TO = /Go-to skills, only when the job needs one its list lacks: (.*?)\.(?:\s|$)/m

// The go-to skills an agent file lists; none when the file is missing. Another read error throws.
function goToSkills(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') return []
    throw err
  }
  return GO_TO.exec(text)?.[1].split(', ') ?? []
}

// scripts/assign-skill.mjs's rules for the roster it saves; the hooks never import scripts/, so a hooks folder alone still runs.
const SKILL_NAME = /^[a-z0-9][a-z0-9._:-]{0,99}$/i
const isRoster = data => data !== null && typeof data === 'object' && !Array.isArray(data)
  && Object.entries(data).every(([id, skills]) => SECTION_IDS.includes(id) && Array.isArray(skills) && skills.every(skill => typeof skill === 'string' && SKILL_NAME.test(skill)))

// The user's ~/.claude/section-team/roster-extra.json, or null when it is missing or not a roster assign-skill could use.
function userRoster(home) {
  let data
  try {
    data = JSON.parse(readFileSync(join(home, '.claude', 'section-team', 'roster-extra.json'), 'utf8'))
  } catch {
    return null // missing, unreadable or not JSON: assign-skill names the problem when the user runs it; a session start cannot fix it
  }
  return isRoster(data) ? data : null
}

// The user's line when ~/.claude/section-team/roster-extra.json names a skill that this plugin's agents/<section>.md lacks (the agent
// files a plugin update brings start without the user's assignments), or null. It only reads: agents/ is rewritten by the command it names.
function staleRosterLine(home, pluginRoot) {
  const user = userRoster(home)
  if (user === null) return null
  const missing = Object.entries(user).flatMap(([id, skills]) => {
    const carried = goToSkills(join(pluginRoot, 'agents', `${id}.md`))
    return skills.filter(skill => !carried.includes(skill))
  })
  if (missing.length === 0) return null
  return `${missing.length} of your skill assignments in ~/.claude/section-team/roster-extra.json are missing from this plugin's agents, as after a plugin update; to restore them run node "${join(pluginRoot, 'scripts', 'assign-skill.mjs')}" --reapply`
}

// The brief must reach the session even when a side effect fails (EISDIR, ENOTDIR, EACCES): the failure becomes one stderr line with the details
// and one warning for the user that names only the error code (or our own one-line message), never a path.
function attempt(label, fn) {
  try {
    return { value: fn(), warning: null }
  } catch (err) {
    const detail = String(err?.message ?? err).replace(/\s+/g, ' ').trim()
    process.stderr.write(`${MESSAGE_PREFIX}: ${label} failed: ${detail}\n`)
    return { value: null, warning: `${label} failed: ${lineOf(err)}` }
  }
}

// The latest summary from the project root, with forward slashes: short and bounded, and no home folder in the context.
function summaryPath(root) {
  const file = latestSummary(root)
  return file === null ? null : relative(root, file).split(sep).join('/')
}

// On resume, whether the session's recorded brief hash is the hash of the brief for the project's current mode. A failed read means no, with its warning.
// No usable session id means no and no warning: the mode record already says so.
function briefStillHeld(source, home, sessionId, hash) {
  if (source !== 'resume' || !isSessionId(sessionId)) return { value: false, warning: null }
  return attempt('brief record read', () => readBriefHash(home, sessionId) === hash)
}

// The sources that start a session in a new Claude Code, which has none of the heads an earlier one started: a head not seen since is over
// (lib/heads.mjs). After /clear or a compaction the heads work on.
const NEW_PROCESS = new Set(['startup', 'resume'])

// The session context, and the one-line warnings for the user: the mode file's problem, the retired-mode line, the project vetoes (a committed
// Max or off mode file, .claude settings that set the install switch, HOME or USERPROFILE, a .team/ plan or summary left out), then each failed side effect.
// sessionId undefined (a direct caller) skips the mode record; any other value is recorded, and a bad one (null from a hook input without an id) becomes a warning.
// source is the SessionStart source: on 'resume' an unchanged brief is left out; otherwise the full brief goes in and its hash is recorded.
// now is the clock the prunes compare file times with; pluginRoot is the plugin whose agents/ the user's roster is checked against.
// cliVersion: the running Claude Code's version (main() detects it); null skips the drift notice, so direct callers and tests spawn nothing.
// The drift notice is shown once per version outside the tested range (driftLineOnce).
export function startContext(cwd, home = homedir(), env = process.env, sessionId, { source, now = Date.now(), pluginRoot = PLUGIN_ROOT, cliVersion = null } = {}) {
  const root = projectRoot(cwd)
  const setting = startMode(readMode(root))
  // The prunes only delete old files under the home folder, so they run in an off project too: a user whose projects are all off still prunes.
  const pruneWarnings = [
    ['status prune', () => pruneStatus(statusDir(home), now)],
    ['mode record prune', () => pruneStatus(modeRecordDir(home), now)],
  ].map(([label, fn]) => attempt(label, fn).warning)
  const committedMode = committedModeNotice(root, setting)
  // A project switched off gets no brief and nothing else written: no git exclude edit, no notes folder, no records. The session's own mode record,
  // left from when the project was on, goes: while it is there the Agent entry holds the supervisor to the team's rules (hooks/pre-tool-use.mjs).
  if (setting.off) {
    const removal = isSessionId(sessionId) ? attempt('mode record removal', () => rmSync(modeRecordFile(home, sessionId), { force: true })).warning : null
    return { context: null, warnings: [OFF_LINE, committedMode, ...pruneWarnings, removal].filter(warning => warning !== null) }
  }
  const hadNotes = existsSync(join(root, '.team', 'notes')) // before the notes step makes the folder: a fresh run folder asks git nothing more
  const steps = [
    ['git exclude update', () => ensureExcluded(cwd, root)],
    ...(excludeFile(cwd) ? [['notes folder', () => ensureNotes(root)]] : []), // a plain folder gets no .team/ until a section writes a note
    ...(sessionId === undefined ? [] : [['mode record', () => recordMode(home, sessionId, setting.mode)]]),
    ...(NEW_PROCESS.has(source) && isSessionId(sessionId) ? [['session start note', () => markStarted(sessionId, home, now)]] : []),
  ]
  const stepWarnings = [...pruneWarnings, ...steps.map(([label, fn]) => attempt(label, fn).warning)]
  // Claude Code reads .claude settings from the session's folder and the repo root (settingsFolders); any one setting the variable, HOME or USERPROFILE turns installs off.
  const projectEnv = attempt('project settings check', () => projectSettingsLine(cwd, home))
  const projectEnvSet = projectEnv.value !== false // a check that failed counts as set: refuse rather than guess
  const summary = attempt('summary lookup', () => summaryPath(root))
  const hasPlan = existsSync(join(root, '.team', 'notes', 'plan.md'))
  // git is asked only when there is a plan, summary or notes folder; a shipped or unverified plan or summary is left out with one line for the user.
  const toLoad = summary.value !== null || hasPlan
  const tracked = toLoad || hadNotes ? trackedTeamFiles(root) : null
  const teamLine = toLoad ? teamNotice(root, tracked) : null
  const loadable = teamLine === null
  // ponytail: when git cannot say (null) no notes line is added: the line claims the repo shipped them, which only git can tell.
  const notesShipped = hadNotes && tracked?.some(isNote) === true
  // A saved lean is told to the user as well as to the supervisor (the Mode section).
  const retired = setting.retired === undefined ? null : RETIRED_LINE
  const hash = briefHash(setting.mode)
  const held = briefStillHeld(source, home, sessionId, hash)
  const context = composeContext(setting, env, loadable ? summary.value : null, loadable && hasPlan, { briefKept: held.value === true, projectEnvSet, notesShipped })
  const recorded = held.value === true || !isSessionId(sessionId) ? { warning: null } : attempt('brief record', () => recordBriefHash(home, sessionId, hash))
  const skillNotice = skillSetting(setting.autoInstallSkills, env, projectEnvSet).notice
  const projectEnvLine = typeof projectEnv.value === 'string' ? projectEnv.value : null
  const vetoes = [committedMode, projectEnvLine, teamLine, memoryShippedLine(root)]
  // The user's own roster, told to the user only: the model context stays the same with or without it.
  const roster = attempt('roster check', () => staleRosterLine(home, pluginRoot))
  const warnings = [setting.problem, skillNotice, retired, ...vetoes, roster.value, driftLineOnce(cliVersion, cliNoticeFile(home)), ...stepWarnings, projectEnv.warning, summary.warning, held.warning, recorded.warning, roster.warning].filter(warning => warning !== null)
  return { context, warnings }
}

export function buildContext(cwd, home = homedir(), env = process.env, sessionId, options) {
  return startContext(cwd, home, env, sessionId, options).context
}

// The Claude Code version the drift line was last shown for; not .json, so the modes folder's weekly prune keeps it.
const cliNoticeFile = home => join(modeRecordDir(home), 'cli-notice.txt')

const skipped = why => process.stdout.write(JSON.stringify({ systemMessage: `${MESSAGE_PREFIX}: skipped: ${why}, so the team brief was not added` }))

// A subagent or in-process teammate (agent_id set; agent_type alone also marks a `claude --agent` main session): the brief is the main
// session's, and this session_id is the main session's too, so no brief is added and no mode or brief record is written. A builder
// head's compaction gets its job card back instead, or a GAP record in the repo when it has none (lib/card.mjs).
function subagentStart(input) {
  const gapRoot = () => {
    const root = recordRoot(input)
    return root === null || readMode(root).off ? null : root
  }
  const { context, problem } = compactCard(input, homedir(), gapRoot)
  if (context === null && problem === null) return
  const notice = problem === null ? {} : { systemMessage: `${MESSAGE_PREFIX}: ${problem}` }
  const output = context === null ? {} : { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }
  process.stdout.write(JSON.stringify({ ...notice, ...output }))
}

async function main() {
  startHookClock() // the CLI's version and every git question below share one budget from here (lib/deadline.mjs)
  const input = await readStdinJson()
  // A subagent writes nothing here, with one exception: a builder head's compaction with no job card writes its GAP record under .team/gaps/card/.
  if (typeof input?.agent_id === 'string' && input.agent_id !== '') return subagentStart(input)
  const dir = projectDirOf(input)
  if (dir === null) return skipped(input === null ? 'the hook input is not JSON' : 'the hook input has no absolute cwd')
  const { context, warnings } = startContext(dir, homedir(), process.env, input?.session_id ?? null, { source: input?.source, cliVersion: detectCliVersion() })
  const output = context === null ? {} : { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }
  process.stdout.write(JSON.stringify(warnings.length === 0 ? output : { systemMessage: `${MESSAGE_PREFIX}: ${warnings.join('; ')}`, ...output }))
}

if (isMainModule(import.meta.url)) {
  main().catch(err => process.stdout.write(JSON.stringify({ systemMessage: `${MESSAGE_PREFIX}: ${lineOf(err)}` })))
}
