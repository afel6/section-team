// One decision per PreToolUse call, so a test asserts exactly 'deny' or exactly 'allow', never "not allow".
// Takes a check() verdict ({ reason, notice }) or a spawned hook's result: the hook allows by printing nothing and denies
// with permissionDecision 'deny'. Anything else (a fail-open notice, a crash) is neither and comes back as its own text.
export function decisionOf(result) {
  if (typeof result?.stdout !== 'string') {
    if (result?.reason === null) return 'allow'
    return typeof result?.reason === 'string' && result.reason !== '' ? 'deny' : `no verdict: ${JSON.stringify(result)}`
  }
  if (result.status !== 0) return `exit ${result.status}: ${result.stderr}`
  if (result.stdout === '') return 'allow'
  try {
    return JSON.parse(result.stdout)?.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : `printed ${result.stdout}`
  } catch {
    return `printed ${result.stdout}`
  }
}
