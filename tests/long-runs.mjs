// Long runs of the characters a message is written in, for the tests that reading one takes time in step with its length.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const CHARS = [' ', '\t', 'a', '7', '.', '/', '\\', '-', '#', '`', '*', '"', ':', '\n']
const RUN = 50_000
// Over ten times what a reading in step with the length takes, and under a fifth of what a pattern takes that starts again at each character of a run.
const LIMIT_MS = 1000
const TRIES = 3

// Each character alone, and each two of them in turn.
export const LONG_RUNS = CHARS.flatMap((x, n) => [x.repeat(RUN), ...CHARS.slice(n + 1).map(y => (x + y).repeat(RUN / 2))])

// Fails when read(text) is over the limit at every try, so a machine that is busy for a moment does not fail it.
export function assertReadsFast(read, text, place, limit = LIMIT_MS) {
  const took = Array.from({ length: TRIES }, () => Infinity)
  for (let n = 0; n < TRIES && took.every(ms => ms > limit); n++) {
    const start = performance.now()
    read(text)
    took[n] = performance.now() - start
  }
  const run = JSON.stringify(text.slice(text.length / 2, text.length / 2 + 2))
  assert.ok(took.some(ms => ms <= limit), `${place}, a run of ${run}: ${took.map(Math.round)} ms, over ${limit} ms each time`)
}
