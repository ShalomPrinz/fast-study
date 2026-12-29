# Services

Each file under `src/services/` is the **single boundary** for one external concern; no call site touches
`fetch`, `EventSource` or `react-toastify` directly. Every service lives there, one file per concern, never
split per feature.

## `http.ts` — client factory

`createClient(baseUrl, serviceName)` centralizes `!res.ok → throw`, JSON and headers, including
`X-FastStudy-Secret`; `url(path)` gives URLs the page loads itself (pdf.js, `open.ts`'s dev fallback), and
`send(path, method, init)` hands back the raw `Response` for a caller that reads a refusal's body.

A refused request throws a `RequestError` carrying the body's `{error, code, params}` — the one failure
shape every service sends — falling back to the status line when there is no body to read. The prose is the
developer-facing fallback; the sentence the user reads comes from the code
([../../docs/ERROR-CODES.md](../../docs/ERROR-CODES.md), rendered per [I18N.md](I18N.md)). No status is
special-cased here — except `moodle_busy`, thrown as its `MoodleBusyError` subclass so every caller can
swallow it ([DOWNLOADS.md](DOWNLOADS.md#the-moodle-lock)): a `423` is `file_locked` like any other code, which is what lets the same lock read the
same way when `backend/` relays it through a pipeline error and the status is gone.

**Connection errors are handled once, here.** Only a network failure rejects as a `TypeError` (aborts are
`DOMException` and pass through), so that branch wraps it in `ConnectionError`, reports it to
`serviceHealth.ts` and rethrows. The report is skipped while the OS sleeps and for 5 s after it wakes
(`connectionsQuiet()`, `runtime.ts`): Chromium fails in-flight requests on resume, so those are expected;
the throw is unchanged. `serviceHealth.ts` is the store behind `app/ServiceBanner`, a sticky, dismissible
strip atop the content column; it shows on a report (keyed by the service's base URL) or on the launcher's
`services.onStopped` push (never quieted) and returns after a dismissal on the next one. It also hides on its
own: **answered** means any HTTP response from the service (a 4xx/5xx proves it is up; only a network failure
does not), an XHR upload's `onload` of any status, or the `/events` stream's `open` (after an error, the
browser's own reconnect, not a request we add). An answer clears only its own service, so the banner stays
while another one's last outcome is a failure; a stopped push clears only on Dismiss or restart. Nothing
probes: there is no timer and no health request, the store learns only from requests the app
already sends (`nextHealth` is the pure decision). The downloader's own streams and its `fetchJobs`/`fetchRuns`
resyncs neither report nor answer. Where `services.restart` exists (packaged) the
banner has a Restart button, which asks first when a pipeline run, overview generation, download job (into a course or a computer folder) or
section run is live (`useRunnerStatus`, `useAnyJobActive`, `useAnyRunActive`); without the bridge it only says to restart the app.
Call sites add no connection handling
of their own; they ignore the throw or check `isConnectionError`. `shared/utils/failure.ts`'s
`toastFailure` is that check plus the resolved sentence, and is the single funnel for a refused request's
wording; `failureNode` is the same thing for a call site that shows it in place instead of toasting.
Both read code and params through `failureOf`, which takes them off a `RequestError` or any error with a
string `code` (a feature's typed refusal, e.g. `UnsupportedError`), or any plain object with one — the shape
`settings.write` rejects with over the Electron bridge — so no caller special-cases one.

## Wire types

`src/generated/database.ts` and `src/generated/backend.ts` hold what the two Python services answer, generated from the shapes they declare (root [CLAUDE.md](../../CLAUDE.md#wire-types)); a field is explained in the service's `<service>_replies.py`. `services/` names the reply a route gives at the call (`backend.get<StatusReply>('/status')`), and nothing checks that pairing. `src/types.ts` re-exports the shapes features use as they are, and joins the two halves of a lecture: the database's `StoredLecture`, which the phone reads bare, and the backend's `progress`. Written by hand are the camelCase views `services/` builds from a snake_case reply, and every type of a Node service, the launcher's bridge included.

`src/generated/settings.ts` holds every setting's rules, from the schema the services share (root [CLAUDE.md](../../CLAUDE.md#settings-rules)); `Settings`, `SettingsPatch`, the wire names and each save's owner in `services/settings.ts` all derive from it.

## `backend.ts` → FastAPI (:8000)

The course tree (`fetchTree`: the database's, with each lecture's `progress` added), pipeline triggers, runner status, timing stats, the tool probe, the summary prompt with its one-lecture test, and the course-overview endpoints. But for the tree, the wire is
`snake_case`; camelCase normalization happens here and nowhere else.

## `database.ts` → database service (:8001)

Everything filesystem-backed but the course tree. `materialUrl`/`deleteMaterial`/`setMaterialAttach` take a runtime name, since a material's name
comes from the tree rather than the fixed `FileName` set. `uploadVideo` announces the arrival to the
backend (`reportVideoArrived`) itself, because auto-run is backend policy and a caller that only stored
the bytes would lose it; a failed report is logged, never rethrown, since the bytes are stored.
`deleteMaterial` sends its own `tree` notify after the delete, since a raw file delete broadcasts nothing; a failed notify is swallowed.
`importVideo` copies or moves a local video, or with `source` `audio` an original audio, by absolute path (`POST …/video|audio/import`), resolving on the NDJSON
stream's final line with `{originalKept}` and reporting progress from the lines before it (`shared/utils/videoImportStream.ts`);
`uploadVideoWithProgress` is `uploadVideo` over XHR (an audio file goes to `…/audio` after its `…/audio/check?ext=`), since `fetch` has no upload progress, mapping errors as the client does.
Neither reports the arrival: the import store does.

`uploadVideoWithProgress` awaits `GET …/video/check` first, so a refused target (locked lecture, bad target) rejects with the coded error before any byte is sent; the PUT checks locks only after reading the body.

When a `PUT …/video` write fails mid-body (disk full), the database drains the rest of the body before answering the coded 400 `file_write_failed`, so on a large upload the progress bar still runs to 100% before the error shows. Accepted: answering with the body unread resets the connection and loses the coded reply (`database/docs/API.md`, Write semantics).

`setLectureDone` is one call for both directions: `PUT` marks a lecture studied, `DELETE` reverts it. `setAssignmentDone` does the same for an assignment (`…/assignments/{a}/done`).

**Known gap: multiple windows.** Multi-window use is not supported. Two raw database routes send no notify, so a second
window showing the same lecture stays stale until its next refresh: `DELETE …/files/{name}` (`deleteFile`, used by step
rotation) and `PUT …/video` (`uploadVideo`, `uploadVideoWithProgress`; the backend notifies only if auto-run then starts a
step). The summary and assignment-doc writes broadcast `tree` server-side.

## `runtime.ts` — the Electron preload bridge

The one file declaring `window.faststudy` (a second `declare global` would not compile), read through
`runtimeBridge()`, which is `undefined` outside Electron and under vitest. Its import of `SettingsBacking`
is type-only, so the mutual import with `settings.ts` is erased.

- **Base URLs** — the four services from `urls` on the bridge, else `VITE_{BACKEND,DATABASE,DOWNLOAD_SERVER,AUTO_DOWNLOADER}_URL`
  (set by a harness running parallel stacks), else the dev ports; resolved synchronously
  at import, since every client is built at module scope and packaged ports are chosen at boot.
- **Launch secret** — `secretHeaders()` for requests; `withSecretParam(url)` only for the
  `EventSource`s, which cannot set a header. The header keeps the secret out of access logs. Both add
  nothing in browser dev, where no service enforces a secret.
- **`open`** — a bridge without `open` (or without `open.file` / `open.external`) counts as no bridge, which is the browser-dev test and the harness's `services`-only stub; its `fileWith`, `reveal` and `revealPath`, and the top-level `platform`, are optional (older launcher). `services` (`onStopped`, `restart`) feeds `serviceHealth.ts`; absent in dev.
- **`canStoreApiKeys`**, `defaultDataRoot` and `pickFolder` ([SETTINGS.md](SETTINGS.md)), the installed `version`, and
  the OS `locale` ([I18N.md](I18N.md)).
- **`pathForFile`** — optional `(file: File) => string`, the picked or dropped file's absolute path, `''` when it has none. It is
  absent in a plain browser and on an older launcher, which reads as no path: Copy uploads the bytes and Move is unavailable.
- **`extension`** — optional `{ path, reveal() }`, the Chrome extension's folder for the Downloads page's Extension tab ([EXTENSION.md](EXTENSION.md)).
- **`power`** — optional `subscribe(cb)` pushing `'suspend'`/`'resume'`; `runtime.ts` subscribes once at load and `isQuiet(last, now)`
  (pure) decides the quiet window: suspend (capped at 60 s, so a missed resume cannot mute an outage) until 5 s after resume, a lone resume included. No bridge or no `power` means never quiet.
- **`packaged`** and **`updates`** — `versionTag()` and the sidebar's update row ([LECTURES.md](LECTURES.md) §Sidebar);
  both optional, so an older launcher degrades to a `dev` tag and no row.
- **`phones`** — optional; the gateway, read only through `phones.ts` (below).

## `open.ts` — opening a file or a link outside the app

Packaged, a fresh navigation cannot carry `X-FastStudy-Secret`, so a service URL opened in a new window
is a `401` and a blank page. `openLectureFile`, `openLectureFileWith` (Windows packaged only, no browser fallback; gate on `canOpenWith()`), `openOverviewFile`, `openMergedPdf`, `openMergedPdfWith` (gated like `openLectureFileWith`), `openAssignmentFile`, `openAssignmentFileWith`, `openAssignmentGenerated`, `revealAssignmentFile`, `canReveal`, `canRevealPath`, `revealFolderFile`, `revealLectureFile` and `openExternalUrl` hand
**identifiers** to `window.faststudy.open`, which resolves the path through `database/` and opens it in
the user's own app — a path never reaches the renderer, so a compromised one gets no open-any-file
primitive. A failure toasts its message inside a translated wrapper; a rejection with `code: 'file_not_found'` (no params) toasts its own translated sentence instead, since the shared catalog row needs a `{file}` the bridge does not send.

A link keeps its `href` for hover and copy but calls `openExternalUrl` with `preventDefault()`: the shell
denies every `window.open`, so `target="_blank"` does nothing, and a bare `href` would load the site in the
app window, where the preload is still exposed. Without the bridge (browser dev) it is a plain
`window.open`. It is its own file because it needs both `runtime.ts` and `database.ts`.

## `phones.ts` — the phone gateway

The one boundary over `window.faststudy.phones` and the companion APK's address (`installUrl`). Without the bridge every gateway call is a no-op (`listPhones` resolves `[]`) except `pairPhone`, which throws.
`pairPhone` rethrows a refusal with its `code` and its message as the `detail` param; `cancelPairing` never rejects; `sendPhonesLanguage` runs from `i18n.ts`'s `activateLocale`, at boot and on every switch.
Used by the Remote access page ([REMOTE.md](REMOTE.md)).

## `settings.ts`, `drive.ts`

`settings.ts` spans three services on purpose — a setting's owner is a property of the setting, not the
screen — and `drive.ts` is apart from it because `app/DriveConsentPrompt` calls it outside the settings
screens. Both are covered in [SETTINGS.md](SETTINGS.md).

## `sentry.ts` — error reporting

`initSentry()` runs first in `main.tsx`, and only with the bridge and a baked `VITE_SENTRY_DSN`. The
user's switch never decides the init — the SDK is never closed or re-inited — but gates sending through
`lib/sentry`'s `setReporting` and a `gate()`d transport: set from the bridge's `errorReports` at load, then
from every settings write (`applyErrorReports`). The renderer SDK (`@sentry/electron/renderer`) sends over IPC to Electron main, which scrubs — `DATA_ROOT`
included, which the renderer does not know — and attaches the launch log
(`electron/docs/RENDERER.md` §Error reporting). Options come from `lib/sentry`'s `options('frontend')`,
release `faststudy@<bridge version>`; the SDK drops `initialScope`, so the `service` tag is set after
init. No tracing, no replay, and no attachments — main forwards a renderer's attachments unscrubbed.

`captureUnmappedFailure` reports a failure shown with no catalog row (no code, or an unknown one) once per
distinct failure. `serviceErrorNode` calls it, so every toast built from a failure reaches it; `failureNode`
passes `report=false` for a `ConnectionError` (the overview toast passes it too and reports from its `useReportOnce` send, after the repeat-removal), and the toast sites filter those before building a node. Coded
failures with a row are never sent. `lib/sentry` drops the event when the user has not opted in.

`captureRenderError` is the error boundary's one call ([ARCHITECTURE.md](ARCHITECTURE.md) §Error
boundary). It answers `null` when nothing is sent (`isReporting()`: initialized and switched on), because the SDK
mints an event id even with no client.

Source maps upload only from a `vite build` with `SENTRY_AUTH_TOKEN` set (`SENTRY_ORG`, `SENTRY_PROJECT`
defaulting to `faststudy`); the maps are `hidden` and deleted after upload, so none ship. The release
comes from `FASTSTUDY_VERSION`, never `electron/package.json`, whose patch CI replaces; a token without
it fails the build rather than upload to the wrong release. The plugin links no commits
(`setCommits: false`); CI's build-win step does. An org token routes to the org's region
(EU included) on its own, so no `url` is set.

## `events.ts` and `toaster.ts`

`events.ts` is a module-level singleton over `${databaseUrl}/events`, opened on the first subscriber and
closed on the last, consumed only through `useNotify`. `subscribeNotify(cb, topics?)` parses each event's `data` once and calls `cb` with the subscriber's topics the event carried (pure `matchTopics`); untagged, unknown-topic and unparsable events and every `open` call every subscriber with all its topics, so a reconnect resyncs. A stream `error` reports the database URL as failed, so a service that cannot be reached raises the banner, and the next `open` reports it answered.

`toaster.ts` is the one `react-toastify` import (its CSS too) and hosts every toast shape — new shapes get
a helper here. `ToastContainer` is mounted in `App` above the init gate, since a toast with no mounted
container is queued, not shown. `toastInitResult` only reports `'busy'` — `'started'` arrives over SSE and
a refused run rejects, which the caller reports with `toastFailure`.
Every toast dismisses on a click; `toastPending` re-states `closeOnClick` because a loading toast opts out,
and its caller dismisses it to report a failure through `toastFailure`.

## URL building — `shared/utils/url.ts`

Hebrew names must be percent-encoded: use the ` path` `` tag, which encodes every interpolation, and never
`encodeURIComponent` at a call site. Its output is encoded, so **never feed `path` (or `lectureBase`) back
into another `path`**. The browser route is `/{course}/{lecture}` (`lectureRoute`), the API path
`/courses/{course}/lectures/{lecture}` (`lectureBase`); `kindQuery` appends `?kind=recitation` to either.

## `autoDownloader.ts` → auto-downloader (:3053)

Discovery and auth. An `Item`'s `ref` is opaque — round-trip it, never parse it. `/list`, `/list/expand`,
`/courses` and `/courses/check` go through `postReconnectAware` (or its GET twin), which uses the client's raw `send` because its JSON path discards the body
and these encode meaning in it:

| HTTP | body                  | thrown                                                                    |
| ---- | --------------------- | ------------------------------------------------------------------------- |
| 401  | `status: reconnect`   | `ReconnectError` — steer to the account chip                              |
| 422  | `status: unsupported` | `UnsupportedError` — permanent; carries the body's `code`/`params`         |
| 409  | `status: passcode`    | `PasscodeError` — zoom gate; `reason: missing \| incorrect`               |
| 503  | `status: blocked`     | `BlockedError` — bot-protection challenge; transient, carries no message |

Any other refusal is the shared `RequestError`, code and params kept. A downed service is still the shared,
already-reported `ConnectionError`, so its callers stay silent on it.
`BlockedError` drops the body's `message`, an English log line, and writes its own copy. `PasscodeError` maps `name` to `lecture`
because `name` collides with `Error.name`. The helper takes a `Client` because the downloader server's
`/download-item` forwards the same four bodies verbatim.

`subscribeAuth` wraps `GET /auth/events` — unnamed `data:` frames carrying the login state, current on every
(re)subscribe — with its own `EventSource` and no toast; its one consumer is `AuthStatusProvider`
([DOWNLOADS.md](DOWNLOADS.md) §Auth).

## `downloadServer.ts` → downloader server (:3052)

Downloads, jobs and section runs. `downloadItem` and `startSectionRun` return what the page needs — the
resolved `media`, the `renames`. `subscribeJobs` and `subscribeRuns` each wrap `GET /events` (`job:change`
/ `run:change`, `open` also calling back for resync) — two connections, the price of keeping the two
reflections independent. `fetchJobs`/`fetchRuns` bypass the shared client, because it reports every
`ConnectionError` and a reconnect loop would re-report one per attempt; they add the secret header by hand.
User actions (`startSectionRun`, `resumeRun`, `cancelRun`) use the client, since a user action against a
downed server _should_ show the service banner. See [JOBS.md](JOBS.md) and [BULK.md](BULK.md).
