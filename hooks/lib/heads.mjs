import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { hasFinished, isPathPart, subagentBase, subagentsDir, tailEntries, transcriptOf } from './head-context.mjs'
import { modeRecordDir } from './mode-record.mjs'
import { sectionIdFromType } from './report.mjs'
import { readRows, startsJob, textOf } from './transcript.mjs'

// The live-head registry: at most one working head per builder type in a session. The session's subagent meta files show the heads
// Claude Code started; a reservation per session and type, <home>/.claude/section-team/heads/<session>.<type>.json holding
// { tool_use_id, at, card }, covers the gap between an Agent call's PreToolUse and its meta file, so two spawns in one message cannot both
// pass, and carries the job card the call named to the head it starts.
// A head works until it is over (headState): it finished, the user interrupted it, SubagentStop saw it stop (markStopped), or neither it nor an
// agent it started has written for an hour, or since the session was last started or resumed (markStarted): the heads of a Claude Code that
// closed do not work on. So one that was killed in a session that goes on blocks its type until an hour after its last row or, when a helper it
// started writes on, until an hour after that helper's last row.
// isLive names a working head, heldFor tells how long another Agent call still holds a type's reservation, claim takes it for an Agent call
// and release gives it up when its head stops. A reservation is read, tested and changed only under its lock (<reservation>.lock), so the
// runs that change one take turns. State that cannot be read throws, and the Agent entry refuses the call.

// Long enough to cover the gap before a started head's meta file appears; a spawn that never started (refused by another hook,
// cancelled) blocks its type no longer than this.
export const RESERVATION_TTL_MS = 120 * 1000
// How long a head may write nothing and still count as working. Of 97 builder heads measured, none was silent for more than 56 minutes while it worked.
export const HEAD_SILENT_MS = 60 * 60 * 1000
// How the row starts that Claude Code writes when the user interrupts an agent; in a tool call it goes on with " for tool use".
const INTERRUPTED = '[Request interrupted by user'
// The longest a run that takes a lock can live: the hook entries that take one (Agent 5 s, SubagentStop 10 s) are stopped at their
// limit, so a lock older than this was left by a stopped run and no run holds it.
const LOCK_ABANDONED_MS = 10 * 1000
// How long a run waits for a lock another run holds before it gives up; a live holder keeps it for milliseconds.
const LOCK_WAIT_MS = 2 * 1000
const LOCK_RETRY_MS = 10
export const META_FILE = /^agent-([A-Za-z0-9_-]+)\.meta\.json$/ // the name of a subagent's meta file, with its agent id
const CARD_REF = /^C-[0-9a-f]{12}$/

export const headsDir = home => join(home, '.claude', 'section-team', 'heads')
const reservationFile = (home, sessionId, type) => join(headsDir(home), `${sessionId}.${type}.json`)

const callIdOf = value => (typeof value === 'string' && value !== '' ? value : null)

const parsed = text => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// What a subagent's meta file says: { type, toolUseId, parent }, type a section's id or null, toolUseId the Agent call that started it, parent
// the agent that made that call (null: the main session). null when there is no such file. One that cannot be read or is not JSON
// (written half) throws: its agent's type is not known, so the Agent entry cannot tell whether another head of a type may start.
export function metaOf(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  let meta
  try {
    meta = JSON.parse(text)
  } catch {
    throw new Error(`${basename(file)} is not JSON`)
  }
  return { type: sectionIdFromType(meta?.agentType), toolUseId: callIdOf(meta?.toolUseId), parent: meta?.parentAgentId ?? null }
}

// The file names in a folder; none when it does not exist yet (no subagent started in this session).
function namesIn(dir) {
  try {
    return readdirSync(dir)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

// Where a head's last stop is noted: beside the session's mode record, so the weekly prune there removes it.
const stopFile = (home, sessionId, agentId) => join(modeRecordDir(home), `${sessionId}.${agentId}.stopped.json`)

// Notes that the head e.agent_id stopped at now, in place of its last stop's note. An event whose session or agent id cannot be part of a file's
// name notes nothing.
export function markStopped(e, home, now = Date.now()) {
  if (!isPathPart(e.session_id) || !isPathPart(e.agent_id)) return
  mkdirSync(modeRecordDir(home), { recursive: true })
  writeFileSync(stopFile(home, e.session_id, e.agent_id), JSON.stringify({ at: now }))
}

// Where the refusals of the hand-back a head stops with are counted: beside its stop's note, so the count needs no transcript.
const refusalFile = (home, sessionId, agentId) => join(modeRecordDir(home), `${sessionId}.${agentId}.refused.json`)

// When the current job of the head e.agent_id began, or NaN when its transcript does not tell: there is none, it cannot be read, or that row has no time.
function jobBeganAt(e) {
  try {
    return timeOf(readRows(transcriptOf(e, e.agent_id)).entries.findLast(startsJob))
  } catch {
    return NaN
  }
}

// The refusals a count file holds for the job that began at began: 0 when there is no file, or when the job began after the last refusal in it, since
// those were of a job that was interrupted. A file that cannot be read or is damaged throws.
function refusalsIn(file, began) {
  if (!existsSync(file)) return 0
  const noted = parsed(readFileSync(file, 'utf8'))
  if (!Number.isInteger(noted?.count) || noted.count < 0) throw new Error('the count is damaged')
  return began > noted.at ? 0 : noted.count
}

// Counts one more refusal of the hand-back the head e.agent_id stops with: true, or false when max are counted already. Throws when it cannot count.
// The time beside the count is never before the job's own start, so a clock that was set back does not start the count again.
export function countRefusal(e, max, home) {
  if (!isPathPart(e.session_id) || !isPathPart(e.agent_id)) throw new Error('no usable session or agent id')
  const file = refusalFile(home, e.session_id, e.agent_id)
  const began = jobBeganAt(e)
  const count = refusalsIn(file, began)
  if (count >= max) return false
  mkdirSync(modeRecordDir(home), { recursive: true })
  writeFileSync(file, JSON.stringify({ count: count + 1, at: Math.max(Date.now(), began || 0) }))
  return true
}

// Ends the count when a stop of that head goes through, so its next job starts with none.
export function clearRefusals(e, home) {
  if (!isPathPart(e.session_id) || !isPathPart(e.agent_id)) return
  const file = refusalFile(home, e.session_id, e.agent_id)
  if (existsSync(file)) unlinkSync(file)
}

// Where a session's last start or resume is noted, beside its mode record too.
const startFile = (home, sessionId) => join(modeRecordDir(home), `${sessionId}.started.json`)

// Notes that the session was started or resumed at now, by a Claude Code that has none of the heads an earlier one started.
export function markStarted(sessionId, home, now) {
  mkdirSync(modeRecordDir(home), { recursive: true })
  writeFileSync(startFile(home, sessionId), JSON.stringify({ at: now }))
}

// The time a note holds, or null; a note that is missing, cannot be read or is damaged counts as none.
function notedAt(file) {
  try {
    const at = parsed(readFileSync(file, 'utf8'))?.at
    return Number.isFinite(at) ? at : null
  } catch {
    return null
  }
}

// When a file last changed, or null when there is none. One whose time cannot be read counts as changed now, so its head counts as working.
function changedAt(file, now) {
  try {
    return statSync(file).mtimeMs
  } catch (err) {
    return err.code === 'ENOENT' ? null : now
  }
}

// What is left of limit since then; a time just ahead of now (file times are finer than the clock) counts as now.
const leftOf = (then, limit, now) => Math.max(0, limit - Math.max(0, now - then))

const timeOf = row => (typeof row?.timestamp === 'string' ? Date.parse(row.timestamp) : NaN)
const isInterrupted = row => row?.type === 'user' && textOf(row.message?.content).startsWith(INTERRUPTED)
// Whether a head did nothing after the stop noted at stop. The rows' own times tell, not the file's: rows of other types can follow a stop. With no
// user or assistant row, or none at the end that says when it was written, nothing shows that the head was not resumed.
const isStopped = (said, stop) => stop !== null && Number.isFinite(timeOf(said.at(-1))) && !said.some(row => timeOf(row) > stop)

// What is known of one head: over, whether it works no more; left, the milliseconds of silence after which it is over; lastAt, when it last did
// something (its last row's time, else its transcript's; null when it wrote nothing); rows, the end of its transcript, or null when that
// cannot be read. helpers are the ids of the agents it started: while one of them writes, a silent head waits for it. A head with no transcript
// has not started yet, or never will: a started one writes within the time a reservation is held. A head not seen since the session's last start is over.
export function headState(e, agentId, helpers, home, now) {
  const base = join(subagentsDir(e), 'agent-')
  const started = notedAt(startFile(home, e.session_id)) ?? -Infinity
  const leftSince = (seen, limit) => (seen < started ? 0 : leftOf(seen, limit, now))
  const changed = changedAt(`${base}${agentId}.jsonl`, now)
  if (changed === null) {
    const left = leftSince(changedAt(`${base}${agentId}.meta.json`, now) ?? now, RESERVATION_TTL_MS)
    return { over: left === 0, left, lastAt: null, rows: null }
  }
  const rows = tailEntries(`${base}${agentId}.jsonl`)
  const said = (rows ?? []).filter(row => row?.type === 'user' || row?.type === 'assistant')
  const lastTime = timeOf(rows?.at(-1))
  const head = { lastAt: Number.isFinite(lastTime) ? lastTime : changed, rows }
  const ended = rows !== null && (hasFinished(rows) || isInterrupted(said.at(-1)) || isStopped(said, notedAt(stopFile(home, e.session_id, agentId))))
  if (ended) return { ...head, over: true, left: 0 }
  const left = leftSince(Math.max(changed, ...helpers.map(id => changedAt(`${base}${id}.jsonl`, now) ?? 0)), HEAD_SILENT_MS)
  return { ...head, over: left === 0, left }
}

// The session's heads of one builder type: headState's answer with { agentId, toolUseId }. What cannot be read now (a transcript not written yet,
// a row half written) may be a working head's, so it counts as working until its time is up.
function headsOf(e, type, home, now) {
  const dir = subagentsDir(e)
  if (dir === null) return []
  const agents = namesIn(dir).flatMap(name => {
    const agentId = META_FILE.exec(name)?.[1]
    const meta = agentId === undefined ? null : metaOf(join(dir, name))
    return meta === null ? [] : [{ ...meta, agentId }]
  })
  const helpersOf = id => agents.filter(agent => agent.parent === id).map(agent => agent.agentId)
  return agents.filter(agent => agent.type === type)
    .map(({ agentId, toolUseId }) => ({ agentId, toolUseId, ...headState(e, agentId, helpersOf(agentId), home, now) }))
}

// A head of this builder type still working in e's session, { agentId, left }, or null; left as headState gives it.
export function liveHead(e, type, home, now = Date.now()) {
  const head = headsOf(e, type, home, now).find(({ over }) => !over)
  return head === undefined ? null : { agentId: head.agentId, left: head.left }
}

// The agent id of that head, or null.
export const isLive = (e, type, home, now) => liveHead(e, type, home, now)?.agentId ?? null

// A reservation as found, or null when there is none: when it was taken (its at, else the file's time, so a file cut off mid-write
// still ages) and the Agent call it was taken for.
function readHeld(file) {
  let fd
  try {
    fd = openSync(file, 'r')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  try {
    const { mtimeMs } = fstatSync(fd)
    const data = parsed(readFileSync(fd, 'utf8'))
    const card = typeof data?.card === 'string' && CARD_REF.test(data.card) ? data.card : null
    return { at: Number.isFinite(data?.at) ? data.at : mtimeMs, toolUseId: callIdOf(data?.tool_use_id), card }
  } finally {
    closeSync(fd)
  }
}

// A reservation no head is behind any more: older than its time to live, or taken for a head that is over since.
function isStale(held, e, type, home, now) {
  if (now - held.at >= RESERVATION_TTL_MS) return true
  return held.toolUseId !== null && headsOf(e, type, home, now).some(head => head.over && head.toolUseId === held.toolUseId)
}

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// Makes an empty file; false when one is already there.
function createEmpty(file) {
  try {
    closeSync(openSync(file, 'wx'))
    return true
  } catch (err) {
    if (err.code === 'EEXIST') return false
    throw err
  }
}

function removeFile(file) {
  try {
    unlinkSync(file)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
}

// Whether a lock was left by a stopped run; false when it is gone.
function isAbandoned(lock) {
  try {
    return Date.now() - statSync(lock).mtimeMs >= LOCK_ABANDONED_MS
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}

// Removes an abandoned lock; returns whether it did. One run at a time does it, under a second lock, and tests the age again there:
// only that run removes a lock no run holds, so the lock it tested is the one it removes, never one another run has just taken.
// A second lock a stopped run left is abandoned after the same time.
function breakLock(lock) {
  const guard = `${lock}.break`
  if (!createEmpty(guard)) {
    if (isAbandoned(guard)) removeFile(guard)
    return false
  }
  try {
    if (!isAbandoned(lock)) return false
    removeFile(lock)
    return true
  } finally {
    unlinkSync(guard)
  }
}

// Runs work while holding file's lock.
function withLock(file, work) {
  const lock = `${file}.lock`
  const start = performance.now()
  while (!createEmpty(lock)) {
    if (performance.now() - start >= LOCK_WAIT_MS) throw new Error(`${basename(lock)} stayed taken by another run`)
    if (!(isAbandoned(lock) && breakLock(lock))) pause(LOCK_RETRY_MS)
  }
  try {
    return work()
  } finally {
    unlinkSync(lock)
  }
}

// How many more milliseconds another Agent call's reservation holds the type while no head is behind it; 0 when none does. It only reads; an
// event that names no session has nothing reserved.
export function heldFor(e, type, home, now = Date.now()) {
  if (subagentsDir(e) === null) return 0
  const held = readHeld(reservationFile(home, e.session_id, type))
  return held === null || isStale(held, e, type, home, now) ? 0 : leftOf(held.at, RESERVATION_TTL_MS, now)
}

// Takes the type's reservation for e's Agent call: true when it holds it now, false when another call does. card is the job card the
// call's prompt names (C-<12 hex>, lib/card.mjs), kept in the reservation for the head the call starts, or null. An event that names no
// session has nothing to reserve against.
export function claim(e, type, home, now = Date.now(), card = null) {
  if (subagentsDir(e) === null) return true
  mkdirSync(headsDir(home), { recursive: true })
  const file = reservationFile(home, e.session_id, type)
  const named = typeof card === 'string' && CARD_REF.test(card) ? card : null
  return withLock(file, () => {
    const held = readHeld(file)
    if (held !== null && !isStale(held, e, type, home, now)) return false
    if (held !== null) unlinkSync(file)
    writeFileSync(file, JSON.stringify({ tool_use_id: callIdOf(e.tool_use_id), at: now, card: named }), { flag: 'wx' })
    return true
  })
}

// The job card the Agent call holding the type's reservation named, for the head e starts (SubagentStart, e.agent_id): its C-<12 hex>,
// or null when there is no reservation, it names no card, or the head's meta file shows another Agent call started it. A head whose
// meta file is not written yet, or not readable, is taken as the reservation's: one head of a type starts per session at a time.
export function reservedCard(e, type, home) {
  if (subagentsDir(e) === null) return null
  const held = readHeld(reservationFile(home, e.session_id, type))
  if (held?.card == null) return null
  const base = subagentBase(e, e.agent_id)
  if (base === null) return null
  let startedFor
  try {
    startedFor = metaOf(`${base}.meta.json`)?.toolUseId ?? null
  } catch {
    startedFor = null // a meta file written half: no other call is known to have started this head
  }
  return startedFor === null || startedFor === held.toolUseId ? held.card : null
}

// Whether the head agentId of this builder type is still working in e's session.
export const isWorking = (e, type, agentId, home, now = Date.now()) => headsOf(e, type, home, now).some(head => head.agentId === agentId && !head.over)

// Gives up the type's reservation when the head that stops (e.agent_id) holds it; one another Agent call took is left alone, since a
// newer head of the type may hold it already. A head with no meta file (a session that keeps no transcripts) is taken as the one behind it, as in
// reservedCard. Returns whether one was removed.
export function release(e, type, home) {
  const base = subagentBase(e, e.agent_id)
  if (base === null) return false
  const meta = metaOf(`${base}.meta.json`)
  if (meta !== null && meta.toolUseId === null) return false
  const file = reservationFile(home, e.session_id, type)
  const isMine = () => {
    const held = readHeld(file)
    return held !== null && (meta === null || held.toolUseId === meta.toolUseId)
  }
  // A head that holds none has nothing to give up, and needs no lock (nor a heads folder) to say so.
  if (!isMine()) return false
  return withLock(file, () => {
    if (!isMine()) return false
    unlinkSync(file)
    return true
  })
}
