// The git time of one hook process. The hooks that write a hand-back record, session start and the pre-tool hook run under a 10 s timeout (but the
// pre-tool hook's entry for Agent calls has 5 s, runs no git, and refuses the call when its time runs out), and
// everything git does for them counts against it: the project root, the mode file's tracking, the settings folders, the checkout, the trees and
// the diff. Such a hook's entry starts the clock once (startHookClock) as its first step; each git call then gets the time that is left, at most
// its own cap, and running out is an answer git did not give (a GAP code in the record), not a killed hook. Any other process the hook waits
// for takes its limit here too, or comes first and is short. Where no clock was started (tests, other hooks) every call keeps its own cap.
export const GIT_BUDGET_MS = 7_000 // kept well below the hook's 10 s, so that what follows the last git call still fits
export const GIT_CALL_CAP_MS = 5000 // the most one git call may take, clock or none (mode.mjs repeats it: it imports nothing)

let deadline = null

// Starts the clock; returns its start, which recordHandback takes as startedAt.
export function startHookClock(now = performance.now()) {
  deadline = now + GIT_BUDGET_MS
  return now
}

// The whole ms left until a deadline (a performance.now() reading), never 0, which spawn and exec take as no limit.
export const timeLeft = (until, now = performance.now()) => Math.max(1, Math.ceil(until - now))

// The ms a git call, or another process the hook waits for, may take: its cap, or what is left of the budget when a clock runs.
export const gitTimeout = (cap = GIT_CALL_CAP_MS) => (deadline === null ? cap : Math.min(cap, timeLeft(deadline)))

// mode.mjs imports nothing (the board loads it), so it finds the clock here.
globalThis[Symbol.for('section-team.gitTimeout')] = gitTimeout
