# Bulk download

A section's or a playlist's "Download all", and the Zoom passcode gate it can park on.

## The page starts a run and then only reflects it

"Download all" is one `POST /download-section`; the queue, its progress, each row's disposition and the
passcode pause are the downloader server's (`downloader/server/docs/RUNS.md`). So a run survives a
segment switch, a closed panel, a reload and a closed tab — a client-side queue dies with the tab, along
with a prompt the user was one keystroke from answering.

`SectionRunsProvider` (in `Layout`) is the reflection, built like [JOBS.md](JOBS.md): a contentless
`run:change` ping, a sequenced `GET /runs` refetch (an older reply after the terminal `done` would strand
the section on "Downloading…"), and a module store keyed by `sectionId`, read per section by
`useSectionRun(id)`. The key is `${course}:${media}:${title}` — both qualifiers matter, since one heading
usually holds a video and its slides and a run outlives the course it started in. `sectionId` /
`parseSectionId` (`recordings/sections.ts`) build and parse it; parsing takes the first two colons as
delimiters, which holds because a course name cannot contain one and media is an enum. A playlist's run
key is `playlistRunId(sectionKey, ref)` — the section key, U+001F, the playlist's ref — which no
Moodle heading or ref contains, so it never collides with a section key and `runSectionKey` splits it back.

`RunTarget` (`{ ref, name, kind, media, disposition, moodle?, code? }`) is a **cross-wire contract**: TypeScript in
`services/downloadServer.ts`, plain JS in the server's `runs.js`. Change one, change the other.
`disposition` is what the run decided — `pending` (not reached), `skipped`, `unsupported`,
`queue-failed`, or `queued`, the only one whose outcome is still open. `moodle` is the Item's own flag,
sent per target; `code` is `site_captcha_timeout`, on the row whose captcha went unsolved and every
later `moodle` row the server then fails unsent, or `moodle_upstream_error`, on a row whose resolve
hit a persistent Moodle 5xx (the run goes on). An `unsupported` target also carries the `code` and `params` auto (or the item's own `unsupported`) gave; its row reads them through `useUnsupportedTarget` and shows the catalog sentence.

## Submit

The section flattens into downloadable leaves (a playlist contributes its children, never its own ref),
so "Download all" is disabled until every playlist is expanded and never auto-expands. Its count and the
header's are those leaves (`leafCount`; an unexpanded playlist counts as one until its children are known). Each leaf becomes a
`RunTarget` **at submit**: the row's resolved name and kind, plus the two verdicts only the page can give
because they read the live tree — `skipped` (`hasResource`, the rule that tints the row green, or
`overwritesSource`, so an unprobed `unknown` never replaces a stored video — a run has no confirm — or the
pipeline running or queued on the target or a video's split sibling, which a single row refuses, or another row's video or audio download queued, waiting in a run, running or just clicked into the same lecture or a video's split part (`anyDownloadInto`; a run never confirms), or the row's own download running, queued or just clicked and not yet reflected as a job (marked from the click until the first `/jobs` publish after its POST answered) — read live at submit (`getJobsByRef`, `isRowStarting`), never a render's snapshot; the
header counts it as "already there" only when `hasResource` holds, every other skip as "skipped"; so an unprobed row whose video is truly stored also reads "skipped") and
`unsupported` (a probe already condemned it; skipping it saves a probe round-trip per run) — in a section run only: a course run posts those rows `pending` (`targetDisposition`), so the server re-resolves them and its auto-skip (`link_dead`) moves the truly dead ones out of New. Everything
else goes as `pending`. A submit where two `pending` video targets share a kind and name
(`collidingNames`; a material or an assignment file never collides) is refused with a toast: they would race into one lecture and the later PUT would
replace the earlier. A course run's `unsupported` row that clashes with another pending video target is demoted back to `unsupported` (`demoteClashingUnsupported`), so a dead link beside a working one of the same name never refuses the run. An audio row is a target like a video one (`media: 'audio'`, one name, no split siblings) and skips by the same source rule, so a lecture holding any video or audio is skipped; a video and an audio row sharing a name collide. A new run replaces the section's old one.

A re-resolved unsupported row in a course run takes the server's normal per-row outcomes: still unsupported (not dead) counts `unsupported` again, but a transient failure (a 5xx, `site_unreachable`) can now count it `failed`, and a Moodle row can hit the captcha timeout, the 401 reconnect stop or the 409 passcode pause.

Two accepted costs of server ownership: a name typed while the queue runs is not picked up, and a row
downloaded by something else mid-queue is re-triggered rather than skipped.

The server triggers rows sequentially, since the auto-downloader drives one shared browser session; the
downloads themselves overlap. A 401 stops the run at `reconnect`, a 409 parks it `paused`, a 422 records
`unsupported`, anything else `queue-failed` and continues. The run's recorded verdicts also feed
`ResolvedMediaContext`, once per ref.

## Course run

The New view's "Download N" is one run per course: `sectionId = courseRunId(course)` (`${course}:course`, one colon, which
`parseSectionId` reads as no section), `scope: 'course'`, targets of every media in on-screen order, walked serially by the server so only one row waits at the
Moodle lock. `useBulkRun(runKey, course, label, 'course')` is the same hook; `BulkRunNotes scope="course"` words the stopped and
"run again" lines for it, and `PausedRunsBanner` lists its passcode pause as "The course download is waiting for a passcode".

A submit while the course run is `running` or `paused` **appends** its targets (the server dedups by ref) and returns the in-flight run. Because
that run itself holds the Moodle lock, such a submit is never gated by it (`courseSubmitGated`): the button stays enabled and the post skips
`withMoodleLock`. Everything else keeps the lock gate — per-row and per-section actions, and a course submit while the lock is held with no course run in flight (a 429 `moodle_busy` still disables the button).

## Playlists

`SectionGroup` renders an `expandable` row as `PlaylistGroup`: the section's own `GroupHeader` (caret,
bold title, whole-line toggle, hover tint) over its children, indented with a side rule and hidden, not
unmounted, when collapsed. The first click fetches the children (`expandItem`, spinner in the caret);
until then the header shows no count and its "Download all" is disabled with "Expand this playlist
first", as a section's waits for every playlist instead of auto-expanding. Its run is the section's machinery
(`useBulkRun`, `BulkRunControls`, `BulkRunNotes`) over the children alone, under the playlist's run key.
The children are YouTube, so the playlist run waits out the Moodle lock only when auto flagged a child
`moodle`, as a single row does. A playlist run never parks at a passcode gate — its children are YouTube
and only a Zoom share asks for one — so `BulkRunNotes` renders the prompt for a section run only, and the
banner only ever lists section runs.

The section's "Download all" still queues every playlist's children. Two runs over one row would download it
twice, so each waits out the other (`bulkGate`'s `other-run`): a playlist's button is disabled while its
section's run is busy, and a section's while any playlist run inside it is (`usePlaylistRuns`, `runBusy`) —
busy meaning queue walking or a download it started still running.

## Deriving the outcome

**Nothing about the outcome is stored.** `bulk/runStatus.ts` derives each target on every render, in
order: `pending` stops there; a non-`queued` disposition wins; a `running` job → `in-flight`; the tree has
it → `downloaded`; an `error` job → `failed`; a `cancelled` job → `cancelled`; else `in-flight`.
`summarize` counts the result into `N downloaded, N failed, N cancelled, N unsupported, N already there, N skipped`; `targetStatus` reads `already-there` for a skipped target only when `hasResource` holds, else `skipped`. Both are pure and unit-tested; the run, the
tree and the jobs are all live reflections a remount simply re-reads.

- A running job outranks the tree because a zoom share lands `name.1` while `name.2` is still going.
- A target's jobs are course- and `ref`-scoped, as a single row's are (`jobsForTarget`): a running job matches by ref alone,
  a settled one must also match name and kind (`name`, `name.1`, `name.2`), so a row renamed between runs leaves old results under the same ref.
- The tree owns "downloaded" (`targetLanded`, which asks `hasResource` about all three names; a material only about its own name, per the per-lecture rule); an
  `error` job is never time-evicted and is superseded by a retry, so it proves the _latest_ attempt
  failed. Absence of evidence reads as "still going", right for the window before `/jobs` catches up.

**Busy is positive evidence, never the fallback.** "Still going" never expires, so `runningCount` counts
only targets with a `running` job — the same rule a single row's button uses. A running job cannot outlive
the work, so the section always frees its button.

Warning lines cover what the summary cannot; the first shows at once, the other two once the run has stopped:

- **Captcha unsolved** (`captchaTimeoutCount`): targets carrying `code: 'site_captcha_timeout'`, with
  that code's catalog sentence. Shown while the run still walks its non-Moodle rows too, since those
  targets are already final.
- **Moodle server error** (`upstreamErrorCount`): targets carrying `code: 'moodle_upstream_error'`, with
  that code's catalog sentence, worded "download(s) failed" since material rows hit it too; `queue-failed`, so no other line counts them.
- **Unverified** (`unverifiedCount`): `queued`, no jobs, not in the tree — the lecture was deleted or
  renamed, the name desynced, or the tree fetch failed (it publishes an empty tree). No action, since
  none is fixable from here.
- **Never reached** (`notStartedCount`): `pending` targets prove the run stopped short. Without it a 401
  at row 3 of 20 reads "2 downloaded". Its action follows the status: reconnect, or run again.

Two limits of deriving with no memory: for one SSE round-trip after a retry the superseded `error` job
flickers the target through `failed`; and a half-failed zoom pair reads `downloaded`, since `.1` on disk
satisfies `targetLanded` — per-half accounting would need job ids from the POST.

`bulkRunState` derives the header's facts from the run, and `bulkGate` decides the button: expand first,
then its own busy run, then the other run, then the Moodle lock. The header shows `Downloading {at}/{total}…` while `running`/`paused`, else `Downloading n more…` for
targets with a running job, else the summary. An assignment file lands in no lecture, so the pipeline lock never skips it. The bulk run never toasts per item. A run ending at
`reconnect` raises the session-expired hint from the provider, once per run id, with a `primed` flag so a
run already aborted before load is history.

## Zoom passcode

`PasscodePrompt` mirrors `ConfirmModal`'s portal and Escape/overlay cancel (`ConfirmModal` cannot host an
input); `onDismiss` overrides what Escape and an overlay click do. The parent unmounts it between openings
so a wrong-passcode re-prompt starts empty. Scope defaults to course-wide.

A run's pause is a **rendered status, not held state**: the prompt renders whenever the reflected run
reads `paused`, so a gate hit on another page or before a reload still asks, and the server holds the
queue meanwhile. Submit saves the passcode through auto, then `POST /runs/:id/resume` retries that row; a
failed save resumes with `{skip:true}`. Cancel abandons the rest of the queue and stops the downloads the
run already started. Escape and an overlay click only close the prompt — the run stays parked, since a
stray key must not kill running downloads; `SectionRunsContext` holds that closed state per run id and
drops it once the run leaves its gate. A double submit is the server's to reject (409), not a race the
component guards.

`PausedRunsBanner`, inside the open course panel, lists every paused run. An entry is a button only when
its section is in the open course: it reopens a closed prompt, expands the section and turns that
media's chip on and clears the name filter (`onSelectMedia`); anything else has nowhere to go. A course run's entry in All switches the scope to New (`onShowNew`), where its prompt renders. Its running or paused course run also gates every section's "Download all" in All (`anyRunBusy`). `usePausedRuns` caches its array **keyed by run id only** — a consumer reading
anything beyond `id`/`sectionId`/`course` must widen that comparison first.

In a single row the passcode prompt and the overwrite confirm never co-render; submit saves and resumes
the intent that hit the gate (`passcodeResume`) in one render so no spinner flashes off.
