// The modes a team can run in, cheapest first.
export const MODES = Object.freeze(['balanced', 'max'])

// The mode removed in 0.3.0: a saved one runs as Balanced and says so at session start.
export const RETIRED_MODE = 'lean'
// The mode to run for one a project or a session record saved: a retired mode runs as Balanced; null stays null.
export const activeMode = mode => (mode === RETIRED_MODE ? DEFAULT_MODE : mode)
export const RETIRED_LINE = 'Lean was removed in 0.3.0; this project runs Balanced until you pick a mode.'

// The mode used when no mode file says otherwise.
export const DEFAULT_MODE = 'balanced'

// The per-project off switch, saved as a mode but not one of MODES: it reads as Balanced plus off: true, so a hook that does not
// check the flag still runs Balanced. Session start adds no brief for it; the change applies from the next session.
export const OFF_MODE = 'off'

// The review gate settings for each mode, keyed in MODES order.
export const GATES = Object.freeze({
  balanced: Object.freeze({ passOverall: 8, minItem: 6, fixRounds: 2, reviewerModel: null, nearMiss: false }),
  max: Object.freeze({ passOverall: 9, minItem: 7, fixRounds: 2, reviewerModel: null, nearMiss: false, gradeAll: true }),
})

// The picker label for each mode: rough usage against plain Claude Code. Balanced rounds round nx: v0.6.0-rc.1 over solo on h8-h10
// with the three tasks (small, single-area, multi-area) weighted equally, 7.26x (7.5x with h8 from v0.5.1, which routes it as 0.6.0 does,
// the direct tier reverted); a multi-area task alone ran 12.40x on the release candidate and 14.17x on 0.5.1, hence the scoped label.
// Max is about 10x, measured on 0.3.0 and later in rounds p1 and hq; not re-measured for 0.6.0, which changes Max too (see the changelog).
export const MODE_LABELS = Object.freeze({
  balanced: 'Balanced · ~7× avg, 12–14× multi-area',
  max: 'Max · ~10× usage',
})

// Where a project keeps its mode, relative to the project root.
export const MODE_FILE = '.team/mode.json'
export const NOT_FOLDER = '.team is not a folder'
const codeOf = err => err?.code ?? 'unknown error'

// Node's fs, loaded on first use: the board UI imports this module where Node APIs do not exist and never calls readMode or writeMode.
const nodeFs = () => process.getBuiltinModule('node:fs')

// The problem line goes into the session brief, so only a short plain word from the file is shown.
const shown = value => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(value) ? `"${value}"` : '(not shown)')

const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

// Windows editors may start a file with a byte order mark, which JSON.parse rejects.
const withoutBom = text => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

// No mode file: the default mode, nothing to report.
const noFile = () => ({ mode: DEFAULT_MODE, autoInstallSkills: null, problem: null, modeUsable: true })

// The clause after an unusable mode's reason. A caller that keeps another mode (a session mid-way) passes its own.
const BALANCED_ENDING = 'so Balanced is used'

// The file's mode cannot be used, so Balanced stands in until the file is fixed.
export const balancedBecause = (reason, ending = BALANCED_ENDING) => ({
  mode: DEFAULT_MODE,
  autoInstallSkills: null,
  problem: `${MODE_FILE}: ${reason}, ${ending}`,
  modeUsable: false,
})

function modeOf(data, ending) {
  if (data.mode === undefined) return { mode: DEFAULT_MODE, fault: null }
  if (MODES.includes(data.mode)) return { mode: data.mode, fault: null }
  if (data.mode === RETIRED_MODE) return { mode: DEFAULT_MODE, fault: null, retired: RETIRED_MODE }
  if (data.mode === OFF_MODE) return { mode: DEFAULT_MODE, fault: null, off: true }
  return { mode: DEFAULT_MODE, fault: `unknown mode ${shown(data.mode)}, ${ending}` }
}

function skillsOf(data) {
  const value = data.autoInstallSkills
  if (value === undefined) return { autoInstallSkills: null, fault: null }
  if (typeof value === 'boolean') return { autoInstallSkills: value, fault: null }
  return { autoInstallSkills: null, fault: 'autoInstallSkills must be true or false, so it is ignored' }
}

// The mode, the skill setting, one problem line (or null) and modeUsable from the text of a mode file (null when there is no file);
// a saved lean also gives retired: 'lean' and runs as Balanced with modeUsable true.
// modeUsable is false when the file's mode could not be used (bad JSON, not an object, an unknown mode), so Balanced is a stand-in;
// a bad autoInstallSkills alone leaves it true. ending replaces "so Balanced is used" after an unusable mode's reason.
// Never throws for any file text; a value that is not a string or null throws a TypeError.
export function parseModeFile(text, ending = BALANCED_ENDING) {
  if (text === null) return noFile()
  if (typeof text !== 'string') throw new TypeError('parseModeFile takes the file text or null')
  const json = withoutBom(text)
  let data
  try {
    data = JSON.parse(json)
  } catch {
    return balancedBecause('not valid JSON', ending)
  }
  if (!isPlainObject(data)) return balancedBecause('not a JSON object', ending)
  const { mode, fault: modeFault, retired, off } = modeOf(data, ending)
  const { autoInstallSkills, fault: skillsFault } = skillsOf(data)
  const faults = [modeFault, skillsFault].filter(fault => fault !== null)
  const problem = faults.length === 0 ? null : `${MODE_FILE}: ${faults.join('; ')}`
  return { mode, autoInstallSkills, problem, modeUsable: modeFault === null, ...(retired === undefined ? {} : { retired }), ...(off ? { off } : {}) }
}

// Throws one plain line unless mode is one of MODES.
export function assertMode(mode, pick = 'pick balanced or max') {
  if (mode === RETIRED_MODE) throw new Error(`unknown mode "lean": Lean was removed in 0.3.0, ${pick}`)
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${shown(mode)}: ${pick}`)
}

// Throws one plain line unless mode is one a project can save: one of MODES, or off.
export function assertSavable(mode) {
  if (mode !== OFF_MODE) assertMode(mode, 'pick balanced, max or off')
}

// The display name of a mode: 'max' → 'Max'. Throws on an unknown mode.
export function modeName(mode) {
  assertSavable(mode)
  return mode[0].toUpperCase() + mode.slice(1)
}

// The text to save for a mode (or off): compact JSON that keeps a valid autoInstallSkills from the previous text. Throws on an unknown mode.
export function serializeMode(previousText, mode) {
  assertSavable(mode)
  const { autoInstallSkills } = parseModeFile(previousText)
  return JSON.stringify(autoInstallSkills === null ? { mode } : { mode, autoInstallSkills })
}

const teamDir = root => `${root}/.team`
const modeFile = root => `${teamDir(root)}/mode.json`

// Whether .team exists as something other than a folder (Windows reports a path under a file as ENOENT, so the error code cannot tell).
const teamIsNotFolder = root => {
  const info = nodeFs().statSync(teamDir(root), { throwIfNoEntry: false })
  return info !== undefined && !info.isDirectory()
}

export const readReason = err => (err?.code === 'ENOTDIR' ? NOT_FOLDER : `could not be read (${codeOf(err)})`)

function whenFileMissing(root, ending) {
  try {
    return teamIsNotFolder(root) ? balancedBecause(NOT_FOLDER, ending) : noFile()
  } catch (err) {
    return balancedBecause(readReason(err), ending)
  }
}

// A mode file git tracks came with the repository, so its Max is the repo's choice, not the user's: it runs as Balanced (with
// committedMax: true) until the user picks Max with /team mode in this clone, which saves CHOICE_FILE beside it. A choice file git
// tracks came with the repository too, so it does not count.
export const CHOICE_FILE = '.team/mode-choice.json'
export const COMMITTED_MAX_LINE = `this repo's committed ${MODE_FILE} asks for Max (about 10× usage), so section-team runs Balanced; run /team mode max to choose Max yourself`
// Session start's line for a Max git had no time to check (maxUnverified): it starts in Balanced, and the prompt hook, which reads the mode again
// on every prompt, tells of the change to Max.
export const UNVERIFIED_MAX_LINE = `git did not say in time whether this repo committed ${MODE_FILE}, which asks for Max (about 10× usage), so this session starts in Balanced; it moves to Max at a later prompt if git shows the file is your own`

// The paths among names (matched in any letter case) that git tracks under root, lower-cased; none outside git or when git cannot answer, null
// when it ran out of time, which says nothing about them.
// This module imports nothing (the board loads it), so a hook's git clock reaches it through globalThis, where deadline.mjs registers gitTimeout;
// without one the call keeps deadline.mjs's GIT_CALL_CAP_MS, 5000 here.
function trackedOf(root, names) {
  try {
    const run = process.getBuiltinModule('node:child_process').execFileSync
    const out = run('git', ['-C', root, 'ls-files', '--', ...names.map(name => `:(icase)${name}`)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: globalThis[Symbol.for('section-team.gitTimeout')]?.() ?? 5000, windowsHide: true })
    return out.split(/\r?\n/).filter(Boolean).map(path => path.toLowerCase())
  } catch (err) {
    return err?.code === 'ETIMEDOUT' ? null : [] // outside git the mode file is the user's own
  }
}

// Whether the user's own choice file says max.
function choseMax(root) {
  try {
    return JSON.parse(withoutBom(nodeFs().readFileSync(`${root}/${CHOICE_FILE}`, 'utf8')))?.mode === 'max'
  } catch {
    return false
  }
}

// A Max setting, or Balanced with committedMax when the repo committed that Max and the user has not chosen it. One git call; when it ran out of
// time the Max stays, with maxUnverified: true. A hand-back is then judged by Max's gate, the stricter one, and session start does not take the Max.
function userMax(root, setting) {
  const tracked = trackedOf(root, [MODE_FILE, CHOICE_FILE])
  if (tracked === null) return { ...setting, maxUnverified: true }
  if (!tracked.includes(MODE_FILE) || (!tracked.includes(CHOICE_FILE) && choseMax(root))) return setting
  return { ...setting, mode: DEFAULT_MODE, committedMax: true }
}

// parseModeFile's answer for a project root (ending as there), with a committed Max run as Balanced (userMax); an unreadable file or a
// .team that is not a folder also gives modeUsable false. Never throws and never creates anything.
export function readMode(root, ending = BALANCED_ENDING) {
  let text
  try {
    text = nodeFs().readFileSync(modeFile(root), 'utf8')
  } catch (err) {
    return err?.code === 'ENOENT' ? whenFileMissing(root, ending) : balancedBecause(readReason(err), ending)
  }
  const setting = parseModeFile(text, ending)
  return setting.mode === 'max' ? userMax(root, setting) : setting
}

const saveError = (reason, cause) => new Error(`could not save ${MODE_FILE}: ${reason}`, cause === undefined ? undefined : { cause })

function assertTeamFolder(root) {
  let blocked
  try {
    blocked = teamIsNotFolder(root)
  } catch (err) {
    throw saveError(codeOf(err), err)
  }
  if (blocked) throw saveError(NOT_FOLDER)
}

function readPreviousText(file) {
  try {
    return nodeFs().readFileSync(file, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') return null
    throw saveError(codeOf(err), err)
  }
}

function replaceFile(dir, file, text) {
  const fs = nodeFs()
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(tmp, file)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // The save error is the one reported; a left-over .tmp file is harmless.
    }
    throw saveError(codeOf(err), err)
  }
}

// Saves the mode to .team/mode.json (keeping the skill setting) through a temp file in the same folder. Throws one plain line on failure; undefined on success.
export function writeMode(root, mode) {
  assertSavable(mode)
  assertTeamFolder(root)
  const file = modeFile(root)
  replaceFile(teamDir(root), file, serializeMode(readPreviousText(file), mode))
}
