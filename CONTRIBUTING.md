# Contributing to section-team

Thanks for helping. Bug reports and ideas go through the issue forms; code changes go through pull requests.

## Set up
1. Install Node.js 20.16+ or 22.3+ (CI runs 20.16, 22.3 and 26) and Claude Code with plugin support.
2. Clone the repo (`git clone https://github.com/afel6/section-team.git`) and try your copy once: `claude --plugin-dir <path-to-section-team>`.
3. To keep it on, set `env.CLAUDE_CODE_PLUGIN_DIRS` to the clone's path in `~/.claude/settings.json`; new sessions pick it up. To turn it off, set `"section-team@inline": false` under `enabledPlugins`, or remove the env entry.

## Before you open a pull request
Run every check and make sure all pass:

```bash
npm test
npm run test:board
npm run validate
node scripts/gen-agents.mjs --check
```

## How the code is organised
- `brief/` holds the supervisor's instructions: `core.md` with the `{{TIERS}}` and `{{GATE}}` markers, filled from `tiers-<mode>.md` and `gate-<mode>.md` by `hooks/lib/brief.mjs` and injected at session start. The Balanced brief must stay equal to `tests/fixtures/supervisor-balanced.md`.
- `agents/*.md` are generated. Never edit them by hand: change the roster or the shared text in `scripts/gen-agents.mjs`, then run `node scripts/gen-agents.mjs`.
- `hooks/` holds the hooks (session start, the mode switch check on each prompt, the handback gate, the report writer) and the Team Board (`hooks/register.tsx`). The modes and their gate numbers live in `hooks/lib/mode.mjs`.
- `hooks/lib/head-context.mjs` (the context guard on `SendMessage`) and `hooks/lib/grade.mjs` (the grade-versus-reviewer check at handback) hold the 0.2.3 enforcement. The context guard fails open; the grade check refuses a grade it cannot check.
- `skills/add-skill/` is the procedure for reviewing and installing a skill from GitHub.
- `skills/foundation/` is the supervisor's on-demand procedure for starting a new platform.
- `skills/node-http/` holds the backend section's rules for a server built on node:http itself, loaded only for that server.
- `skills/alive-web/` holds the rules for playful, animated website UI, a go-to skill of the frontend and UI/UX sections, loaded only when the user asked for that look.
- The benchmark harness is not in this repository: it stays at commit [`495874d`](https://github.com/afel6/section-team/tree/495874dbe1999e1d786e4850f66a5aad5241729a/bench), and that commit's [CONTRIBUTING.md](https://github.com/afel6/section-team/blob/495874dbe1999e1d786e4850f66a5aad5241729a/CONTRIBUTING.md) gives its round settings. A benchmark round runs real paid Claude sessions, so only run it if you know the cost.
- `harness/` is tooling for maintainers: `harness/baseline/` records what a machine has installed and how long the hooks take there, `harness/run-record/` puts together the record of one benchmark run, and `node --test --test-concurrency=1 harness/*/*.test.mjs` runs their tests, which `npm test` leaves out.

## Releases
- A release merges to `main` only with a higher version in `.claude-plugin/plugin.json`, because the marketplace serves `main` unless a user pins a ref.
- A version check on pull requests to `main` (`scripts/version-gate.mjs`, run in CI) fails when the version in `plugin.json` is not above the base branch's in the order semver gives; the same version passes only when `hooks/`, `agents/`, `brief/`, `skills/` and `scripts/` are unchanged.
- Tag it `section-team--v<version>` with `claude plugin tag`; earlier tags stay `v0.x.y`.
- Publish a GitHub release for every tag, with the full notes: the changelog sends readers there.
- To roll a bad release back:
  1. Revert its changes on `main` with a pull request.
  2. In the same pull request give `main` a higher version than the bad one, never the old number.
  3. Merge it, then tag it and publish its GitHub release like any other.
  4. Users get it with `claude plugin update section-team@section-team`.
  5. Until then a user can pin the last good version: `#section-team--v<last good version>` in the README's pin command.

## Rules
- Write the failing test first for any change in behaviour, then make it pass.
- Keep files and functions small, validate input at boundaries, and never swallow errors.
- Use conventional commit messages: `feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`, `perf:`, `ci:`.
- Never commit secrets, keys, personal email addresses or private project names. A path may name the PC's user folder only in benchmark tests, fixtures and plans.
