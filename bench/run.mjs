// Runs the section-team benchmark: each task × condition × repetition as a fresh headless session of the CLI the
// preflight pinned, in an empty git repo, with the clean run of clean-run.mjs (model, effort, settings, environment).
// Saves claude's stream-json output (raw.json) per run. Resumable: finished runs are skipped.
// A staged task (stages.mjs) gets each later prompt by --resume in the same session once the stage before ended ok: the run
// keeps raw-s<k>.json, tags the folder stage-<k>, and copies it to <folder>-s<k> after each stage but the last.
// --stages=<n> stops a staged task after stage n.
// A task with a folder in bench/seeds/<task>/ starts from that seed, committed as 'seed' after 'init'.
// Team runs start with empty section memory because every agent since 0.2.0 has `memory: local`: a run's notes stay in its own
// folder, and nothing touches the user's. Older plugin versions are refused (pluginVersionOf).
// max runs start with .team/mode.json set to max (see prepareRun).
// Each attempt is archived, classified and checked as run-attempts.mjs says; evidence is copied into results/<id>/evidence/.
// Usage: node bench/run.mjs --plugin=<absolute path of the worktree at the pinned ref> --tag=mo [--round=mo] [--plugin-ref=<git ref>] --conds=solo,team,max
//          --tasks=h4,h5,h6 --reps=3 [--rerun=<id>,... --reason=<fix commit>] [--sync=<branch> [--redact-email] | --no-sync]
//          [--base-plugin=<absolute path of the base worktree> --base-ref=<git ref>] [--config-dir=<absolute path of the profile>]
//          [id-substring ...]
//        (a round with the base setup, the control arm, loads it from --base-plugin at its own pinned ref; --config-dir runs
//        every setup on that profile as CLAUDE_CONFIG_DIR; BENCH_RUNS names the run folders' root; SECTION_TEAM_LIVE_CHECKOUT
//        names the user's own checkout, required on Windows; SECTION_TEAM_MEMORY_LIMIT_MB, when set, reaches every setup;
//        all of them must match the preflight's pin)
//        (needs results/preflight-<tag>.json and a clean worktree; --conds runs the setups in the order given; the ref is
//        the pin's, and a --plugin-ref that differs is refused)
//        --sync: after every run that finished or stopped, its results and solution folders are committed to <branch> and
//        pushed (cloud-sync.mjs); required off Windows, where the machine can vanish, unless --no-sync says otherwise.
//        The cloud round passes --redact-email with it, in every run, push and preflight command; the scan stays on.
//        exit 1: harness or evidence error; stop and report, do not resume
//        exit 2: the batch stopped (resume to rerun); exit 3: the round stopped (fix the cause as a harness bug first)
//        node bench/run.mjs --restore-memory [--force]   (puts back section memory an older harness moved aside and left there)
import { spawn as nodeSpawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, createWriteStream } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { finished } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { MODE_FILE, serializeMode } from '../hooks/lib/mode.mjs'
import { isMainModule } from '../hooks/lib/paths.mjs'
import {
  LEGACY_PIN_TAG, SECTION_TEAM_VERSION, checkLiveCheckout, checkRoundSettings, checkRunsRoot, childEnv, claudeListing, cleanSettings, commonArgs, initOf, installedPluginKeys,
  liveCheckoutOf, memoryLimitOf, outputMessages, pluginVersionOf, readPin, sha256Of,
} from './clean-run.mjs'
import {
  BatchStop, EvidenceMissing, archiveAttempt, baseOf, classifyEnd, copyEvidence, exitCodeOf, filesAt, finishAttempt, firstLine, nextAttempt, pendingRuns, recordAttempt,
  runInitProblems,
} from './run-attempts.mjs'
import { BRANCH, checkBranch } from './cloud-git.mjs'
import { isAbsolutePath, samePath } from './os-paths.mjs'
import { hiddenSetsOf, isStaged, stageCopyOf, stageCountOf, stagePromptFile } from './stages.mjs'
import { MEMORY_BACKUP, MEMORY_ROOT, renameRetry, required, restoreMessage, restoreSectionMemory, sameVolume } from './section-memory.mjs'

const BENCH = dirname(fileURLToPath(import.meta.url))
const REPO = dirname(BENCH)
// The plugin under test: rounds load it from a worktree checked out at --plugin-ref, by default this tag.
export const DEFAULT_PLUGIN_REF = `v${SECTION_TEAM_VERSION}`
// Benchmark projects live outside this repo: under BENCH_RUNS, else in the user's home folder (forward slashes: run ids
// are joined with '/'). A home with a CLAUDE.md or AGENTS.md in it needs BENCH_RUNS elsewhere (checkRunsRoot).
export const RUNS = (process.env.BENCH_RUNS || join(homedir(), 'bench-runs')).replaceAll('\\', '/')
// A round's results. The command-line tests point BENCH_RESULTS at a temp folder, so they never write into the real one.
export const RESULTS = process.env.BENCH_RESULTS || join(BENCH, 'results')
export const SEEDS = join(BENCH, 'seeds')
export const TASKS = ['easy', 'medium', 'hard']
// Per stage for a two-stage task.
export const TIMEOUT_MIN = { easy: 25, medium: 45, hard: 100, h1: 100, h2: 60, h3: 45, h4: 120, h5: 60, h6: 60, h7: 120, p1: 60, h8: 60, h9: 60, h10: 120, h5p: 60 }
// A task that starts from another task's seed: the pilot's L1 probe (h5p) is h5's seed with only its first bug report.
const SEED_OF = { h5p: 'h5' }
export const seedOf = task => SEED_OF[task] ?? task
// Staged tasks (stages.mjs) get each later prompt by --resume in the same session once the stage before ended ok.
const PREFIX = 'AUTOMATED BENCHMARK TASK. No human will answer questions: the requirements below are complete and final, and any plan is approved in advance (OK). Work autonomously from start to finish without asking anything. Do not use the Fable model. Use only Node.js built-ins (no npm install). When you are finished, make sure the project\'s own tests pass, then stop.\n\n'
const ALLOWED = 'Task,Agent,SendMessage,Read,Write,Edit,MultiEdit,Glob,Grep,TodoWrite,Skill,PowerShell,Bash(node *),Bash(npm *),Bash(npx *),Bash(git *),Bash(mkdir *),Bash(ls *),Bash(date *),Bash(cat *),Bash(rm *),Bash(mv *),Bash(cp *),Bash(curl *),Bash(sleep *)'
// Max gets twice the task's stage limit: its extra review rounds need the room.
export const timeoutFor = (task, base) => TIMEOUT_MIN[task] * (base === 'max' ? 2 : 1)
export { PLUGIN_KEY } from './clean-run.mjs'
const FORCED_SUFFIX = '\n\nUse your section agents for this work: delegate the building to the sections; do not build it yourself.\n'
// team   = plugin on, supervisor decides whether to delegate (Balanced mode: no mode file)
// solo   = plugin off (the old way)
// forced = plugin on, prompt asks the supervisor to delegate to sections
// lean   = removed in 0.3.0: kept here so old results still read, and no new run can use it
// max    = team, with the project's mode file set to max
// base   = team (Balanced), with the plugin from --base-plugin at --base-ref: the round's control arm
export const CONDITIONS = ['team', 'solo', 'forced', 'lean', 'max', 'base']
// The setups of a round without --conds: the three from before the modes, so earlier rounds plan the same runs.
export const DEFAULT_CONDS = ['team', 'solo', 'forced']

// A tag (e.g. "v2") benchmarks a newer plugin version: ids and condition labels get the tag (easy-team-v2-r1, cond team-v2).
// Odd reps run the setups in the order conds gives them, even reps reversed, so no setup always goes first.
// A repeated setup adds no run; an unknown one (a typo in --conds) is refused before any run starts.
export function plan({ tag = '', conds = DEFAULT_CONDS, tasks = TASKS, reps = 2 } = {}) {
  const unknown = conds.find(c => !CONDITIONS.includes(c))
  if (unknown !== undefined) throw new RangeError(`--conds takes ${CONDITIONS.join(', ')}, got "${unknown}"`)
  const setups = [...new Set(conds)]
  return Array.from({ length: reps }, (_, i) => i + 1).flatMap(rep => {
    const order = rep % 2 ? setups : setups.toReversed()
    return tasks.flatMap(task => order.map(base => {
      const cond = tag ? `${base}-${tag}` : base
      return { id: `${task}-${cond}-r${rep}`, task, cond, base, rep }
    }))
  })
}

// Round, tag and task names end up in folder names, some of which get deleted: letters and digits only.
export const NAME = /^[A-Za-z0-9]+$/
// Run ids (task-cond-tag-rN) name results folders too: letters, digits and dashes only.
const RUN_ID = /^[A-Za-z0-9-]+$/

// --stages=<n>: stop after stage n, a whole number up to the most stages a named task has; null when absent (all stages).
function stagesOf(value, tasks) {
  if (value === undefined) return null
  const most = Math.max(...tasks.map(stageCountOf))
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > most) {
    throw new RangeError(`--stages takes a whole number from 1 to ${most} (the most stages of ${tasks.join(', ')}), got "${value}"`)
  }
  return Number(value)
}

export function parseArgs(argv) {
  const opt = name => argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
  const reps = opt('reps') ?? '2'
  const pluginRef = opt('plugin-ref')
  const baseRef = opt('base-ref')
  for (const [flag, ref] of [['plugin-ref', pluginRef], ['base-ref', baseRef]]) {
    if (ref !== undefined && !BRANCH.test(ref)) throw new RangeError(`--${flag} takes a branch, tag or commit, got "${ref}"`)
  }
  const configDir = opt('config-dir') ?? null
  if (configDir !== null && !isAbsolutePath(configDir)) throw new RangeError(`--config-dir takes the absolute path of the round's profile folder, got "${configDir}"`)
  if (!/^\d+$/.test(reps) || !Number.isSafeInteger(Number(reps)) || Number(reps) < 1) {
    throw new RangeError(`--reps must be a whole number of at least 1, got "${reps}"`)
  }
  const args = {
    tag: opt('tag') ?? '',
    conds: opt('conds')?.split(',') ?? DEFAULT_CONDS,
    round: opt('round') ?? '',
    tasks: opt('tasks')?.split(',') ?? TASKS,
    plugin: opt('plugin') ?? '',
    pluginRef: pluginRef ?? '',
    basePlugin: opt('base-plugin') ?? '',
    baseRef: baseRef ?? '',
    configDir,
    rerun: opt('rerun')?.split(',') ?? [],
    reason: opt('reason') ?? '',
    sync: opt('sync') ?? '',
    noSync: argv.includes('--no-sync'),
    redactEmail: argv.includes('--redact-email'),
    stages: stagesOf(opt('stages'), opt('tasks')?.split(',') ?? TASKS),
  }
  // An empty round or tag means none; an empty task (--tasks=h1,) or rerun id is an error.
  const named = [['round', args.round], ['tag', args.tag]].filter(([, value]) => value !== '')
  for (const [flag, value] of [...named, ...args.tasks.map(t => ['tasks', t])]) {
    if (!NAME.test(value)) throw new RangeError(`--${flag} takes letters and digits only, got "${value}"`)
  }
  const badRerun = args.rerun.find(id => !RUN_ID.test(id))
  if (badRerun !== undefined) throw new RangeError(`--rerun takes run ids of letters, digits and dashes, got "${badRerun}"`)
  return { ...args, reps: Number(reps), filters: argv.filter(a => !a.startsWith('--')) }
}

// What must be on the command line even though parseArgs has a default for it: the defaults suit a report that only reads,
// not a step that spends money or wipes a folder.
export function requireFlags(argv, flags) {
  for (const flag of flags) {
    if (!argv.some(a => a.startsWith(`--${flag}=`))) throw new RangeError(`--${flag}= is required: it has a default for reports, but this step must name it`)
  }
}

// The preflight names the round's pin by --round and the run ids carry --tag: both must name the same round.
export function checkRoundTag({ round, tag }) {
  if (round && tag && round !== tag) throw new RangeError(`--round=${round} and --tag=${tag} must match`)
}

// The branch every finished run is pushed to, or null. Required off Windows (the cloud machine can vanish) unless
// --no-sync; Windows behaves as before without it.
export function syncBranchOf({ sync, noSync }, platform = process.platform) {
  if (sync !== '' && noSync) throw new Error('--sync= and --no-sync contradict each other: pass one')
  if (sync !== '') return checkBranch(sync)
  if (noSync || platform === 'win32') return null
  throw new Error('off Windows a round pushes every finished run: pass --sync=bench/mode-round-cloud-results (or --no-sync to keep results on this machine only)')
}

// One run, then its results and solution folders published (cloud-sync.mjs publishRun) whether it finished or stopped.
// An account-email hit outranks the run's own stop (exit 1: stop and report). A failed push after a finished run
// stops the batch; after a stopped run it is said with log and the run's own stop stands.
export function withPublish(one, publish, { log = console.error } = {}) {
  if (publish === null) return one
  return async (run, outDir) => {
    let failure = null
    try {
      await one(run, outDir)
    } catch (err) {
      failure = err
    }
    if (existsSync(outDir)) {
      try {
        publish(run, outDir)
      } catch (err) {
        if (err.name === 'EmailFound') throw err
        if (failure === null) throw err.name === 'PushFailed' ? new BatchStop(`${run.id}: ${err.message}; resume once the network is back (the resume pushes first)`) : err
        log(`${run.id}: ${err.message}`)
      }
    }
    if (failure !== null) throw failure
  }
}

// One git command's trimmed output, run from the repo root; a failure is one line naming the command.
function gitLine(args) {
  try {
    return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (err) {
    const why = String(err.stderr ?? '').split('\n')[0].trim() || err.code || `exit ${err.status}`
    throw new Error(`git ${args.join(' ')} failed: ${why}`, { cause: err })
  }
}

// Rounds load the plugin from a worktree at one ref, never the live checkout: --plugin= must be its absolute path, at
// that ref's commit. Returns that commit, which every run records. name is what the messages call ref.
export function pluginCommitOf(plugin, { ref = DEFAULT_PLUGIN_REF, name = ref, git = gitLine } = {}) {
  // Windows paths on Windows (and drive-letter paths anywhere); POSIX paths on Linux (os-paths.mjs).
  if (!isAbsolutePath(plugin)) throw new Error(`--plugin= takes the absolute path of the ${name} worktree, got "${plugin}"`)
  const commit = git(['-C', plugin, 'rev-parse', 'HEAD'])
  const wanted = git(['rev-parse', `${ref}^{commit}`])
  if (commit !== wanted) throw new Error(`${plugin} is at ${commit}, not at ${name} (${wanted})`)
  return commit
}

// Before each batch the worktree is clean and matches the ref, and --plugin= is its root folder, not a subfolder. The
// worktree holds the plugin and this checkout runs the harness: with a branch ref they could otherwise be the same folder.
export function checkPluginWorktree(plugin, { ref = DEFAULT_PLUGIN_REF, name = ref, git = gitLine } = {}) {
  if (samePath(plugin, REPO)) throw new Error(`--plugin= must be a worktree of ${name} apart from this checkout, which runs the harness: got ${plugin}`)
  const top = git(['-C', plugin, 'rev-parse', '--show-toplevel'])
  if (!samePath(top, plugin)) throw new Error(`--plugin= must be the worktree's root folder ${top}, got ${plugin}`)
  if (git(['-C', plugin, 'status', '--porcelain']) !== '') throw new Error(`${plugin} has uncommitted changes: a batch needs a clean ${name} worktree`)
  if (git(['-C', plugin, 'diff', '--stat', ref]) !== '') throw new Error(`${plugin} differs from ${name}: a batch needs a clean ${name} worktree`)
}

// The batch runs what the preflight pinned: the plugin worktree it recorded and the binary bytes it hashed. A copy is
// put back by hand; an installed pin (npmPackage, the cloud machine) by installing its package again.
export function checkPin(plugin, pin) {
  if (!samePath(plugin, String(pin.pluginDir))) {
    throw new Error(`--plugin=${plugin} is not the worktree the round pinned: pass --plugin=${pin.pluginDir}`)
  }
  const fix = pin.npmPackage
    ? `install it again with npm i -g ${pin.npmPackage} (node bench/cloud-sync.mjs restore does); never re-pin a started round`
    : 'put the pinned copy back; never re-pin a started round'
  if (pin.npmPackage && !existsSync(pin.binary)) throw new Error(`${pin.binary} is missing: ${fix}`)
  if (sha256Of(pin.binary) !== pin.sha256) throw new Error(`${pin.binary} differs from the binary the round pinned: ${fix}`)
}

// What a batch's worktree must match: ref is the commit its pin recorded, so a branch that moves after the preflight stops
// nothing, and name the pin's ref, which is what the user passed; a pin from before --plugin-ref has only the mode round's tag.
// A --plugin-ref (or for the base arm --base-ref, flag) that is not the pin's stops the batch.
export function pinnedTarget(pin, passed = '', flag = '--plugin-ref') {
  const name = pin.pluginRef ?? LEGACY_PIN_TAG
  if (passed !== '' && passed !== name) throw new Error(`${flag}=${passed} is not the ref the round pinned: pass ${flag}=${name} or leave it out`)
  return { ref: pin.pluginCommit ?? name, name }
}

// A batch's checks of the plugin under test, before any paid run, and what its runs need from them.
export function batchPlugin(plugin, pin, passedRef, { git = gitLine, readVersion = pluginVersionOf, checkBinary = checkPin, flag } = {}) {
  const { ref, name } = pinnedTarget(pin, passedRef, flag)
  const pluginCommit = pluginCommitOf(plugin, { ref, name, git })
  checkPluginWorktree(plugin, { ref, name: `${name} (${pluginCommit})`, git })
  checkBinary(plugin, pin)
  return { pluginCommit, pluginVersion: readVersion(plugin) }
}

// The control arm's checks: its own worktree, apart from --plugin's, at the ref and commit the pin's base entry recorded.
function baseArm({ plugin, basePlugin, baseRef, tag }, pin, deps) {
  if (pin.base === undefined) throw new Error(`round ${tag} pinned no base setup: run its preflight with --conds naming base`)
  if (basePlugin !== '' && samePath(basePlugin, plugin)) throw new Error(`--base-plugin= and --plugin= name one folder, ${basePlugin}: each arm needs its own worktree`)
  const armPin = { ...pin, ...pin.base }
  return { pluginDir: basePlugin, pluginRef: pinnedTarget(armPin, baseRef, '--base-ref').name, ...batchPlugin(basePlugin, armPin, baseRef, { ...deps, flag: '--base-ref' }) }
}

// The plugin each setup loads, and what its run.json records: team and max the --plugin worktree, base the --base-plugin
// one, solo none (it still names --plugin's folder, with section-team off, as before the control arm). Before any paid run.
export function batchArms({ plugin, pluginRef = '', basePlugin = '', baseRef = '', conds, tag = '', live = null }, pin, deps = {}) {
  checkLiveCheckout(live, [plugin, ...(basePlugin === '' ? [] : [basePlugin])])
  const team = { pluginDir: plugin, pluginRef: pinnedTarget(pin, pluginRef).name, ...batchPlugin(plugin, pin, pluginRef, deps) }
  const base = conds.includes('base') ? baseArm({ plugin, basePlugin, baseRef, tag }, pin, deps) : null
  return { team, base, solo: { pluginDir: plugin, pluginRef: null, pluginCommit: null, pluginVersion: null } }
}

export const armOf = (arms, base) => (base === 'solo' ? arms.solo : base === 'base' ? arms.base : arms.team)

// ~/.claude/skills and ~/.claude/agents (synced/ left out), like the preflight's syncedListing: the user's own skills
// and agents, which every init lists.
export const userListing = claudeDir => claudeListing(claudeDir, ['skills', 'agents'], path => path.split('/')[0] === 'synced')

// One line naming the changed top-level entries (skills/<name>, agents/<name>) of a list of paths, sorted, at most
// SHOWN of them and a count of the rest.
const SHOWN = 5
function changedEntriesLine(paths) {
  const entries = [...new Set(paths.map(path => path.split('/').slice(0, 2).join('/')))].sort()
  const rest = entries.length - SHOWN
  return `${entries.slice(0, SHOWN).join(', ')}${rest > 0 ? ` … and ${rest} more` : ''}`
}

// One run of the batch with the user's skills and agents checked against the batch start, before and after it: a
// change stops the batch naming the run and the entries, before another paid run starts on a setup unlike the pin.
// A run that stops on its own keeps its stop (and exit code); a change it made, or a failure to list, is said with log.
// claudeDir: the round's profile when it has one; the batch watches the skills and agents its runs load.
export function watchUserLists(one, { home, claudeDir = null, log = console.error } = {}) {
  required({ home })
  const watched = claudeDir ?? join(home, '.claude')
  const start = new Set(userListing(watched))
  const changeLine = (run, when) => {
    const now = new Set(userListing(watched))
    const added = [...now].filter(path => !start.has(path))
    const removed = [...start].filter(path => !now.has(path))
    if (added.length + removed.length === 0) return null
    const changes = [added.length && `added ${changedEntriesLine(added)}`, removed.length && `removed ${changedEntriesLine(removed)}`]
      .filter(Boolean).join('; ')
    return `${run.id}: ~/.claude skills or agents changed ${when} the run (${changes}); put them back as the batch found them, then resume`
  }
  const check = (run, when) => {
    const line = changeLine(run, when)
    if (line !== null) throw new BatchStop(line)
  }
  return async (run, outDir) => {
    check(run, 'before')
    try {
      await one(run, outDir)
    } catch (err) {
      try {
        const line = changeLine(run, 'during')
        if (line !== null) log(line)
      } catch (listErr) {
        log(`${run.id}: could not list ~/.claude skills or agents after the run (${listErr.code ?? listErr.message})`)
      }
      throw err
    }
    check(run, 'during')
  }
}

// initProblems judges these setups only, so a round runs no other (forced included); the preflight checks each.
export const ROUND_CONDS = ['solo', 'team', 'max', 'base']
export function checkConds(conds) {
  const other = conds.find(cond => !ROUND_CONDS.includes(cond))
  if (other !== undefined) throw new RangeError(`a round runs solo, team, max and base only, got "${other}": pass --conds=solo,team,max`)
}

const taskFiles = task => (isStaged(task)
  ? [...Array.from({ length: stageCountOf(task) }, (_, i) => stagePromptFile(task, i + 1)),
    ...hiddenSetsOf(task).map(({ set }) => `hidden/${task}/${set}.test.mjs`)]
  : [`tasks/${task}.md`, `hidden/${task}.test.mjs`])

// Every task that cannot run: a missing prompt, missing hidden tests or no timeout. Empty when all are fine.
export function taskProblems(tasks, bench = BENCH) {
  return tasks.flatMap(t => {
    const missing = taskFiles(t).filter(f => !existsSync(join(bench, f))).map(f => `bench/${f}`)
    if (!Object.hasOwn(TIMEOUT_MIN, t)) missing.push('a timeout in TIMEOUT_MIN')
    return missing.length ? [`${t}: missing ${missing.join(', ')}`] : []
  })
}

// Who commits in a run folder: the solution's git may have no identity of its own.
const GIT_IDENTITY = ['-c', 'user.email=bench@local', '-c', 'user.name=bench']

// Wipes dir (it must sit inside root, never root itself) and makes a git repo with an 'init' commit;
// with a seed folder, copies it in and commits it as 'seed', so a run's own changes are a diff from that commit.
export function freshRepo(dir, { seed = null, root } = {}) {
  required({ dir, root })
  const rel = relative(resolve(root), resolve(dir))
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`refusing to touch ${dir}: not inside ${root}`)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
  const commit = msg => git(...GIT_IDENTITY, 'commit', '-q', '-m', msg)
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'README.md'), '# bench project\n')
  git('add', 'README.md')
  commit('init')
  if (!seed) return
  cpSync(seed, dir, { recursive: true })
  git('add', '-A')
  commit('seed')
}

// The --settings env value alone does not reach the plugin's hooks when the shell already sets the variable
// (preflight, 2026-10-30), so builder runs get the round's switches in their process environment too.
export const builderEnv = (env, { pluginDir, memoryLimitMb = null, configDir = null }) => childEnv(env, { pluginDir, memoryLimitMb, configDir })

// stream-json writes the init as raw.json's first line, so a run killed at its time limit keeps it. Every setup
// loads plugins from the worktree; only solo turns section-team off.
export function builderArgs(base, prompt, { sessionId, resume = false, installedKeys, pluginDir, memoryLimitMb = null }) {
  const settings = cleanSettings({ installedKeys, sectionTeam: base !== 'solo', pluginDir, memoryLimitMb })
  return ['-p', prompt, '--output-format', 'stream-json', '--allowedTools', ALLOWED, ...commonArgs({ sessionId, resume }), '--settings', JSON.stringify(settings)]
}

// <RUNS>/<task>-<8 hex of the id's hash>: the setup never shows in the folder name, so it cannot end up in a
// package name or README the judges read. Stable, so a rerun reuses the folder.
export const runFolder = run => `${RUNS}/${run.task}-${createHash('sha256').update(run.id).digest('hex').slice(0, 8)}`

// The mode file a setup's run folder starts with; team runs Balanced with no file, as before the modes.
export function modeFileFor(base) {
  if (base === 'lean') throw new RangeError('lean was removed in 0.3.0: its old results still read, but no new run can use it')
  return base === 'max' ? `${serializeMode(null, base)}\n` : null
}

// A fresh run folder (see freshRepo) with the setup's mode file, left uncommitted as when a user picks a mode.
export function prepareRun(run, { dir, root, seeds = SEEDS } = {}) {
  required({ dir, root })
  const seed = join(seeds, seedOf(run.task))
  freshRepo(dir, { seed: existsSync(seed) ? seed : null, root })
  const modeFile = modeFileFor(baseOf(run))
  if (modeFile !== null) {
    const file = join(dir, MODE_FILE)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, modeFile)
  }
  return dir
}

// The claude process of the run in progress and the kill its run was given, so an exit can stop it before section
// memory is put back. A test's fake child is only ever stopped by its test's own kill.
let activeChild = null
const stopActiveChild = () => { if (activeChild) activeChild.kill(activeChild.child) }
// Every process in /proc: { pid, ppid, pgrp }. The fields after the last ')' of stat are state, ppid and pgrp (a
// command name may hold spaces and parentheses). A process that ends while it is read is skipped.
export function procTable(proc = '/proc') {
  return readdirSync(proc).filter(name => /^\d+$/.test(name)).flatMap(name => {
    try {
      const stat = readFileSync(join(proc, name, 'stat'), 'utf8')
      const [, ppid, pgrp] = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      return [{ pid: Number(name), ppid: Number(ppid), pgrp: Number(pgrp) }]
    } catch {
      return []
    }
  })
}

// pid and every process below it, parents first.
function treeOf(pid, table) {
  const tree = table.filter(p => p.pid === pid)
  for (let i = 0; i < tree.length; i++) tree.push(...table.filter(p => p.ppid === tree[i].pid))
  return tree
}

// Linux: claude's Bash tool and hooks start shells in process groups of their own, so a group kill alone misses them.
// Every process below claude is stopped first (none can start more, or be orphaned when its parent dies), looking again
// until no new one turns up; then every group found but the harness's own, and every process, gets SIGKILL.
function killLinuxTree(pid, { kill, table, self, fail }) {
  const signal = (target, name) => {
    try {
      kill(target, name)
    } catch (err) {
      if (err.code !== 'ESRCH') fail(err)
    }
  }
  const first = table()
  const own = first.find(p => p.pid === self)?.pgrp
  const stopped = new Map()
  for (let snapshot = first, pass = 0; pass < 10; snapshot = table(), pass++) {
    const fresh = treeOf(pid, snapshot).filter(p => !stopped.has(p.pid))
    if (fresh.length === 0) break
    for (const p of fresh) {
      stopped.set(p.pid, p)
      signal(p.pid, 'SIGSTOP')
    }
  }
  for (const group of new Set([...stopped.values()].map(p => p.pgrp).filter(g => g !== own))) signal(-group, 'SIGKILL')
  for (const p of stopped.values()) signal(p.pid, 'SIGKILL')
}

// taskkill exits 128 when the process is already gone; any other failure is said (once), since a live claude could
// still write while section memory is put back. Linux has no taskkill: killLinuxTree stops the tree, as /T /F does.
export function killTree(child, { execFile = execFileSync, kill = process.kill, platform = process.platform, table = procTable, self = process.pid, log = console.error } = {}) {
  let failure = null
  const fail = err => { failure ??= err }
  if (platform === 'win32') {
    try {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch (err) {
      if (err.status !== 128) fail(err)
    }
  } else killLinuxTree(child.pid, { kill, table, self, fail })
  if (failure !== null) log(`could not stop claude (pid ${child.pid}): ${failure.message}`)
}

// How a builder's claude starts: in the harness's process group, as before the cloud port, so Ctrl+C, a closed
// terminal or a stopped background job reaches it too, even when the harness is killed outright.
export const spawnOptions = (cwd, env) => ({ cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

// Where a stage's output goes; a single-stage run (stage null) writes raw.json and stderr.txt.
const rawFile = stage => (stage === null ? 'raw.json' : `raw-s${stage}.json`)
const stderrFile = stage => (stage === null ? 'stderr.txt' : `stderr-s${stage}.txt`)
export const promptFile = (task, stage) => (stage > 1 ? `${task}-s${stage}.md` : `${task}.md`)

// Starts the pinned binary (ctx.pin.binary), never `claude` from PATH, so the user's own CLI can keep updating.
// Resolves once the output files are flushed, so the caller can read them. At timeoutMs it kills the child.
function runClaude(run, dir, outDir, ctx, { sessionId, env, spawn, kill, timeoutMs, stage = null, bench = BENCH }) {
  const base = baseOf(run)
  const prompt = PREFIX + readFileSync(join(bench, 'tasks', promptFile(run.task, stage)), 'utf8') + (base === 'forced' ? FORCED_SUFFIX : '')
  const { binary } = ctx.pin
  const args = builderArgs(base, prompt, { sessionId, resume: stage > 1, installedKeys: ctx.installedKeys, pluginDir: ctx.pluginDir, memoryLimitMb: ctx.memoryLimitMb ?? null })
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const child = spawn(binary, args, spawnOptions(dir, env))
    activeChild = { child, kill }
    const outFile = createWriteStream(join(outDir, rawFile(stage)))
    const errorFile = createWriteStream(join(outDir, stderrFile(stage)))
    child.stdout.pipe(outFile)
    child.stderr.pipe(errorFile)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      kill(child)
    }, timeoutMs)
    const finish = () => {
      activeChild = null
      clearTimeout(timer)
      outFile.end()
      errorFile.end()
    }
    // The pinned binary missing: stop the round with one line (main's catch); the finally still restores memory. The
    // rejection waits until the output files are closed, so nothing that runs next races a stream still opening.
    child.on('error', spawnErr => {
      finish()
      const failed = new Error(`could not start claude (${binary}: ${spawnErr.code ?? spawnErr.message})`)
      Promise.all([finished(outFile), finished(errorFile)]).then(() => reject(failed), () => reject(failed))
    })
    child.on('close', code => {
      finish()
      const info = { exitCode: code, timedOut, wallMs: Date.now() - started, startedAt: new Date(started).toISOString() }
      Promise.all([finished(outFile), finished(errorFile)]).then(() => resolve(info), reject)
    })
  })
}

// Missing required evidence stays an exit-1 stop (no void, no cap): the init's problems go into the message for
// diagnosis, and attempts.json lists the attempt, so the rerun shows between batches.
function withInitProblems(err, { run, outDir, sessionId, attempt, messages, ctx }) {
  const reasons = runInitProblems(messages, run, ctx)
  recordAttempt(outDir, { kind: 'evidence-missing', attempt, sessionId, at: new Date().toISOString(), path: err.path, reasons })
  return new EvidenceMissing(`${err.message}; init problems: ${reasons.join('; ') || 'none'}`, err.path)
}

// Everything the run left (ignored files aside) committed and tagged, so what a stage changed is a diff between tags.
// A hook the solution installed must not stop the harness.
export function tagStage(dir, tag) {
  const git = (...args) => execFileSync('git', ['-C', dir, ...GIT_IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', tag)
  git('tag', '-f', tag)
}

// The tags only serve stage 2's change measure (score.mjs stageChange reads a missing tag as not measured), so a failure,
// such as a lock a killed git left behind, is said and never costs the paid run.
function tagOrSay(dir, tag) {
  try {
    tagStage(dir, tag)
  } catch (err) {
    console.error(`could not tag ${tag} in ${dir}: ${firstLine(err.stderr ?? err.message)}; stage 2's change will not be measured`)
  }
}

const readMessages = (outDir, stage) => outputMessages(readFileSync(join(outDir, rawFile(stage)), 'utf8'))

// The folder as stage k left it, for the hidden sets that run on it. A failed copy stops the run before the next stage is
// paid for: a harness error, said in one line naming the run and the step, and listed in attempts.json.
function copyStage({ run, dir, outDir, sessionId, attempt }, stage) {
  try {
    cpSync(dir, stageCopyOf(dir, stage), { recursive: true })
  } catch (err) {
    const reason = `could not copy ${dir} after stage ${stage} (${err.code ?? firstLine(err.message)})`
    recordAttempt(outDir, { kind: 'stage-copy-failed', attempt, sessionId, at: new Date().toISOString(), reason })
    throw new Error(`${run.id}: ${reason}`, { cause: err })
  }
}

// One stage of a single-stage task.
async function singleStage(claude, outDir) {
  const info = await claude(null)
  return { info, messages: readMessages(outDir, null), extraReasons: [] }
}

// The stages of a staged task, up to upTo (null: all). The next stage starts only after one that ended ok with a good init:
// anything else is scored as it ended, and a void or stopped run spends no more. What finishAttempt judges is the last
// stage that ran (an earlier result must not stand in for a stage that wrote none). The hidden sets of the stages that
// never ran then fail.
async function stagedRun(claude, { run, outDir, dir, sessionId, attempt, ctx, upTo = null }) {
  const count = stageCountOf(run.task)
  const last = Math.min(upTo ?? count, count)
  const stages = []
  const extraReasons = []
  let info
  let messages
  let snapshot = null
  for (let stage = 1; stage <= last; stage++) {
    info = await claude(stage)
    messages = readMessages(outDir, stage)
    const end = classifyEnd({ messages, timedOut: info.timedOut, exitCode: info.exitCode })
    stages.push({ stage, ...info, end })
    const resumedAs = initOf(messages)?.session_id
    if (stage > 1 && resumedAs !== undefined && resumedAs !== sessionId) extraReasons.push(`stage ${stage} ran as session ${resumedAs}, not ${sessionId}`)
    const good = end === 'ok' && runInitProblems(messages, run, ctx).length === 0
    if (stage === 1 && !good) break
    tagOrSay(dir, `stage-${stage}`)
    if (!good) break
    if (stage < count) {
      copyStage({ run, dir, outDir, sessionId, attempt }, stage)
      if (stage === 1) snapshot = stageCopyOf(dir, 1)
    }
  }
  const sum = key => stages.reduce((total, s) => total + s[key], 0)
  // stagesAsked: what --stages asked for, so the judges are told only those prompts (stages holds what ran).
  return { info: { ...info, wallMs: sum('wallMs'), startedAt: stages[0].startedAt, stages, snapshot, stagesAsked: last }, messages, extraReasons }
}

// Claude Code's project folder for a run folder under claudeDir (~/.claude, or the round's profile): transcripts and
// auto-memory. For ~/.claude it is run-attempts.mjs's projectDirFor.
export const projectDirIn = (claudeDir, runDir) => join(claudeDir, 'projects', runDir.replace(/[^a-zA-Z0-9]/g, '-'))
const SESSION_ID = /^[A-Za-z0-9-]+$/

// copyEvidence's evidence folder, for a run whose transcripts sit in claudeDir. With the round's profile they are there,
// while the plugin's hooks still write the mode record under the home (hooks/lib/mode-record.mjs reads os.homedir()).
// ponytail: copyEvidence (run-attempts.mjs) takes one home for both; fold claudeDir into it when that file is open.
export function copyRunEvidence({ runDir, sessionId, outDir, base, home, claudeDir, bestEffort = false }) {
  required({ home, claudeDir })
  if (samePath(claudeDir, join(home, '.claude'))) return copyEvidence({ runDir, sessionId, outDir, base, home, bestEffort })
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new TypeError(`copyRunEvidence needs a plain session id, got "${sessionId}"`)
  const project = projectDirIn(claudeDir, runDir)
  const evidence = join(outDir, 'evidence')
  const record = join('.claude', 'section-team', 'modes', `${sessionId}.json`)
  const items = [
    { from: join(project, `${sessionId}.jsonl`), to: join(evidence, `${sessionId}.jsonl`), required: true },
    { from: join(project, sessionId), to: join(evidence, sessionId), required: false },
    { from: join(home, record), to: join(evidence, record), required: base !== 'solo' },
  ]
  const missing = items.find(item => item.required && !existsSync(item.from))
  if (missing && !bestEffort) throw new EvidenceMissing(`evidence missing for ${sessionId}: ${missing.from}`, missing.from)
  return items.filter(item => existsSync(item.from)).flatMap(item => {
    cpSync(item.from, item.to, { recursive: true })
    return filesAt(item.to)
  })
}

// What run.json records of the setup beside its commit: the arm's ref and version, the profile and the memory limit.
const setupRecord = ctx => ({ pluginRef: ctx.pluginRef ?? null, pluginVersion: ctx.pluginVersion ?? null, configDir: ctx.configDir ?? null, memoryLimitMb: ctx.memoryLimitMb ?? null })

// One attempt of a run: archive the earlier one, a fresh session id, the run, its evidence, then run.json or a stop.
// ctx = { pin, installedKeys, pluginDir, pluginVersion, pluginCommit, pluginRef, configDir, memoryLimitMb }, built per setup by main; deps let tests replace the
// spawn, the kill and the time limit. deps also name what a run moves or wipes (realRunDeps for a real batch), with no default.
export async function runOne(run, outDir, ctx, deps = {}) {
  const { spawn, kill = killTree, timeoutMs = timeoutFor(run.task, baseOf(run)) * 60_000, home, dir, root, bench } = deps
  required({ outDir, home, dir, root, spawn })
  const claudeDir = ctx.configDir ?? join(home, '.claude')
  archiveAttempt(outDir, projectDirIn(claudeDir, dir))
  mkdirSync(outDir, { recursive: true })
  const sessionId = randomUUID()
  const attempt = nextAttempt(outDir)
  // The earlier attempt's solution folder is kept beside the new one (a harness-bug rerun replaces a counted run).
  // Renamed before session.json is written, so a failed rename leaves outDir as it was and a resume reuses the number.
  if (existsSync(dir)) renameRetry(dir, `${dir}-attempt-${attempt - 1}`)
  for (let stage = 1; stage < stageCountOf(run.task); stage++) {
    const copy = stageCopyOf(dir, stage)
    if (existsSync(copy)) renameRetry(copy, `${copy}-attempt-${attempt - 1}`)
  }
  writeFileSync(join(outDir, 'session.json'), `${JSON.stringify({ sessionId, attempt }, null, 2)}\n`)
  prepareRun(run, { dir, root })
  const env = builderEnv(process.env, { pluginDir: ctx.pluginDir, memoryLimitMb: ctx.memoryLimitMb ?? null, configDir: ctx.configDir ?? null })
  console.log(`${new Date().toISOString()} start ${run.id} attempt ${attempt}`)
  const claude = stage => runClaude(run, dir, outDir, ctx, { sessionId, env, spawn, kill, timeoutMs, stage, bench })
  const { info, messages, extraReasons } = isStaged(run.task) ? await stagedRun(claude, { run, outDir, dir, sessionId, attempt, ctx, upTo: ctx.upTo }) : await singleStage(claude, outDir)
  const ended = classifyEnd({ messages, timedOut: info.timedOut, exitCode: info.exitCode })
  const bestEffort = ended === 'api-limit' || ended === 'api-other'
  let copied
  try {
    copied = copyRunEvidence({ runDir: dir, sessionId, outDir, base: baseOf(run), home, claudeDir, bestEffort })
  } catch (err) {
    throw err instanceof EvidenceMissing ? withInitProblems(err, { run, outDir, sessionId, attempt, messages, ctx }) : err
  }
  const evidenceTexts = copied.filter(file => file.endsWith('.jsonl')).map(file => readFileSync(file, 'utf8'))
  const { kind } = finishAttempt({ run, outDir, dir, sessionId, attempt, info: { ...info, ...setupRecord(ctx) }, messages, ctx, evidenceTexts, extraReasons, env })
  console.log(`${new Date().toISOString()} end   ${run.id} ${kind} exit=${info.exitCode} wall=${Math.round(info.wallMs / 1000)}s`)
}

const nearestExisting = path => (existsSync(path) || dirname(path) === path ? path : nearestExisting(dirname(path)))

// A restore moves section memory between MEMORY_ROOT, the backup in home and RESULTS: renames need one volume. MEMORY_ROOT
// may not exist yet (no section has saved a note), so its nearest existing parent stands in for it.
export function checkVolumes({ root, others } = {}) {
  required({ root, others })
  const memory = nearestExisting(root)
  for (const dir of others) {
    if (!sameVolume(memory, nearestExisting(dir))) throw new Error(`${root} and ${dir} are on different drives, so section memory cannot be moved between them`)
  }
}

// The real folders. Only main and the helpers it calls reach these: what is exported takes the home, memory and results
// folders from its caller (runFolder only names a path). The repo's own seeds and tasks stay defaults: they are only read.
const REAL_MEMORY = { root: MEMORY_ROOT, backup: MEMORY_BACKUP }
const REAL_VOLUMES = { root: MEMORY_ROOT, others: [homedir(), RESULTS] }
const realRunDeps = run => ({ home: homedir(), dir: runFolder(run), root: RUNS, spawn: nodeSpawn })

// What a batch needs from the process environment and its pin, all checked before any paid run: the round's settings
// match the pin, and each setup's worktree its pinned ref. Returns the ctx of each run's setup.
function batchContexts(args, pin) {
  const memoryLimitMb = memoryLimitOf()
  checkRoundSettings({ conds: args.conds, configDir: args.configDir, memoryLimitMb, runsRoot: RUNS }, pin)
  const arms = batchArms({ ...args, live: liveCheckoutOf() }, pin)
  const shared = { pin, installedKeys: installedPluginKeys(homedir(), { configDir: args.configDir }), upTo: args.stages, configDir: args.configDir, memoryLimitMb }
  return run => ({ ...shared, ...armOf(arms, baseOf(run)) })
}

function restoreMemory({ force = false } = {}) {
  checkVolumes(REAL_VOLUMES)
  const leftovers = join(RESULTS, `section-memory-leftover-${Date.now()}`)
  console.log(restoreMessage(restoreSectionMemory({ ...REAL_MEMORY, leftovers, force }), leftovers))
}

const SIGNAL_NUMBERS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }

// Ctrl+C, a closed console, a kill or a crash skip `finally`; they all end in process exit, whose handler stops the run in
// progress. Returns the function that removes the handlers and stops any run still going.
export function stopRunOnExit({ stop = stopActiveChild } = {}) {
  const onSignal = signal => process.exit(128 + SIGNAL_NUMBERS[signal])
  process.on('exit', stop)
  for (const signal of Object.keys(SIGNAL_NUMBERS)) process.once(signal, onSignal)
  return () => {
    for (const signal of Object.keys(SIGNAL_NUMBERS)) process.off(signal, onSignal)
    process.off('exit', stop)
    stop()
  }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--restore-memory')) return restoreMemory({ force: argv.includes('--force') })
  const args = parseArgs(argv)
  const { tag, round, conds, tasks, reps, filters, configDir, rerun, reason, sync, noSync, redactEmail } = args
  requireFlags(argv, ['tasks', 'reps'])
  checkRoundTag({ round, tag })
  const syncBranch = syncBranchOf({ sync, noSync })
  // Every run reads its round's pin by the tag, so a run without one cannot start.
  if (tag === '') throw new Error('--tag= names the round and its preflight pin, e.g. --tag=mo')
  checkConds(conds)
  const problems = taskProblems(tasks)
  if (problems.length) throw new Error(`cannot run these tasks: ${problems.join('; ')}`)
  const pin = readPin(RESULTS, tag)
  const ctxFor = batchContexts(args, pin)
  checkRunsRoot(RUNS)
  const runs = plan({ tag, conds, tasks, reps }).filter(r => filters.length === 0 || filters.some(f => r.id.includes(f)))
  mkdirSync(RESULTS, { recursive: true })
  const todo = pendingRuns(runs, { results: RESULTS, rerun, reason, at: new Date().toISOString() })
  for (const run of runs.filter(r => !todo.includes(r))) console.log(`skip ${run.id} (done)`)
  const publish = syncBranch === null ? null : await publisher({ runs, tag, options: { branch: syncBranch, redactEmail } })
  const one = watchUserLists(withPublish((r, o) => runOne(r, o, ctxFor(r), realRunDeps(r)), publish), { home: homedir(), claudeDir: configDir })
  await runAll(todo, { results: RESULTS, runOne: one })
  console.log('all runs finished')
}

// Before any paid run of a syncing batch: the email variable and the remote are checked, then every run of the batch
// that has results (a publish that failed earlier, a --rerun entry, a run a lost machine left) and the round's pin
// are sent again; unchanged ones add no commit. A network failure stops the batch (resume); anything else exits 1.
export function publishAtStart({ runs, results, folder, tag, options, log = console.log } = {}, sync) {
  required({ results, folder })
  try {
    sync.syncReady(options)
    sync.pushPending?.(options)
    const sent = runs.filter(run => existsSync(join(results, run.id)))
      .filter(run => sync.publishRun({ id: run.id, outDir: join(results, run.id), runDir: folder(run) }, options).pushed).length
    const pin = join(results, `preflight-${tag}.json`)
    const pinSent = existsSync(pin) && sync.publishItems({ items: [{ from: pin, to: `results/${basename(pin)}` }], message: `chore(results): pin round ${tag}` }, options).pushed
    if (sent > 0 || pinSent) log(`pushed earlier results to ${options.branch}: ${sent} run(s)${pinSent ? ' and the pin' : ''}`)
  } catch (err) {
    throw err.name === 'PushFailed' ? new BatchStop(`${err.message}; resume once the network is back`) : err
  }
}

// cloud-sync.mjs imports this module, so it is loaded only when a batch syncs.
async function publisher({ runs, tag, options }) {
  const sync = await import('./cloud-sync.mjs')
  const real = { ...sync.REAL_SYNC, ...options }
  publishAtStart({ runs, results: RESULTS, folder: runFolder, tag, options: real }, sync)
  return (run, outDir) => {
    const { pushed } = sync.publishRun({ id: run.id, outDir, runDir: runFolder(run) }, real)
    if (pushed) console.log(`${new Date().toISOString()} pushed ${run.id} to ${options.branch}`)
  }
}

// Runs each run in order. runOne is required: main binds it to the batch's ctx, and a default without ctx could only
// crash mid-batch.
export async function runAll(todo, { runOne: one, results } = {}) {
  if (typeof one !== 'function') throw new TypeError('runAll needs a runOne bound to the batch context')
  required({ results })
  const release = stopRunOnExit()
  try {
    for (const run of todo) await one(run, join(results, run.id))
  } finally {
    release()
  }
}

// A stop prints its one-line reason and exits 2 (batch) or 3 (round); any other error exits 1.
if (isMainModule(import.meta.url)) main().catch(err => { console.error(err.message); process.exitCode = exitCodeOf(err) })
