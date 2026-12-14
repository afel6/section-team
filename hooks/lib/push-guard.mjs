// Best-effort deny of the commands a section-team builder must never run (the SAFETY rule in the agent files).
// It reads the command text only: a script file, a shell or git alias (git config is never read) or an encoded command gets past it,
// so it is a guard rail, not a sandbox.

// Every place a new command can start: ( ) { } $( backtick, & && | || ; and line breaks. Quotes are not respected, so a destructive
// command quoted inside another (bash -c "git push") is still found; over-blocking those verbs for builders is accepted.
const SPLIT = /[(){}`;&|\r\n]+/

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
  // Short flags may be clustered (-Df, -fD, -df): -D, or a delete with a force, deletes an unmerged branch.
  const short = args.filter(a => /^-[A-Za-z]+$/.test(a)).join('')
  const force = short.includes('f') || args.includes('--force')
  if (sub === 'branch' && (short.includes('D') || (force && (short.includes('d') || args.includes('--delete'))))) return 'git branch -D'
  if (sub === 'checkout' && args.some(a => a === '.' || a === ':/')) return 'git checkout -- .'
  if (sub === 'restore' && args.some(a => a === '.' || a === ':/')) return 'git restore .'
  if (sub === 'rebase') return 'git rebase'
  if (sub === 'filter-branch' || sub === 'filter-repo') return 'git filter-branch'
  return null
}

function otherRule(words) {
  const lower = words.map(w => w.toLowerCase())
  const has = (...seq) => seq.every((s, j) => lower[j] === s)
  if (has('npm', 'publish') || has('pnpm', 'publish') || has('yarn', 'publish') || has('yarn', 'npm', 'publish')) return 'package publish'
  if (has('gh', 'release', 'create')) return 'gh release create'
  if (has('gh', 'pr', 'merge')) return 'gh pr merge'
  return null
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
// Shell keywords that start a command after them: `if true; then git push; fi`.
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'done', 'fi', 'while', 'until'])
// Programs that run the command named in their arguments: bash -c, pwsh -Command, cmd /c, xargs, env X=1, sudo and the like.
const WRAPPER = /^(?:.*[\\/])?(?:sudo|command|exec|nohup|time|env|xargs|call|(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?$/i
// The programs the rules below look at.
const GUARDED = /^(?:.*[\\/])?(?:git|npm|pnpm|yarn|gh)(?:\.exe)?$/i

// The command's words, quotes removed, with leading `VAR=value` words and shell keywords dropped, so the program is words[0]. After a
// wrapper the first guarded program is taken, whatever flags and values come between; a segment that starts with anything else is
// left as it is, so `echo "git push"` and `git log --grep push` stay allowed.
function words(all) {
  let i = 0
  while (i < all.length && (ASSIGNMENT.test(all[i]) || KEYWORDS.has(all[i].toLowerCase()))) i++
  if (!WRAPPER.test(all[i] ?? '')) return all.slice(i)
  const at = all.findIndex((w, j) => j > i && GUARDED.test(w))
  return at < 0 ? [] : all.slice(at)
}

// Quote-blind pass: quotes removed, split everywhere, so `bash -c "git push"` is found.
const blindSegments = command => command.split(SPLIT).map(s => s.replace(/["']/g, '').split(/\s+/).filter(Boolean))

// Quote-aware pass: a quoted span stays one word and is never split, so `git -C "C:/Program Files (x86)/r" push` is found.
function quotedSegments(command) {
  const segments = []
  let current = ''
  let quote = null
  for (const ch of command) {
    if (quote) quote = ch === quote ? null : quote
    else if (ch === '"' || ch === "'") quote = ch
    else if (SPLIT.test(ch)) { segments.push(current); current = ''; continue }
    current += ch
  }
  segments.push(current)
  return segments.map(s => (s.match(/"[^"]*"?|'[^']*'?|[^\s"']+/g) ?? []).map(w => w.replace(/["']/g, '')).filter(Boolean))
}

function ruleOf(segments) {
  for (const segment of segments) {
    const w = words(segment)
    const git = gitCall(w)
    const rule = (git && gitRule(git)) ?? otherRule(w)
    if (rule) return rule
  }
  return null
}

// The name of the rule a command breaks, or null. A command is denied when either pass finds a rule.
export function pushRule(command) {
  if (typeof command !== 'string') return null
  return ruleOf(blindSegments(command)) ?? ruleOf(quotedSegments(command))
}

export const pushDenyReason = rule => `section-team: builders never run \`${rule}\` (the no-push, no-destroy rule, enforced by this hook on a best-effort basis); hand back \`Status: blocked\` naming the command and the user can run it themselves.`
