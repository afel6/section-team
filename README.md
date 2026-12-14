# section-team

[![test](https://github.com/afel6/section-team/actions/workflows/test.yml/badge.svg)](https://github.com/afel6/section-team/actions/workflows/test.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) [![Latest release](https://img.shields.io/github/v/release/afel6/section-team)](https://github.com/afel6/section-team/releases)

A Claude Code plugin that turns every session into a **supervisor** of a small engineering team: every job goes to an Opus specialist builder **section**, three advisors give advice without changing files, and a builder's done hand-back of changed code needs a passing grade from a **reviewer gate**, or the builder hands back as `partial`, `blocked` or `ungraded`. Each project picks a **mode** (Balanced or Max) or turns the team **off**, and a live **Team Board** shows who is working. Terms: [Glossary](#glossary).

![Team Board office](docs/img/office.png)

Current version: 0.6.0. What changed: [CHANGELOG.md](CHANGELOG.md).

## Quickstart
**Who it is for:** multi-area Node.js builds where you want a reviewer gate and saved reports, on a usage plan with room. Every job, even a question, wakes an Opus section, so it is not for Q&A or quick edits.

**Cost:** about 7× your normal Claude Code usage in Balanced (the default) and about 10× in Max; on a subscription plan, expect to reach your usage limits about 7× sooner in Balanced.

**Value:** 0.6.0 itself was never measured: the figures come from v0.5.1 (small fix) and rc.1 (h9, h10). Blind judges scored the code higher, most on tests; on h9 correctness and code quality tied, and no meaningful correctness gain has been measured ([Cost and value](#cost-and-value)).

- **Needs:** Claude Code 2.1.318, Node 20.16+ or 22.3+, git 2.31+ and first-party access to Opus 5.5 ([details](#install)).
- **Try it in one project first:** run `claude plugin install section-team --marketplace afel6/section-team --scope local` in a shell from the project folder, then start a new session.
- **Every project:** `/plugin install section-team --marketplace afel6/section-team` (user scope: the supervisor and about 7× usage in every project), then start a new session.
- **Turn it off:** `/team mode off` for one project, `claude plugin disable section-team@section-team` for every project, or `claude plugin uninstall section-team@section-team` to remove it; off applies from your next session, `/clear` or `/compact` ([details](#turn-it-off-or-uninstall)).

## Cost and value
- **What it costs:** about 7× your normal Claude Code usage in Balanced (the default) and, in Max, about 10× on 0.3.0-era rounds (up to 13.0× on the platform-sized p1 task), not re-measured for 0.6.0, which changes Max too (its default rules now yield to project rules, builders carry a safety rule, and the supervisor asks before MCP writes and blocked commands; [changelog](CHANGELOG.md)). In round nx (5, 2 and 2 runs per setup) Balanced cost 2.92× plain Claude Code on a small fix (v0.5.1, nearest to 0.6.0 there), 3.26× on a single-area task and 12.40× on a multi-area one (v0.6.0-rc.1), at 3.00×, 3.13× and 9.61× the wall time (reported, no bar; [setups](#results)). Max took 6 to 12× the wall time in earlier rounds. Even a small change wakes a section, so it is not for quick edits or questions on a tight plan.
- **What you get:** blind judges scored the plugin's code higher, the largest part (42-44% in the mode round) for bigger test suites. In round nx one judge, Codex, put Balanced +1.00 over plain Claude Code on the small fix (v0.5.1, 5 groups) and +0.55 on the single-area task (v0.6.0-rc.1, 2 groups), reported with no pre-set bar. No meaningful correctness gain has been measured: hidden tests tied in most rounds, the plugin passed fewer in the first three p1 rounds, and at most 2 more of 148 on one hq task (2 runs). On seeded near-miss bugs (mode round) its suites caught about as many as solo's: 21 and 19 against 20 of 24 on h6, and all 18 on h5 ([Results](#results)).
- **How firm that is:** the small-fix gain's 95% range includes zero (5 groups), and the h9 gap rests on 2 groups. The judges' largest gaps were tests and, on the small fix, judged correctness, though every setup passed every hidden test; on h9 correctness and code quality tied. On the small fix the plugin's own suites caught 4.8 of 6 seeded near-miss bugs (base) against solo's 5.4 ([Results](#results)).
- **Known issue (a fix is on the 0.6.1 list):** in multi-area work the supervisor can pass final-review fixes on without having them graded again. It was seen in 2 of the 4 round nx plugin runs on h10 (v0.5.1 and rc.1): testing handed back a failing grade, and the supervisor marked the final review done ([details](docs/benchmark-nx-2026-11.md)).
- **Limits:** the sections' large prompts were tuned on the Node benchmark tasks (in-sample). A user-scope install makes every project a supervisor, so try `--scope local` first. Without Node on PATH, every prompt shows a hook error.

## What you will see
Format example, two sections awake:
```
Team · ● frontend running · ● testing waiting · 11 asleep
```
Each section's REPORT has a `Status:` line and a `Quality:` line (`<overall>/10 (reviewer, <n> fix rounds)`), saved in `.team/reports/<date>/` and ending with a `Plugin:` line (version and mode); the supervisor closes with a `## Team summary`.

## What changes in your sessions
- **A brief in every session.** Session start adds the supervisor's instructions to every session in every project.
- **Hooks.** SessionStart, UserPromptSubmit, PreToolUse, SubagentStop and Stop run in every session ([run time](docs/how-it-works.md#requirements-in-detail)), acting mainly on section-team agents. They fail open with one line per failure, and a section transcript the context guard or the grade check cannot read gets one line too; the exception is an advisor's write: if that check itself fails, the write is refused.
- **Files in each git repo.** `.team/` (notes, reports, tmp, `mode.json`) and `.claude/agent-memory-local/<section>/`. The plugin commits nothing to your project and adds both folders to `.git/info/exclude`, which only git reads: `npm publish`, `docker build` (`COPY . .`), zip exports and cloud sync ignore it, so add both folders to `.dockerignore` and `.npmignore`. Saved prompts (3000 characters or more; recognised secrets are replaced, common shapes only), REPORTs and memory are never pruned automatically ([in full](docs/how-it-works.md#what-changes-in-your-sessions-in-full)).
- **Your home folder,** under `~/.claude/section-team/`: one status file per chat (its project folder, the first 80 characters of your latest request with recognised secrets replaced by `[redacted]`, and its token counts; deleted after 7 days), mode records, and your names, office, roster and trust files.
- **Skill installs ask you.** A section may suggest a skill, and the supervisor is told to ask before installing it into `~/.claude/skills/`, unless you set `SECTION_TEAM_AUTO_INSTALL_SKILLS=1` in your user settings and trust its owner ([details](#sections)). That is an instruction to the model, backed by Claude Code's own permission prompts, not a hook, so do not read it as a guarantee. Project settings that set it, `HOME` or `USERPROFILE` keep installs off ([details](#modes)), but a project's `.claude/settings.json` can still add hooks and other environment variables, so check it in repos you clone.
- **Sections skip your global `~/.claude/CLAUDE.md`** (`omitClaudeMd` in all 16 agent files). Put rules you rely on in the project's CLAUDE.md or AGENTS.md. Builders carry their own rule: no push, force-push, deploy or destructive git without your yes. That rule is a prompt instruction: no hook enforces it. To enforce it in every session, deny the commands in `~/.claude/settings.json` ([how, and the limits of a rule](docs/how-it-works.md#enforce-the-no-push-rule-yourself)).
- **Network.** No telemetry: the hooks and the board make no network calls; sections use WebFetch and WebSearch, and a skill search queries skills.sh and GitHub.
- **In a project set to off,** the hooks still start on every prompt and matched tool call (one git call per prompt) but do nothing for the supervisor; the strip, its poll and the chat's status file remain; a project's first session may already have written `.team/` and the exclude lines. Off applies from your next session, `/clear` or `/compact`. To try the plugin in one project only, install it with `--scope local`.

## Install
**Needs:** Claude Code 2.1.318 (tested; this release has not been run on an older one, and before 2.1.280 the `opus` alias did not mean Opus 5.5), Node 20.16+ or 22.3+ and git 2.31+ on PATH (without Node every prompt and matched tool call shows a hook error), and first-party access to Opus 5.5 (Bedrock, Vertex and Foundry are untested; on Foundry the `opus` alias means Opus 4.6).

One command installs it:
```
/plugin install section-team --marketplace afel6/section-team
```
Or in two steps: `/plugin marketplace add afel6/section-team`, then `/plugin install section-team@section-team`.

**Tested on:** Claude Code 2.1.318 (rounds and CI) and 2.1.335 (release checks). Live sessions ran only on Windows 11 (round nx; the fresh-profile run below) and a cloud Linux machine (the mode round, v0.2.1); macOS has CI unit tests only (`.github/workflows/test.yml`).

**Optional:** sections preload skills (`frontend-design`, `tdd-workflow`, `web-design-guidelines`, `claude-api`) and name helper agents from other plugins (such as `code-reviewer`, `tdd-guide`); round nx ran on a clean profile without them ([details](docs/how-it-works.md#requirements-in-detail)).

### Turn it off or uninstall
- **One project:** `/team mode off` or **Off** in the Mode picker (`/team mode balanced` turns it back on); it applies from your next session, `/clear` or `/compact`.
- **Every project, still installed:** `claude plugin disable section-team@section-team`; `claude plugin enable section-team@section-team` turns it back on.
- **Remove it:** `claude plugin uninstall section-team@section-team`.
- **What stays behind** (delete it by hand if you want): `.team/` and `.claude/agent-memory-local/` in each project, the two lines in each repo's `.git/info/exclude`, `~/.claude/section-team/`, and any skill you installed into `~/.claude/skills/`.
- **Emergency:** `claude --safe-mode` starts Claude Code with plugins off.
- **Fresh-profile run, 2026-12-14** (Windows 11, Claude Code 2.1.335, clean `CLAUDE_CONFIG_DIR`, this release's marketplace added from a local checkout at `cb750f5`): `claude plugin list --json` showed section-team@section-team at 0.6.0, enabled, no errors; `disable`, `enable` and `uninstall` each worked ([details](docs/how-it-works.md#requirements-in-detail)).

## Results
**Round nx (2026-11-23), the newest.** On one clean profile: **solo** is plain Claude Code (plugin off), **base** is section-team v0.5.1 and **team** is v0.6.0-rc.1, which added a direct tier (L1) for small fixes, both in Balanced. Tasks h8 (a small fix, 5 groups), h9 (single-area, 2) and h10 (multi-area, 2) were written by Claude agents that week; one judge, Codex, scored every group blind (five-dimension means). L1 met its cost bar (0.65× base on h8) and missed its quality bar (team − base −0.38, 95% CI [−1.67, +0.91] over 5 groups; bar at least −0.25), both pre-registered in the public tag `nx-freeze`, so it was reverted: 0.6.0 is rc.1 without L1 (plus docs, labels and board changes), and no round measured that exact build. The nearest figures for 0.6.0 are base on h8 and team on h9 and h10, where L1 did not fire; there team cost 0.92× and 0.88× of base (0.93× on h9 from cent-rounded means) and scored −0.05 against it on h9; h10's quality is not quoted (a flagged run in each group). Gaps against solo are reported, with no pre-set bar. Every setup passed every hidden test, so they do not separate the setups. On h8 the runs' own suites caught 6.0 (team), 4.8 (base) and 5.4 (solo) of 6 seeded near-miss bugs on average; h10's counts are confounded by how its test files import modules. Details: [docs/benchmark-nx-2026-11.md](docs/benchmark-nx-2026-11.md); data: [`bench/data/nx/`](bench/data/nx/).

**Earlier rounds** (held-out, mode, p1, hq and fx) rest on 2 or 3 runs per setup, on Node.js tasks with no npm packages, run headless with any plan approved in advance. The plugin passed fewer hidden tests than solo in round tj's official scoring (one Balanced run's suites were cut short under machine load; a reported rescore, not published, passed 264). Round hq's Balanced missed both its privately set bars, and round fx's one Balanced fix missed its bar and does not ship. **Scores:** round nx, the mode round and the held-out round print the mean of five dimensions; the p1 and hq figures are the judge's overall score. Some baselines were plain Claude Code and some the author's own setup. Details: [docs/benchmark-p1-hq-fx-2026-11.md](docs/benchmark-p1-hq-fx-2026-11.md), rounds 1 to 17 in [docs/benchmark-2026-10-24.md](docs/benchmark-2026-10-24.md), and the rest in [earlier rounds and baselines](docs/how-it-works.md#earlier-rounds-and-baselines).


Never benchmarked: the database, devops, uiux and mobile sections, the data-scientist advisor, any non-Node stack, and the desktop flows. Not measured: any saving in real use. The one real-use look the repo holds (version 0.2.x, one project): about 55% of jobs were rework by a keyword count, and final reviews failed 4 of the 10 read despite section grades of mostly 8 and 9 ([details](docs/plans/2026-11-05-platform-readiness-plan.md)).

## Use
- Talk to the supervisor. Each job wakes the matching builder section, which writes the code and its tests and runs its reviewer gate; multi-area work also wakes testing, and work for 3+ builder sections (testing, docs, the security pass and advisors not counted) shows a plan first. In full: [docs/how-it-works.md](docs/how-it-works.md).
- **Notes** go to `.team/notes/` and, like reports, stay out of git; to keep them in git, create `.team/keep-in-git` and delete the `.team/` line from `.git/info/exclude` ([when session start skips the saved plan](docs/how-it-works.md#readme-bullets-shortened)).
- **Memory guard (opt-in).** Off by default; once you set a memory limit it stops processes the session started that go over it ([how to turn it on](docs/how-it-works.md#memory-guard-opt-in)).

## Modes
Balanced is the default. Lean, the third, was removed in 0.3.0 (a saved `lean` runs as Balanced, with one line saying so).

| Picker label | Usage behind the label | Reviewer gate |
|---|---|---|
| Balanced · ~7× usage | Round nx (reported, 9 runs per setup): v0.6.0-rc.1 at 7.26× plain Claude Code, three tiers weighted equally; estimated 7.48× with v0.5.1's h8 in place of the reverted L1. | Opus. Pass: overall at least 8, no item under 6. 2 fix rounds. |
| Max · ~10× usage | About 10× on 0.3.0-era rounds (up to 13.0× on the platform-sized p1 task), not re-measured for 0.6.0, which changes Max too ([Cost and value](#cost-and-value)). | Opus. Pass: overall at least 9, no item under 7. 2 fix rounds. |

**Max** adds proof steps: tests before code, probes even on small tasks, security reviews, two final reviews on multi-area work, and a grade on every changed file ([in full](docs/how-it-works.md#max)).

- **Turn it off in one project:** `/team mode off`, **Off** in the Mode picker, or `{"mode": "off"}` in `.team/mode.json`: no brief, and session start writes nothing in the project, though the hooks and the strip still run. It applies from your next session, `/clear` or `/compact`. A committed off turns the team off for everyone who clones the repo ([in full](docs/how-it-works.md#modes-in-detail)).
- **Mode file:** `.team/mode.json` at the project root; no file means Balanced. Only `SECTION_TEAM_AUTO_INSTALL_SKILLS=1` in your user settings turns automatic skill installs on: a project's `.claude/settings.json` or `settings.local.json` that sets this variable, `HOME` or `USERPROFILE` (a key in any letter case counts) keeps automatic installs off, with one line saying so. [More](docs/how-it-works.md#mode-file).

## Team Board
- The strip, `/team` and `/chats` use the early-access Mods API, tested on Claude Code 2.1.318. If the board does not load, one line per session says so: "section-team: the Team Board did not load in this session (Claude Code's early-access Mods API); /team and the Mode picker are unavailable, and .team/mode.json still sets the mode." Without the board you can still turn the team off with `{"mode": "off"}` in `.team/mode.json`.
- The strip shows who is awake, tokens, helpers and the mode picker; **Board** or `/team` opens one box per awake section with its grade.
- Outside the terminal the board shows an office with a creature per builder. Press one to squish, click to fling (not VS Code). Not yet tried by hand on VS Code or mobile, nor the fling on desktop. The terminal keeps the text board. Names and looks (`/team name`, `/team office`): [details](docs/how-it-works.md#team-board).
- `/chats` shows one card per open chat (needs you, working or idle). Details: [docs/how-it-works.md](docs/how-it-works.md#team-board).

## Sections
Builders: frontend, backend, database, testing, security, devops, uiux, docs, ai-llm, mobile. Advisors, which change no project files: ai-engineer, data-scientist, plan-advisor. Heads keep design and integration and hand routine work to [helpers](#glossary). In full: [docs/how-it-works.md](docs/how-it-works.md#sections).
- **Models:** Sections and the reviewer use the `opus` model alias (they follow your session's Opus version, or the alias default), the coder `sonnet` and the scout `haiku`: on the Anthropic API Opus 5.5, Sonnet 5.5 and Haiku 5.5 (`opus` has meant Opus 5.5 since Claude Code 2.1.280); other providers map them to older models.
- **Skills:** a section never installs one; it names a `Suggested skill:` and the supervisor asks you, then installs it through `section-team:add-skill` after a safety review and saves the assignment in `~/.claude/section-team/roster-extra.json`: after `claude plugin update`, run `node "<plugin root>/scripts/assign-skill.mjs" --reapply` once to restore it (session start shows the exact command when the agents lack it). With automatic installs on, a suggested or found skill installs without asking only if its owner is listed in `~/.claude/section-team/trusted-sources.json` (the plugin's own list ships empty).
- **Reviewer gate:** builders send changed files to `section-team:reviewer`; a hook refuses a done hand-back with changed code and no passing grade, so the section must run the reviewer or hand back as `partial`, `blocked` or `ungraded`.
- **Tools and MCP grants:** builder heads get no project MCP servers; frontend, testing, uiux and ai-llm also list `mcp__Claude_Browser__*`, `mcp__chrome-devtools__*` and `mcp__playwright__*`, and whether those wildcards take effect has not been checked live. No section gets `mcp__claude-in-chrome__*`, which drives your own logged-in Chrome ([the list](docs/how-it-works.md#sections)).

## Long sessions
Long sessions and multi-area platforms: [docs/long-sessions.md](docs/long-sessions.md).

## Glossary
- **Section:** an Opus specialist agent, a builder or an advisor.
- **Helper:** a section's cheaper agent: the scout (reads) or the coder (routine code).
- **Reviewer gate:** `section-team:reviewer` grading a builder's changed files.
- **REPORT:** a section's hand-back with `Status:` and `Quality:` lines, saved in `.team/reports/`.
- **Mode:** Balanced (the default), Max or off, per project in `.team/mode.json`.
- **Solo:** the benchmark baseline, Claude Code with the plugin off ([which setup](#results)).
- **Rounds:** p1 (a help-desk platform task: rounds pr, tm, tc, tf, tg to to, py, ph), hq (tasks h5 to h7), fx (tasks f1 to f3), nx (tasks h8 to h10).
- **Judges:** blind graders: Opus in the early rounds, then Codex and Fable (which also planned and reviewed some of the fixes it judged).

## Support
[Open an issue](https://github.com/afel6/section-team/issues/new/choose) for bugs and questions. One person maintains the plugin, best effort, with a first reply within 7 days; vulnerabilities go by [SECURITY.md](SECURITY.md).

## Develop
Checks, CI and the harness: [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/how-it-works.md](docs/how-it-works.md#develop).
