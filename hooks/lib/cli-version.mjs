import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'

// The Claude Code versions this plugin's hooks and board were tested on (the first release below it needed, the last one checked).
export const TESTED_MIN = '2.1.318'
export const TESTED_MAX = '2.1.345'

const SEMVER = /\b(\d+)\.(\d+)\.(\d+)\b/
const parts = v => SEMVER.exec(v)?.slice(1, 4).map(Number) ?? null

const compare = (a, b) => a.reduce((diff, x, i) => diff || x - b[i], 0)

// The one-line notice when version lies outside the tested range, or null (inside the range, or no version known).
export function driftLine(version) {
  const v = parts(version)
  if (v === null) return null
  const outside = compare(v, parts(TESTED_MIN)) < 0 || compare(v, parts(TESTED_MAX)) > 0
  return outside ? `Claude Code ${v.join('.')} is outside the range section-team was tested on (${TESTED_MIN} to ${TESTED_MAX}); hooks or the Team Board may misbehave` : null
}

// driftLine at most once per Claude Code version: file keeps the version last told, so later sessions on it say nothing.
// A file that cannot be read or written costs nothing but a repeat of the line.
export function driftLineOnce(version, file) {
  const line = driftLine(version)
  if (line === null) return null
  const v = parts(version).join('.')
  try {
    if (readFileSync(file, 'utf8').trim() === v) return null
  } catch { /* no record yet */ }
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, v)
  } catch { /* told again next session */ }
  return line
}

// The running Claude Code's version, or null. The hook input and the environment carry none, so: CLAUDE_CODE_EXECPATH (set by Claude Code
// itself) names the running binary; a version in its folder names (native and desktop installs) is read without a spawn, else the binary
// is asked once with --version (3 s limit). Never the first `claude` on PATH, which may be another install. run is injectable for tests.
export function detectCliVersion(env = process.env, run = (file, args) => execFileSync(file, args, { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })) {
  const exec = env.CLAUDE_CODE_EXECPATH
  if (typeof exec !== 'string' || exec === '') return null
  const fromPath = exec.split(/[\\/]/).slice(0, -1).reverse().map(parts).find(Boolean) ?? parts(basename(exec))
  if (fromPath) return fromPath.join('.')
  if (!/^claude/i.test(basename(exec))) return null // a node binary would run something else
  try {
    return parts(run(exec, ['--version']))?.join('.') ?? null
  } catch {
    return null
  }
}
