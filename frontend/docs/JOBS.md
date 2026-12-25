# Download jobs

How a started download is followed. The same reflection serves single rows and bulk runs
([BULK.md](BULK.md)).

## The reflection

`POST /download-item` answering 200 means **queued**, never done — every failure to queue is an error
status. Treating the 200 as the outcome would report "Downloaded ✓" mid-download and swallow every
background failure.

`DownloadJobsProvider` (`shared/contexts/`) mirrors `RunnerStatusContext`: `GET /jobs` is the single source of truth, and the
downloader server's `GET /events` is a contentless `job:change` ping per transition (queued, start, end),
each answered by a refetch. **No byte count is transported** — the bar is a client-side ETA, so following a
download costs one connection and a refetch per transition. `open` fires on connect and every reconnect
and refetches too, covering the initial sync and any gap. A failed refetch is a no-op.

Refetches go through `shared/utils/sequencedRefresh.ts`, so only the newest reply publishes: the last `done` is
the final ping, and an older reply landing after it would republish the job as `running` — a live bar and
a section wedged busy, with nothing left to correct it.

The provider is mounted in `Layout`, so the connection, the snapshot and the error-toast dedupe outlive
the route — one always-open `EventSource`, the price of following downloads from anywhere. The store is
module-level, so the provider clears it on unmount.

`GET /jobs` carries a per-process `boot` id, which `reconcileVanished` keeps from the last snapshot (the first
adopts it; unmount resets it). A non-terminal job that disappears under the same `boot` was a `done` eviction
or a superseded job and is dropped silently. Under a changed `boot` the server restarted and lost its store,
so the job becomes a codeless `error` job (generic "Couldn't download" toast, row shows **Retry ✗**), kept
until a new job for the same `(course, lecture, kind, ref)` supersedes it; a reload forgets it, as the
tracking is per window. A missing `boot` (older server) is treated as a restart.

## Grouping by `ref`

Every job carries the discovery-row `ref` it belongs to — a zoom before/after-break pair lands as
`<name>.1`/`<name>.2`, both under the parent's `ref` — so the row-to-job link is server-side: no client id
map, and a reload re-attaches for free. A null `ref` is a Chrome-extension or manual-form job and is dropped from the
rows, but still counts for `useCourseDownloading` (`bulk/SectionRunsContext.tsx`), the course-rename lock.

The server guarantees **one job per target**: `createJob` evicts any prior terminal job for the same
`(course, lecture, kind, ref)`, so the client trusts the snapshot with no dedupe. A `done` job is evicted
after a short bridge until the tree SSE arrives; an `error` or `cancelled` job is evicted only by a retry.

Each snapshot is grouped once into a map keyed by course **and** `ref`, read through `useSyncExternalStore`
— a ref names a Moodle item, so two courses listing the same page share refs and must not see or retry
each other's jobs. `useRowJobs(course, ref)` subscribes a row to its own bucket, so rows with no jobs read the shared frozen
`EMPTY_JOBS` and bail out of every ping; `useJobsByRef()` hands `SectionGroup` the whole map for the bulk
summary. The context exists only to fail loudly outside the provider.

A row then narrows its bucket with `jobsForTarget(jobs, name, kind)`: a settled job must match the row's
**current** name and kind (`name`, `name.1`, `name.2`, the base shortened when the part would not fit) — the same scope a bulk target uses — so a row renamed
off a finished download shows the plain Download for the new name. A running job is keyed by its source (the
ref) alone, so a row renamed mid-download keeps its bars and no Download button.

## Bars and retry

A ref's jobs are the display atoms, sorted by lecture so a pair's bars never reorder. Each
`JobProgressBar` owns its own `useTimingStats(operation, expectedBytes)` — `download:curl`,
`download:ytdlp` or `download:material` (a `fetch` job), separate buckets because their throughput differs — so one unknown size blanks only its own
bar. The `.1`/`.2` title shows only with more than one bar. The bar is `MainView`'s `ProgressBar`, with
the same states. `startedAt` is the server's clock compared to the browser's `Date.now()`, which assumes
the two agree.

`rowStatus(jobs)`: running if any job is non-terminal, else error if any failed, else cancelled if any
was, else done. `cancelled` (a section run's cancel ended the job) is a status, not a failure: no
toast, no Retry — a neutral **Cancelled** chip (`.recording-cancelled`) beside the plain Download. On a split row
(more than one job) each terminal clip gets its own **Retry ✗**, **Re-download ↻** or (cancelled) **Download** (`only: true`
re-triggers just that clip; a done clip confirms overwrite first, and any clip whose name another row is downloading confirms that instead, [DOWNLOADS.md](DOWNLOADS.md)), and the main control becomes a
non-clickable status label so it can never overwrite the whole row. A lone job retries from the main
button.

A running row's **Cancel** (`rows/useCancelJobs`) calls `cancelJob` on each of its running or queued jobs, so it also ends one job of a
section run: that job reads `cancelled` in the run's summary and the run walks on. A lone job's progress and ETA sit on the row's title line
(`JobStatusText`); only a stall note is left beneath.

## Stalled downloads

`/jobs` carries `stalled` (running, no new bytes for 30 s; false again when bytes flow) and `source`
(`moodle` | `other`) on every job, riding the usual ping. While `stalled`, `JobProgressBar` adds a note and a
**Restart** under the bar (single jobs only; the server never stalls a section-run job, and the sidebar
placeholder passes `stallNote={false}`). The wording comes from `stallWho(source, savedSite)`: Lemida for `moodle` on the BIU
preset, "University" for `moodle` elsewhere, "Server" for `other`. Once shown, the note latches for that job id (a module-level set in `stallNote.ts`, so it survives re-renders and remounts but not a reload) and ends only when the job leaves `running`; a restart's new id starts without it until it stalls itself. No byte count is shown. Restart calls
`POST /jobs/:id/restart` and starts over from zero; the new id supersedes the old one, which leaves `/jobs`
at once, so a row (same target) and a folder job (same folder + name) follow with no gap, and a manual card is
re-pointed with `followRestartedJob`. A refusal toasts through the usual path (`job_not_restartable`);
`job_unknown` stays silent like a cancel.

`RecordingRow` integrates the display and owns the overwrite confirm; `useRecordingDownload` is the
download effect only; `RecordingJobList` is presentational.

## Placeholder rows

A non-terminal job (or a `done` one the tree has not caught up to) whose course+lecture+kind is not in the
course tree shows as a non-clickable sidebar row with a spinner and its ETA bar, in the lecture or
recitation list it will land in (a lectures-only course's lecture list takes both kinds). An assignment
job (`media: 'assignment'`, its name in `lecture`) shows only in the Assignments group, which renders for
it even before the course's first assignment is listed. An audio job (`media: 'audio'`) is the lecture's source like a video one and shows in the same lecture or recitation list. It is derived
from the `/jobs` snapshot (`placeholderJobs`, `useCourseJobs`) with nothing created early on disk, and
gives way to the real lecture or assignment when the tree SSE brings it. A `done` job bridges only until
the tree has listed its target once (at once for one already `done` in a load's first snapshot): the store
then drops it from `useCourseJobs`, so a rename or delete within the server's bridge leaves no row. An `error` or `cancelled` job leaves none; the
failure toast is the signal. The Running pipelines page does not list downloads.

## Manual jobs

The manual form's jobs carry `ref: null`, so nothing server-side ties them to the form:
`ManualDownloadsContext` keeps this app session's `{request, jobId, target}` entries and each card reads
its job through `useJobById` (`indexJobsById`, the same snapshot). A job off `/jobs` is queued until the
first refetch, or done once its video is in the tree — a `done` job is evicted after the bridge
(`manualStatus`). Retry re-posts the same body and swaps in the new job id. A manual
`download_auth_failed` reads "this link needs a login" instead of "reconnect the account"
(`manualFailureHeadline`, through `ServiceError`'s `headline`), in the card and the toast alike.

A local-file import is one entry per file, a source (a video or audio, progress bar and Cancel) or a material (`importMaterial` by path, `uploadMaterial` in a plain browser; no bar, no Cancel, just Copying/Moving then Copied/Moved or the coded failure). A local-file import is not a job: `ManualImportsContext` is a module store of this session's imports (`running`,
`done`, `error`, `cancelled`), so one runs on while the user is on other pages, and `ManualImportList` renders them
newest first beside the download cards. A running card shows `<name> · <course>`, the Copying/Moving chip, the file
name, a determinate bar with "45% · 540 MB of 1.2 GB" and a ghost Cancel (aborts the request while bytes are still moving; once copied == total it stays enabled but a click only sets `lateCancel`: no abort, a "Too late to cancel, finishing…" note, button disabled with a tooltip, and the card ends on the real Copied / Moved / error outcome); done is the
`Copied ✓` / `Moved ✓` chip (by mode), plus a notice when a Move could not remove the original; failed is a `ServiceError` and Retry,
which re-runs the same entry. `importRoute` picks the transport: with a path off the bridge, `importVideo` (by path,
progress from the NDJSON answer); without one, Copy goes through `uploadVideoWithProgress`. Either way the arrival
is reported to the backend afterwards, and running and done imports claim their names for `suggestManualName`.
`ManualImportAnnouncer` is a polite live region for start, done and failure.

## Extension jobs

The Extension tab's `ExtensionJobList` lists every download the extension started: general-mode jobs (`dest: 'folder'`,
the popup's "General video", into a computer folder, so `course`/`lecture`/`kind` are null) and app jobs with
`via === 'extension'` (into a lecture; `/download`, `/download-youtube`). `fetchJobs` splits folder jobs out (`splitJobs`) into
`folderJobs`, so none reaches a row bucket, a manual card or the course lock; `dest` absent is an app job.
`reconcileVanishedFolder` runs the same restart rule keyed by folder + `fileName` (still the requested name on any live job,
the only kind that can vanish). `extensionJobsOf` joins the two kinds (`ExtensionJob`, folder jobs first, each in server order;
manual and university jobs are left out) and `useExtensionJobs()` hands the list the unfinished jobs, then every done job
newest first by when the frontend first saw it done (`mergeExtensionJobs`). `publish` remembers each such job seen `done` by id
(`recentDone`, memory only, no cap, cleared when the provider unmounts), so it stays listed after the server's bridge evicts it
and a finished row moves once, never at eviction. A re-download is a new row; the old done one stays. A queued or running row
offers Cancel (`POST /jobs/:id/cancel`); the row ends `cancelled` through the usual ping, and a `job_unknown` 404 (the job
already left `/jobs`) does not toast (`cancelFailure`).
A done row also puts its buttons inline on the title line, between the title and the status chip, which sits at the line's inline end (the name truncates with an ellipsis), with "Open folder", hidden when the bridge lacks the call: a folder job `revealPath`s `folder + sep + fileName`
(sep from the bridge `platform`; not offered for a UNC folder, which the launcher refuses); a lecture job reveals a file the lecture holds now by identifiers (`open.reveal`, `revealableFile`: `video.mp4`, else the next pipeline file on the live tree, so auto-remove keeps the button; none when the tree has no file for it). A lecture job
also links to its lecture route (an assignment job, `media: 'assignment'`, to the assignment's, with no reveal). Failures toast like other open failures.

## Failure toasts

The provider, not the row, reports a job failure through its `onJobFailed` prop (`Layout` passes `jobs/jobFailure.ts`'s `toastFailedJob`, which calls `toastJobError`), so single and bulk rows share one
place, labelled by the lecture or a folder job's `fileName` (`failedJobLabel`). Each error id toasts once; a `primed` flag seeds the first snapshot's errors as history. Because
the provider is app-wide, a job that fails while the user is elsewhere toasts there and then.
