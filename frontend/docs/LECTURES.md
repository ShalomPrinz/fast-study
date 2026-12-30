# Lectures mode

The sidebar, the lectures tree pane and the lecture page (`MainView`). The summary editor is
[EDITOR.md](EDITOR.md).

## The backend decides the pipeline

Every lecture of the tree carries `progress` ([backend's API.md](../../backend/docs/API.md), `GET /tree`): `complete`, `pending`,
`hasSource`, `nextStep`, `summaryFromMaterials` and `stages`, the rows to show in order, each with its file, step, input and whether
it is done, skipped or ready. The frontend renders those and works none of them out: never derive a stage, a prerequisite, a
completion or the materials-only rule from `files` here. `files` is read for what the page shows of a file: size, date, link, warning.

`pipeline/pipeline.ts` holds only the wording: `STEP_LABELS` by step, `labelsOf(stage)` for a row. An original audio's lecture shows
Prepare audio (step `prepare`, producing `audio.mp3`) in place of the Video and Extract audio rows; the Drive row goes with Drive off,
except on a lecture already uploaded. A Drive toggle refetches the tree, since it changes every `progress`.
`stepPosition` numbers a step among the visible _steps_ — `video.mp4` is the input, not a step — so the
lecture header's "step 2 of 5" and the runner rail's chip agree.

Three `msg` label sets: `stageLabel` names the stage pending or done, `runningLabel` replaces it only in
flight, `actionLabel` is the button. There is deliberately no past-tense form. A step's button and its Rotate need the
stage `ready` (input on disk) and nothing in flight for the lecture, and `drive`'s need Drive on; the tooltip gives the reason (`stepBlocker`); `transcript.partial.txt` without `transcript.txt`
relabels it "Continue transcription".

## The lecture view

`MainView` is a `PageHeader` (course eyebrow, lecture title, running step or `Complete`, video duration
when the MP4 header yields one, material count, the `StudyDoneButton` toggle, the single primary `Run Remaining`, offered only when
`progress.nextStep` names one) over one
`.pipeline-card` holding all stages as rows parted by inset rules. While a run is in flight `Run Remaining` is disabled and its tooltip says a run is already in progress.

**The files menu.** `files/LectureFilesMenu` ("Open files") leads the header's actions at every width. It lists the video, audio and
transcript, each opened by `openLectureFile` and listed only while on disk (`openableFiles`, which reads `files` since `progress` counts a removed file as there;
an original audio stands in while there is no `audio.mp3`), and "Show in folder" (`openableFiles`' `folder`, hidden without `canReveal()`). Under a line come "Edit summary", once
`summary.md` exists, and "Add files…", always there; it opens Downloads' File tab prefilled ([DOWNLOADS.md](DOWNLOADS.md)). Its list opens toward the end,
since the button starts its row. The items carry `.lecture-files-*` classes. The PDF is opened from `PdfHero` below, not from this menu.

A lecture whose `summary.md` exists and that has a `summary.pdf` or is complete (`progress.complete`) is `pipelineCollapsed`: it shows the pipeline as one `Summary ready` row with `N steps` on its `pipeline-file` line and an
`info` button at its end; a click anywhere on the row opens `PipelineStepsModal` (the `info` button is the keyboard target) with the full rows (the same `stepRows` the expanded page renders)
and the last-error block. The modal closes on its one floating Close pill, Escape (not while a dialog, such as the rotate confirm or Drive consent, is above it) or a backdrop
click. A Drive upload still to do is in the modal, its run on the header's state line and its failure in the error box. Starting a step or rotating the Drive row keeps the modal open; rotating any earlier row closes it (`rotateClosesSteps`), since that deletes the PDF and the page shows the running step itself. With the summary gone (a rotate that could not delete a locked PDF) the rows show, above the old PDF. Under the pipeline, in the
same column and whenever `summary.pdf` exists, sits `PdfHero` — a static page-1 render of `summary.pdf` (react-pdf, no viewer) in one card whose header strip holds
`summary.pdf` and the text links "Open in full screen" and, where `canOpenWith()`, "Choose app". The thumbnail shows the top of page 1 at a fixed 1.15x zoom (`PREVIEW_ZOOM`, mirroring the backend template's `geometry:margin=2.5cm` on pandoc's default US Letter page, so the text column is always the same and nothing is measured): centred, with equal side margins and the same length cropped off the top; the canvas is rendered wider than the card, offset by whole device pixels and clipped, snapped to a whole number of device pixels and shown 1:1 with its buffer on the device grid by an absolute canvas under a `scale(1/dpr)` transform, via `pdf/pdfSnap.ts` (a devicePixelRatio change re-renders): its max height is the scroll container's content height less the rest of the column and one `--space-4`, floored at 160px (below that the page scrolls), recomputed by a `ResizeObserver` on the container and column; a cropped bottom fades into `--surface`. Until the first render lands (`.pdf-skeleton`, `pdf/pdfSkeleton.ts`) faint page-shaped bars hold the card at the height the cropped page will take, with the Document drawing off-flow; a failed load shows the `document` icon instead. The modal state resets per lecture.
Completion is carried by the `StatusNode` alone, never a row tint; the running row sits on
`--surface-sunken` with `ProgressBar`'s ETA at the end of the stage line.
`ProgressBar` keeps its track in every state — the whole track pulsing in the accent while estimating, flat gray with
no estimate — so a host never changes height when the stats arrive; the real fill then grows from 0.
A missing file whose step is the lecture's `error.step` shows `failed`, or `quota` for a Gemini quota
code (`pipeline/stepState.ts`); the row's `data-status` carries the same state.

**Graphs waiting to be cropped** (`Lecture.figuresPending`, the backend's `.figures_pending` marker) show one line,
`FiguresWarning`: "Gemini didn't answer how to crop the images" with Retry (`runFigures`, `POST /run/figures`).
`figuresWarning` (`pdf/figuresView.ts`) decides its placement — above the pipeline card while the pipeline is
collapsed (`.figures-warning--banner`), else under the Summary row's file name (`--row`; the steps modal's rows show it too, whatever the
placement) — and its state: while the in-flight `step` is `figures` it reads as cropping progress with no button
(`data-figures-state="cropping"`), and Retry is disabled while any step runs. `figures` is no stage (`isStageStep`),
so `useRemoteInflightState` yields no `remote` for it, and its error record is told apart by
`isFiguresError` (`shared/utils/runError.ts`). `getError` hides that record, so it never reaches the "Last error" box, a row
glyph, the editor's error or a toast (`SnapshotProvider` skips it); `getFiguresError` hands it to the line, whose
tooltip is its reason and which shows the `RetryLine` while an automatic retry waits. `/running` ignores it too
(`waitingRetries`, `notQueuedState`/`notQueuedTitle`). A failed manual retry toasts nothing; the new record is the answer.

`StudyDoneButton` marks the lecture studied (`--info`, "Done"); once done it turns `--success` with a ✓ and a
tooltip saying a click reverts it. Done is manual and independent of the pipeline, so it is always enabled. A click applies at once (local override of the tree's `done`); requests go out in click order, a failure toasts and reverts, and the refreshed tree then takes over.

**Rotate** deletes a file _and every later stage's file_ that exists, then re-runs its step — why
it follows the order of `stages` rather than a per-step list. That includes `drive_url.txt` when an earlier row is rotated with Drive off,
though nothing uploads again until Drive is on: intended, since the uploaded PDF no longer matches, and the confirm lists the file. A refused delete (`file_locked`, the file open in the
user's PDF app) toasts and stops before the step, which would only hit the same lock; a material delete
shares the guard. The editor's re-export instead runs `pdf` with `fresh=true`, so the delete happens under the lecture lock.

A provider quota or rate limit is an error like any other: `gemini_quota_*` and `groq_rate_limit*` codes
(`isQuotaError`) mark the step with the quota glyph, and a `blocked` record is not toasted again per lecture.

## Materials

A lecture holds any number of `material[.N].<ext>` of any file type, carried on the tree entry as `materials`
beside `files`. They are summarize inputs, not stages, so they render as `MaterialChip`s under their own
heading, opened and deleted **by name**; a delete never renames the rest, so indices gain gaps and held URLs
stay valid. A chip shows `displayName` (the sidecar's original `filename`, else the disk name) everywhere
the material is named, and holds, in order: the name button (OS default app; `MaterialNameButton` is the
reusable piece), the **attach switch**, an `OpenWithMenu` overflow ("Open with…", and "Use as source" for an audio or video material), and delete. "Use as source"
(`isSourceMaterial`, `moveMaterialToSource`) is temporary migration UI ([MIGRATIONS.md](../../docs/MIGRATIONS.md)): it moves the file into the source slot, confirms a `source_exists` refusal (`needsReplaceConfirm`) and retries with `replace=true`, then reports the arrival; disabled with a tooltip while a run is on the lecture.

**Attach.** The switch decides whether Summarize sends the material to Gemini (`setMaterialAttach`; the tree's
SSE refresh brings the new state). It is disabled while a run is on the lecture, until the support set
loads, and for a type Gemini can't read. "Open with…" shows only where `canOpenWith()` (bridge has
`open.fileWith` and `platform === 'win32'`). A material that is not sent reads muted; an attached material over
10 MB (`MAX_GEMINI_FILE_BYTES`, mirroring the backend's) shows a warning, since Summarize would fail, unless it is
.docx/.pptx/.xlsx: the backend caps their extracted text, unknowable here, and fails with `material_too_large`.

**Support set.** `GET /materials/supported` is read once after load (`app/supportedMaterials.ts`, beside the
tool probe) into `SupportedMaterialsContext`. Before it answers every material counts as supported; if the read fails only `pdf` does.
`materialAttached(m, supported)` = supported and `m.attach ?? true`; it drives the chips and the indicator below, while the
materials-only rule is the backend's.

`materialIndicator` drives the Summary row's chip over the attached set: before a summary, `no material found`,
`no material will be sent` (materials, none attached), `summary with <name>` or `summary with # materials`.
After one, with the tree's `summaryMaterials` record (the disk names attached at the last Summarize): the same set as
the currently attached names is "used"; any difference — a toggle, a new download, a delete — is the
amber "Attachments changed since the summary" (`attachmentsChanged`, which never reports a change while the support read is pending or fell back to `FALLBACK_SUPPORTED`). Without a record (`null`, a summary
made before it existed) each material's mtime against the summary's picks all used (green), none used
(grey), or `N of M` (amber), and nothing attached gets no chip; **mtime is a proxy for "was fed to the
model"** — re-downloading an unchanged file reads as unused.

**Materials-only lectures.** A lecture with no source and at least one attached material summarizes from the materials alone (the rule is
[backend's PIPELINE.md](../../backend/docs/PIPELINE.md)). Its missing Video, Audio and Transcript stages come `skipped`: "skipped (no video)"
with no button, left out of "N of M complete", "step N of M" and the runner rail. Runs are manual only: it is never `pending`, so
`notQueued` does not list it. "summarized from materials only" under the Summary row (`.pipeline-materials-note`) is
`summaryFromMaterials`, derived from files alone: once `video.mp4`, `audio.mp3` and `transcript.txt` are deleted by hand, a
transcript-based summary reads as "materials only" — accepted, since the note has no marker to tell them apart.

**Removed files.** The tree's `removed` lists a video or audio missing from disk with later evidence
(video: audio or transcript there; audio: transcript there), whoever deleted it — auto-remove
([SETTINGS.md](SETTINGS.md)) or the user by hand.
The backend counts them as there, so their stage is `done` and `hasSource` stays true for the sidebar's drop confirm.
Its row shows the grey `removed` `StatusNode`, a greyed name and "Removed", with no action (`stageControl`);
a step whose input is missing (rotate, or run) is disabled with a tooltip saying so. `.pipeline-row--removed` marks the row.

## Assignment view

`/course/:course/assignment/:assignment` (`AssignmentView`, `assignmentRoute`; four segments, so no lecture or
overview URL reaches it). The header carries `StudyDoneButton` (`kind="assignment"`, `setAssignmentDone`) and a
meta line of file and attached-lecture counts. Below it, top to bottom:

- **Materials.** Each file row is two lines (status, Extract and "Show in folder" on line 2, indented under the name; while a file is being read its progress bar takes a full line, with the button wrapping beneath). Line 1: a name opening through `openAssignmentFile` (bridge `open.file`, else a new tab on
  the database route, via `MaterialNameButton`), its size, the over-10 MB icon, the `material-switch` (reused from
  `MaterialChip.css`), and "Open with…" (`OpenWithMenu`, Windows packaged only). Line 2 (`.assignment-file-actions`) holds "Show in folder" (`open.reveal`,
  disabled with a tooltip without `canReveal()`) and `FileTextStatus`, which shows the file's text (`fileTextState`, pure, from `/status` and the tree's `text_mtime`). An attached PDF always has an Extract button ("Re-extract" once it has text, the same button after a failure; `transcribeAssignmentFile(..., force=true)`, a fresh Gemini run whatever the text or error state), replaced by a `ProgressBar` while its run is in flight (`fileRun`; timing bucket `assignment_file_text`, sized by the entry's `size` or the file's). A failed PDF keeps a warning icon whose tooltip gives the state (a waiting auto retry named) and the error's translated reason beneath, third-party `detail` verbatim; one that still has earlier text says that text is still used in the AI chat. Other types are converted by code, so their row shows only a check once read, or the warning if unreadable; images show nothing. A switched-off or unsupported file shows nothing. The text has no view or edit action. The switch writes `setAssignmentFileAttach` and reads
  `materialAttached`/`materialSupported` over `SupportedMaterialsContext`; it is disabled for an unsupported type.
  `CourseMaterialBox` holds the chosen lectures and recitations as removable chips and a checklist popover (its
  "Add" button sits in the title row at inline-end, the popover end-aligned to it) of every
  entry whose `summary.md` exists (`summarizedLectures`); each toggle writes the whole selection with
  `setAssignmentLectures`. Neither the switch nor the box takes input while the assignment has a live run
  (`inputsLocked`), since the run reads them. No state is held locally: the tree refresh over SSE shows every write.
- **Assignment Solution**: its own full-width row under the split (Materials and Course material beside the Study with AI card), the title, then a muted "N files · M summaries" count (`.assignment-sent-count`, always shown, from `docInputs`) over an `auto-fit minmax(min(100%, 280px), 1fr)` grid of the two doc cards, so they sit as equal halves and stack once narrow (no icon; every card shows its description in every state).
  - Intuition Guide and Full Solution: one `AssignmentDocCard` per doc. `docCardState` (pure) derives `none`
    (Create, no ETA, disabled with no input), `generating` (this
    doc's step or its `_pdf` is the assignment's `in_flight` entry: `ProgressBar`, every button off) or `ready`
    (Ready chip beside the title, Open PDF, Edit to `…/edit/{doc}`, icon Regenerate behind a `ConfirmModal`, the render-warning
    chip). A ready md with no pdf offers Create PDF, which runs `{doc}_pdf`. Any run disables both cards, because the
    runner holds one per assignment. The step error of this doc or its `_pdf` renders with `ServiceError` under the actions.
    Open PDF is `openAssignmentGenerated` (bridge `{course, assignment, generated}`, else a new tab on `/generated/{name}`).
    A `busy` start answer toasts through `toastInitResult`.
- **Study with AI**, outside the sections in the page's side column (see below): the lecture page's `StudyWithAiCard`, taking `ready`, its `copy` texts and a `collect` that builds
  the clipboard text. Here `collect` fetches each chosen summary (`fetchSummaryContent`) and each existing doc
  (`fetchAssignmentDoc`) into `assignmentClipboardText`: the prompt, then `<assignment course title>` holding one
  `<lecture kind title>` per summary, `<intuition_guide>` and `<solution>` where they exist, and before them one `<assignment_file name>` per switched-on supported file with text (`attachedFileTexts`, `fetchAssignmentFileText`). With file texts the prompt says the questions are included; with only guides it is the guides prompt; with neither (`hasAssignmentGuides`) it says the assignment is not included and asks the user to paste a question or attach it. Before reading texts, `collectAiText` converts switched-on code-converted files that have no text and no failure (`needsConversion`, plain `transcribeAssignmentFile`, answered `done`), so files from before the feature are included without a button. Switched-on files still with no text (images, failed files) are named in an added line asking the user to attach them. Enabled when any summary, guide or file text exists; while any switched-on PDF is extracting (a failure waiting on an auto retry does not count) "Open chat" is disabled with a "Reading the assignment files…" tooltip (`StudyWithAiCard`'s `waiting`).

`docInputs` sizes the in-progress ETA (`assignment_{doc}` bucket) from the tree alone: the switched-on supported files' on-disk bytes plus the chosen
`summary.md` sizes. An Office file is sent as extracted text, so this only approximates the bytes Gemini receives.
The `_pdf` render's ETA uses the `pdf` bucket with no size.

## Study with AI

`study/StudyWithAiCard` (shared with the assignment page, which differs only in its copy source and texts; that page shares the split layout via `styles/ai-split.css`, and there `.ai-split` holds only Materials and Course material beside the card, and the solution section sits below it) sits in a column on the inline-end side of the pipeline list, top-aligned
with it, once the page body (a container) is 640px wide — 334px of steps + 26px gap + a 280px card, so a
1280px window with the sidebar and tree pane open (664px) splits even with a 17px scrollbar. The card grows
to 340px as the steps reach 380px (where the English Summary row's material chip stops wrapping, at 746px);
the page column widens to the routed pages' 880px and the steps take what the card leaves. Narrower, it stacks below the list and last-error block, before Materials, capped at 560px and
centred. The card lays out tile, title and split button side by side, the subtitle under the title; below
420px of its own width (the side column included) the subtitle drops to a full-width row under them at
`--fs-body` with `text-wrap: pretty`, so no lone word ends it, and below 330px the split button takes its own row too. Its split button's main half reads `summary.md`
(`fetchSummaryContent`, via the card's `collect`), copies it under a fixed study prompt in the UI language, then opens the chosen
chat's fresh-chat page through `openExternalUrl`; nothing is prefilled or sent, the user pastes. A failed
read toasts its failure and a refused clipboard its own error, and neither opens the chat. The clipboard
text (`shared/utils/aiChat.ts`'s `clipboardText`, with `"` in either name turned to `'`):

```
{prompt}

<lecture course="{course}" title="{lecture}">
{summary}
</lecture>
```

The merged-PDF page uses the same card twice ([MERGED-PDFS.md](MERGED-PDFS.md)): the merge's Markdown snapshot and its summary, both under the one `mergedAiPrompt()` wrapped as `<merged course title>` (`mergedClipboardText`).

The paste hint sits below the card, outside its border, in its own thin `--text`-outlined box that hugs
its text, centred under the card.

`data-state` is `ready` with a summary, else `no-summary`: muted, the main half disabled and the paste hint
hidden, while the provider half still opens its menu. A pick there saves `aiProvider` through
`saveSettings` and pushes the answer into `SettingsContext`, so `/settings` shows the same chat
([SETTINGS.md](SETTINGS.md)).

## Runner status and in-flight state

`RunnerStatusContext` holds `GET /status`, refreshed by `SnapshotProvider` (in `Layout`) on mount and
a `runner` (or untagged) notify, never polled. `inFlight` covers active steps from any trigger;
`errors` keeps a lecture's last failure after it leaves; `runner.lastError` is an exception that aborted a sweep, distinct from per-step failures. Keys are
`course||lecture||kind` (`shared/utils/inFlightKey.ts`) and **must mirror `skey` in
`backend/pipeline/run_state.py`**. `/running` is the whole surface for the queue, the in-flight entries and
the lectures nothing will pick up; the sidebar row reads only `runner` for its badge. "Run these now" moves the not-queued rows into the queue optimistically (`RunnerView`'s `guess`, `optimisticQueue`); the `/run-all` answer or its failure drops the guess, and a row a status already queued shows once.
An assignment run (`kind: "assignment"`, the name in the `lecture` slot, keyed `course||name||assignment`) is
never queued: `/running` lists it as a link row after the lecture rows, never as the focus card, with the step
label from `assignmentStepLabel`; its toast is led by `AssignmentLead` (a transient Gemini code reads as one sentence instead, below). `getAssignmentRun` / `getAssignmentError`
read it.
A file's transcription (`kind: "assignment_file"`, the assignment in `lecture`, the file in `file`, keyed `course||assignment||assignment_file||file`, `assignmentFileKey`; `parseInFlightKey` returns `file`) is not a pipeline run: `isPipelineRun` drops it, so the header and `/running` ignore it, and its failure toast is led by `AssignmentFileLead` (course, assignment, file) with no sentence form.
On `/running` an in-flight row is one link to its lecture. A waiting row's text acts instead, and only its
trailing icon opens the lecture. A not-queued row shows `failed` or `quota` from `errors` (pending otherwise) and runs its pipeline beside the runner, and a queued one
moves to the front (the head row's text is inert). Either way the reorder arrives over SSE.

`errors` maps each key to `{ step, message, code, params, provider, blocked, retry }`. The "Last error" box and
the toast both render it through `ServiceError` ([I18N.md](I18N.md)), the toast led by `LectureLead`, the lecture and course
`parseInFlightKey` reads off the key, since it shows on any page. A transient Gemini code (`gemini_overloaded`, `gemini_timeout`, `gemini_unreachable`, `gemini_quota_exhausted`, daily quota included) toasts
instead as one sentence from `failedRunSentence` naming the failed `step`, the lecture or assignment, the course and the reason, with no advice so a waiting retry never contradicts it; `isQuotaError` (`shared/utils/runError.ts`)
tests the four quota codes (two Gemini, two Groq) `backend/services/errors.py` spells, which is also what marks the row's glyph.

**A waiting Gemini auto retry** is `errors[key].retry = { attempt, of, at }`; the lecture is then in neither
`in_flight` nor `queue`. `RetryLine` (`shared/components/`) renders it everywhere a failed Gemini step shows:
muted "Retrying in m:ss (attempt n/N)" (`.retry-line-text`) that is itself the trigger (`.retry-line-menu`, a chevron-marked pill via `OverflowMenu`'s `trigger` prop; clicks stop at the line) of a menu with "Run now" (`.retry-line-run-now`, `runRetryNow`, `POST /retry/now`, counts as the next attempt) and "Cancel retry" (red `danger` item, `.retry-line-cancel`, `cancelRetry`, `DELETE /retry`), counting down
locally from `at` with no polling. `/running` lists `waitingRetries(errors)` (lectures and recitations, soonest first)
at the end of "Queued" with the line under the row, and `notQueued` skips them; the failed step's lecture row and an
assignment doc card show the line under the error. The line leaves when the next status drops `retry`
(fire, cancel, supersede); after the last failure the plain error stays. While `retry` is set, `rowFor` (`shared/i18n/serviceErrors.ts`) swaps each transient Gemini code (`gemini_overloaded`, `gemini_timeout`, `gemini_unreachable`, per-minute `gemini_quota_exhausted`) to a sentence without its "try again" advice, which the countdown would contradict; without `retry`, and for a daily quota, the advice stays.

Error toasts go through `useReportOnce`, which dedupes `(key, failureId)` across refreshes; `prune` lets a
key fire again if the error recurs. A run that fails within milliseconds (a locked file) can clear and re-set
an identical error between two refreshes, so a caller whose run answered `started` calls `markStarted`: it
rearms the key and hides the old error from every `/status` issued before the answer, since the backend
clears it before serving any later request. A quota toasts only when not `blocked` — the lecture that hit the limit,
not each one run-all then stopped at summarize.

`useRemoteInflightState` turns the open lecture's entry into a render descriptor; progress comes from the
entry, else from `transcript.partial.txt` for a transcribe step. `useTimingStats(step, bytes)` fetches the
backend's regression estimate for the step's _input_ size and drops answers for a key the caller left.
The bucket and bytes are the stage's `timing`: a materials-only summarize has its own `summarize_materials` bucket over the summed
attached-material bytes, so it never borrows the transcript ETA.

## summary.pdf badges

`pdfBadge(files)` picks **one** badge for `summary.pdf`: a render warning (⚠) if any, else stale (≠) when
`summary.md` is newer. The warning wins because it describes _this_ PDF. `MainView` shows it on the row;
the editor toolbar spells it out as a chip. A **missing** PDF is never stale — every re-render path deletes
`summary.pdf` first, which keeps a pending re-render quiet — and equal mtimes don't warn.

`driveBadge(files)` flags the Drive row the same way (≠ chip, plus an "Upload again" button that runs `drive`, shown only with Drive on: the backend rejects it otherwise, while the badge stays)
when `summary.pdf` is newer than `drive_url.txt`; a missing file on either side is never stale. A stale Drive
copy still counts as done, so Complete and "N of 6" don't change. `drive` needs no `fresh`: it always re-uploads.

A render warning is the database service's `.pdf_warning` inlined onto the tree's `FileInfo`. It lives on
the tree, not `/status`, so it is announced as each tree applies (`announcePdfWarnings`): the first tree only
seeds, and a vanished warning is pruned so it can fire again. Deleting `summary.pdf` drops the dotfile
server-side, so no frontend path clears it.
Every display site renders it through `pdfWarningText`, which swaps the backend's missing-character marker (`MISSING_CHARS_WARNING`) for a Lingui message by exact text; other warnings stay verbatim, and `pdfWarningDrift.test.ts` fails if `to_pdf.py`'s literal changes.

## Sidebar

Five route rows — Lectures, Running pipelines, Downloads, Search, Settings — exactly one
active per page ([ARCHITECTURE.md](ARCHITECTURE.md) §Routes). Running pipelines shows `current/total`
while the runner is on; Downloads counts running jobs. Every glyph is inline SVG from `Icon`.
The link rows render through `SidebarLink`. The nav is light (`--nav-*` tokens): a brand block (app icon and name, not a link) over the rows, each in a 28px icon tile with a 2px divider between rows, and the active row a white card.

The footer is `UpdateRow` above a row with `LanguageSwitcher` at the inline start and the version tag at the
end — the bridge's `version` when `packaged`, else `dev`. `UpdateRow` follows the launcher's update phase
(`shared/hooks/useAppUpdate.ts`: a snapshot, then pushes; hidden for `null` and without the bridge):
`downloading` is a spinner, `downloaded` is a white card reading "Update ready" over the launcher's `updates.version()` as `v1.4.2` (LTR; omitted when `null` or rejected), with an accent Restart now. That asks first while the runner or a download
runs, then grays the window until the app quits; a refusal that arrives drops the gray
([electron/docs/UPDATES.md](../../electron/docs/UPDATES.md)).

Lectures reopens the last lecture page `LecturesLayout` showed (`shared/utils/lastLecture.ts`, never the overview
page) while the tree still has it, else `/`.

## Tree pane

`LecturesTreePane` renders beside `/`, the overview, an assignment and `/:course/:lecture` only. It holds the
`CourseGroup`s and `New course`, inside `PendingUploadProvider` so a video or audio file dropped on a
lecture row can prompt. With no course, `courseLoadNotice` centres in the nav a compact `EmptyCard` pointing at Downloads and `New course` once a load succeeds, or "Courses failed to load." (`.tree-pane-empty--failed`, a `--danger-soft` card) whenever the latest load failed. Before the first load settles, `isCourseTreeLoading` centres a labelled `.spinner` there instead. The pane has two views of one scroll region (`.sidebar-nav`), switched by the sticky header row. The course view shows the one open course: its header (a "Switch course" button row with the `switch` icon (two-way arrows), the course name as plain text with "+ Add lecture" at its end, then "N of M studied" above the 4px progress bar of lectures marked done) is `position: sticky` (`.pane-sticky-head`) so it stays frozen while the lists scroll under it; the button row (`.pane-switch-btn`) switches to the courses view; the title has no hover styling except a pointer cursor while Shift is held (`useShiftHeld`) and the course is unlocked (`.course-head-title--shift`); Shift+click, or Enter / Space / F2 while it has keyboard focus (`tabIndex=0`, `role=button`, focus ring on `:focus-visible` only; `rename/renameKey.ts`), renames, or toasts the lock reason while the course is locked. Under the header come an Overview row and a "Merge summaries" row (`tree/CourseMergedRow.tsx`, opens `/course/:course/merged`, selected there and on `/merged/new`), then the lectures, Recitations and Assignments. Each track folds its studied items into one "N studied" `StudiedSummaryRow` (`.studied-summary`, `data-track`, `aria-expanded`) at the first one's place, via the pure `foldTrack` (`tree/foldTrack.ts`; the Assignments rows go through it too). An item folds only if it was done in the `doneSnapshot` `CourseGroup` took on mount (a `useState` initializer, so it resets whenever the course's tree is shown again: another course, the courses view and back, a reload) and is still done (a rename announced through `ItemRenamesContext` carries its entry to the new name); one marked done meanwhile stays a normal done row until then, and one marked not done leaves the fold at once. Each track starts collapsed; the summary toggles it ("Hide N studied"), the `expanded` set living beside the snapshot in `CourseGroupContext` and saved nowhere. The summary counts as a done row in the timeline (`tl-*` classes run over the visible rows), "current" stays the first not-done item of the whole track, and a selected folded item neither expands the track nor styles the row. While any folded lecture or recitation is busy (`isLectureRenameLocked`, the condition `LectureItem` spins on), the numbered mark becomes the `.lecture-mark-spinner` and a `Tooltip` names the item (or the count). The courses view (`CourseList.tsx`) shows a sticky header with the same-sized `.pane-switch-btn` row reading "Back to <course>" with the back arrow (returns to the course view), then the plain "All courses" title, then every course with its `done/total`, the open one highlighted; clicking any course (the open one too) opens it, returns to the course view and navigates the main pane to that course's overview. The `New course` footer is in both. The view is remembered in `localStorage` `fastStudyCoursesView` (`course`|`courses`, via `readCoursesView`/`writeCoursesView`), but a route naming a course (search, deep link, Downloads, a selected lecture) always forces the course view (`showsCoursesView`, on mount and when the route course changes) without overwriting the saved choice. The tree's scroll position is saved on every scroll in the course view and restored on returning to it; the saved offset is tagged with its course (`treeScrollTop`), so opening a different course starts its tree at the top, and the courses list always starts at the top. A hand switch moves focus (`viewFocusSelectors`): to the current course row (else the back button) in the list, to the "Switch course" button in the tree; a route-forced switch leaves focus alone. The pane owns the open-course choice (`navigation/openCourse.ts`): remembered in `localStorage` (`fastStudyOpenCourse`, every access in try/catch) and resolved against the tree, falling back to the first course when the remembered one is gone. Navigating into a course by route opens it; a rename keeps the course open under its new name. Creating a course with `New course` opens it (remembered too) and shows the course view; drag-and-drop leaves the open course alone (rows exist only in the open course). A rename keeps its old name as a fallback until the tree holds the new one, so no other course jumps up meanwhile.

The home route `/` is an `EmptyCard` asking to pick a lecture. With no course, `courseLoadNotice`
(`shared/utils/`, shared with Search) swaps it for a hint to add one (`.main-view--no-courses`) once a load
succeeds, or the danger-bordered "Courses failed to load." (`.main-view--failed`) whenever the latest load failed.

A course, lecture or editor route whose target the tree lacks renders `NotFoundPanel`; `routeMiss`
(`shared/utils/notFound.ts`) turns it into the same danger-bordered "Courses failed to load." (`.main-view--failed`)
when the latest load failed, since a stale or empty tree can't prove the target is gone.

When the latest load failed and left the tree empty, three notices show at once by design: the tree pane's `--danger-soft` "Courses failed to load." card, the main pane's `.main-view--failed` card (on `/`, or via `NotFoundPanel` on a route miss), and the top `ServiceBanner` ("Part of FastStudy isn't responding.") when a service is unreachable. Do not dedupe them.

`progress.complete` (the last pipeline output exists, whatever earlier file is gone) reads `Complete` on the lecture page; the tree shows study
progress instead. Lectures, recitations and assignments are three tracks, and `study/studyProgress.ts`'s `trackProgress`
reads one in the tree's order: the user's manual `done` marks count toward `done/total`, and its current item
is the first not done, strictly — an earlier gap stays current. The pane is light, each track a timeline: a 2px line
runs through the 16px marks, in the section's colour (`--tl-done`: green lectures, `--accent` recitations, amber assignments, as the progress fills below) from the first row to the current one (`timelineSegments`; every row's `.tl`
class paints its two halves). A mark is a ✓ circle in that colour when done, a white circle ringed in `--accent` on the
current item, a hollow circle otherwise and a dashed one for a download placeholder; a running row (`isLectureRunning`) shows a
spinner in its place and a queued one a still accent clock, with no label — motion marks the one being worked on. The open page is a white
`--shadow-card` row. Marks are display-only. The course header counts lectures, the Recitations section recitations, the Assignments section assignments
(`AssignmentsGroup`, through the same `trackProgress`); assignments never count toward the course header. All three draw the shared `TreeProgress` (4px, `--line` track) under their title, below the same "N of M studied" line the course header shows (same message and `.course-head-sub`), always, each with its own fill (`--ok-dot` lectures, `--accent` recitations, `--progress-assignment` assignments) and none when its total is 0.

**A lectures-only course** (the tree's resolved `lectures_only`, never the setting — [SETTINGS.md](SETTINGS.md))
has one track: `shared/utils/courseTree.ts`'s `lectureTrack` merges its recitations into the lecture list with no
badge and no Recitations group, in `shared/utils/lectureSort.ts`'s `compareMerged` order — by number, a lecture before
the recitation of the same number, then sub; unnumbered names last, by name. Each `TrackItem` keeps its real
kind, so routes, requests and the header count, `CurrentStudy` and next-name logic all read the same list.
Only new items are forced to `lecture` (add-item, both download forms); a name that is an existing
recitation's (matched trimmed and case-insensitively; the existing item's spelling is what is sent) keeps `recitation` (`lecturesOnlyKind`), since nothing moves.

- `CourseTreeContext` exposes `courses`, `loaded`, `loadFailed` and `refreshCourses`; `SnapshotProvider` fills it, refreshing
  on a `tree` (or untagged) notify, together with `/status` when both are named, and sorts courses by name (`localeCompare`) and their lectures through
  `sortLectures`. Everything reads it directly, no props
  or outlet context.
- `CourseGroup` renders only the open course, never folded. Recitations and Assignments are always open: a plain title (no count; the "+" on Recitations) over their bar, no chevron. The course header's switch icon (`switch`, two-way arrows not mirrored in RTL, at 18px in a 24px round hit area) sits in the "Switch course" button row; that row, the plain title and the "N of M studied" line share a `--space-5` inline padding, the bar keeps the full pane width.
- `AssignmentsGroup` lists the course's `assignments` after the recitations, styled like them, whatever
  `lectures_only` says and never folded into the lectures. Nothing creates one by hand, so the group
  shows only once one is listed or downloading, the latter's loading row inside it. Rows carry the same marks (✓ done,
  ringed current, hollow otherwise); its bar is hidden while none is listed.
- The pane unmounts on other routes; only the open course and the nav's scroll position
  survive, the latter saved on each scroll because a detached nav reads 0. The open course is read from `localStorage`.
- `CourseGroupContext` and `LectureListContext` reach the recursive rows without prop-drilling;
  `AddLectureInput` renders only in the list being added to.
- New course/lecture/recitation inputs stay open with the typed text until the create succeeds
  (`useCreateAttempt`): `CreateStatus` shows "Creating…" and blocks a second submit, then the refusal in place. A blur or Escape mid-create only hides the input (`running()`); a refusal then reopens it with the text and the error (taking focus only when no other text field has it, `useInlineEdit`'s `yieldFocus`), and a reopen or submit sends nothing while it runs.

Shift-click on a sidebar row, or a click on the lecture page's title (or the pencil beside it), renames it
inline through one hook (`useLectureRename`); `MainView` keys the title by `course/lecture/kind`, so
navigating away discards an open box. The title's box has an Approve button that commits like Enter (its
mousedown is default-prevented so the input's blur-cancel doesn't fire first). A running
or queued lecture, and a course holding one, a generating overview (`/status`'s `overview_running`) or a
non-terminal download job, a `running`/`paused` section run (`useCourseDownloading` in `SectionRunsContext`, extension jobs
included) or a running/waiting merged PDF run (the data-root switch refuses it too, via `dataRootGuard`), refuse the rename
(`rename/renameLock.ts`): each writes by the name it was given, so a mid-run rename splits the lecture in two.
A running or queued lecture refuses a video drop too, checked again on the replace confirm: the upload wipes
the folder under a run that would finish from the old video. The replace confirm lists audio, transcript, summary and PDF and says materials are kept; it leaves out `drive_url.txt`, which the wipe also removes (the Drive file itself is never deleted, so only the local link goes). An open page — lecture, overview, assignment, or the course's merged history or create page — follows the
name the rename answers (`rename/renameFollow.ts` decides where), since the database may sanitize the typed one, in the render of the first tree that
holds it — usually the database's own notify, which lands before the rename's refetch does — through
`refreshUntil`, which falls back to that refetch settling. The row shows the new name from Enter until then
(`rename/renameFlow.ts`). An assignment renames the same way (`useAssignmentRename`, `AssignmentItem` in the sidebar, `RenamableAssignmentTitle` in the page header, `renameAssignment`), locked by `isAssignmentRenameLocked` while a guide run or a file's text extraction is in flight on it or a download job into it is queued or running; the rename is announced through `ItemRenamesContext` so its studied-fold entry follows. `useShiftHeld`
resets on window blur, because an alt-tab mid-hold never delivers `keyup`.

`shared/utils/nextName.ts` suggests `<prefix> N+1`, except a trailing `N.1` suggests `N.2` (a split session's second
half); recitations have no sub-sessions ([I18N.md](I18N.md) for the prefix). In a lectures-only course the
newest item in merged order decides — a recitation newest suggests the next whole number — and the prefix
is always the lectures', matching the extension popup. `shared/utils/lectureSort.ts` orders by `(number, sub-number, natural name)` using `parseLectureNumber` ([I18N.md](I18N.md)), so text after the number never moves a name (`שיעור 10` < `שיעור 10 - המשך` < `שיעור 11 — מבוא`); names with no number sort last. `latestName` reads the same number, so the next suggestion follows past a titled name.
