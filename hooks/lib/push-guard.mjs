// Best-effort deny of the commands a section-team builder must never run (the SAFETY rule in the agent files).
// It reads the command text only: a script file, an alias or an encoded command gets past it, so it is a guard rail, not a sandbox.

const SPLIT = /&&|\|\||;|\||\r?\n/

// git global options that take a value: `git -C <dir> push`, `git -c k=v push`.
const GIT_GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'])

// The subcommand of a git call and its remaining arguments, or null when the segment is not a git call.
function gitCall(words) {
  if (!/^(?:.*[\\/])?git(?:\.exe)?$/i.test(words[0] ?? '')) return null
  let i = 1
  while (i < words.length && words[i].startsWith('-')) i += GIT_GLOBAL_WITH_VALUE.has(words[i]) ? 2 : 1
  return i < words.length ? { sub: words[i].toLowerCase(), args: words.slice(i + 1) } : null
}

function gitRule({ sub, args }) {
  if (sub === 'push') return args.some(a => a === '--force' || a.startsWith('--force-with-lease') || /^-[a-z]*f[a-z]*$/.test(a)) ? 'git push --force' : 'git push'
  if (sub === 'reset' && args.includes('--hard')) return 'git reset --hard'
  if (sub === 'clean' && args.some(a => /^-[a-z]*f/.test(a) || a === '--force')) return 'git clean -f'
  if (sub === 'branch' && args.some(a => a === '-D' || (a === '--delete' && args.includes('--force')))) return 'git branch -D'
  if (sub === 'checkout' && args.includes('--') && args.some(a => a === '.' || a === ':/')) return 'git checkout -- .'
  if (sub === 'restore' && args.some(a => a === '.' || a === ':/')) return 'git restore .'
  if (sub === 'rebase') return 'git rebase'
  if (sub === 'filter-branch' || sub === 'filter-repo') return 'git filter-branch'
  return null
}

function otherRule(words) {
  const lower = words.map(w => w.toLowerCase())
  const has = (...seq) => seq.every((s, j) => lower[j] === s)
  if (has('npm', 'publish') || has('pnpm', 'publish') || has('yarn', 'npm', 'publish')) return 'package publish'
  if (has('gh', 'release', 'create')) return 'gh release create'
  if (has('gh', 'pr', 'merge')) return 'gh pr merge'
  return null
}

// The command's words with leading `VAR=value` words, `&` (PowerShell call) and wrappers dropped, so the program is words[0].
const WRAPPERS = new Set(['sudo', 'command', 'time', 'env', 'nohup', '&', 'call'])
function words(segment) {
  const all = (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(w => w.replace(/^["']|["']$/g, ''))
  let i = 0
  while (i < all.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(all[i]) || WRAPPERS.has(all[i]))) i++
  return all.slice(i)
}

// The name of the rule a command breaks, or null.
export function pushRule(command) {
  if (typeof command !== 'string') return null
  for (const segment of command.split(SPLIT)) {
    const w = words(segment)
    const git = gitCall(w)
    const rule = (git && gitRule(git)) ?? otherRule(w)
    if (rule) return rule
  }
  return null
}

export const pushDenyReason = rule => `section-team: builders never run \`${rule}\` (the no-push, no-destroy rule, enforced by this hook on a best-effort basis); hand back \`Status: blocked\` naming the command and the user can run it themselves.`
