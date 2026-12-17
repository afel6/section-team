---
name: alive-web
description: Opt-in only. Rules for playful, animated or "alive" website UI (reactions, easter eggs, micro-interactions), used only when the user asked for that look in this chat or the project's brief. Never for dashboards, status views or the Team Board's cards. For the frontend and uiux sections.
---

# Alive web: playful UI, safely

Use this only when the user asked for playful, animated or "alive" UI on a website. Without that ask, keep motion to what the design already has. A status tool (dashboard, admin screen, the Team Board's cards) stays calm whatever the ask: there, playfulness goes only in a quiet corner.

## Readable first

- Status, direction and the next action read at a glance with every animation paused. Motion never carries meaning alone: pair it with text or a colour that already says it.
- Reactions answer something the user did (hover, focus, press, drag). Nothing plays on a timer next to content someone is reading.
- One playful element per view: the hero, the empty state, a corner widget or the loading moment. The rest stays calm.
- Nothing playful covers, moves or delays a control, a form or text being read. Easter eggs hide behind an explicit gesture (a long press, a typed word), never behind a normal click.

## Safe by default

- Respect the reduced-motion preference: with it on, reactions become instant state changes and ambient motion stops. Keep focus visible and keyboard paths working; every reaction has a keyboard equivalent or is decoration only.
- Motion stays cheap: transform and opacity only, no layout thrash, and it pauses when the tab is hidden or the element is off-screen. Check frame rate on a mid-range phone, not only on a desktop.
- No sound without an explicit user gesture, and never sound that cannot be stopped. No flashing above three times a second.
- Playful copy still says what happened and what to do next. Errors, prices, dates and warnings stay plain.
- Keep the playful layer removable: one switch turns it off, and the page works fully with it off.

## Working with what is there

Work with the tools the project already has. If a needed effect truly needs something the project does not have, stop and ask the user first, with the reason and the cost; never bring in outside code on your own, and never pull code from the web into the page.

## Checks

Before handing back: reduced-motion on, keyboard only, small screen, slow network, and the playful layer switched off. Report what each check showed.
