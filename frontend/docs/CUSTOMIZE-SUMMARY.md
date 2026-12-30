# AI content — `features/customize-summary/`

`/customize-summary` changes what summaries are made of: the sections, the length and free instructions. `?course=<name>` is that
course; without it, the general settings every course follows part by part. The shapes and rules are the backend's
([API.md](../../backend/docs/API.md#summary-prompt)); the page is a view of them with typed text on top.

## Scope

What the settings apply to is the first card (`ScopeCard.tsx`), a question with two answers, because every change
below lands on the answer; a dropdown in the header would read as a filter. "One course" goes at once to the last opened lecture's course, else the first, so
there is never a chosen scope with no course. The card stays mounted across scopes, and the last scope's cards stay `inert` until the new
one's first answer, so a switch keeps the focus and the page its scroll.

A course's own settings carry no marks on their cards, to keep those plain: a way back joins the course picker's row while there
are some (`hasOwnSettings`, from the settings' `changed` and `deletable`, never from comparing values here). It returns the course whole, its own sections
included, after a confirm. Only a section has a way back of its own, inside its
open row.

## Saving

There is no Save button. A switch, a move, a length and every way back save at once; text saves after a 600 ms pause, on leaving
its box, on changing course and on leaving the page.

`promptStore.ts` holds all of it per scope, outside React, so a save still out when the page closes lands or reports, and text
that failed to save is there on return.

- **One request at a time, reads included**, whatever the scope. Two saves could otherwise land in the other order, and a refetch
  could bring settings older than the save that passed it.
- **Text lies over the settings until its box is left**, stored or not, so no answer or `settings` notify moves the caret or
  changes the words under it.
- **Each box saves alone**, so a refused title never takes its section's text with it.
- **A failed save** toasts and shows what is stored again; its text stays in the box and goes out with the next save. A refused
  title is said at its box instead and waits until it changes; with the box off screen (page left, other scope, row closed) it is toasted too.
- **An answer settles only the edit it was sent for**, never the same words typed again since.
- **A section's way back** in a course returns its title, text and switch, changed or not, since a save still out may be changing one.
- **Returning a course** waits its turn behind the saves already out, and drops the text and the new section not stored yet, or they would
  be saved back over it.
- **Two values wait until their box is left:** a title, since half of one may be refused, and an emptied built-in, whose
  description would come back under the cursor.

Accepted limitation: a title still in use when the window closes or reloads is not saved (a new section's text waits with its title),
an emptied built-in still in its box is not saved either, and other
text loses its last typing pause, what waits behind a slow save already out, and what failed to save and waits for the next one.

## Sections

The backend answers `text: null` while a built-in's own English wording is used. The page never shows that wording: `sections/builtinSections.ts`
describes it in the page's language, and a box that is empty or still says that description sends `null`, so an improved built-in
wording reaches everyone who did not edit it. Built-in names are translated in the page only; the summary keeps its Hebrew headings.

A new section stays in the page until it has a title, because the backend stores none without one. One deleted before its add goes out is
never sent. "Add section" while one is being added asks for the next: the ask holds if its row is open when the first is stored or
dropped (Delete opens it), and is forgotten on leaving the page or scope, or when the add fails, unless its title was refused and a newer one was already typed. One deleted while the add is out is removed as soon as it answers, before anything queued after it; a failed removal
brings it back, and another window may show it briefly. Its row keeps its React key
when it is stored (`rowKeys`), so the box in use keeps its focus. Left with nothing typed, it goes, but only after the pointer is
released, or the press that left it would miss what it aimed at. One that opened late, while the user types in another box, never had the
focus to lose, so the store drops it when another row opens or the page or scope is left; closing its own row keeps it.

The user's own sections look like the built-in ones, with no label that says whose they are. In a course, a section that exists only there names
the course, since it is missing from all the others.

The free text is never said to sit under a title of its own in the prompt.

A click anywhere on a row's line opens it, bar the switch and the arrows. The title is still a real button, for the keyboard; its click is
the line's click, so it has no handler of its own. The arrows and their slide are the Settings models list's
([ARCHITECTURE.md](ARCHITECTURE.md) §Ordered lists). A new section has none until it is stored, since the order holds stored ids only.

## Length

Three presets, or the user's own range. Its ends are two Selects and not typed numbers, so no value can be invalid and there is no error to
show; an end moved past the other takes it along. "Other" starts from the preset it replaces, and a stored range always shows as
"Other", one equal to a preset included.

## Preview

`preview/` shows a demo lecture's summary: each section that is on, in its order, with its title, the text that applies to it and skeleton
lines for what Gemini would write. **It never calls Gemini**: it changes with every click and key, and a real summary per change would cost
the user's quota and a wait. So there is no lecture to pick and nothing to press, and the free instructions change nothing in it, since what they do to
a summary can't be known without making one.

It reads the same `sectionRows` as the list, unsaved text and unanswered changes included, so the two differ only for a shared title
(below), and a new section shows before it has a title. `previewBlocks.ts` decides what is shown. The topics section shows its text over two demo topics and no title of its
own, as in a real summary. Sections on under one stored title show once, as the backend asks for them: the course's own, else the first. A typed
title drops nothing. The length changes only the number of skeleton lines, by the middle of its range. A sheet longer than its place scrolls by itself to
the section opened in the list, tinted there too, or changed (`changedBlocks`), or an edit to the last one would go unseen.

## Layout

The breakpoint is a container query on the page body, at a width a 1366 px window passes with the sidebar open. Above it the preview
sits beside the settings, sticky and never taller than the body, and its sheet scrolls in itself. Below it, one column with the
preview last and whole.
