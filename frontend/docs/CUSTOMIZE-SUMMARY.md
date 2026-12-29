# Customize summary — `features/customize-summary/`

`/customize-summary` changes what summaries are made of: the sections, the length and free instructions. `?course=<name>` is that
course; without it, the general settings every course follows part by part. The shapes and rules are the backend's
([API.md](../../backend/docs/API.md#summary-prompt)); the page is a view of them with typed text on top.

## Saving

There is no Save button. A switch, a move, a length and every way back save at once; text saves after a 600 ms pause, on leaving
its box, on changing course, on leaving the page and before a test.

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

## Trying on one lecture

A lecture is offered when its `summarize` stage is `ready` (`try/tryLecture.ts`). The last chosen one is kept in memory for the
session, so coming back shows its test, running or done. The state is refetched on the `runner` notify.

A test starts only once what is typed for all courses and for its course is stored, since the backend writes it under the stored
settings. A box that says beside it why it isn't saved, such as a taken title, doesn't hold it back; another course's failed save doesn't either.

Replacing has no answer of its own: the backend forgets the test once it is the lecture's summary and keeps it when storing
failed, with the lecture's own `summarize` error (`replaceState`). A restart or a new recording empties a test too, so `none`
after a replace is success only when the lecture's summary reads back as the test's text.

The PDF opens in `PdfViewer`, zoomed to the pane's width and with no open-outside button, as no file on disk stands behind it. When it
did not render, the Markdown shows in a `MarkdownEditor` with no `onChange`, which makes it read-only.

## Layout

The breakpoint is a container query on the page body, at a width a 1366 px window passes with the sidebar open. Above it the test
sits beside the settings, sticky and never taller than the body, so its buttons stay in reach; with a result to read it takes the
wider half. Below it, one column with the test last.
