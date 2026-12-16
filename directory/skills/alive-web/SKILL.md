---
name: alive-web
description: Opt-in only. Rules for playful, animated or "alive" website UI (reactions, easter eggs, micro-interactions), used only when the user asked for that look in this chat or the project's brief. Never for dashboards, status views or the Team Board's cards. For the frontend and uiux sections.
---
# Alive web: playful UI, safely

Use this only when the user asked for playful, animated or "alive" UI on a website. Without that ask, keep motion to what the design already has. A status tool (dashboard, admin screen, the Team Board's cards) stays calm whatever the ask: there, playfulness goes only in a decorative corner such as the office picture.

## Readable first
- Status, direction and the next action read at a glance with every animation paused. Motion never carries meaning alone: pair it with text, an icon or a colour that already says it.
- Reactions answer something the user did (hover, focus, press, drag). Nothing plays on a timer next to content someone is reading.
- Easter eggs are user-triggered, quiet and skippable: they never hide, cover or delay content, and nothing depends on finding them.

## Light and smooth
- Animate only `transform` and `opacity`. Never animate width, height, top, left, margin or anything that triggers layout.
- UI feedback finishes within about 300 ms; entrances ease out, exits are faster than entrances. Springs only where something follows the pointer.
- No layout shift: reserve the space before anything appears; motion moves things with transforms inside space they already own.
- No endless loops on content. A decorative idle loop is allowed only if it is slow, small, pauses when the page is hidden, and stops under reduced motion.
- No scroll-jacking, no custom scroll physics, no WebGL or canvas unless the user asked for it by name.

## Accessible
- `@media (prefers-reduced-motion: reduce)`: remove non-essential motion; keep instant state changes. In Motion, wrap the app in `<MotionConfig reducedMotion="user">`.
- Every pointer reaction also fires on keyboard focus (`:focus-visible`) or has a keyboard path; nothing is hover-only.
- Keep focus rings visible and contrast at WCAG AA in every animation frame.

## Safe
- No `eval`, `new Function`, `innerHTML` or `dangerouslySetInnerHTML` with text you did not write. No inline event-handler attributes.
- Do not load remote executable scripts at runtime. Prefer libraries already present in the project; if Motion is needed, follow its official installation instructions only after explicit user approval, and let the project build bundle it.
- Sandboxed drawings (a Claude Code mod's `Svg` with `isInteractive`) run no script and strip event attributes. There, use only CSS `:hover`/`:active`/`:focus-visible` (with `tabindex="0"`), CSS transitions and keyframes, SMIL (`begin` on an element id's event) and `<title>` tooltips; size it with the `width`/`height` props (without them the desktop app draws it about 300 px wide; a pane gives its size in cells, 8.4 by 20 CSS px each on the desktop app); keep the source under 131,072 characters.

## The stack, when installed
- Design quality: the `impeccable` skill. Use its text only; never execute its launcher or hooks.
- Animation craft: Emil Kowalski's `emil` plugin: `emil:animate`, `emil:review-animations`, `emil:animation-performance`, `emil:fix-layout-shift`, `emil:gestures`, `emil:interrupt-ui`, `emil:remove-animations`.
- Library: Motion (MIT), only in a website project that opted in and only for what CSS cannot do well (gestures, layout and exit animations, springs). Follow Motion's [official installation instructions](https://motion.dev/docs/react-installation) only after explicit user approval, pinning the current major, and review any downloaded code. Never run downloaded code until after review and explicit user approval. Import from `motion/react` or `motion`. Never add it to the Team Board, a dashboard or a sandboxed `Svg`.
- Skip any part that is not installed; these rules still apply.

## Before you call it done
- Emulate reduced motion and check that nothing essential is lost.
- Tab through every new interaction.
- Record a performance trace of the busiest interaction: no long tasks and no layout shift from the motion.
- If Motion was added, report the bundle-size change.

## Switching it on and off
- On: the user asks for playful or animated UI for this website, in the chat or the project's brief.
- Off: the user asks for calm or no animation; remove the effects (Emil's `remove-animations` helps). The user's reduced-motion setting always wins.

Sources: own rules, no third-party text copied. The name comes from Daniel Yerushalmi's MIT-licensed `alive-web` skill, which this does not include.
