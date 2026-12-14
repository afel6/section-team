# Security policy

section-team runs hooks on every prompt and on every Write, Edit, MultiEdit, NotebookEdit, Bash, PowerShell, Agent, SubagentHandback, SendMessage, WebFetch and Skill call in every session, can stop processes (the opt-in memory guard), and can install third-party skills into `~/.claude/skills` (through `section-team:add-skill`). Please report a problem in any of these privately.

## What runs
- Five hooks run in every session, in every project: SessionStart, UserPromptSubmit, PreToolUse, SubagentStop and Stop (the lines above name the calls they act on).
- The Team Board is a Claude Code Mods module (an early-access API). It reads every prompt (the first 80 characters of your latest request, with recognised secrets replaced by `[redacted]`, go to a status file) and writes one status file per chat under `~/.claude/section-team/sessions/`.

## Report a vulnerability
- Private vulnerability reporting: enabled (checked 2026-12-14). Report through this repository's private advisory form: https://github.com/afel6/section-team/security/advisories/new.
- Do not put any detail of a vulnerability in a public issue, pull request or discussion.
- Say which version you ran (the `Plugin:` line at the end of any file in `.team/reports/`), how you installed it (marketplace or clone), your OS and Claude Code version, and the steps to reproduce.

## What to expect
- One person maintains this plugin, on a best-effort basis. You should get a first reply within 7 days.
- A confirmed problem is fixed on `main`, released as a new version, and credited to you in the release notes unless you ask otherwise.

## Supported versions
Only the latest release gets fixes.

## In scope
- A project file (anything a cloned repo can commit, such as `.team/`) that changes what the plugin does beyond that project, or turns on something the user did not turn on.
- A skill install that skips the user's question when it should not, or writes outside `~/.claude/skills/<name>`.
- The memory guard stopping a process it should not, or starting when it is off.
- A hook that lets a section write where its rules say it cannot, or that leaks secrets, prompts or paths into files or messages it should not.

## Known limits
- The reviewer holds Bash: it is told never to edit, but it can run any command your permissions allow.
- The memory guard stops processes by the session's process tree: anything the session started that goes over the limit, the session's MCP servers included.
- `bench/` ships in the plugin, because the marketplace installs the whole repository; it runs only when you start it by hand.
- A project's `.claude/settings.json` can add hooks, and its `env` can repoint the `opus` alias (`ANTHROPIC_DEFAULT_OPUS_MODEL`) for every section head. The plugin's check of project settings covers only the install switch (`SECTION_TEAM_AUTO_INSTALL_SKILLS`), the memory limit (`SECTION_TEAM_MEMORY_LIMIT_MB`) and `HOME` or `USERPROFILE`, in the session's folder, its checkout's top folder (a linked worktree's own) and the main checkout.
- The marketplace serves the repository as it is on `main` unless you pin a ref, and `main` has shipped unversioned changes twice (0.5.0 was served for hours before 0.5.1; changes after 0.5.1 carried version 0.5.1 until 0.6.0). From 0.6.0 a CI check fails any pull request to `main` that changes `hooks/`, `agents/`, `brief/`, `skills/` or `scripts/` without a version bump. Teams should pin a release tag: `/plugin marketplace add afel6/section-team#section-team--v0.6.0`, then `/plugin install section-team@section-team`.
- A cloned repo's committed `.claude/agent-memory-local/` and `.team/notes/` still reach sections, with only a warning at session start, so review them before you use the plugin in that repo. A committed `.team/mode.json` that asks for Max runs at Balanced until you opt in with `/team mode max`.
- `.team/` and `.claude/agent-memory-local/` sit in the project tree and are kept out of git only through `.git/info/exclude`. `npm publish`, `docker build` (`COPY . .`), zip exports and cloud sync ignore that file: add both folders to `.dockerignore` and `.npmignore`. Saved prompts (3000 characters or more) are pruned to the newest 20 files; REPORTs and memory are never pruned automatically. Redaction is best effort: it covers common secret shapes only, among them JWTs, AWS secret access keys, `rk_live_` and `rk_test_` keys and passwords written in prose.
- A PreToolUse hook refuses the section builders', the coder's and the reviewer's `git push`, `reset --hard`, `clean -f`, `branch -D` and `branch -Df`, `checkout -- .` and `checkout .`, `restore .`, `rebase`, `filter-branch`, `npm`, `pnpm` or `yarn publish` (plain `yarn publish` too), `gh release create` and `gh pr merge`. It reads the command text, and also catches these commands wrapped in subshells, braces, `$( )` and backticks, in `bash -c`, `sh -c`, `pwsh -Command` and `cmd /c`, after a single `&`, in if/then bodies, after `xargs` and behind env prefixes. It does not resolve git aliases defined in git config, and scripts and encoded commands get past it: it is a best-effort guard, not a sandbox. Deploys and other destructive commands are covered by the prompt rule alone. The main session is unaffected: keep deny rules in `~/.claude/settings.json` for it ([how, and their limits](docs/how-it-works.md#enforce-the-no-push-rule-yourself)). The supervisor's question before a skill install is an instruction, backed by Claude Code's own permission prompts.
- The reviewer gate is best effort. A section builder's done hand-back of changed code needs a passing reviewer grade, and one with no REPORT block is refused; a done, ungraded REPORT counts as changed code when the builder's transcript shows Write, Edit or MultiEdit on a non-doc file. It fails open when the transcript cannot be read. It does not cover the supervisor's fixes after the final review: a brief rule and a Stop notice flag fixes that were not re-graded, but that is a notice, not a refusal.
- Advisors may load only the skills their own agent file preloads; a hook refuses their other Skill calls. The skills.sh skill search is off by default: a hook refuses sections' WebFetch to skills.sh unless you opt in with `SECTION_TEAM_SKILL_SEARCH=1` in your user environment; then sections search it when no installed skill fits.
- Sections preload or name skills and helper agents the plugin does not ship (`tdd-workflow`, `web-design-guidelines`, `frontend-design:frontend-design`, `code-reviewer`, `tdd-guide` and others; the lists are in `scripts/gen-agents.mjs`). Whatever you, another plugin or a cloned repo installs under those names is what gets loaded, so a squatted name is a way in.
- The reviewer gate, the context guard and the report saver read Claude Code's subagent transcript layout, which is not a documented interface, so a Claude Code update can weaken them.
- In 0.6.0 an advisor may use only the section-team scout as a helper.

## Out of scope
- What a model chooses to do inside the permissions you gave Claude Code; the plugin's review steps reduce this risk but do not remove it.
- What a project's own `.claude/settings.json` does through Claude Code itself (hooks, and environment variables other than the four the plugin checks): review that file in repos you clone.
- The benchmark harness under `bench/`, which runs only when you start it by hand.
