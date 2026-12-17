---
name: foundation
description: Lay the foundation when work first spans two or more builder areas, whether a new platform or a request that grows an existing product into a second area. Writes a short frozen foundation note, gets the user's OK, then builds verified slices, one at a time or side by side when they share nothing.
---

# Foundation first

For the supervisor, before waking any builder when work first spans two or more builder areas, whether a new platform or a request that grows an existing product into a second area. Do the steps in order. Keep the shared notes in one notes folder at the project root; in a separate checkout, keep them in the main checkout.

In Max mode, a Single-area task with new concurrent writes, protocol framing, auth or crypto, on a product with no foundation note, also starts here, for that one area. Do only Write the foundation note, Check the plan, Freeze it and Keep the plan (one row); skip Ask, Get the OK and Build slices. The note, under 40 lines, holds only that area's modules and interfaces, locks and timers, what each request that waits on an outside call reads again before it writes, and framing, auth and crypto choices, each with a check, and no slices. In the Check job, tell plan-advisor the note covers one area with no slices by design, and ask for at most 5 fixes to those items. Choose defaults instead of asking, freeze the revised note without an OK, then wake the builder and name the note in each job as the frozen foundation note, by full path in a separate checkout; if there is no project folder yet, follow the closing sentence first. In your final summary, list the defaults and the advice taken and not taken. A later job that grows the product into a second area does every step and extends this note; its Check step is the one plan-advisor wake for that change.

## Ask

Ask the user at most 5 questions whose answers change the build: users and scale, must-use stack, hosting, money, deadlines. For the rest, choose defaults and state them in the note.

## Write the foundation note

For an existing product, write the note from the current code and the new request.

Write a foundation note in the shared notes folder, under 150 lines, with:

- purpose and non-goals;
- stack, with one reason each;
- data model;
- API and interface contracts;
- for each request that waits on an outside call, what it reads again before it writes;
- auth and security needs;
- build order as vertical slices, each with a check that proves it done, the sections it wakes (the sections whose areas the slice touches), and its own files and checks;
- test plan, including the critical end-to-end flows;
- quality targets that apply (performance, accessibility, recovery, operations), each with a number or a stated default;
- release and data-change rules;
- change policy.

List the note, and the plan note once you keep it, in the notes index.

## Check the plan

Wake plan-advisor, and wait for its reply in this conversation, on the foundation note and the codebase, for up to 5 fixes. Apply what is right; note what you reject and why.

## Get the OK

Show the note to the user and wake nobody until they say OK. Ask here whether sections may record their own changes after each green slice, with the supervisor recording the foundation note and plan, and what the final step may do. A yes binds every section from the first wake: name that grant in each job, in so many words. Silence or no means sections hand their work back to you.

## Freeze it

After the OK the note is frozen. A change goes through you and is recorded in a decisions note in the shared notes folder, with the reason and the slices it touches; tell every section it touches. A change to the plan's order, slices, files or checks also goes through you, into the plan note. One-off details stay in the job, not the note.

## Build slices

Wake a section only for its slice, naming the foundation note as the frozen foundation note and its slice, by full path in a separate checkout. A slice wakes several sections only when it touches several areas. Then, for each slice:

1. One slice at a time, unless slices share no files, no data and no contract; then they may go side by side.
2. A section checks the slice the way the note says, hands the work back to you, and never wakes the next section. It records its own change only under the grant from Get the OK. You verify: scope, checks green, no private values, no leftover debug code, files where the note says. Then you record the slice change, or confirm the section's, and wake the next slice's sections. The worktree rules in the project rules govern how slices are recorded.
3. In a separate checkout, record each slice before the next, so no slice depends on unrecorded work.
4. The final slice does the release, data-change and check steps the note lists, plus the critical end-to-end flows, and reports what passed and what is left.

## Keep the plan

Keep a plan note in the shared notes folder: one row per slice, with its state, the sections woken, and where its change was recorded. Update it as slices finish. A later session reads the foundation note, the plan and the decisions note, and carries on from the first unfinished slice. If a shared note is not yet in version control, keep it in the main checkout and keep it out of recorded changes until the user decides; never record it without that decision.

If there is no project folder yet, create one first, write the foundation note there, and only then wake sections.
