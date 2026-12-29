# Customize summary — `features/customize-summary/`

`/customize-summary` changes what summaries are made of: the sections, the length and free instructions. `?course=<name>` is that
course; without it, the general settings every course follows part by part. The shapes and rules are the backend's
([API.md](../../backend/docs/API.md#summary-prompt)); the page is a view of them with typed text on top.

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
  title is said at its box instead and waits until it changes.
- **Two values wait until their box is left:** a title, since half of one may be refused, and an emptied built-in, whose
  description would come back under the cursor.

## Sections

The backend answers `text: null` while a built-in's own English wording is used. The page never shows that wording: `sections/builtinSections.ts`
describes it in the page's language, and a box that is empty or still says that description sends `null`, so an improved built-in
wording reaches everyone who did not edit it. Built-in names are translated in the page only; the summary keeps its Hebrew headings.

A new section stays in the page until it has a title, because the backend stores none without one. Its row keeps its React key
when it is stored (`rowKeys`), so the box in use keeps its focus. Left with nothing typed, it goes, but only after the pointer is
released, or the press that left it would miss what it aimed at.

The course chips and ways back come from the settings' `changed`, never from comparing values here. The free text is never said to
sit under a title of its own in the prompt.

A click anywhere on a row's line opens it, bar the switch and the arrows. The title is still a real button, for the keyboard; its click is
the line's click, so it has no handler of its own. The arrows and their slide are the Settings models list's
([ARCHITECTURE.md](ARCHITECTURE.md) §Ordered lists). A new section has none until it is stored, since the order holds stored ids only.

## Preview

`preview/` shows a demo lecture's summary: each section that is on, in its order, with its title, the text that applies to it and skeleton
lines for what Gemini would write. **It never calls Gemini**: it changes with every click and key, and a real summary per change would cost
the user's quota and a wait. So there is no lecture to pick and nothing to press, and the free instructions change nothing in it, since what they do to
a summary can't be known without making one.

It reads the same `sectionRows` as the list, unsaved text and unanswered changes included, so the two can't disagree and a new section shows
before it has a title. `previewBlocks.ts` decides what is shown. The topics section shows its text over two demo topics and no title of its
own, as in a real summary. The length changes only the number of skeleton lines. A sheet longer than its place scrolls by itself to
the section opened in the list, tinted there too, or changed (`changedBlocks`), or an edit to the last one would go unseen.

## Layout

The breakpoint is a container query on the page body, at a width a 1366 px window passes with the sidebar open. Above it the preview
sits beside the settings, sticky and never taller than the body, and its sheet scrolls in itself. Below it, one column with the
preview last and whole.
