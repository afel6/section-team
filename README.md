# section-team

[![test](https://github.com/afel6/section-team/actions/workflows/test.yml/badge.svg)](https://github.com/afel6/section-team/actions/workflows/test.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) [![Latest release](https://img.shields.io/github/v/release/afel6/section-team)](https://github.com/afel6/section-team/releases)

A Claude Code plugin that turns every session into a **supervisor** of a small engineering team: every job goes to an Opus specialist builder **section**, three advisors give advice without changing files, and a builder's done hand-back of changed code needs a passing Opus grade from the **reviewer gate** (best effort), or it hands back as `partial`, `blocked` or `ungraded`. The gate refuses a grade it cannot check, and it does not grade fixes made after a pass or after the final review. Each project picks a **mode** (Balanced or Max) or turns the team **off**, and a live **Team Board** shows who is working. Terms: [Glossary](#glossary).

![Team Board office](docs/img/office.png)

*The board's office, drawn by the plugin's own code: one creature per builder section ([names](docs/how-it-works.md#team-board)).*

Current version: 0.6.6. What changed: [CHANGELOG.md](CHANGELOG.md).

## Quickstart
**Who it is for:** multi-area Node.js builds where you want a reviewer gate and saved reports, on a usage plan with room. Every job, even a question, wakes an Opus section, so it is not for Q&A or quick edits.

**Cost:** about 7× your normal Claude Code usage in Balanced (the default; an equal-weight average over a small, a single-area and a multi-area task) and about 10× in Max; on a subscription plan, expect to reach your usage limits about 7× sooner in Balanced. Multi-area work, the stated audience, cost 12.40× usage and 9.61× wall time on round nx's multi-area task (release candidate).

**Value:** 0.6.0 itself was never measured; the figures come from the builds nearest to it. Blind judges scored the code higher, most on tests; no meaningful correctness gain has been measured ([Cost and value](#cost-and-value)).

- **Needs:** Claude Code 2.1.318, Node 20.16+ or 22.3+, git 2.31+ and first-party access to Opus 5.5 ([details](#install)).
- **Try it in one project first:** run `claude plugin install section-team --marketplace afel6/section-team --scope local` in a shell from the project folder, then start a new session.
- **Every project:** `/plugin install section-team --marketplace afel6/section-team` (user scope: the supervisor in every project), then start a new session.
- **Block pushes:** a hook refuses builders' push and destructive commands, best effort; your own session is not covered. To block it there, add `"permissions": {"deny": ["Bash(git push *)"]}` to `~/.claude/settings.json` ([limits, and the Windows PowerShell caveat](docs/how-it-works.md#enforce-the-no-push-rule-yourself)).
- **Privacy:** skills.sh search is off by default; opt in with `SECTION_TEAM_SKILL_SEARCH=1` ([Network](#what-changes-in-your-sessions)).
- **Pinned (recommended for teams):** `/plugin marketplace add afel6/section-team#section-team--v0.6.6`, then `/plugin install section-team@section-team` ([why](#install)).
- **Turn it off:** `/team mode off` for one project (if the board does not load and `/team` is missing, put `{"mode": "off"}` in `.team/mode.json`), `claude plugin disable section-team@section-team` for every project, or `claude plugin uninstall section-team@section-team`, then `claude plugin marketplace remove section-team`, to remove it. Installed with `--scope local`? Add it to disable and uninstall. Off applies from your next session, `/clear` or `/compact` ([details](#turn-it-off-or-uninstall)).

## Cost and value
Round nx (2026-11), the newest measurement, compared plain Claude Code, the previous release (0.5.1) and the release candidate (v0.6.0-rc.1), both in Balanced, on three tasks. A group is one run of each setup, scored blind. Gaps are five-dimension means out of 10, with no pre-set bar.

| Task size | Cost | Wall time | Judged gap over plain Claude Code | Groups | Judge | Nearest build to 0.6.0 |
|---|---|---|---|---|---|---|
| Small fix | 2.92× | 3.00× | +1.00 | 5 | Codex | 0.5.1 |
| Single-area task | 3.26× | 3.13× | +0.55 | 2 | Codex | release candidate |
| Multi-area task | 12.40× | 9.61× | not quoted (a flagged run in each group) | 2 | Codex | release candidate |

- **What it costs:** about 7× your normal Claude Code usage in Balanced (the default), averaged over task sizes, and, in Max, about 10× on 0.3.0-era rounds (up to 13.0× on the platform-sized p1 task), not re-measured for 0.6.0, which changes Max too (its default rules now yield to project rules, builders carry a safety rule, and the supervisor asks before MCP writes and blocked commands; [changelog](CHANGELOG.md)). Multi-area work in Balanced cost 12.40× (release candidate) and 14.17× (0.5.1) in round nx. Max took 6 to 12× the wall time in earlier rounds.
- **What you get:** blind judges scored the plugin's code higher, the largest part (42-44% in the mode round) for bigger test suites. No meaningful correctness gain has been measured: hidden tests tied in most rounds, the plugin passed fewer in the first three p1 rounds, and at most 2 more of 148 on one hq task (2 runs). Its own suites caught about as many seeded near-miss bugs as solo's ([mode round](docs/how-it-works.md#modes-in-detail), [round nx](docs/benchmark-nx-2026-11.md)).
- **How firm that is:** the small-fix gain's 95% range includes zero (5 groups: v0.5.1 +1.00 [-0.17, +2.17], rc.1 +0.62 [-0.74, +1.98]), and the single-area gap rests on 2 groups, too few for a range.
- **Known issue:** in multi-area work the supervisor can pass final-review fixes on without having them graded again; seen in 2 of 4 plugin runs on round nx's multi-area task ([details](docs/benchmark-nx-2026-11.md)). 0.6.0 adds a Stop notice for it (a notice, not a refusal; unmeasured).
- **Limits:** the sections' large prompts were tuned on the Node benchmark tasks (in-sample).

## What you will see
Format example, two sections awake:
```
Team · ● frontend running · ● testing waiting · 11 asleep
```
The grade is a same-model check, not calibrated against blind judges, and it ran high: in a benchmark, one reviewer passed work at 8 to 9 that blind judges scored about 7 ([benchmark](docs/benchmark-2026-10-24.md)), and in the one real-use look, final reviews failed 4 of 10 despite section grades of mostly 8 and 9 ([details](docs/plans/2026-11-05-platform-readiness-plan.md)).

### Your first task
1. Ask the supervisor: "Add a `/health` endpoint to the API, with a test."
2. It wakes the matching section; `/team` opens its box, which reads `Done · <job> · <grade>/10` at the end (`partial`, `blocked` or `ungraded` shows as a problem).
3. The REPORT is in `.team/reports/<date>/` and ends with a `Plugin:` line (version and mode). `Status:` is `done`, `partial`, `blocked` or `ungraded`; `Quality:` is `<overall>/10 (reviewer, <n> fix rounds)`, or `n/a (no code)`.
4. The supervisor closes with a `## Team summary`, saved beside the REPORTs.

## What changes in your sessions
- **Hooks.** SessionStart (adds the supervisor's brief), SubagentStart, PreCompact, UserPromptSubmit, PreToolUse, PostToolUse, SubagentStop and Stop run in every session ([run time](docs/how-it-works.md#requirements-in-detail)). They fail open, most failures with one line, and a section transcript the context guard cannot read gets one line too; Agent calls fail closed, so does a graded done hand-back, and so does an advisor's write: if that check itself fails, the write is refused. Two rules limit every Agent call: [one working section per type, a `Packet:` line per reviewer](docs/how-it-works.md#sections); refusals name the way on.
- **Files in each git repo.** `.team/`: notes, reports, gaps, records, `mode.json`/`mode-choice.json` and tmp (a reviewer packet there is a copy of the checkout until its review ends or build fails); `.claude/agent-memory-local/<section>/`. Hooks commit nothing; sections may commit their work. The plugin adds both to `.git/info/exclude`, which only git reads: `npm publish`, `docker build` (`COPY . .`), zip exports and cloud sync ignore it, so add both to `.dockerignore` and `.npmignore`. The newest 20 saved long prompts stay; REPORTs and memory are never pruned ([in full](docs/how-it-works.md#what-changes-in-your-sessions-in-full)).
- **Your home folder,** under `~/.claude/section-team/`: one status file per chat (project folder, the first 80 characters of your latest request with recognised secrets replaced by `[redacted]`, and token counts; kept 7 days), mode records, section reservations, job cards, and your names, office, roster and trust files.
- **Skill installs ask you.** A section may suggest a skill, and the supervisor is told to ask before installing it into `~/.claude/skills/`, unless you set `SECTION_TEAM_AUTO_INSTALL_SKILLS=1` in your user settings and trust its owner ([details](#sections)). That is an instruction, not a hook: no guarantee. Project settings that set it, `HOME` or `USERPROFILE` keep installs off ([details](#modes)), but a project's `.claude/settings.json` can still add hooks, so check it in cloned repos.
- **Sections do not see your user rules** (`~/.claude/CLAUDE.md`, `~/.claude/rules`): `omitClaudeMd` in all 16 agent files drops user, project and local CLAUDE.md files and `~/.claude/rules`. Sections read the project's CLAUDE.md, AGENTS.md and `.claude/rules/*.md` only because their prompt tells them to, so put rules you rely on in the project. Builders carry their own rule: no push, force-push, deploy or destructive git without your yes. A hook also refuses those commands, best effort ([limits](docs/how-it-works.md#enforce-the-no-push-rule-yourself)).
- **Network.** No telemetry: the hooks and the board make no network calls. Sections use WebFetch and WebSearch. The skills.sh search is off by default (a hook refuses sections' WebFetch there); with `SECTION_TEAM_SKILL_SEARCH=1` in your user environment, sections may send search words taken from your task to skills.sh when no installed skill fits. The supervisor may search GitHub.
- **In a project set to off,** the hooks still start on every prompt and matched tool call (one git call per prompt) but do almost nothing for the supervisor; a project's first session may already have written `.team/` and the exclude lines. Off applies from your next session, `/clear` or `/compact`. To try the plugin in one project only, install it with `--scope local`.

## Install
**Needs:** Claude Code 2.1.318 (tested; this release has not been run on an older one, and before 2.1.280 the `opus` alias did not mean Opus 5.5), Node 20.16+ or 22.3+ and git 2.31+ on PATH (without Node every prompt and matched tool call shows a hook error, and every Agent call is refused), and first-party access to Opus 5.5 (Bedrock, Vertex and Foundry are untested; on Foundry the `opus` alias means Opus 4.6).

`/plugin install section-team --marketplace afel6/section-team`, or in two steps: `/plugin marketplace add afel6/section-team`, then `/plugin install section-team@section-team`.

**Pin a release (recommended for teams).** Without a ref the marketplace serves `main`, which moves only at releases. Claude Code takes `#ref` on a GitHub source to pin a tag ([docs](https://code.claude.com/docs/en/plugins/install#add-a-marketplace)): `/plugin marketplace add afel6/section-team#section-team--v0.6.6`, then `/plugin install section-team@section-team`.
**Tested on:** Claude Code 2.1.318 to 2.1.345; outside that range session start prints a notice, once per CLI version. Live sessions ran only on Windows 11 and cloud Linux; macOS has CI unit tests only.

### Turn it off or uninstall
- **Turn it off in one project:** `/team mode off`, **Off** in the Mode picker, or `{"mode": "off"}` in `.team/mode.json`: no brief, and session start writes nothing in the project. It applies from your next session, `/clear` or `/compact`. `/team mode balanced` turns it back on: the brief waits for those too, the Agent-call rules hold at once. A committed off holds in every clone ([in full](docs/how-it-works.md#modes-in-detail)).
- **Every project, still installed:** `claude plugin disable section-team@section-team`; `claude plugin enable section-team@section-team` turns it back on. Installed with `--scope local`: add it to both.
- **Remove it:** `claude plugin uninstall section-team@section-team` (user scope is its default), with `--scope local` for a local install, where a plain `uninstall` fails. Then `claude plugin marketplace remove section-team`.
- **What stays behind** (delete by hand): `.team/` and `.claude/agent-memory-local/` in each project, the two `.git/info/exclude` lines, `~/.claude/section-team/` and skills you installed.
- **Install record, 2026-12-15** (0.6.3 branch, Windows 11): on Claude Code 2.1.335, strict validation exited 0 and the board tests passed 99, failed 0 ([details](docs/how-it-works.md#requirements-in-detail)).

## Results
**Round nx (2026-11-23), the newest.** **solo** is plain Claude Code (plugin off), **base** is section-team v0.5.1 and **team** is v0.6.0-rc.1, which added a direct tier (L1) for small fixes, both in Balanced.
- Tasks h8 (a small fix, 5 groups), h9 (single-area, 2) and h10 (multi-area, 2) were written by Claude agents that week; one judge, Codex, scored every group blind (five-dimension means).
- L1 met its cost bar (0.65× base on h8) and missed its quality bar (team − base −0.38, 95% CI [−1.67, +0.91] over 5 groups; bar at least −0.25), both pre-registered in the public tag `nx-freeze`, so it was reverted.
- 0.6.0 is rc.1 without L1, plus unmeasured hook, gate and board changes ([changelog](CHANGELOG.md)), docs and labels; no round measured that exact build.
- The nearest figures for 0.6.0 are base on h8 and team on h9 and h10, where L1 did not fire; h10's quality is not quoted (a flagged run in each group).
- Gaps against solo are reported, with no pre-set bar. Every setup passed every hidden test, so they do not separate the setups. Details: [docs/benchmark-nx-2026-11.md](docs/benchmark-nx-2026-11.md); data: [`bench/data/nx/`](https://github.com/afel6/section-team/tree/495874dbe1999e1d786e4850f66a5aad5241729a/bench/data/nx/).

**Earlier rounds** rest on 2 or 3 runs per setup, with baselines that were not always a clean profile: [docs/benchmark-p1-hq-fx-2026-11.md](docs/benchmark-p1-hq-fx-2026-11.md), [docs/benchmark-2026-10-24.md](docs/benchmark-2026-10-24.md), [baselines](docs/how-it-works.md#earlier-rounds-and-baselines).

Never benchmarked: the database, devops, uiux and mobile sections, the data-scientist advisor, any non-Node stack, and the desktop flows. Not measured: any saving in real use.

## Use
- Talk to the supervisor. Each job wakes the matching builder section, which writes code and tests and runs its reviewer gate; multi-area work also wakes testing, and work for 3+ builder sections (testing, docs, the security pass and advisors not counted) shows a plan first ([in full](docs/how-it-works.md)).
- **Notes** go to `.team/notes/` and stay out of git ([to keep them](docs/how-it-works.md#reports-notes-and-long-messages)).
- **Memory guard (opt-in).** Once you set a memory limit it stops processes the session started that go over it ([how to turn it on](docs/how-it-works.md#memory-guard-opt-in)).

## Modes
Lean, the third, was removed in 0.3.0 (a saved `lean` runs as Balanced, with one line saying so).

| Picker label | Usage behind the label | Reviewer gate |
|---|---|---|
| Balanced · ~7× avg, 12–14× multi-area | Round nx (reported, 9 runs per setup): v0.6.0-rc.1 at 7.26× plain Claude Code, three tiers weighted equally; estimated 7.48× with v0.5.1's h8 in place of the reverted L1. | Opus. Pass: overall at least 8, no item under 6. 2 fix rounds. |
| Max · ~10× usage | About 10× on 0.3.0-era rounds (up to 13.0× on the platform-sized p1 task), not re-measured for 0.6.0, which changes Max too ([Cost and value](#cost-and-value)). | Opus. Pass: overall at least 9, no item under 7. 2 fix rounds. |

**Max** adds proof steps: tests first, probes, security reviews, two final reviews on multi-area work, a grade on every changed file ([in full](docs/how-it-works.md#max)).

- **Mode file:** `.team/mode.json`; no file means Balanced. One committed to a cloned repo that asks for Max runs at Balanced until you opt in with `/team mode max`. Only `SECTION_TEAM_AUTO_INSTALL_SKILLS=1` in your user settings turns automatic skill installs on: a project's `.claude/settings.json` or `settings.local.json` that sets this variable, `HOME` or `USERPROFILE` (a key in any letter case counts) keeps automatic installs off, with one line saying so. [More](docs/how-it-works.md#mode-file).

## Team Board
- The strip (who is awake, tokens, helpers, mode picker), `/team` (one box per awake section, with its grade) and `/chats` (one card per open chat) show on the computer (terminal, desktop app, VS Code; mobile unconfirmed) and use the early-access Mods API, tested on Claude Code 2.1.318. If the board does not load, a line per session says: "section-team: the Team Board did not load or is failing in this session (Claude Code's early-access Mods API); /team and the Mode picker are unavailable, and .team/mode.json still sets the mode." Without it, turn the team off with `{"mode": "off"}` in `.team/mode.json`.
- Outside the terminal the board shows an office with a creature per builder. Each hops on hover; press to squish, click to fling (not VS Code). This version is untried by hand there. The terminal keeps the text board. Names, looks and motion (`/team name`, `/team office`; `/team office calm|lively`, default calm): [details](docs/how-it-works.md#team-board). Opt-in extras: [playful UI](docs/playful-ui.md).

## Sections
Builders: frontend, backend, database, testing, security, devops, uiux, docs, ai-llm, mobile. Advisors, which change no project files: ai-engineer, data-scientist, plan-advisor. In full: [docs/how-it-works.md](docs/how-it-works.md#sections).
- **Models:** Sections and the reviewer use the `opus` model alias (they follow your session's Opus version, or the alias default), the coder `sonnet` and the scout `haiku` (`opus` has meant Opus 5.5 since Claude Code 2.1.280).
- **Skills:** a section never installs one; it names a `Suggested skill:` and the supervisor asks you, then installs it through `section-team:add-skill` after a safety review and saves the assignment in `~/.claude/section-team/roster-extra.json`: after `claude plugin update`, run `node "<plugin root>/scripts/assign-skill.mjs" --reapply` once to restore it (session start shows the exact command when the agents lack it). With automatic installs on, a suggested or found skill installs without asking only if its owner is listed in `~/.claude/section-team/trusted-sources.json`.
- **Reviewer gate:** builders send changed files to `section-team:reviewer`; a hook refuses (outside auto mode at most 3 times, then it tells you) a done hand-back with changed code and no passing grade, a grade it cannot check, or no REPORT, so the section runs the reviewer or hands back as `partial`, `blocked` or `ungraded`. Small fixes after a pass are not graded again, and the supervisor's after the final review only get a Stop notice (the known issue above).
- **Tools and MCP grants:** builder heads get no project MCP servers; frontend, testing, uiux and ai-llm also list `mcp__Claude_Browser__*`, `mcp__chrome-devtools__*` and `mcp__playwright__*`; whether those wildcards take effect is unchecked. No section gets `mcp__claude-in-chrome__*` (your logged-in Chrome) ([the list](docs/how-it-works.md#sections)).

## Long sessions
Long sessions and multi-area platforms: [docs/long-sessions.md](docs/long-sessions.md).

## Glossary
- **Section:** an Opus specialist agent, a builder or an advisor.
- **Helper:** a section's cheaper agent: the scout (reads) or the coder (routine code).
- **Reviewer gate:** `section-team:reviewer` grading a builder's changed files.
- **REPORT:** a section's hand-back with `Status:` and `Quality:` lines, saved in `.team/reports/`.
- **Mode:** Balanced (the default), Max or off, per project in `.team/mode.json`.
- **Solo:** the benchmark baseline, Claude Code with the plugin off ([which setup](#results)).
- **Rounds:** p1 (a help-desk platform task, in twelve rounds), hq (tasks h5 to h7), fx (f1 to f3), nx (h8 to h10).
- **Judges:** blind graders: Opus in the early rounds, then Codex and Fable (which also planned and reviewed some fixes it judged).

## Support
[Open an issue](https://github.com/afel6/section-team/issues/new/choose) for bugs and questions. One person maintains the plugin, best effort, with a first reply within 7 days; vulnerabilities go by [SECURITY.md](SECURITY.md).

## Develop
Checks, CI and the harness: [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/how-it-works.md](docs/how-it-works.md#develop).
