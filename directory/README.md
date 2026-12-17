# afel6 Specialist Team — light directory edition

This directory is a lightweight Claude Code plugin bundle for an Anthropic directory submission. It contains specialist agent definitions and skills only.

## Included agents

- `ai-engineer`
- `ai-llm`
- `backend`
- `coder`
- `data-scientist`
- `database`
- `devops`
- `docs`
- `frontend`
- `mobile`
- `plan-advisor`
- `reviewer`
- `scout`
- `security`
- `testing`
- `uiux`

## Included skills

- `add-skill`
- `alive-web`
- `foundation`
- `node-http`

## Deliberately not included

This light edition has no supervisor hook, review gate, Team Board, saved reports, or persistent agent memory. The full version, with its additional functionality, lives at the [repository root](https://github.com/afel6/section-team).

Agent skill preloading is also omitted in this light edition; agent bodies still name the skills to use when relevant.

## Data and execution

The functional content is Markdown agent and skill definitions, alongside plugin metadata, an icon, and the MIT license. The bundle ships and runs no executable code, hooks, or scripts, and sends no data anywhere itself. Any data Claude Code sends to Anthropic is under the user's own Claude account. The bundle does not contact a remote server of its own, so it has no privacy policy URL.

## Try it locally

From the repository root, run:

```sh
claude --plugin-dir ./directory
```
