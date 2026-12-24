# Discovery, listing & resolve

`listRecordings(sections)` (`core/core.js`) enumerates a course from the stateless WS
`core_course_get_contents` result — no browser, no navigation. Two parsers merge over that JSON,
then each activity routes to the first extractor in `core/registry.js` whose `canHandle` claims it.

## Two merged parsers

- `mapModules` (`core/core.js`) flattens each `section.modules[]` into activities. A `url` module's
  external target is `contents[0].fileurl`. A `resource` module is the one type that can hold
  **several** files, so it emits one activity per `type:'file'` entry, appending the filename to the
  title only when there are several.
- `parseZoomSummaries` (`discovery/zoomSection.js`) walks each `section.summary` **HTML string**,
  tracking the latest week heading (`שבוע N` / `Week N`) and kind label (`הרצאה מספר N`, a bare
  `תרגול:` / `Recitation:`, or any line of at most 40 chars ending in `:` directly before a link),
  and emitting one synthetic `modType:'zoom'` activity per `zoom.us/rec/share` link, deduped by share
  token. The title is `<week> – <label>` (either alone when only one is set), so it carries the number
  the frontend names the row by; a numbered label already carries one and stands alone. A new week
  heading clears the label. Zoom links live in summaries,
  not modules.

- BIU's sidebar video block is a third source: `/list` adds the block's entries as synthetic `modType:'biu-video'`
  activities (`mapBlockVideos`), see [MOODLE.md](MOODLE.md#the-biu-video-block). `title` is the entry's `name`, `kind` comes from `classifyKind`,
  `modifiedAt` is `timecreated` × 1000, and `section` is the one constant `BLOCK_VIDEO_SECTION` (the sentinel `'Sidebar'`, which the frontend translates into its own group).

WS names are HTML (Moodle wraps subsection headings in `<span class="course-mod_subsection">`), so
both parsers flatten them through `stripTags` (`lib/html.js`) before they become titles or headings.

## Every `url` module is listed

A `url` module is an opaque off-site link — a playlist or a Drive video, but equally a syllabus, a
Google Doc or a Drive folder. Its target is known at list time with no fetch, so **the target URL is
the only thing routing reads**:

- `YoutubePlaylistExtractor` — a YouTube host.
- `GoogleDriveExtractor` — a Drive host **and** a single-file path (`/file/d/<id>/…`, `/open?id=`,
  `/uc?id=`).
- `DirectUrlExtractor` — registered **last**: any other absolute `http(s)` target, a Drive _folder_
  included. Lists as `'unknown'` and lets the download-time probe answer.

A non-`http(s)` target (`mailto:`, relative, junk) is claimed by nobody and skipped. There is **no
keyword gate**: a keyword is a guess about content made from a title, and gating on it dropped real
videos with terse titles while letting archives through. `isRecording` (`discovery/moodleCourse.js`)
still matches `RECORDING_KEYWORDS` over title and heading, but only as the `likelyRecording` hint the
frontend uses to group a stray link under a synthetic "Other links" heading.

A future share-page extractor (Dropbox `?dl=1`, OneDrive, a Docs export) registers **before**
`DirectUrlExtractor` with its own `resolve`; until then those pages probe as `text/html` and
grey in place as unsupported.

## Mimetype gating (`resource` files)

`MoodleFileExtractor` claims every `resource` file by mimetype/name alone, except `video/*` (too large for a material) and HTML (`text/html`, indistinguishable from a block page at preflight). A **source-audio** file (a listed extension of `@faststudy/materials/sources`' `SOURCE_AUDIO_EXTS`, else a listed `audio/*` type for a nameless file; `audioExt` in `lib/fileMedia.js`) is claimed as the lecture's audio, never a material: its ref carries `audio:true` and a `filename` that always has the extension. An unlisted audio type (`.amr`) stays a material row refused `material_type_unsupported`. Within a section, `listRecordings` lists audio rows after the others (nothing is hidden or paired; the user skips what they don't want). A mimetype
is exact, and the errors aren't symmetric: a listed grade sheet costs one ignored row, a missed
slide deck costs the material.

A material's type is then decided by its filename's extension against `@faststudy/materials`' `MATERIAL_EXTS` (mimetype is not consulted: the ref carries no mimetype). An unsupported or extensionless one is still listed but carries `unsupported` (below) and `/resolve` refuses it `422`, so it is never fetched. Assignment files are not gated. The resolved target carries the original `filename`, which `server/` hands to the database for the disk extension.

## Assignment files

`/list` makes one more WS call after the contents, `mod_assign_get_assignments` (same gated request, so the
lock is held across both). Assignments are not in `core_course_get_contents` (their modules carry no
`contents`), so this is the only place a course's assignment files live: each `assignments[]` entry has
`introattachments[]` and `introfiles[]` (`{ filename, mimetype, fileurl }`), the same file often in both —
deduped by `fileurl`, every mimetype kept. `cmid` joins a contents module's `id` for the row's `section`; no
match (a hidden module) leaves it `''`. `MoodleFileExtractor` claims these (`modType:'assign'`), so they resolve
through the `moodle-file` fetch as `media:'assignment'` with the target's `filename`. A site whose token
service lacks the function answers `accessexception`; as the contents call just passed, that is read as the
refusal — the listing carries no assignment rows, no error, one log line per process. Any other failure
is handled as the contents call's. Folder modules are out of scope.

## The `Item` / `ref` contract

The frontend never sees the mechanism. `/list` and `/list/expand` return
`Item = { ref, title, kind, media, resolvedMedia?, expandable, section, likelyRecording, moodle, origin?, assignment?, filename?, modifiedAt? }`.
A row's own extractor decides `media`, the probe key behind `resolvedMedia`, `unsupported`, `expandable` and `moodle`:

- `media` — which file lands (`'video'` = `video.mp4`, `'material'` = a lecture material of any file type, `'audio'` = the lecture's source audio, `'assignment'` = an assignment's attached file), never how it is
  fetched. `'unknown'` for every `google-drive` and `direct-url` row (which resolve to `'video'`, `'audio'` or a 422, never `'material'`): the WS payload names no file
  and `/list` never probes (a round-trip per row). A `material` item is never `expandable`.
- `resolvedMedia` — what a row was probed as this session (`'video'`, `'audio'` or
  `'unsupported'`), read off the probe cache so it survives a re-list; absent when never probed. A
  resolved row keeps its original `media` rather than moving segments.
- `unsupported` — `{ code, params:{ file, ext } }`, only on a `material` row whose file type cannot land: `material_type_unsupported` (extension not in `MATERIAL_EXTS`) or `material_extension_missing` (`ext:''`). The row is visible but never downloaded; `/resolve` answers the same code as `422 {status:'unsupported'}`.
- `origin`, `assignment`, `filename` — only on an assignment file (`media:'assignment'`, `origin:'assign'`): the
  assignment's title verbatim and the file's original name; `title` is `"<assignment> — <filename>"` and `kind` is
  not meaningful. See § Assignment files.
- `ref` — the internal `Recording`, base64url JSON (`src/lib/ref.js`): stateless, round-tripped,
  never parsed by the frontend. `strategy`/`pageUrl`/`passcode` and the like must never appear in a
  response outside it. It is a pure function of the WS listing (fixed key order, no minted id, token
  or timestamp), so a later `/list` yields the same string: the database stores a row's ref as its
  material's `source`, which the frontend matches by string equality. Adding a field to a material's
  Recording, or a volatile one to any, unmatches every material already downloaded.
- `section` — the Moodle section heading, `''` when unnamed, or the sentinel `'Sidebar'` for BIU block videos; display metadata the frontend groups by.
- `modifiedAt` — Moodle's last-modified time of the file/link, unix ms: a file's own `timemodified`
  (per file for a multi-file `resource`), else the module's `contents[0].timemodified`, else
  `contentsinfo.lastmodified`. Absent for zoom-summary rows and `/list/expand` children, never
  inherited. Kept off the ref (non-enumerable on the Recording): a changing time must not unmatch it.
- `likelyRecording` — the keyword hint; `false` only for a `url` module that reads like a stray link.
  Every other strategy is unambiguously a recording.
- `biu-video` ref — `{ title, kind, strategy, section, courseId, videoId, objectKey, likelyRecording:true }`; `objectKey` is the entry's `filename`
  (the bucket key without `.mp4`). Date, length and thumbnail stay off it.
- `moodle` — whether acting on the row (expanding, resolving, downloading) reaches the Moodle site,
  so the frontend disables only those rows while `moodleBusy` is true. Each extractor answers it with
  `reachesMoodle(recording)` — the base class throws, and a test fails for any registered extractor
  that does not override it. `moodle-file` and `videostream` are always `true`; `zoom`, `biu-video`,
  `youtube-playlist` (its expanded children too) and `google-drive` always `false`; `direct-url` is
  `true` when its link is on the Moodle host or the probe cache saw it redirect there. Advisory:
  [GATE.md](GATE.md#state-on-the-wire).

Expanded playlist children inherit their parent's `section` and `likelyRecording` — one video title
says nothing on its own.

## Resolving a row

`POST /resolve` (`resolveItem` in `http/server.js`) validates the body, finds the extractor by the ref's
`strategy` (`resolveExtractorForRecording`) and sends what its `resolve(recording, request)` returns,
`{ media, targets }`. Each source's checks, calls, cache use and `server/` downloader live in its own
module, so a new source is one extractor plus its line in `core/registry.js`.

- A source never writes the answer: it throws a typed error (`lib/errors.js`) and the route maps it to a
  status, a ref missing what the source downloads from (`BadRefError`) being the `400`.
- `moodle-file` and `videostream` make their Moodle call through `request.withMoodle(url, run)`, which hands
  them the site and token. A missing site or token, a dead token, a wall or a host the call cannot reach is
  answered there, and `resolve` returns null.
- `zoom` alone needs a browser, and only to capture: it opens its session, looks up the passcode and maps a closed window itself
  ([ZOOM.md](ZOOM.md)). The others resolve exactly one target, so `only` doesn't apply to them.
- All of them share the replay cache and stamp `fromCache`; `replayOr` (`core/replayCache.js`) is the
  replay-or-build step of a one-target source.
- `resolvePastedLink` (`core/core.js`) serves the manual form's `{url}` body: `direct-url`'s probe and
  refusals, never the replay cache ([GATE.md](GATE.md#files)).

A target's `tool` (`core/targets.js`) is `server/`'s downloader: `curl` replays captured headers, `ytdlp`
resolves a YouTube/Drive/direct video page, `fetch` takes a plain URL (for a Moodle file, a path on auto).
A strategy no extractor has, or an unexpanded playlist, is refused `422`
`recording_strategy_unsupported {strategy}`, never sent to a browser.

Only `kind` (`lecture`/`recitation`) picks the folder; the database names the file, so a second material
into one lecture appends (`material.2.<ext>`).

## YouTube playlists — lazy expansion

An unexpanded playlist lists as ONE `expandable` item whose `pageUrl` is the module's direct
target. `/list/expand` runs `yt-dlp --flat-playlist` on it, spreading `NO_WINDOW` from
[`@faststudy/tools`](../../../lib/tools/CLAUDE.md). The YouTube-host check in `listEntries` is a
fallback for an echoed ref: a non-YouTube host there is `422` (`expand_unsupported_host {host}`),
distinct from a 500 "try again".

## Google Drive — the filename probe

A Drive item is one file, but nothing in the WS payload says _what_ (a Drive link in a recordings
section is as easily `L1.zip`). `server/`'s job is fire-and-forget once started, so `/resolve` decides
here: `probeDriveFile` reads the real filename and routes on its extension via `classifyFilename`
(`lib/fileMedia.js`) — video → a `ytdlp` target on the Drive link itself, audio → an audio target (below), anything else (a PDF included) → `422`
(`link_not_a_video {source:'drive', url, ext}`) naming the extension. A probe can tell a video or an audio for
sure but not whether another file is a material, an assignment or something else, so it never
claims one; materials come only from Moodle `resource` rows. The filename is a fact about the file, unlike yt-dlp's stderr wording.

The name comes from `Content-Disposition` on `uc?export=download&id=<ID>` (one request); a large
file's confirm interstitial and `/file/d/<ID>/view`'s `<title>` are the fallbacks. A file not shared
"anyone with the link" (or removed) yields no name and is a `422` (`drive_not_shared {url}`) naming
the sharing cause and the URL.
Both fetches time out after 15s (`PROBE_TIMEOUT_MS`, shared with the link probe) and a network failure while reading a page body is thrown, not read as an empty page; either is `503 site_unreachable` and is never cached, so a dropped probe is not remembered as unshared.
Every verdict, the unshared one included (`reason:'unshared'`), is memoized per **file id** in
`core/probeCache.js`; `forceCapture` re-probes — the way back in once the owner shares it.

## Direct URLs — the generic probe

`probeUrl` (`lib/probeUrl.js`, no browser, never throws) asks the host once — `HEAD`, with a ranged
one-byte `GET` for hosts that reject HEAD, following redirects — and weighs three pieces of evidence,
strongest first:

1. the `Content-Disposition` filename — the host naming the file. It beats the type: `L1.zip` under a
   sloppy `video/mp4` is still a definite no.
2. `Content-Type` — `text/html` and `application/pdf` are a definite no (a login wall, a share page, a syllabus).
3. the URL's own filename (the redirect target's first), as a **fallback only**: an SSO-walled
   `…/lecture.mp4` answers `200 text/html` with the login page, and `curl -L --fail` would save that
   as the video. The type vetoes the guess, which is why the URL is never read first.

All of it routes through the one table in `lib/fileMedia.js`, so a Drive link and a plain URL can
never disagree about what a `.mp4` is. An audio content type (a listed one) is the verdict when the name says nothing (`download.php`), and a name without an audio extension gets one from the type.

## Audio targets

Every audio resolve answers `media:'audio'` with one target shaped like an assignment file's: `{ name, tool:'fetch'|'curl', url, headers?, fromCache, filename }`. `filename` always carries a `SOURCE_AUDIO_EXTS` extension, which `server/` hands to the database as `?ext=`. A Moodle resource is `tool:'fetch'` on `/moodle/file/:id` (gated, like a material); a pasted, direct-url or Drive link is `tool:'curl'` on the plain URL (Drive: `uc?export=download&id=…&confirm=t`), or on `/moodle/file/:id` when the link lands on the Moodle host. A pasted link off the Moodle host is routed by its path extension first with no network call; only an extension-less one is probed (header-only: HEAD then a ranged GET, 4s each via `PASTED_PROBE_TIMEOUT_MS`, so a hung host costs up to ~8s) to spot audio; YouTube links and links that do not parse as a URL are never probed, and any other or unreadable verdict stays a `ytdlp` target as before. A link that is neither video nor audio keeps `link_not_a_video`.

A **certain** verdict — usable, a definite no, or a `404`/`410` (`reason:'missing'`: the host says
nothing is there) — memoizes under the normalized URL and a no answers `422`: `link_dead {url}` for
the missing one, else `link_not_a_video {source:'link', url, ext}`, whose `ext` is null for a web page.
An **uncertain** one — nothing answered (offline, DNS, TLS, the 15s timeout Node's `fetch` lacks by
default), a refusal that can pass (`403` wall, `429`, `5xx`), or bare `application/octet-stream` with
no name — is a plain `500` `link_probe_inconclusive {url}` "try again" and is **not cached**: a 422 disables the row for the session, which must not be the price
of one bad moment on the network.

A link on the Moodle host — or one whose redirects (followed by hand, each hop checked) end there —
is Moodle traffic: its probe runs under the gate, and a usable one
resolves to a path on auto that streams it (a video as a `curl` target, since yt-dlp has nothing to
add to one plain file), sized from the probe's own answer ([GATE.md](GATE.md#files)).

## Moodle files

Browserless: `/resolve` finds the university from the ref's `fileurl`, preflights it with the WS token,
and returns a `fetch` target whose url is `/moodle/file/<id>` on auto, which streams the bytes under
the Moodle lock ([GATE.md](GATE.md#files)) — a tracked job, so a material gets the same progress, retry
and `ref` grouping as a video. A missing token is `401`. A _dead_ one needs the one-byte preflight
`assertPluginfileReadable`, because pluginfile answers it with HTTP 200 + a JSON exception body that
`server/`'s job would save as the material ([MOODLE.md](MOODLE.md)). The target always says
`fromCache:true`: its id lives in auto's memory, so a failed fetch (an expired token, an auto restart)
is always worth `server/`'s one silent re-resolve.
