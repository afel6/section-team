// Fails a pull request to main that changes shipped behaviour (hooks/, agents/, brief/, skills/, scripts/) but leaves
// .claude-plugin/plugin.json's version as it is on the base branch. Usage: node scripts/version-gate.mjs <base ref, e.g. origin/main>
import { execFileSync } from 'node:child_process'
import { isMainModule } from '../hooks/lib/paths.mjs'

export const BEHAVIOUR_FOLDERS = ['hooks/', 'agents/', 'brief/', 'skills/', 'scripts/']
const MANIFEST = '.claude-plugin/plugin.json'

// { ok, line } from the changed file paths and the two versions. A manifest version that differs from the base's, either way, passes.
export function versionGate(changedFiles, baseVersion, headVersion) {
  const behaviour = changedFiles.filter(file => BEHAVIOUR_FOLDERS.some(folder => file.startsWith(folder)))
  if (behaviour.length === 0) return { ok: true, line: 'no file under hooks/, agents/, brief/, skills/ or scripts/ changed: no version bump needed' }
  if (baseVersion !== headVersion) return { ok: true, line: `behaviour files changed and the version moved from ${baseVersion} to ${headVersion}` }
  return { ok: false, line: `${behaviour.length} file(s) under hooks/, agents/, brief/, skills/ or scripts/ changed (first: ${behaviour[0]}) but ${MANIFEST} is still at ${baseVersion}, the base branch's version: bump it` }
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

// The gate against a base ref, reading the three-dot diff (what the branch changed since it left the base) and the base's manifest.
export function gateAgainst(base, run = git) {
  const changed = run('diff', '--name-only', `${base}...HEAD`).split(/\r?\n/).filter(Boolean)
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
