# Document editor

One editor, `DocEditor`, over a `DocSource` (`editor/docSource.ts`): the document's text, its PDF's URL
and state, the render run, the run and error lookup, the back route, the title and the pop-out. Both
routes sit outside `LecturesLayout` so they get the full width; each wrapper resolves the route miss
(`NotFoundPanel`) before mounting the editor.

| Route | Wrapper | Source |
| --- | --- | --- |
| `/:course/:lecture/edit` | `EditSummaryView` | `useLectureDocSource`: `summary.md`/`summary.pdf`, run step `pdf`, title = the lecture name, back to the lecture |
| `/course/:course/assignment/:assignment/edit/:doc` | `EditAssignmentDocView` | `useAssignmentDocSource`: `{doc}.md`/`{doc}.pdf` from the tree's `docs.{doc}`, run step `{doc}_pdf`, title `Intuition Guide — {assignment}` / `Full Solution — {assignment}`, back to the assignment |

`doc` is `intuition` or `solution`; any other value, a missing assignment or an ungenerated doc is a
miss (`assignmentDocNotFound`). The assignment source's run is the assignment's one run (any step holds
it, so `busy`), and only this doc's `{doc}_pdf` failure is the editor's error; a generation failure
stays on the card. The sections below say "summary" and "lecture" for the first source; the second
behaves the same with its doc and assignment.

## Layout

A toolbar — back (to the lecture page, never history, so a fresh tab stays in the app), the lecture name
(`dir="auto"`), the stale/warning PDF chip ([LECTURES.md](LECTURES.md) §summary.pdf badges), a demoted `Restore original` a gap away from the primary `Save & update PDF` — over
two panes: `PdfViewer` (zoom, current page, pop-out) and `MarkdownEditor`, headed by an amber
`Unsaved changes` dot whenever the buffer differs from what was last read or written.
Leaving the editor discards unsaved changes, with no confirm or `beforeunload`: an in-app guard needs
`useBlocker`, which only works under a data router, and moving off `<BrowserRouter>` is not worth it yet.

## Saving

`Save & update PDF` is the only write path — a saved summary whose PDF still shows the old text is never
what the user wanted. It saves, then runs `pdf` with `fresh=true`, and waits for SSE; the database
notifies on every summary write, so the stale chip's mtimes arrive the same way. `fresh` has the backend
delete the old PDF inside the lecture lock, so a `busy` answer leaves it in place, and a PDF it cannot
delete (open in a viewer) arrives as the step's error (`file_locked`) on `lectureError`, shown in the
toolbar; the runner status toasts it. `markStarted` keeps the previous attempt's error from ending the new run. It is enabled
for a dirty buffer, a stale PDF or no PDF — stale by the mtime rule (`pdfNeedsUpdate`), not the chip,
which a render warning outranks — and never for a blank buffer (`canUpdatePdf`), whose save would leave
an empty `summary.md` the render cannot turn into a PDF. It is also disabled while any step holds the
lecture (`isInFlight`), whose run would only answer `busy`; the tooltip says `Step already running` only
when that is another run, never during this view's own update. Its other reasons are a disk conflict
(`conflict`: pick Load new version / Keep my edits first) and a buffer still loading (`loading`), in
`updatePdfReason`'s order: busy, conflict, loading, blank, current.
`Restore original` discards every edit and deletes the snapshot, so it is confirm-gated; a failure
(`summary.md` held open elsewhere) reports like a failed save, in the toolbar and as a toast.

The effect watching `files`/`lectureError` runs on every refresh, so `pdfFiredRef` limits it to the run
this view started: otherwise a sibling file change or another lecture's error would clear the generating
state, and the run's own missing PDF would flash the "no PDF yet" `EmptyCard`, whose `action` is the toolbar's Save & update PDF button (same disabled state and tooltip, passed down as `emptyAction`). The run ends on its error
or on a PDF whose mtime differs from the one at the press (`freshPdfLanded`): the backend deletes the old
file only once the run holds the lecture, so a refresh before that still shows it. `PdfViewer`'s
`generating` wins over both, so one spinner covers the cycle.
`generating` is that local cycle or the runner reporting this lecture's `pdf` step (`pdfGenerating`), so a
reload mid-render keeps the spinner and the disabled Save; other steps in flight do not count.

## A failed load

A failed load (first read or a restore's reload) keeps `loading` true, so every edit gate holds, and the pane shows an `EmptyCard` error
(`.edit-load-error`) with a Retry button instead of the spinner or an empty buffer. The next tree refresh (any SSE notify, mtime change or not)
retries by itself; a retry (automatic or Retry, which is disabled while it runs) keeps the card up until it succeeds, so unrelated notifies never flash the spinner. Connection errors are toasted centrally.

## Changes from elsewhere

Another window's save, a restore or a re-summarize changes `summary.md`'s mtime on the SSE-refreshed tree,
and the editor re-reads the file. `diskChange` decides what that means: text equal to what the buffer was
read from is our own write echoing back; a clean buffer silently takes the new text; an edited one keeps
its text and raises a banner — load the new version, or keep the edits and save over it. `Save & update
PDF` is disabled until one is picked (its tooltip says so: `conflict`), so a buffer gone stale is never
written over another writer's text unasked.
Re-reads pause while our own save is in flight and run once after it: a notify can beat the PUT's
response, and comparing the new text against the pre-save one would flag our own write as a conflict.

## `PdfViewer`

The URL carries `t=<summary.pdf mtime>` (`pdf/pdfUrl.ts`), so the cache is reused only while the file is
unchanged. react-pdf gets `{ url, httpHeaders }` so pdf.js's own XHR carries the launch secret, memoized
on `url` because react-pdf compares `file` by identity. Pop-out is an `onPopOut` callback that opens the
file through `services/open.ts`, rather than four more identifier props.

Scroll is captured during render, while the old pages are still mounted — when `generating` starts (its
spinner unmounts the scroll container before the new URL arrives) or when the URL changes — and restored
from each page's `onRenderSuccess` — only for as many renders as that change produces (a pending-page
counter), so later renders never re-apply it. A zoom scales the live offsets by the ratio, or the captured
position while restores are still pending (a fast second zoom, or a zoom during a URL load), keeping the reading position; with nothing captured it snaps to the right edge for RTL.

## `MarkdownEditor`

Without `onChange` it only shows its text, read-only and still focusable; the summary-prompt test uses it so ([CUSTOMIZE-SUMMARY.md](CUSTOMIZE-SUMMARY.md)).

CodeMirror 6 composed extension by extension — no `basicSetup`, so no search or line
numbers, and autocomplete and lint only for the image links below. It does install `history()` and `defaultKeymap` + `historyKeymap` (`@codemirror/commands`):
unbound, keys fall to contenteditable, whose Ctrl+Home/End only reach the lines CodeMirror has rendered.
A pushed `value` (load, Restore) stays out of undo history, so Ctrl+Z never brings discarded text back.
It is rich-styled _source_: markers stay in the buffer and the document is never re-serialized.
A `HighlightStyle` sizes headings, dims the markers to `--text-4`, and draws `---` as a chip, since exactly
two of them carry the document's structure.

`editor/mdDecorations.ts` scans the dialect as pure functions — pandoc `::: <class>` callouts, `$…$` /
`$$…$$` math, fenced code — and a `ViewPlugin` turns the ranges into decorations. Callout tints mirror
`LATEX_HEADER` in `backend/pipeline/to_pdf.py` ([why](../../backend/docs/BIDI.md#callout-boxes)); only `definition`/`warning`/`insight` get a box, so a typo
renders plain. Math carries `unicode-bidi: isolate`, without which an LTR run scrambles inside an RTL line;
a fenced block gets a line decoration instead, because the RTL base direction of a Hebrew line cannot be
undone from an inline span.

The text is Hebrew markdown, so it is set in the UI font, never monospace. **Direction is per line**: each
line with a letter carries `dir="auto"` (a line decoration) with `EditorView.perLineTextDirection` on, so a
title like `# Big-O בפייתון` reads LTR while the Hebrew lines under it stay RTL. A line with no letter
(blank, `---`, a table rule) inherits the content's `dir`: `rtl` once the document holds any Hebrew, else
`ltr`, so an English summary reads LTR throughout. The view is built
once and an incoming `value` is pushed only when it differs from `view.state.doc`, which stops the
editor's own edits echoing back.

**Image links.** The PDF build copies only the lecture's `figures/` folder and silently drops any other
image, so `DocEditor` fetches the names (`DocSource.fetchFigures`, the database's `GET …/figures`; the
assignment docs have none) and `MarkdownEditor` takes them as `figures`. Inside `![caption](` it offers
`figures/<name>`, and underlines any image link that is not a listed one (URLs and absolute paths
included; `<…>` and `./` targets count as the path they name; code, math and fences are skipped) with a tooltip — a warning, never a save block. A null list (not yet fetched, or the fetch
failed) gives neither, so a failed fetch never flags every link. The list is refetched on a new `mdMtime`, as the figures step and a re-summarize rewrite it with the text. The logic is pure, in `editor/imageLinks.ts`.
