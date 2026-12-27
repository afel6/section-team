// Fails a pull request to main whose .claude-plugin/plugin.json has another version than the base branch and not a higher one, and one that changes shipped
// behaviour (hooks/, agents/, brief/, skills/, scripts/) with the base branch's version. Usage: node scripts/version-gate.mjs <base ref, e.g. origin/main>
import { execFileSync } from 'node:child_process'
import { isMainModule } from '../hooks/lib/paths.mjs'

export const BEHAVIOUR_FOLDERS = ['hooks/', 'agents/', 'brief/', 'skills/', 'scripts/']
const MANIFEST = '.claude-plugin/plugin.json'

// A version as semver has it: three numbers, a pre-release after a - and a build after a +, both in parts that are never empty. No number has a leading zero.
const NUMBER = String.raw`0|[1-9]\d*`
const PRE_RELEASE = String.raw`(?:${NUMBER}|\d*[A-Za-z-][0-9A-Za-z-]*)`
const BUILD = '[0-9A-Za-z-]+'
const VERSION = new RegExp(String.raw`^(${NUMBER})\.(${NUMBER})\.(${NUMBER})(?:-(${PRE_RELEASE}(?:\.${PRE_RELEASE})*))?(?:\+${BUILD}(?:\.${BUILD})*)?$`)
const RELEASE_PARTS = 3

// A version's three numbers and its pre-release parts, those of digits alone as numbers, or null for anything that is no version.
function partsOf(version) {
  const match = typeof version === 'string' ? VERSION.exec(version) : null
  if (match === null) return null
  return [...match.slice(1, 1 + RELEASE_PARTS), ...(match[4]?.split('.') ?? [])].map(part => (/^\d+$/.test(part) ? BigInt(part) : part))
}

// Whether version is above other in semver's order: at the first part that differs a number is below a text, numbers go by size and texts by code unit;
// with none that differs more parts are above fewer, but a pre-release (0.7.0-rc.1) is below its release. A text that is no version is above none, and
// none is above it.
function isAbove(version, other) {
  const [a, b] = [partsOf(version), partsOf(other)]
  if (a === null || b === null) return false
  const at = a.findIndex((part, i) => i < b.length && part !== b[i])
  if (at === -1) return Math.min(a.length, b.length) === RELEASE_PARTS ? a.length < b.length : a.length > b.length
  return typeof a[at] === typeof b[at] ? a[at] > b[at] : typeof a[at] === 'string'
}

// { ok, line } from the changed file paths and the two versions. A version above the base's passes, and so does the base's own when no behaviour file changed.
export function versionGate(changedFiles, baseVersion, headVersion) {
  const behaviour = changedFiles.filter(file => BEHAVIOUR_FOLDERS.some(folder => file.startsWith(folder)))
  const isUp = isAbove(headVersion, baseVersion)
  const isSame = headVersion === baseVersion
  if (behaviour.length === 0 && (isSame || isUp)) {
    return { ok: true, line: 'no file under hooks/, agents/, brief/, skills/ or scripts/ changed: no version bump needed' }
  }
  if (isUp) return { ok: true, line: `behaviour files changed and the version moved from ${baseVersion} to ${headVersion}` }
  const told = `${MANIFEST} is ${isSame ? 'still ' : ''}at ${headVersion}${isSame ? '' : `, not above ${baseVersion}`}, the base branch's version`
  if (behaviour.length === 0) return { ok: false, line: `${told}: bump it, or leave it as it is there` }
  const changed = `${behaviour.length} file(s) under hooks/, agents/, brief/, skills/ or scripts/ changed (first: ${behaviour[0]})`
  return { ok: false, line: `${changed} but ${told}: bump it` }
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

// The gate against a base ref, reading the three-dot diff (what the branch changed since it left the base) and the base's manifest. --no-renames lists a
// moved file by its old path too, and -z gives each path as it is: git's plain list puts one with a letter outside ASCII in quotes.
export function gateAgainst(base, run = git) {
  const changed = run('diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`).split('\0').filter(Boolean)
  const baseVersion = JSON.parse(run('show', `${base}:${MANIFEST}`)).version
  const headVersion = JSON.parse(run('show', `HEAD:${MANIFEST}`)).version
  return versionGate(changed, baseVersion, headVersion)
}

if (isMainModule(import.meta.url)) {
  const base = process.argv[2]
  if (!base) {
    console.error('usage: node scripts/version-gate.mjs <base ref>')
    process.exit(2)
  }
  try {
    const { ok, line } = gateAgainst(base)
    console.log(`version gate: ${line}`)
    process.exit(ok ? 0 : 1)
  } catch (err) {
    console.error(`version gate: could not compare with ${base}: ${String(err.message ?? err).split('\n')[0]}`)
    process.exit(2)
  }
}
