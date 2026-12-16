# Changelog

Each release's full notes are on the [GitHub releases page](https://github.com/afel6/section-team/releases).

## 0.6.4 (2026-12-16)

**Skills**

- The `node-http` skill's frontmatter parses as YAML again: its description contained a colon followed by a space after "(no Express, Fastify or Koa)", which YAML rejects, so the colon is now a semicolon.

## 0.6.3 (2026-12-15)

**Skills**
- The supervisor picks each job's skills unasked: the brief's `Skills for this job:` line says so, and the team summary names the skills each section loaded.
- Every section's REPORT has a `Skills loaded:` line, and step 2 of each agent file tells the section to fill it, so you see which skills ran without asking.
- backend and devops name two synced plugin skills by the plugin they install under: `backend-patterns:backend-patterns` and `docker-management:docker-management`. They named `anthropic-skills:…` before, a plugin that ships neither skill, so neither could load.
- Install record: on Claude Code 2.1.335 (the installed CLI), `claude plugin validate --strict .` exited 0 and the board tests passed 99, failed 0. No install ran for this record.

## 0.6.2 (2026-12-14)

**Board**
- The office fits its pane, width and height. It takes the pane's full width at the room's 1000 x 620 shape; on a pane too short for that it takes the height the supervisor, the cards and the legend leave, centred, so the whole office and the status show without scrolling. It fits again when you resize the window or the pane. A pane gives its size in cells alone, and the desktop app's cell (1ch by 1lh of its 14 px text) is 8.4 by 20 CSS px; 0.6.1 took 8 px a column and the width alone. Under 149 px of free height (240 px wide) the office stops shrinking and the pane scrolls.
- Checked in a Chromium page laid out with the desktop app's own pane CSS (font, cell, gaps, borders, the sandboxed frame), at a narrow pane, half and full windows, a tall and a short pane: no scrolling, no clipping, the office at its shape. Not tried by hand in the desktop app; VS Code and mobile cells were not measured.
- A creature you click no longer gets a gold square round it. A click focuses the creature (it can take keyboard focus since 0.6.1), and Chromium drew its own focus outline for that; the office now turns that outline off and keeps its own ring, in the look's colour, for keyboard focus (Tab) alone. Checked in a Chromium browser: after a click the outline is `none`, after Tab it is the yellow look's navy ring.

## 0.6.1 (2026-12-14)

The board stays a status tool first: the office's wander and easter eggs are opt-in, calm is the default, and the hover hop, heart and eyes are on in both. Reduced motion stills everything but a fling you click. Switches, the optional third-party stack and its licences: [docs/playful-ui.md](docs/playful-ui.md).

**Board**
- The office fills the pane. The desktop app drew it only about 300 px wide; it now gets a size from the pane's width, about 8 px a column, 240 to 1000 px wide at the room's 1000 x 620 shape, on the desktop app, VS Code and mobile. The terminal keeps the text board.
- `/team office calm|lively` sets how much the office moves, saved per user as an optional `motion` field in `office.json` beside the look (still `"v":1`; a file holding only the look reads as calm). `/team office` names both, and `/team office yellow|night` works as before.
- Calm, the default: each free creature stands at its spot with its gentle bob. Walking to the desk and back, the hover, the eyes and the fling all work.
- Lively: free creatures wander the whole floor between the two rows, across, up, down and on the diagonal, each on its own loop of three or four stops with pauses, eased at its own pace. The loop is seeded by the desk, so a redraw never moves a creature; it keeps the creatures' heads under the top row's nameplates and far enough from the walls that a fling stays in the room.
- Lively easter eggs, each started only by a click and over within 1.2 s, with a tooltip hint: click the wall clock and the whole crew hops once, left to right; click a plant and it wiggles while a flower pops from it and fades. The calm office has neither.
- Hover a creature, or reach it with Tab (it shows a focus ring in a colour each look picks for contrast): it hops twice with a squash and stretch and a heart pops over it. Hovering shows a tooltip naming it with its section and state; a screen reader reads the same. Pressing still squishes it and a click still flings it.
- Over the empty floor, the creatures' eyes turn toward the pointer (twelve unseen hover zones under the crew).
- With reduced motion on, the creatures stand still: no wander, walk, hop or bob; a hovered creature shows its heart without moving, the easter eggs keep only their fades, and a fling you click still flies.
- Lighter motion: only transform and opacity animate, only the groups that travel get `will-change: transform`, and sleeping creatures no longer carry a grey filter while they move. A typical office is about 62,400 characters calm and 68,200 lively, from about 51,800 in 0.6.0 (the limit is 131,072).
- Both looks, night (the default) and yellow, draw all of this. Not yet tried by hand in the desktop app; checked in a Chromium browser.

**Skills**
- New plugin skill `section-team:alive-web`: rules for playful, animated or "alive" website UI, used only when the user asked for that look. It keeps reduced motion, keyboard focus, no layout shift and light motion as requirements, and loads no script from a CDN. The frontend and UI/UX sections list it among their go-to skills; nothing preloads it.

**Docs**
- New [docs/playful-ui.md](docs/playful-ui.md): how to switch each playful part on and off, the optional third-party stack each user installs (Emil Kowalski's skills, impeccable's text, Motion), with pins, and a licence table.

## 0.6.0 (2026-12-14)

**Upgrading from 0.5.1**
- The roster resets: 0.6.0 ships an empty roster. Assignments made under 0.5.1 are not carried over, because 0.5.1 saved them only inside the plugin folder; run `node "<plugin root>/scripts/assign-skill.mjs" <skill> <section>` once per skill. From then on they are saved in `~/.claude/section-team/roster-extra.json`, and `--reapply` restores them after later updates.
- The `opus` alias that sections and the reviewer use maps by provider: Opus 5.5 on the Anthropic API (since Claude Code 2.1.280), Opus 4.6 on Foundry; Bedrock and Vertex are untested.
- The Balanced label moves from about 5× to about 7×. That is a re-measurement (round nx), not a price rise.
- `main` carried unversioned changes after 0.5.1 (the yellow office, and the author's personal skill roster, which 0.6.0 removes) while `plugin.json` still said 0.5.1.
- Release tags now follow `claude plugin tag`: `section-team--v<version>`, starting with `section-team--v0.6.0`. Earlier tags stay `v0.x.y`.

**Balanced direct tier (reverted: missed bar Q1)**
- The release candidate v0.6.0-rc.1 let Balanced's supervisor do a direct job itself (a question, a read, or a fix of about 30 lines or less of non-test code that adds no feature), and, when it changed behaviour, wrote a failing test first and had the reviewer grade it, instead of waking a section. Round nx measured rc.1 against v0.5.1 on h8, a small fix task, with 5 runs per setup and Codex as the one blind judge. It met its cost bar C1 at 0.65× v0.5.1's cost ($0.72 against $1.11 per run) and missed its quality bar Q1: rc.1 − v0.5.1 was -0.38 on Codex's five-dimension mean, 95% CI [-1.67, +0.91] over 5 groups, where the bar was at least -0.25. H1, T1 and the validity checks V1 to V6 were met. The keep rule pre-registered in tag `nx-freeze` reverts the tier on a missed bar, so 0.6.0 ships without it: every job goes to a section, as in 0.5.1. No round measured the exact 0.6.0 build. Details: [docs/benchmark-nx-2026-11.md](docs/benchmark-nx-2026-11.md).

**Safety and trust**
- A project's `.claude/settings.json` or `settings.local.json` (in the session's folder, a linked worktree's own folder or the main checkout) that sets `SECTION_TEAM_AUTO_INSTALL_SKILLS` keeps automatic skill installs off, one that sets `SECTION_TEAM_MEMORY_LIMIT_MB` keeps the memory guard off, and one that sets `HOME` or `USERPROFILE` keeps both off, a key in any letter case included, each with one line.
- The memory guard raises a limit under 1024 MB to 1024 MB, with one line, and names a limit that is not a whole number once per session instead of never.
- The memory guard stops a process with SIGTERM, then SIGKILL if it is still running 5 seconds later (on Windows any stop signal ends it at once).
- Saved long prompts and the memory-guard log replace recognised secrets with `[redacted]`: private-key blocks, bearer and Basic auth values, provider tokens, URL passwords, JSON secret values, password and token flags and `NAME=value` secrets; a value that looks like a placeholder is kept only when it is a whole one, such as `$NAME`, `${NAME}`, `%NAME%` or `<name>`.
- Each chat's status file redacts the request it keeps (its first 80 characters) the same way, and the supervisor's pointer to a saved prompt says recognised secrets are shown as `[redacted]`.
- With automatic installs on, a section's `Suggested skill:` installs without asking only when its GitHub owner is in `~/.claude/section-team/trusted-sources.json` and add-skill's review finds no red flag, as a searched skill already did.
- add-skill's review also flags bidi isolates, inline commands and frontmatter hooks; hooks or allowed-tools in the frontmatter, executable files and network calls turn an unattended install into the question; and the trusted-owner check asks when the project turns installs off.
- The supervisor is told that `.team/notes/` a repo commits are not your approved decisions until you confirm them, and sections take a committed `foundation.md` as approved only once you say so.
- A `.team/` plan or last summary that a repo ships in git, or that git does not ignore, is not loaded as instructions, with one line; a committed `.team/mode.json` that sets off is named in one line at session start, and one that sets Max runs Balanced until you choose Max with `/team mode max` (`9d3ddc1`).
- In an off project whose `.team/` git does not ignore, no REPORT or team summary is saved, with one line.
- Builders, the coder and the reviewer carry a safety rule no project rule lifts: no push, force-push, deploy, publish, destructive git, command against production or remote services, or delete outside the project of what the job did not make; the supervisor asks you first.
- The supervisor asks you before it runs an MCP write, send or delete for a section.
- An advisor's write is refused when the advisor check itself fails.
- `SECURITY.md` sends vulnerability reports to the repository's private advisory form and lists the known limits.

**Behaviour**
- Sections and the reviewer use the `opus` model alias, so they follow your session's Opus version or the alias default.
- A section transcript the context guard or the grade check cannot read is named in one line, where before it was allowed in silence.
- The off line says `/team mode balanced` turns section-team back on from your next session, `/clear` or `/compact`, and the mode save line says a switch to or from off applies from then.
- Session start prunes old status files and mode records in an off project too.

**Board**
- When the Team Board does not load, one line says so once per session and that `.team/mode.json` still sets the mode.
- An off project's strip polls every 10 s while neither board pane is open.
- A rename re-reads `names.json` first, so names another chat saved are kept, and a poll tick is skipped while the last one still runs.
- `/team office yellow` paints the Team Board office yellow for you (saved in `~/.claude/section-team/office.json`); `/team office night` brings back the dark office.
- On desktop and mobile, press a creature to squish it and click it to fling it. The office is now drawn as an interactive picture, still with no script in it.

**Install and updates**
- The plugin ships an empty roster (`scripts/roster-extra.json`), so sections lose the extra go-to skills 0.5.1's roster gave them and any assignment you made under 0.5.1 (the skills stay installed in `~/.claude/skills/`); to keep one, assign it again once with `node "<plugin root>/scripts/assign-skill.mjs" <skill> <section>`.
- Your skill assignments are saved in `~/.claude/section-team/roster-extra.json`, outside the plugin folder (0.5.1 kept them inside it, so nothing from 0.5.1 is read): after a later `claude plugin update`, `node "<plugin root>/scripts/assign-skill.mjs" --reapply` restores them, and session start shows that exact command when the agents lack one.
- add-skill no longer commits in the plugin folder.

**Rule precedence**
- The sections' and the reviewer's section-team default rules give way where the project's CLAUDE.md, AGENTS.md or `.claude/rules` say otherwise; in 0.5.1 they were called the user's standards.
- Projects with a tests-first rule now get tests first. In Balanced, builders write the code first and its tests after it, from the spec; a tests-first rule in the project's CLAUDE.md or AGENTS.md now holds over that order, as a job message that asks for tests first already did. In 0.5.1 such a rule gave way. Max still writes tests first.

**Benchmark**
- Raw data of rounds hq, fx, py and ph is published, with recompute scripts.
- Round fx's tasks f1 to f3 and their hidden tests are published.
- The harness can run a base arm at its own ref, pins the profile, the Claude Code version and the memory limit per batch, and checks the clean profile and the instruction files above the runs folder.

**Known issue**
- In multi-area work the supervisor can pass final-review fixes on without having them graded again. It was seen in 2 of the 4 plugin runs on round nx's multi-area task h10 (v0.5.1 and rc.1): testing handed back a failing grade (7 of 10) with no fix round, and the supervisor passed the fixes on and marked the final review done. The rule in `brief/core.md` ("only failing fix lists go to the builders") left open who grades the fixes. Since the commit measured above, the brief says the fixed work goes back to the testing section for a new grade, and a Stop notice says when saved REPORTs show a failing final review followed by builder fixes and no later passing testing REPORT (`hooks/lib/regrade.mjs`, `hooks/stop.mjs`). That is a notice, not a refusal, and it is not measured.

**Changed after the measured commit v0.6.0-rc.1**

Round nx measured v0.6.0-rc.1 (`9ec796f`). These commits came after it, newest first; of them, the revert, the four hook fixes (`5891280`, `f68935c`, `4a5a36a`, `7b8ee29`) and the later hook changes (`021a997`, `409a4ca`, `195c7f7`, `81bb1b4`, `123ecb2`, `348d252`, `e713e42`, `df45f70`, `84ac0c1`, `2d81a3c`, `470296b`, `def868a`, `e350073`, `cfada98`, `c053da0`, `9d3ddc1`, `9854904`, `bab6ef1`) change how the team works, and `656316c`, `f173e8b`, `3cf3085`, `f8c4ecc` and `a76c7d4` change the board. None of these hook changes was measured, and the last group (from `df45f70`) came after the final W12 grading round and was not graded.
- `bab6ef1` The push guard keeps a quoted value with spaces or parentheses as one word, so `git -C "C:/Program Files (x86)/r" push` is refused too.
- `eeb1f16` Benchmark scripts default to this checkout's plugin version (older saved pins still restore v0.2.1) and their code names no author home folder; no change to how the team works.
- `9854904` The Mode picker and the plugin listing say Balanced costs about 7× averaged over task sizes and 12–14× on multi-area work.
- `9d3ddc1` A `.team/mode.json` that git tracks and that asks for Max runs Balanced, with one line, until you choose Max yourself with `/team mode max` (recorded in an untracked `.team/mode-choice.json`).
- `c053da0` Redaction also covers JWTs, AWS secret access keys, Stripe `rk_live_`/`rk_test_` keys and passwords written in prose; still best effort.
- `cfada98` Only the newest 20 saved long prompts (`.team/reports/<date>/<time>-user-request.md`) are kept in a project.
- `e350073` The skills.sh search is off unless `SECTION_TEAM_SKILL_SEARCH=1` is set in your own `~/.claude/settings.json`: a hook refuses a section's WebFetch to skills.sh otherwise, and add-skill searches only when you asked it to find a skill or set the variable.
- `a76c7d4` The Team Board finds the project root by the same rule as the hooks in every git layout.
- `def868a` The Stop hook prints at most one JSON object, joining its notices.
- `470296b` The re-grade notice uses the mode's pass mark: 8 in Balanced, 9 in Max.
- `2d81a3c` An ungraded done REPORT counts as code when the head ran the coder helper or a shell command wrote a non-doc file.
- `84ac0c1` The push guard also finds destructive commands inside subshells, braces, `$( )`, backticks, `bash -c`/`sh -c`/`pwsh -Command`/`cmd /c`, a single `&`, if/then bodies, `xargs` and `env` prefixes, plus `git branch -Df`, plain `yarn publish` and `git checkout .`. Git aliases are not resolved; it is best effort, not a sandbox.
- `df45f70` Tested on Claude Code 2.1.318 to 2.1.345 (CI runs both ends); a version outside that range gets one notice per version, not one per session.
- `e713e42` The brief's re-grade rule is shorter and its push-guard sentence is dropped, to stay under the brief size caps (the agent files and the hook keep the push rule); hook tests no longer depend on the installed Claude Code version.
- `9ab288d` CI fails a pull request to `main` that changes `hooks/`, `agents/`, `brief/`, `skills/` or `scripts/` without a change to `plugin.json`'s version (`scripts/version-gate.mjs`); no change to how the team works.
- `348d252` A builder hand-back with no REPORT block is refused, and a done REPORT with no grade counts as changed code when the builder's transcript shows Write, Edit or MultiEdit on a non-doc file; the marketplace listing no longer overclaims the gate.
- `123ecb2` The project root falls back to `git rev-parse --show-toplevel` before the working folder, for layouts other than `<repo>/.git`.
- `f8c4ecc` The board's `session.start` hook always passes the event on, `ui.render` hooks get a `.catch`, and the board-missing line reads "did not load or is failing".
- `81bb1b4` A Stop notice says when a failing final review's fixes were not graded again by the testing section; a notice, not a refusal.
- `195c7f7` Session start prints a notice when Claude Code is outside the tested range 2.1.318 to 2.1.335.
- `409a4ca` A plugin icon (no `engines` field: Claude Code 2.1.318 rejects it under `--strict`); the memory guard's Windows lister is a readable `powershell.exe -NoProfile -NonInteractive -Command` call, not an encoded one; `WebFetch` and `Skill` calls now reach the guard hook.
- `9a1cedf` The round nx recompute prints paired 95% ranges of the plugin-against-solo Codex gaps (h8 base − solo +1.00 [-0.17, +2.17], team − solo +0.62 [-0.74, +1.98]; h9 and h10 have 2 groups, too few for a range); `bench/data/nx/recompute.mjs`, its results doc and tests.
- `021a997` A hook refuses a builder's, the coder's and the reviewer's `git push`, `reset --hard`, `clean -f`, `branch -D`, `checkout -- .`, `restore .`, `rebase`, `filter-branch`, package publish, `gh release create` and `gh pr merge`, by command text, best effort; `SECTION_TEAM_SKILL_SEARCH=0` makes a hook refuse sections' WebFetch to skills.sh; an advisor may load only the skills its file preloads; the brief gets the re-grade rule.
- `d058919` Plain-words README, a first-task section, honest provenance and links; docs only.
- `021feff` Tests pin the moved doc text and check relative links and anchors; tests only.
- `8678b5f` Tests pin the bug form's optional `Plugin:` line and its fallback; tests only.
- `4f045e5` Changelog lines for the hook, board and CI fixes, and the README shows the office; docs only.
- `3c43232` A plugin icon and `docs/img/office.png`, both drawn by the board's own creature code; no change to how the team works.
- `25c15ac` The bug form's `Plugin:` line is optional, for installs that have no reports yet.
- `25fc33f` CI's board-and-validate job now fails the build, and runs on Claude Code 2.1.318 and 2.1.335.
- `3cf3085` The board tells Windows from the `OS` variable, which every supported Claude Code version gives it.
- `d909247` Tests that the board hooks' `.catch` handlers let an event through once when a hook throws; tests only.
- `f173e8b` The board's home folder follows the platform as `os.homedir()` does (USERPROFILE on Windows, HOME elsewhere), so the board and the command hooks read the same status files.
- `7b8ee29` Session start warns when `.claude/agent-memory-local/` holds files committed to git.
- `4a5a36a` The grade check skips transcript rows that are not JSON instead of giving up on the whole file, and says in one line when it cannot decide (no tool call, or a reviewer answer with no Overall line).
- `f68935c` Redaction also covers names with pass, passwd, pwd and credential, YAML `name: value` secrets, and `glpat-` and `npm_` tokens.
- `5891280` Advisors may start only `section-team:scout`; the bare names `architect`, `planner` and `code-explorer` could resolve to your own or a cloned repo's agent with write tools.
- `13b3961` The README says the small-fix judge gap includes judged correctness, while every setup passed every hidden test; docs only.
- `536b727` README Quickstart in plain language with a Cost and value section, the fresh-profile install run recorded, trust, upgrade and known-issue notes, and the tests that pin them; docs and tests only.
- `9de0ccd` Tests pin plugin.json's version to the README and the dated top changelog heading, and every agent's frontmatter to the keys Claude Code reads for plugin agents; tests only.
- `2d74787` `SECURITY.md` sends reports to the private advisory form, which is on (it said not enabled yet); docs only.
- `b295349` The hooks module and its tests type-check, so `claude plugin validate --strict` passes on Claude Code 2.1.335; no change to how the team works.
- `656316c` Merge of PR 25 from `main`: `/team office yellow` and the squish-and-fling office (board only).
- `fe9900c` Round nx's derived data published in `bench/data/nx/`.
- `9e76662` Merge of the revert below, as round nx's keep rule requires.
- `7dd5bf3` Revert of the Balanced direct tier: Balanced's brief goes back to waking a section for every job, the generator drops the direct-build skill, and `skills/direct-build/` is removed.
- `54e50c3` Merge of round nx's tasks, tagged `nx-freeze` with the bars and the keep rule; benchmark files only.
- `ee3f36a` h10's task text says the body decodes as Buffer toString does and keeps a leading byte order mark (benchmark only).
- `c6e65fd` h10's hidden tests compare a failed list fetch with the list as loaded and check that a list success keeps `#error` (benchmark only).
- `9cd74e7` h9's task text says a long flat chain of operators must evaluate (benchmark only).
- `28fe0a9` Held-out task h10, a polls app with an API, a page and a JSON file, its hidden tests and 11 near-misses (benchmark only).
- `f0a0efc` Held-out fix task h8, a loans CLI seed with two bugs, its hidden tests and 6 near-misses (benchmark only).
- `486f01d` Held-out task h9, an expression calculator, its hidden tests and 11 near-misses (benchmark only).
- Docs pass 2 lands in this release after these commits: the README, the docs and these notes take round nx's numbers, and the Balanced picker label becomes `Balanced · ~7× usage` (was `~5×`). It rounds rc.1's cost over plain Claude Code on h8 to h10 with the three tasks weighted equally, 7.26× (reported, no bar; 9 runs per setup: 5 on h8, 2 each on h9 and h10); with h8 taken from v0.5.1, which routes it as 0.6.0 does, the estimate is 7.5×.

## 0.5.1 (2026-11-22)

Version 0.5.0 was served from `main` for a few hours without the safer defaults below; 0.5.1 is the first release with them. If you installed 0.5.0, update with `claude plugin update section-team@section-team`.

**Safer defaults. Read these first if you are upgrading.**
- A project's `.team/mode.json` can no longer turn on automatic skill installs. Only the `SECTION_TEAM_AUTO_INSTALL_SKILLS=1` environment variable turns them on (a project's own `.claude/settings.json` can set environment variables too, so check that file in repos you clone); `"autoInstallSkills": false` in a project still turns them off there, and a `true` is ignored with a one-line notice.
- `skills/add-skill/trusted-sources.json` ships empty, and a trusted owner installs without asking only when `SECTION_TEAM_AUTO_INSTALL_SKILLS=1`. Before, skills found from `anthropics`, `vercel-labs` or `microsoft` installed without asking, with no setting.
- The memory guard is off on every platform until you set `SECTION_TEAM_MEMORY_LIMIT_MB` to a whole number of MB. Before, it was on by default on Windows at 75% of RAM. To keep that on a 16 GB machine, set it to `12288`.
- No section is granted `mcp__claude-in-chrome__*` (your own logged-in Chrome) any more. frontend, testing, uiux and ai-llm keep the built-in browser, chrome-devtools and playwright; the README lists every grant.

**New**
- A per-project off switch: `/team mode off`, the **Off** picker entry or `{"mode": "off"}` in `.team/mode.json`. That project's sessions get no brief, and session start writes nothing there. It applies from the next session.
- The Team Board office: ten desks with a named creature per builder section, which walk to their desk while their section works. `/team name <section> <name>` renames one; names are saved in `~/.claude/section-team/names.json`.
- `SECURITY.md` with a private reporting route.

**Docs**
- The README opens with a quickstart (what it does, the cost, what the gain is, install, off), a list of what changes in your sessions, and how to disable or uninstall the marketplace install.
- The round-by-round results moved to `docs/benchmark-p1-hq-fx-2026-11.md`, and raw data for ten p1 rounds is now in `bench/data/p1/` with a recompute script. Rounds py, ph, hq and fx are labelled as reported, with no raw data published.
- Corrected: the CI scope, the advisor count, the review gate as a best-effort check that fails open, and the office as not yet tried by hand on VS Code or mobile.

## 0.4.1 (2026-11-22)
Shorter mode labels (`Balanced · ~5× usage`, `Max · ~10× usage`); the board's task line and the saved long request skip messages from other sessions; the board legend wraps in a narrow pane.

## 0.4.0 (2026-11-19)
Section rules from nine paid rounds on the platform task p1; a design check by `plan-advisor` before Max writes complex single-area code; the `section-team:node-http` skill; the memory guard; the saved team summary.

## 0.3.0 (2026-11-11)
Breaking: Lean is removed (a saved `lean` runs as Balanced). Every job goes to a section; the `section-team:foundation` plan check before a platform and the `plan-advisor` advisor; skill search through `section-team:add-skill`; Max rebuilt; a smaller supervisor chat. Includes the 0.2.3 changes, which were never released on their own.

## 0.2.2 (2026-11-04)
The picker shows measured usage; near-miss copies stay out of git; saved reports end with a `Plugin:` line; CI also runs on macOS and on the oldest supported Node versions.

## 0.2.1 (2026-11-04)
The version the pre-registered mode round measured. In Max, near-miss copies stay in `.team/near-miss/`.

## 0.2.0 (2026-11-01)
Lean, Balanced and Max modes, with the Mode picker and `/team mode`; the honest `ungraded` status for a section that cannot run its reviewer gate.

## 0.1.1 (2026-10-26)
One-command install from the repo's own marketplace; the supervisor asks before installing a suggested skill unless `SECTION_TEAM_AUTO_INSTALL_SKILLS=1`; section helpers work in the desktop app. This is the version the pre-registered held-out round measured.

## 0.1.0 (2026-10-26)
First public release: the supervisor, ten builder sections and two advisors, the Opus reviewer gate, saved reports, the Team Board and `/chats`.
