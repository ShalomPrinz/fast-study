# Merged PDFs

`/course/:course/merged` (`features/merged-pdfs/history/MergedPdfsView`, titled "Merged summaries") — a course's merged PDFs, newest first,
reached from the sidebar's "Merge summaries" row (`CourseMergedRow`, `.course-merged-row`, sharing the overview row's styling but not its `.course-overview-row` class, which a driver targets; under the overview row; selected on this page and on the create page). The create page
(`/course/:course/merged/new`, `ROUTES.mergedNew`, `mergedNewRoute`, `MergedNewView`) is below. One merge's page is
`/course/:course/merged/:name` (`ROUTES.mergedPdf`, `mergedItemRoute`, `features/merged-pdfs/page/MergedPdfPage`, below). Static `merged/new` outranks `:name`, so
the database refuses a new merge titled `new` (`merged_title_reserved`); one saved before that rule is still listed but its page is shadowed by the create route.

## Data

`fetchMergedPdfs` (`database.ts`) reads `GET /courses/{c}/merged`; `useMergedPdfs` refetches it on each
`tree` notify (merged-PDF run state comes from `/status` via `SnapshotProvider`, not from here).
`createMergedPdf` (`backend.ts`) is the `POST`; its 409
and 400 refusals throw coded like any other. `MergedPdf.name` is the sanitized file stem: every URL, the
bridge target (`{ course, merged: name }`) and the `/status` key use it, `title` is only shown.

## Run state

A merge appears in `/status` as `kind: 'merged'`, `lecture` = the file name, so it is a `StatusKind`, not a
`RunKind` (no retry, no queue). `mergedRows` derives each row's `MergedRun` from the one status the
`SnapshotProvider` already holds: `in_flight` with `waiting` is waiting for the course's lock (merges and merged summaries share it), without
it running (a `ProgressBar` sized by the entry's `size`, the parts' summed `summary.pdf` bytes the backend
merges; `null` until it has fetched them, and then no timing lookup is made, so the bar shows no ETA yet), an `errors` record is failed (`ServiceError` under the
row). A run outranks the previous attempt's error. A run or error with no stored entry is its own row above
the history, titled by file name. The failure toast comes from `SnapshotProvider` (led by `MergedLead`), not
this page, so it shows on any page, once.

A running or waiting merge blocks a course rename and the data-root switch (`dataRootGuard`), like a lecture run.
A merge's `started_at` is when it took the course lock, so the `ProgressBar` never counts its wait. The backend
clears a name's previous error when a new merge of it is accepted, so a repeat failure toasts again (the
toast-once memory rearms on any status that lacks the key).

`RunnerView` and the header leave `merged` and `merged_summary` runs out (`isPipelineRun`); this page is where they show. A failed one toasts led by `MergedLead` / `MergedSummaryLead`, never a lecture lead.
`isLectureRun` is lecture/recitation only.

## Row

The page opens with one centred `.btn--primary` "Create new" (`.merged-history-create`, empty or not) above the list. Row: title, `created_at`, parts in merge order under their raw folder names (as the sidebar shows them; only the
PDF's bookmarks are Hebrew-translated), `missing` beside a part whose folder is gone, then status chips. A stored
row is one `<Link to={mergedItemRoute}>` (focus ring on the row) inside a `<Tooltip>` "Click to open this merge's page", ending in the Running pipelines page's affordance (`.runner-row-sep`, now in `pipeline-card.css`, and a decorative `.pipeline-icon-btn` `external-link` icon, a span since a link cannot nest in a link); a first creation with no entry is a plain `div`. There are no row actions: Open,
Open with… and Re-create live on the page. `summaryChip(course, item, inFlight)` picks one of `Summarizing` (a `merged_summary` run outranks), `Summarized` or `Summary out of date`
(`summaryStale`) or none; a "newer version available" chip shows beside it when `stale`. `needsRecreate(item)` (`!hasMarkdown`, [../../docs/MIGRATIONS.md](../../docs/MIGRATIONS.md)) adds a neutral "Re-create to summarize" chip. A waiting row's note comes from `run.on` (`WaitingOn`): "Waiting for the summary of {title} to finish" when a non-waiting `merged_summary` of the course is in flight, else "Waiting for another merge to finish". No delete anywhere.

## The merge page

`MergedPdfPage` reads its merge from `useMergedPdfs` by `name`; an unknown name is `NotFoundPanel` (`mergedNotFound`), like a missing course. The header carries the title, the course, the date and parts, and a back link to the list. The sidebar selects the course's "Merge summaries" row here, a course rename follows to this page (`openMerged`), and `lastLecture` never remembers it.

One grid, two columns, three shared rows (`subgrid` per box, so a row is as tall as the taller box; stacked per box under 600px of the page's own width): header, preview (`.merged-preview`), Study with AI (`.merged-study`, the two cards stretch to one height). Each header holds the box title and that document's action. Each header action is one size (`.btn--secondary`; Summarize before the first summary is `.btn--primary` at the same size). Each preview is a `PdfHero` with `nameless` (click opens it): its strip carries "Open in full screen" at inline-start and, only where `canOpenWith()`, "Choose app" at inline-end, the same in both columns, no file name. Click "Open in full screen" (`.pdf-hero-link`, in the box) to open.

- **Merged** (`.merged-box--merged`): the `PdfHero` of the merged PDF (cache-busted by `createdAt`; `openMergedPdf` / `openMergedPdfWith`) and **Re-create** (`.merged-recreate`, in the header; `recreateMerged`). Its card sends the snapshot (`fetchMergedMarkdown`) and is disabled with a tooltip when `!hasMarkdown`.
- **Summary** (`.merged-box--summary`): the step list (`.merged-steps`, rows `[data-step][data-status]`) comes from `summarySteps(run, error, driveEnabled)` (pure, `page/summarySteps.ts`): Summarize, PDF, and Drive only when the run's `steps` carry it or Drive is on. A run puts earlier steps done and its step running (`ProgressBar` from `useTimingStats(run.operation, run.size)`); with no run an error puts earlier steps done and its step failed (quota glyph on a quota code) with `ServiceError` and, when `error.retry`, `RetryLine`. The list fills the preview slot until the summary PDF exists, and while a re-run runs or its error stands it overlays the preview below its strip (`.merged-steps--over`, so the strip stays usable) and the rows stay aligned; otherwise the `PdfHero` of the summary PDF shows (`openMergedSummaryPdf*`, cache-busted by `summaryMtime`), its strip only then. The header button (`.merged-summarize`) reads Summarize, Try again after a failure, Re-summarize once a summary exists (a retry is the same call, which restarts the chain), and `summaryStale` puts an "Older than the merge" chip (`.merged-summary-stale`) beside it; it never re-summarizes by itself. Its card sends `fetchMergedSummaryMarkdown` and is disabled with a tooltip until the summary exists.

The summarize button is disabled, with a tooltip, while a `merged_summary` run (or the click's own request) is active, while a `merged` run on this name is in flight, and when `!hasMarkdown` (a merge made before the snapshot existed: the tooltip says to re-create it; [../../docs/MIGRATIONS.md](../../docs/MIGRATIONS.md) "Merges without a Markdown snapshot"). A refusal toasts through `toastFailure`.

## Page building blocks

`summarizeMerged`, `cancelMergedSummaryRetry`, `runMergedSummaryRetryNow` (`backend.ts`); `mergedSummaryPdfUrl`, `fetchMergedMarkdown`, `fetchMergedSummaryMarkdown` (`database.ts`); `openMergedSummaryPdf` / `openMergedSummaryPdfWith` (`open.ts`, bridge target
`{ course, merged, summary: true }`). `PdfHero` takes `{ src, name, onOpen, onOpenWith?, nameless? }` (`nameless` drops the file name and spreads Open / Choose app to the strip's two ends) with the caller's cache-busted `src`; outside `.lecture-split` its height cap measures against the column.
Prompt: one `mergedAiPrompt()` serves both boxes; wrapper `mergedClipboardText` (`<merged course title>`).

## Hand-off to the create page

`recreateMerged(navigate, course, item)` (`recreate.ts`) navigates to `mergedNewRoute(course)` with router state `MergedPrefill` (`features/merged-pdfs/types.ts`):
`{ title, parts: [{ name, kind }] }` in merge order.

## Create page

`MergedNewView`: a title (`#merged-title`, required; a red `*` follows its label and the input gets a red border, focused too, while blank), then `MergedPicker` at inline-start and `MergedOrder` at
inline-end (stacked under 640px of the page's own width, a container query). The page title and the submit
(`.merged-create`, centred under the order column only, in `.merged-order-stack`) both read "Create merged summary"; the submit is disabled while the title is blank, the order empty or a request is in flight, and its tooltip names which (`createBlocker`). A section checkbox with no mergeable item is disabled with a tooltip on its label.

- **Picker** lists the sidebar's tracks verbatim (`lectureTrack` / `recitationTrack`; a lectures-only course is
  one merged list under a "Select all" title), parts by raw folder name with the summary's first heading
  under it in gray (`useCourseHeadings` → `GET /courses/{c}/headings`, keyed `partKey`, refetched only when `headingsKey` changes: a part's name or `summary.md` mtime in the tree, a part appearing or vanishing included; one
  ellipsised line, full text in a `<Tooltip>`). Each section's title row reuses the downloads `.group-header`
  hover and carries a native checkbox, `.merged-section-toggle[data-kind="lecture"|"recitation"]` (indeterminate
  when some mergeable parts are ticked); a click anywhere on the row toggles it (`sectionTick`, `toggleSection`):
  all ticked unticks the section's mergeable parts, else the rest are appended. A part with no `summary.pdf` is a
  disabled `.merged-pick--missing` with a tooltip (a part already ticked stays enabled so it can be unticked,
  `checkboxDisabled`; one that vanishes from the tree is pruned from the order and named in the dropped note, `pruneVanished`).
  One whose PDF is older than `summary.md` (tree mtimes, `pdfState`) stays tickable and carries `OutdatedChip`
  (`.merged-pick-outdated`), a button: it opens a `ConfirmModal`, and confirming runs the lecture page's pdf step
  (`runStep(..., 'pdf')`, no `fresh`, so the old PDF stays tickable meanwhile). While `/status` holds that
  lecture's `pdf` step in flight (`isRenderingPdf`) the chip is a spinner with "Rendering…"; the SSE tree refetch
  drops it once the new PDF lands, and a failure toasts through the usual pipeline error path.
- **Order** is the ticked parts: ticking appends, unticking removes, drag reorders. Parts are keyed
  `kind:name` (`partKey`), since a lecture and a recitation may share a name.
- **Submit** posts `overwrite=false`; `submitAction` decides: `started`/`busy` go to the history,
  `merged_pdf_exists` opens the replace `ConfirmModal` (confirm re-sends with `overwrite=true`, cancel keeps the
  form), any other refusal toasts through `toastFailure`. The server's file name is unknown until the history
  lists it, so the submit never calls `markStarted`; the backend clears the old error on accept.
- **Re-create** reads `MergedPrefill` from `location.state` (`readPrefill`); `applyPrefill` keeps the parts still
  mergeable in their old order and the page names the rest in `.merged-note--dropped`.
- **Overwrite prompt** names the `merged_pdf_exists` `title` param, else the typed title (`existingTitle`).

All the rules above live in `create/mergedSelection.ts`, tested without markup.

## Drag and drop

`@dnd-kit` (core, sortable, modifiers, utilities; pinned exactly). The whole row is the handle:
`PointerSensor` with a 200 ms hold and 5 px tolerance (`.merged-order-row--armed` tints the row while it
arms, `--dragging` is the dimmed slot, the lifted copy is a `DragOverlay` row, `--overlay`), `KeyboardSensor` with
`sortableKeyboardCoordinates` (Space lifts and drops, arrows move, Escape cancels). Modifiers are
`restrictToVerticalAxis` and `restrictToParentElement`. Rows are `touch-action: none` and `user-select: none`,
so a touch on a row drags rather than scrolls the list. The column body (`.merged-col-body`) scrolls on its own
and dnd-kit's auto-scroll drives it. Screen-reader announcements and instructions are Lingui strings.
