# Playful UI: what is on, what is off, and what you install yourself

Section-team's board is a status tool first. The office's wander and easter eggs are opt-in and calm is the default; the hover hop, heart and eye-following are on in both. Reduced motion stills everything but a fling you click.

## Switch it on and off

- **The office:** `/team office calm` (the default) keeps each creature at its desk or its spot, with a gentle bob. `/team office lively` lets free creatures wander the floor and adds two easter eggs: click the wall clock for a team hop, or click a plant. The choice is saved per user in `~/.claude/section-team/office.json` beside the look (`/team office yellow|night`).
- **The `alive-web` skill:** a go-to skill of the frontend and UI/UX sections. It loads only when you ask for a playful, animated or "alive" website in that chat or the project's brief, never by itself.
- **Reduced motion:** with your system's reduce-motion setting on, the office stops its wander, walks, hops and bobs, and the easter eggs keep only their fades; a fling you click still flies. The `alive-web` skill requires the same of the sites it shapes.
- **Emil Kowalski's skills,** if you installed them: `claude plugin disable emil@emilkowalski`.
- **A skill you gave a section yourself** (for example one of Emil's): `node "<plugin root>/scripts/assign-skill.mjs" --remove <skill>`.

## The optional third-party stack

Section-team bundles none of this. Each user installs it, if at all, at the pins below.

- **Emil Kowalski's skills:** `claude plugin marketplace add "emilkowalski/skills#8660acef2380863cd8a6f40febd208e4f396d0d2"`, then `claude plugin install emil@emilkowalski --scope user`.
- **impeccable:** from `pbakaus/impeccable` at commit `f62fb69834780a3794a15656a1121ed51e915c05`, copy only `plugin/skills/impeccable/SKILL.md` and `plugin/skills/impeccable/reference/`, plus the repo's `LICENSE` and `NOTICE.md`, into a skills folder of your own such as `~/.claude/skills/impeccable/`. Leave out its scripts and hooks: they fetch and run a compiled engine on every edit.
- **Motion:** `npm install motion@15`, inside a website project that opted in, and only there. Never in the board: the office is drawn in a frame that runs no script.

## Licences

| Item | Source and pin | Licence | Obligations | How it is used |
|---|---|---|---|---|
| impeccable | pbakaus/impeccable @ f62fb69 | Apache-2.0 | Keep LICENSE and NOTICE.md; mark changed files if you redistribute | Text only, installed by the user |
| Emil Kowalski skills | emilkowalski/skills @ 8660ace | MIT, © 2026 Emil Kowalski | Keep the notice | Upstream plugin, installed by the user |
| Motion | npm motion 15.0.2 / motiondivision/motion v15.0.2 | MIT, © 2024 Motion B.V. | Keep the notice | Project dependency, opt-in websites only |
| alive-web | Ours | Section-team's MIT | — | Own rules; only the name comes from danielyerushalmi/alive-web @ a80b5ee (MIT). Its text is not used: it has no reduced-motion handling, uses CDN scripts and scroll-jacking |
