# Gateway client

`src/services/gateway.ts` is the app's single boundary to the desktop. Routes and payloads are owned by
`electron/gateway/`; this client knows only the transport. A route the app needs and the gateway lacks
is a gateway change, not a client one.

## Contract

- `createGateway({ baseUrl, token, fetch?, install? })` returns `get<T>(path)`, `post<T>(path, body)`,
  `send('PUT' | 'DELETE', path)` (no body either way),
  `blob(path, type)` (a 2xx body as bytes, sent with `Accept: <type>`),
  `events(path, onEvent, signal, onOpen)` (`onOpen` runs once a 2xx head is in), `health(signal)`
  (`GET /gateway/hello`, resolves on 2xx with the body, `{}` if it is not a JSON object) and
  `installApp()` (below).
- Every request carries the per-device token as `Authorization: Bearer <token>` (`AUTH_HEADER`).
- A 2xx body is parsed as JSON; an empty one (204) resolves `undefined`.
- No retries and no caching: a caller decides what a failure means.

## Errors

Every failure throws a `GatewayError` with `code` and `params`, rendered by code; `message` is the body's
`error` prose ([ERROR-CODES.md](../../docs/ERROR-CODES.md#the-wire)), for logs only:

| Code                           | When                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| the body's `code`              | a non-2xx with an `{ error, code, params }` body, as the services send                     |
| `gateway_unauthorized`         | any 401: the token is unknown or revoked                                                   |
| `gateway_offline`              | the request or a stream failed in transit; `params.detail` holds why                       |
| `gateway_bad_response`         | a non-2xx without a code, or a 2xx body that is not JSON; `params.status`                  |
| `gateway_cert_changed`         | the transport rejected with `code: 'pin_mismatch'`: the cert is not the paired one         |
| `gateway_local_network_denied` | the transport rejected with `code: 'local_network_denied'`: Android 17+ permission refused |

An abort of `events`' signal, whatever its reason (`abort(reason)`, `AbortSignal.timeout()`), ends it
quietly, never as `gateway_offline`; an abort of `health`'s rejects with that reason and cancels the native
request.

## Transport

The app passes `createGateway` the `fetch` from `src/services/pinnedFetch.ts`, which runs every request
natively through the `Companion` plugin ([NATIVE.md](NATIVE.md)), never the WebView's `fetch`:

- The gateway's cert is self-signed with no SAN, so the plugin trusts a server only when the SHA-256 of
  its leaf cert equals the paired fingerprint, and skips the hostname check; anything else is rejected,
  a mismatch with code `pin_mismatch`, any other failure with `offline`. Only `https` URLs.
- A native request has no origin, so the gateway needs no CORS.
- A request with `Accept: text/event-stream` opens a native stream: the plugin resolves on the head and
  emits `streamData` (UTF-8 text) and one `streamEnd` per stream id; the `Response` body is fed from them
  and the stream is closed natively when the signal aborts or the reader cancels. A non-2xx stream
  resolves with its whole body instead.
- Stream ids are `crypto.randomUUID()`; a closed stream emits nothing more. Native streams outlive a
  WebView reload, so each page calls `closeAllStreams` once before its first stream.
- A request with `Accept: image/*` or `application/pdf` asks the plugin for a 2xx body as base64 (`binary: true`), decoded
  back to bytes; any other body is UTF-8 text.
- Timeouts are the plugin's ([NATIVE.md](NATIVE.md#pinned-https)).

## Events

`EventSource` cannot send the auth header, so `events` reads the SSE stream from a `fetch` body and
parses it itself (WHATWG framing, any line ending, events split across chunks). Each event reaches
`onEvent` as `{ event, data, id }` with `data` raw; the payload format is the route's. It resolves when
the stream ends or the signal aborts, and an unfinished trailing event is dropped. Capacitor's
`CapacitorHttp` patch stays off: it cannot stream a body, and the pinned `fetch` streams natively.

## Pairing

The desktop shows a QR whose text is JSON `{v: 1, code, port, fingerprint, addresses}`: `code`
base64url, `fingerprint` the cert's SHA-256 as colon-separated upper-case hex, `addresses` the
desktop's LAN IPv4s. Extra fields are ignored; anything else is not a FastStudy code
(`parsePairingQr` in `src/services/pairing.ts`). The phone scans it with Google's code scanner (Play services; no
camera permission) and `POST /pair`s `{code, name}` to each `https://<address>:<port>` in order: the
first that answers is kept; an address that fails in transit or serves another cert moves on, any
other error stops there, and none answering is `gateway_offline`.

The pairing `{port, addresses, fingerprint, token, deviceId}` is one JSON value under the key
`pairing` in the plugin's secure storage ([NATIVE.md](NATIVE.md)); a value whose Keystore key is gone
(a restored backup) reads as unpaired.

### Local-network permission

Targeting Android 17 (API 37), the app declares `ACCESS_LOCAL_NETWORK` (nearby devices) and must hold it
before a socket to a LAN address. Every pinned request, stream, upload and APK download first calls the
plugin's `ensureLocalNetwork` (`src/services/localNetwork.ts`): below API 37 it grants at once, otherwise it
prompts if needed; concurrent calls share one prompt. A refusal is `gateway_local_network_denied` (not offline):
the Pair screen shows it with "Open app settings", and a connection ends on the Local network screen
(Try again re-prompts, and returning to the app or a network change retries). Android stops prompting after repeated refusals, hence the settings link.

## Connection

`src/services/connection.ts` drives the screens. Connecting tries `GET /gateway/hello` at every saved
address at once, since a computer's virtual adapters add addresses the phone can't reach: the first to
answer, with a hello or a refusal, decides and the others are cancelled; one that says hello is saved
first. So an unreachable computer costs one connect timeout ([NATIVE.md](NATIVE.md#pinned-https)),
however many addresses are saved. A spinner shows meanwhile, 0.3 s in, so a quick answer never flashes
it; on a retry from the offline screen it shows at once, above the saved summaries. Once online, the app
subscribes to `/database/events` and fetches
`/backend/status`, refetching on a `notify` whose topics include `runner`, are empty, or hold one it
does not know. No polling: when the stream ends or breaks, one hello tells a revoked phone
(`gateway_unauthorized`) or an unreachable desktop from a restarted database; while the hello answers,
the app resubscribes (and refetches) after 1 s, 3 s and 10 s, a stream that stays open 60 s
resetting the count, then shows the offline screen. A `/backend/status` failure other than offline,
401 or a cert change (e.g. a 503) keeps the Status screen with an inline "status unavailable".

Heartbeat: the gateway sends a named `heartbeat` event every 15 s on each stream (it needs a `data:`
line, or SSE drops it). Once one has arrived, 30 s with no event turns the Settings tab's connection from "Connected" to
"Reconnecting…" (no other screen says so) and drops the stream; hellos and resubscribes then retry every 5 s, and the first event
on a reopened stream turns it back. Not back within 1 minute is the offline screen. A desktop that
never sent a heartbeat (a gateway before G3) is never timed out.

While online, `connection.gateway()` serves the screens' other reads, and `onNotify` hands them each
`notify`'s data; the Home and Offline screens refetch `/database/tree` on one that `touches` `tree`.

A 401 anywhere forgets the pairing and asks for a new one. A cert mismatch at one address proves
nothing: connecting goes by the other addresses, and asks for a new pairing (cert changed) only when none
answered and one served another cert; mid-session a mismatch reruns that search. Any other failure
shows the offline screen, left by Try again, by the app returning to the foreground or by the phone's network changing.

### Without Wi-Fi

On mobile data alone, or with no network, the desktop is out of reach, so the app tries nothing: `offline` with
`noWifi` shows the saved lectures at once, under one line saying Wi-Fi is needed and a small Try again, with no Pair
again. A tap asks `hasLan` again; still without a network, the line fades in anew and nothing else changes.
The plugin's `hasLan` decides, at each connect and each time the app goes offline. It says no only when sure, and
a check that fails counts as yes:

- Any Wi-Fi or Ethernet counts, even while Android keeps mobile data as the active network, as beside a Wi-Fi
  without internet.
- A VPN counts: the QR lists every address of the desktop, a VPN's too, and a wrong no leaves no way in, since Try
  again asks the same check.
- The phone's own hotspot or USB tethering counts, since the desktop can be on it. Android sends no event for one,
  so one turned on while the app shows is seen on Try again or when the app returns to the foreground.

On `networkChanged` an app that is not online tries anew, a try under way included, so Wi-Fi coming back needs no
tap. It fires when a Wi-Fi joins and again when Android moves the app onto it: until then a request still goes out
over mobile data. On a Wi-Fi without internet Android may never move it, which ends on the usual offline screen.

An online app without a network for the desktop goes offline after 5 s, past a brief drop, well before the
heartbeat would; an open summary, a waiting share and running uploads stay, as whenever it goes offline.

## Lectures and summaries

`src/services/library.ts` turns `/database/tree` into courses by name, each with its lectures in
the desktop's order (`src/services/lectureOrder.ts`: by the number a name carries, unnumbered ones last)
and its recitations apart, or joined in for a lectures-only course, each after the lectures of its number.
Names no number tells apart sort by the phone's language, as the desktop's do by its own, so mixed Hebrew and English
ones can differ.
A lecture opens once the tree lists its `summary.pdf`, or from its saved copy.
The summary is that PDF, `GET …/files/summary.pdf` (`?kind=recitation` for a recitation; gateway
route from #101), drawn by pdf.js (`src/screens/PdfView.tsx`, loaded with the first summary): only
pages on or near the screen hold a canvas, and a two-finger pinch on the pages (the WebView's own
zoom is off) widens them up to 3x and redraws them once the fingers lift. Zooming takes the screen's side margins,
a landscape cutout's included, before it scrolls sideways, and gives them back on the way out. Each step of the
pinch is a real layout and scroll, never a transform swapped for a layout at the end, so lifting the fingers moves nothing.
The Drive link is the tree's `drive_url.txt` `url`, kept only when `https`.

### Home

The first tab (`src/screens/HomeScreen.tsx`), and the one the app opens on; a sent share still lands on
Status. Each course shows its current lecture and current recitation, by the rule of the desktop's course
page: the first one not done, in the desktop's order (`currentOf` in `src/services/done.ts`), so a done
mark moves it at once. A tap opens its summary; one with no summary or PDF yet says so and is disabled, as on
a course's page. A finished list shows "All lectures done".

The course of the last summary opened on this phone comes first, open; the others follow in the usual order,
collapsed. With none opened yet, or that course gone, it is the first in the usual order. `openSummary` remembers it
in `localStorage` (`src/services/lastOpened.ts`), so any screen counts, with the computer off too. Home settles the top
card once as it shows, so a tree change never moves or closes it.

"All lectures" on an open card opens the course's page (`src/screens/CourseScreen.tsx`): every lecture and recitation,
with its done mark. The page is a history entry of its own over Home, which stays mounted and
hidden under it, as the page does under a summary opened from it, so back finds each as it was left, its scroll included
(`src/screens/useKeptScroll.ts`). The computer going offline or a sent share closes it, and so does the course
going from the computer or losing its last lecture.

### Search

The row at the top of Home finds a word in every course's summaries and in lecture names; while it holds text, the
results take the place of the course cards, and a tap opens the summary.

- **What is fetched:** `GET /database/courses/{c}/summaries`, `{summaries: [{name, kind, content}]}`, one course at
  a time, from the field's first focus on. `src/services/summaryCorpus.ts` holds the texts in memory, outside any screen.
- **When again:** a course's signature is its lectures' `summary.md` versions in the tree. After a `tree` notify only
  the courses whose signature changed are read, their old text staying searchable meanwhile. A course that fails does not
  stop the others, and is read again with the next tree or on Try again.
- **An older desktop** answers `gateway_route_refused`: the round stops, only names are found, and a line says to
  update the computer.
- **Matching** (`src/services/search.ts`) runs on the phone, over the text as displayed, by the rules of the desktop's
  [SEARCH.md](../../frontend/docs/SEARCH.md). Each lecture shows its first match only, which keeps a
  keystroke cheap, and a sentence over 160 characters is cut around it.
- **Back:** the query is a history entry (`src/screens/backEntry.ts`), so Android's back clears it before it leaves
  the app. A summary opened from the results, or a share's form, covers Home, which stays mounted under it with its
  scroll position. A tab's tap, a sent share landing on Status and the computer going offline end the search; a
  summary or the Clean screen over it holds it until closed.

### Done marks

`src/services/done.ts` holds the lectures the user finished, the tree's `done`, changed by `PUT` / `DELETE …/done`
(`?kind=recitation`) through `gateway.send`. A lecture row and an open summary toggle it; only a course's page
counts the done ones, since the offline list holds only the saved ones.

- A tap shows at once and stays in `unsent` until the computer takes it, so it also works with the computer
  off. `unsent` and the last tree's marks are in `localStorage`.
- Unsent changes go one at a time, in the order of the taps, on each tap, connect and `tree` notify. They win over
  the tree: a phone's offline change overrides one made on the computer meanwhile. A lecture the computer no longer has, or a
  gateway without the route, drops the change; any other failure keeps it for the next send.
- The database's `tree` notify brings the change to the desktop's window, and the desktop's to the phone. A tree
  read begun before the computer took a change keeps that change over what it read.

### Bookmarks

`src/services/bookmarks.ts` keeps spots the user marked in a summary, in `localStorage` (`bookmarks`) only: the
desktop never sees them, so they work offline and stay on that phone.

- A spot is a page and how far down it (0 to 1), so no zoom, rotation or screen width moves it. A shorter remade PDF opens
  a spot past its end at its last page.
- One finger resting 500 ms on the pages sets one (`PdfView.tsx`); a move past 10 px, a second finger or a scroll
  cancels it, so a pinch or a fling never does. A sheet then takes an optional note, kept as typed, and Remove; a
  bookmark's marker on its page, or a long press on its row entry, opens the same sheet.
- A row of them, newest first, stands over a course's lectures and over its recitations on the course's page and the
  offline list, and over both in one row on Home's card, which has no recitations heading. The newest two, with their
  course, sit side by side at the top of Home and of the offline list, so they show with every course closed. A bookmark's
  whole text shows, wrapping once wider than three quarters of the row, and a row that doesn't fit scrolls sideways. A row
  lists only lectures shown there with a PDF, and nothing when there are none. A tap opens the summary with the spot a
  third down the screen.

### Saved copies

The phone's offline library: one summary PDF per lecture (`src/services/pdfCache.ts`, keyed by the tree's
`size` and `mtime`) and one text, `GET …/summary` as `{content}` (`src/services/summaryText.ts`), both in
the WebView's Cache Storage. A summary the user opens and one downloaded on the Offline page are saved the
same way. There is no limit, and only the user removes a copy.

- **Opening** (`openSummary` in `src/services/offline.ts`): a saved PDF opens from its copy, online too,
  with no request, whatever version it is. An unsaved one is fetched, shown and saved, then its text; a
  phone that cannot save it still shows it, and keeps no text without its PDF. Home and a course's page open a
  lecture from its copy while the tree lists no `summary.pdf` for it.
- **Newer:** a saved lecture is `newer` when the tree's `summary.pdf` or `summary.md` version differs from
  the saved one (the desktop's editor saves the Markdown without rendering the PDF). The open summary then
  offers Update and the Offline page a new download; either replaces both files (and drops a text the
  computer no longer has). A summary opened from the offline list has no such notice.
- **Text versions** are in `localStorage` (`src/services/textVersions.ts`). A text without one counts as
  up to date, and is read once more when its summary is next opened online, which records it.
- **The Offline page** (`src/screens/DownloadScreen.tsx`) only downloads. It lists what is saved or can be
  downloaded; a lecture with no summary PDF is left out. `createOffline` downloads one lecture at a time,
  outside any screen. One lecture's failure does not end the run; an unreachable or refusing desktop, a
  full phone and Stop (after the current lecture) do.
- **The Clean screen** (`src/screens/CleanScreen.tsx`), opened from the Offline page or the offline list,
  lists every copy on the phone, also of lectures the computer no longer has, and removes the ticked ones
  with no computer needed. It is a history entry, so Android's back returns to the page under it. A run
  and a removal never overlap.
- Opening and downloading ask the WebView for persistent storage, best-effort: Android may refuse, and may
  then evict copies when the phone is short of space.

A key names its course, lecture, kind and version, so while offline `src/screens/SavedLectures.tsx`
lists the saved lectures from the keys alone, and opens them from their copies with no Drive link and no
write to the PDF cache. The list stays through a retry, and an open summary through the desktop going
offline or coming back. Unpairing keeps the copies.

### Handing a summary out

`src/services/handOver.ts`, from the summary page's buttons and its Study with AI screen:

- **Copy** copies the Markdown as it is; **Share** sends the PDF through Android's share sheet.
- **Study with AI** sends a study prompt and the summary, in the desktop's `<lecture>` tag. To an app, as one
  `.md` file through the share sheet: a file has no length limit, while a shared text is capped at about
  1 MB. It is shared as `text/plain`, which more apps list than `text/markdown`. The prompt is in the
  file, not beside it, since an app given a text and a file may keep only one.
- With no app, it copies the same text and opens Claude, ChatGPT or Gemini at its fresh-chat page to paste
  into. A phone whose AI app claims that address opens the app instead, where the paste works the same.
- **The last way used** (`src/services/studyChoice.ts`, in `localStorage`) is a one-tap button on every summary,
  worded for what its tap does: Study with an AI app, Send the file to any other app, Copy and open a site, or
  Copy for AI after the sheet's own Copy. An app that is gone is forgotten and the full screen opens.

## Updates

`GET /gateway/hello` is `{version, language}`; `connection.hello()` holds the one that opened the
session. On each connect `src/services/update.ts` compares the app's `versionName` (`Companion.appVersion`)
with `version`. When the desktop's is newer (Android refuses a lower versionCode) and the app is not the dev `0.0.0`,
a sheet (`src/screens/UpdateSheet.tsx`) offers it, once per launch for each desktop version and only over the tab
screens; Settings' App update row says the same and opens the sheet at any time. Nothing downloads before its Install.

Install runs `installApp()`, which fetches `GET /gateway/app.apk` (token required; 200
`application/vnd.android.package-archive`, or 404 `gateway_app_unavailable` when the desktop bundles no APK).
The plugin's `installApk` downloads it over the same pin and headers as `request` (a short body fails) and opens
Android's installer ([NATIVE.md](NATIVE.md)), which asks the user to confirm; the sheet closes then, and the version
stays available, since a cancel there is not reported. An installer Android blocked,
because the user left the app mid-download, is not reported either: Settings' App update row is the way back, and
its sheet's Install runs again. Without the "install unknown apps" grant `installApk` reports
`permission_needed`, and the sheet asks to allow it and tap Install again. A failure shows on the sheet with Try again, until the next connect.
`createGateway`'s `install` option is the transport (`createPinnedInstaller`); without one,
`installApp()` is `gateway_app_unavailable`.

## Share to run

The app is an Android share target for `text/plain` and for files (`SEND` and `SEND_MULTIPLE` of
video, image, application and text types). `CompanionPlugin` keeps the last share (the launch
intent's too, which BridgeActivity hands it; one reopened from recents is ignored), emits `shared`,
and `takeShared` returns and clears it, so a share that lands before the page loads is not lost.
Files reach the page only as `{id, name, size, type}`; `pickFiles` (Android's own picker, no storage
permission) gives the same. `src/services/share.ts` turns a text into its first http(s) link. One
form serves both: it picks a course from `/database/tree` (the last used one, kept in `localStorage`,
preselected), a kind (Lecture or Recitation; a lectures-only course offers no choice, and a name matching an existing recitation's, with no lecture's, is sent as that recitation, `kind=recitation`, replacing its source) and suggests the next
name in the course's own numbering for that kind, editable. A link posts
`/downloader/download-url` `{url, course, lecture, kind}`; a name matching an existing item (exact first, else ignoring case) is sent in that item's spelling. Files are listed for review first (video,
material, or not sent and why) and nothing is sent until Upload. A form over an open summary, the Clean screen, a course's page or a search is a history entry of its own (`src/screens/backEntry.ts`), so
Android's back closes the form first and leaves what it covers open. A pending share waits through
pairing and offline. The desktop's auto-run setting alone decides whether the pipeline then runs.

## Uploads

`src/services/upload.ts` takes one source, an `.mp4` video or an audio file of a type
`lib/materials`' `sources.json` lists, and the materials its `materials.json` lists (both read at build
time); a second source is skipped, where the desktop blocks the pick. It checks `…/video/check` (or `…/audio/check?ext=`)
first, so a locked target refuses before any byte; then `POST …/materials?filename=` per material, then
`PUT …/video` (or `PUT …/audio?ext=`, with that type's mime; materials first, so a run the source's
arrival starts finds them), `POST /backend/…/video-arrived` (for either source; its failure ignored, as the
desktop's own upload does) and `POST /database/notify` `{topics: ['tree']}` when materials went,
since a material upload broadcasts nothing (it runs after a failure or a cancel too). The check runs
in the page; `stepsOf` lists the rest, and `gateway.startUpload` hands them, URLs and auth set, to the
native transport (`createPinnedUpload`), which starts them as one job in `UploadService`, so the upload
goes on once the app is closed; how the service runs it is in [NATIVE.md](NATIVE.md#upload-service).
Bodies never pass through the page, and a file body is chunked (a provider's size can be stale). A
Cancel once every byte is sent is ignored, since the computer may already hold the files, so the
row and the notification stop offering it. Each job's
notification (progress and Cancel, then Uploaded or failed) is in the page's words. A reopened app
lists the service's jobs (`uploadJobs`, then `uploadJob` events) on Status with progress and Cancel. A failed job carries its failing
answer or transport code, read like a request's (`jobFailure`); the phone's own codes (`PHONE_UPLOAD_CODES`: a file it cannot read, Android refusing the service or ending its daily time, which fails the job rather than cancelling it) are kept, not read as offline.

## Downloads

`src/services/downloads.ts` reads `/downloader/jobs` on opening `/downloader/events` and on each
`job:change`; a stream that ends is reopened after 3 s while online. Status lists every lecture download
still queued or running, plus those this phone started in this run of the app while the desktop
lists them (a finished one for a minute, a failed or cancelled one until retried);
the pipeline that follows shows in `/backend/status` as before.

## The fake

`src/services/fakeGateway.ts` is an in-memory `fetch` built from a `METHOD /path` route table, with
`json`, `failure` and `sse` response helpers. It answers 401 to a wrong token, 404 to an unknown route,
fails like an unreachable host while `offline` is set, and records every request. `HEARTBEAT_FRAME`
is the gateway's heartbeat event, for streams in tests; `apk()` answers `GET /gateway/app.apk`, and
`fakeInstaller(fake)` is an `install` transport over the route table that installs nothing. The shipped app never
imports it.
