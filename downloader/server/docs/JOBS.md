# Download jobs (`src/jobs.js`, `src/events.js`)

The job registry exposes each download's lifecycle to consumers outside this process, and
`events.js` pushes its transitions over SSE.

**Why a registry.** `POST /download` answers before the download starts, so its 200 means
"accepted", never "downloaded". Without a job id a caller can't tell a finished download from a
failed one, and a background failure reaches nobody.

**Why the registry survives beside the stream.** The stream is contentless: a `job:change` ping
carries no state, so a client learns what changed only by refetching `/jobs`. The registry is the
state, the stream only notification — and `GET /jobs` is also the resync for a client that
subscribed late or reloaded mid-download.

**The id is minted in the route, not the runner.** `runDownloadJob` awaits `probeSize` (a network
round-trip) before it could register anything, so a client resyncing with the id it just received
would find nothing. `createJob` runs synchronously in the route, before any await.

## Lifecycle

`queued` → `running` (child spawned) → `done` | `error` | `cancelled`.

`done` means the file reached the **database** (or, for a `dest:'folder'` job, the general folder
— [DOWNLOAD.md](DOWNLOAD.md)), not that the child exited 0 — in between the bytes
sit in a private temp dir nobody else can see, and a failed upload is an `error` like any other.
A streamed curl job ([DOWNLOAD.md](DOWNLOAD.md#curl-streams-into-the-database-no-temp-file)) has no temp dir
(an auto target: only its header files) and no copy phase: it is `running` until curl exits 0 and is `storing` (not restartable) only for the database's
final rename; any other end aborts the PUT.
First terminal call wins. A spawn failure fires both `error` and `close`: `error` ends the job and `close`
does nothing, so no recovery re-runs a tool that cannot start. `message` carries the child's stderr tail, the upload's error, or the thrown
message, and `code`/`params` carry the same failure in machine form (below).

## Cancel

Each job holds an `AbortController` (off the wire); `cancelJob` aborts it and the runner ends the job
`cancelled` — a status, not a failure, so `message`/`code`/`params` stay `null`. Callers are a run's
cancel ([RUNS.md](RUNS.md)) and `POST /jobs/:id/cancel` for any one job, app or folder (`404
job_unknown` for an id not on `/jobs`; an already-terminal job is left alone and still answers 200). The signal goes to `spawn`, so a running
child is killed — and a curl waiting at auto's Moodle lock hangs up, which drops it from auto's queue.
Aborted before the spawn (during the size probe), the child never starts; aborted during a silent
re-resolve, that waiting `/resolve` is abandoned. A cancelled job's temp dir — the partial file — is
removed, and nothing is uploaded or timed. A job already uploading is past the signal: the upload
finishes and the job ends `done` or `error`.

## Stall and restart

A running job is `stalled` when its measured bytes have not grown for `STALL_MS` (30 s), counted from
`startedAt`, so a host that never sends a first byte stalls too. A 5 s timer (`checkStalls`) judges only
the transfer: the flag is `false` once the child has exited (the upload to the database), once the
measured bytes reach the probed size (yt-dlp's merge), on every non-running job, and on jobs of a
section run ([RUNS.md](RUNS.md), which has its own pace). It clears when bytes grow, and a
`job:change` ping goes out only when a flag changes. A re-run of the same job restarts the clock.
The timer exists only while some job is `running`: the first start arms it and the last job to leave
`running` (terminal status or a restart's drop) clears it, so an idle server has no periodic wakeup.

`POST /jobs/:id/restart` starts a running or queued single job over from zero, with no resume: it
aborts the child, or the retry / re-resolve wait between attempts (the runner removes the partial temp dir and a pending retry never spawns: its job is gone), drops the old job from `/jobs` at once
and launches the stored request again (same url, headers, ref, course/lecture/kind or folder/file
name) as a **new** job. Answer `{ jobId }`, the id to track; the old id is gone, so its runner's late
terminal call finds nothing. Refused with `{ error, code, params: {} }`: `404 job_unknown`; `409
job_in_run` (the job belongs to a section run); `409 job_not_restartable` (terminal, or already storing into the
database). A job's `restart` closure lives off the wire beside its `fromCache`.

## Silent auth recovery

`/download-item` resolves a row through auto/ before creating anything, so each job knows whether
its cap was **replayed from auto's session cache** (a `.mp4` URL + headers whose token is
short-lived) or freshly captured. That `fromCache` bool lives on the job and is deliberately kept
**out of `/jobs`** — provenance, not client state, like the url and headers. The route also hands
the runner a `reresolve` closure for that one target; an extension-started job has no `ref`, so it
gets `null`.

On a non-zero exit the runner classifies the stderr tail with `isAuthError` (HTTP 401/403 or
denied/expired-token phrasing — the curl `--fail` / yt-dlp signatures); a fetch from auto/, which
exits 0 on a refusal, is classified by the 401/403 status curl dumped instead (`exitFailure`):

- **auth error AND `fromCache` AND a closure** → the replayed token went stale. `reresolve()` asks
  auto/ for this one target fresh (`only:true, forceCapture:true`, `services/autodl.js`) and answers
  `{downloader, input}` — the runner re-runs **the same `jobId`**, so the job never leaves `/jobs` and
  its id stays the caller's attempt identity — or `{failure}`, a ready-to-display terminal failure.
  That failure is built in `routes/downloadItem.js`, because what auto's statuses mean is the
  resolver edge's knowledge, not the source-agnostic runner's: 401 → `recapture_reconnect_required`,
  409 → `recapture_passcode_required`, 422 → `recapture_unsupported {detail}` (or auto's own `material_type_unsupported`/`material_extension_missing` with its params), a 503 → auto's own
  `site_blocked {detail, challengeWindow?}`, `site_captcha_timeout {}` or `moodle_upstream_error {detail}`, anything else (a 2xx
  with no usable target included) → `recapture_failed {detail}`.
- **otherwise** → finalized as-is; a fresh-capture auth failure reads "authentication failed", and a
  refusal from auto/ keeps auto's own `code`/`params`.

A job's input is `{url}` (`fetch`/`ytdlp`) or `{url, headers}` (`curl`); a Moodle material target's
optional `filename` (its original name) joins a `fetch` input in `toRun`, which single downloads, section
runs and the re-resolve all share, and `uploadMaterial` forwards it to the database. A `media: 'audio'` answer makes `toRun` build the audio downloaders instead (docs/DOWNLOAD.md#audio-sources-downloadersaudiojs). A `media: 'assignment'` answer makes `toRun` pick `fetchAssignment` instead (docs/DATABASE.md); its job's `lecture` is the assignment name.

A target on auto/ (any file on the Moodle host) always says `fromCache:true`: its url is an id in auto/'s memory, which a
restart forgets (auto answers `401 moodle_file_unknown`), so a failed fetch is always worth the one
re-resolve. The re-resolve waits its turn at auto's Moodle lock rather than being refused.

**No-loop invariant:** a job gets at most one silent re-resolve and at most one cut-short re-run
([DOWNLOAD.md](DOWNLOAD.md)), in either order. The re-resolved input runs with `fromCache:false` and no
closure, so a second auth failure lands in "otherwise"; `rerun` rides through both, so a second cut
short fails. At most three runs (`recovery`): the first, the re-run and the re-resolved one, in either order.
A streamed run's failure is retried separately (`retries`, up to `STREAM_RETRY.max`, never for an auto stream, which keeps its one `rerun`; [DOWNLOAD.md](DOWNLOAD.md#curl-streams-into-the-database-no-temp-file)).
The runner's options: `reresolve` is the silent-recovery closure, `reresolved` marks a run that follows it, `save` replaces the upload, `source` is a row's ref or a material's identity.

## Events

One contentless frame per transition — queued, start and end — `event: job:change` / `data: {}`;
the client refetches `/jobs`. The queued ping lets the frontend flip a row to in-flight the instant
the job registers, before the child spawns. The same stream carries `run:change` for the section-run
registry ([RUNS.md](RUNS.md)): one stream, two events, each with its own resync endpoint. Bytes are
still measured for the terminal, but never reach the wire.

## Retention

Terminal jobs are kept asymmetrically:

- **`done`** is redundant with durable state — the database course tree (its own SSE) is what flips
  the frontend row green. So a `done` job lingers only `DONE_BRIDGE_MS` to bridge the gap to that tree
  ping. Eviction is deferred, never synchronous: a client resyncing on the `done` ping must still
  find it. The eviction itself pings `job:change`, so a live client drops it just as a fresh load would.
- **`error`** is the ONLY carrier of "this failed" — a failed download leaves no file, so the tree
  can't tell it from never-attempted. It stays with no timeout until a retry supersedes it, and so
  does **`cancelled`**, for the same reason.

`createJob` evicts **any terminal predecessor** for the same target (course + lecture + kind + media + ref;
for a folder job, folder + requested file name — the two kinds never match each other),
so `/jobs` holds at most one job per target and the frontend does no client-side dedupe. A pending
`DONE_BRIDGE_MS` eviction for an already-superseded job then no-ops, without a ping.

## The `/jobs` shape

The body is `{ boot, jobs }`. `boot` is an opaque per-process UUID, never persisted: it changes only
on a restart, so a client whose tracked job is missing from `jobs` fails it only when `boot` differs
from the one it last saw — a job merely evicted after its `DONE_BRIDGE_MS` bridge keeps the same `boot`.
Each job is
`{ id, status, course, lecture, kind, media, tool, ref, dest, folder, fileName, operation, expectedBytes,
startedAt, stalled, source, via, message, code, params }`. `stalled` is above. `media` is `'assignment'` for a job auto resolved as an assignment (its `lecture` is the assignment name), `'audio'` for the lecture's audio source, else `null`; a restart keeps it. `source` is `'moodle'` for every `/download-item` job (anything picked from the university course
list, wherever the file is hosted: a Lemida recording sits on Oracle Cloud) and for a `/download-url`
pasted link auto proxies from the Moodle site (the target is a url on auto); else `'other'` — `/download`,
`/download-youtube` and any other pasted link. A restart keeps it. `via` is `'extension'` for a job `/download` or `/download-youtube` started (app or folder dest), else `null`; a restart keeps it. `dest` is `'app'` or `'folder'`; an app job's `folder`/`fileName`
are `null`, a folder job's `course`/`lecture`/`kind` are. A folder job's `fileName` is the requested
stem until `done`, then the name actually saved (`Talk (2).mp4`). `operation` (`'download:curl'|'download:ytdlp'|'download:material'|null`) derives from `tool` (an audio fetch job, its `timingTool` `curl`) via
`services/timing.js`. `ref` (or `null`) is the discovery row that spawned the job; jobs sharing a
`ref` group under one row, which is what keeps a zoom `<name>.1`/`<name>.2` pair together.

## Failure codes

`message` is English and developer-facing; `code`/`params` are what a client renders from (repo-root
[`docs/ERROR-CODES.md`](../../../docs/ERROR-CODES.md)). All three are `null` on a job that succeeded or was cancelled.

| code                         | params                        | when                                                                                                                                                                        |
| ---------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `download_tool_spawn_failed` | `tool`, `detail`              | the child never started                                                                                                                                                     |
| `download_tool_failed`       | `tool`, `exit_code`, `detail` | non-zero exit; `detail` is the stderr tail                                                                                                                                  |
| `download_auth_failed`       | `tool`, `exit_code`, `detail` | the same exit, classified by `isAuthError`; never re-resolved (fresh capture, yt-dlp, manual)                                                                               |
| `download_refused`           | `tool`, `exit_code`, `detail` | the same 401/403 classification, but on the run right after the silent re-resolve fetched a fresh token: the host refuses a fresh token, so the account is not what expired |
| `download_failed`            | `tool`, `detail`              | the probe or command build threw                                                                                                                                            |
| `database_store_failed`      | `detail`                      | the bytes never reached the database                                                                                                                                        |
| the database's own code      | as the database sent them     | the database refused the store (`docs/DATABASE.md`)                                                                                                                         |
| auto's own code              | as auto sent them             | auto refused a file fetch (`site_blocked` with `challengeWindow`, `moodle_upstream_error`, …); a non-envelope body is `download_tool_failed`, a 401/403 `download_auth_failed`                       |
| `recapture_*`                | see above                     | the one silent re-resolve failed                                                                                                                                            |
| `general_folder_save_failed` | `folder`, `detail`            | a folder job's move into the folder failed                                                                                                                                  |

## Timing samples

On a clean exit the runner posts `{operation, file_size_bytes, duration_seconds}` to the backend's
`POST /timing` (`services/timing.js`), the samples the frontend's ETA regression is built from.

- `operation` is per tool (`curl`, `yt-dlp`, and `fetch` as `download:material`, assignment files included): a curl-replayed in-site `.mp4` and a yt-dlp fetch have very different
  throughput curves, and one merged regression makes both estimates worse.
- `duration_seconds` is wall-clock first byte on disk → exit (a streamed curl: the first byte through the pipe), the first byte seen by an `fs.watch` on the temp dir (opened before the spawn, closed at first byte and on every exit, since Windows locks a watched dir against its removal). A wait in auto's gate or a proxy queue is not charged, and neither is a pre-spawn `cookies.txt`. A clean exit with no byte seen sends nothing; a sample floors at 1 ms (the backend rejects a zero). `startedAt` (the bar's clock) stays the spawn. The upload is a separate concern.
- `file_size_bytes` is the bytes measured on disk, falling back to the probed size. The backend
  rejects a non-positive size, so a job with neither sends nothing.
- A non-zero exit or a cancel sends nothing — a truncated download is not a valid sample. Fire-and-forget and
  fully swallowed; it must never fail a download.
