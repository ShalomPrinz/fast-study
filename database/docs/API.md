# API — HTTP contract

Every other service reaches disk through these routes, so response shapes and paths are a
cross-service contract: keep changes backward-compatible or flag the impact.

Each JSON reply's exact fields are declared in `database_replies.py`, which the window's types are generated from.

## Conventions

- Mutations return a bare `204 No Content`, or the failure envelope with a non-2xx status. Two answer
  with a body instead: `POST /…/materials` returns `200 {name}` with the filename it allocated, and
  `PUT /settings` returns `200` with the stored view.
  Reads return their payload directly (`{summaries: [...]}`, `{files: [...]}`, the tree array).
- **Every non-2xx body is `{error, code, params}`.** `error` is the English prose — developer-facing,
  and the client's fallback for a code it does not know; `code` names the failure; `params` is flat
  (string, number, boolean or null), never a sentence fragment, with `detail` reserved for text from
  outside this repo. The vocabulary is [ERROR-CODES.md](../../docs/ERROR-CODES.md).
- The code rides on the exception, not the route: `CodedError` in `fs/paths.py` (and its `ValueError`
  twin) carries `code` and `params` from the raise site through every frame in between. A route that
  catches an uncoded stdlib exception answers its own wrapper code with `params.detail = str(exc)`,
  so `code` is never absent.
- `?kind=lecture|recitation` addresses the two lecture families; it defaults to `lecture`.
- Bodies are raw bytes for file/video/summary writes, JSON for metadata routes.
- Every route that touches `DATA_ROOT` answers `409` `data_root_not_configured` while no data root is
  configured; the exceptions are the three settings routes, since the first-run wall depends on them,
  and `/health`, which the launcher polls before either exists. See [SETTINGS.md](SETTINGS.md).
- `423` `file_locked` `{file}` means another program holds the file open — a write or delete refused
  by a Windows sharing violation. Every route that writes or deletes a file raises it; see Write
  semantics.
- `400` `unsafe_path_segment` `{segment}` covers a `{name}` that could escape its directory, on every
  file route; see the trust model.
- `409` `name_taken` `{name}` refuses a create or rename onto a course/lecture that already exists,
  `name` being the sanitized folder that collided, not the typed name;
  a case-only rename (the same dir on NTFS) is not a collision.
- `409` `name_reserved` `{name}` refuses a lecture/recitation create, rename, `PUT /…/video` or
  `POST /…/materials` whose sanitized name is `overview`, `Recitations` or `Assignments`, in any case
  ([LAYOUT.md](LAYOUT.md#names)); the last two create the dir on demand, so they check too.
- `400` `merged_title_reserved` `{title}` refuses a merged write (`PUT …/pdf`, `…/markdown`, `…/summary/*`, `PATCH …/merged/meta`) whose sanitized title ends in `.summary` (it would collide with another merge's summary files) or equals `new` case-insensitively (it would collide with the frontend's create route `/course/:course/merged/new`); reads of an existing one still work.
- `404` `lecture_not_found` `{course, lecture}` answers a neutral write (`PUT /…/files/{name}`,
  `PUT /…/summary`) to a lecture dir that does not exist; nothing is written.
- `404` `course_not_found` `{course}` answers a course route, a lecture/recitation create, `PUT /…/video`, `POST /…/materials` or `POST /…/assignments/{name}/files`, whose course dir is gone (renamed away).
- A file that is not there answers `404` `file_not_found` `{file}` on the stream and `/path` routes.
  `HEAD` answers a bodyless `404` instead: absence is its normal answer, not a failure.

## Routes

| Method+Path                                                | Purpose                                                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| `GET    /health`                                           | launcher liveness; `200 {status: ok}` even with no data root configured   |
| `GET    /tree`                                             | full course tree; each course carries the resolved `lectures_only` bool; `video.mp4` entries carry `duration` (seconds; omitted when unknown) |
| `POST   /courses`                                          | create course (`{name}`, optional `{source_url}`); `200 {name}` with the sanitized folder name |
| `PATCH  /courses/{course}`                                 | rename course (`{name}`); `200 {name}` with the sanitized folder name; `423` if a file under it is open elsewhere |
| `PATCH  /courses/{course}/source_url`                      | set/clear source_url; empty or null clears                                |
| `PATCH  /courses/{course}/lectures_only`                   | pick/unpick as lectures-only (`{lectures_only}`, toggles `.lectures_only`); 404 if the course is missing; `400` `setting_must_be_boolean` on a non-bool |
| `POST   /courses/{course}/lectures`                        | create lecture/recitation (`{name}`); `200 {name}` with the sanitized folder name |
| `PATCH  /courses/{course}/lectures/{lecture}`              | rename lecture/recitation (`{name}`); `200 {name}` with the sanitized folder name; `423` if a file in it is open elsewhere |
| `PUT    /courses/{course}/lectures/{lecture}/done`         | mark studied (creates `.done`); idempotent `204`; 404 if the lecture is missing |
| `DELETE /courses/{course}/lectures/{lecture}/done`         | clear studied (removes `.done`); idempotent `204`; 404 if the lecture is missing |
| `POST   /courses/{course}/skipped`                         | body `{add?: [ref], remove?: [ref]}` (either optional, adds applied first so a ref in both ends removed); `200 {refs}` with the resulting set; idempotent, atomic, notifies only when the set changed; `404` `course_not_found`; `400` `bad_request_body` for a non-object body or a non-list / non-string / empty item |
| `PUT    /courses/{course}/lectures/{lecture}/video`        | upload `video.mp4`; optional `?source=` records the discovery ref as `videoSource` on the tree (replaced by every fresh PUT, cleared when absent); wipes derived artifacts, keeps materials and `.done`; `423` if one is open elsewhere |
| `GET    /courses/{course}/lectures/{lecture}/video/check` | preflight for the video `PUT` (`?kind=`): `204` when a fresh video could be placed now, else the coded refusal the PUT would give (`404` `course_not_found`, `409` `name_reserved`, `423` `file_locked` `{file}`); creates and writes nothing, a lecture not yet made is fine |
| `POST   /courses/{course}/lectures/{lecture}/video/import` | body `{path, mode: "copy"\|"move"}`: place the local `.mp4` at absolute `path` as `video.mp4` with the PUT's wipe; streams `application/x-ndjson`; see Write semantics |
| `PUT    /courses/{course}/lectures/{lecture}/audio`        | upload the original audio as `source_audio.<ext>` (`?ext=` required, one of `lib/materials`' source-audio list, any case, no dot; else `400` `audio_type_unsupported` `{ext}` before the body is read); optional `?source=` records `audioSource` (the marker is written on every placement, ref or not); same wipe, locks and `204` as the video `PUT`, and it removes `video.mp4` or an audio of another ext; no notify |
| `GET    /courses/{course}/lectures/{lecture}/audio/check` | preflight for the audio `PUT` (`?kind=`, optional `?ext=`): the video check plus `400` `audio_type_unsupported` for a given unsupported ext; replacing an existing source is not refused, the caller confirms with the user from the tree |
| `POST   /courses/{course}/lectures/{lecture}/audio/import` | body `{path, mode: "copy"\|"move"}`: place the local audio file at absolute `path` as `source_audio.<its ext>`; the video import's NDJSON stream, checks and wipe; a non-audio file is `400` `import_source_not_audio` `{file}`; an error line reads `audio_import_failed` `{file: "source_audio", detail}` |
| `GET    /courses/{course}/lectures/{lecture}/audio/path`  | `{path, ext}` of the original audio (`?kind=`); `404` `file_not_found` `{file: "source_audio"}`; `400` `file_read_failed`. Backend-only, see below |
| `POST   /courses/{course}/lectures/{lecture}/materials/{name}/source` | migration: move an audio or video material into the source slot (`video.mp4` for a video ext, `source_audio.<ext>` for audio) with a fresh source's wipe, dropping its `.materials.json` entry; `?replace=true` confirms the wipe, else `409` `source_exists` `{file}` (the existing source's name, else the first visible derived file or figure the wipe would erase, e.g. `transcript.txt`) and nothing is touched, so a lecture whose source was removed but has derived files, or an audio-sourced one, also asks; a lecture holding only hidden marker dotfiles (`.video_source.json`, `.audio_source.json`, ...) does not ask; `200 {file}` the slot's name, notifies `tree`; `400` `material_not_a_source` `{file, ext}`, `404` `file_not_found` (not a material) or `lecture_not_found`, `423` `file_locked`; see docs/MIGRATIONS.md |
| `GET    /courses/{course}/lectures/{lecture}/materials`    | `{materials: [...]}`, index-ordered; `[]` for an empty or missing lecture |
| `POST   /courses/{course}/lectures/{lecture}/materials`    | add a material, optional `?source=` and `?filename=` (original name; ext source, default `.pdf` when absent); a `filename` with no extension is refused `400` `material_extension_missing` `{file}`, one outside `lib/materials` `400` `material_type_unsupported` `{file, ext}`, both before the body is read; returns `{name}` with the allocated (or adopted) filename |
| `POST   /courses/{course}/lectures/{lecture}/materials/import` | body `{path, mode: "copy"\|"move"}`: take the local file at absolute `path` as the next material (type must be one `lib/materials` lists, so no `.mp4`), `filename` = its basename, no `source`; plain JSON `{name, originalKept}`, no progress stream (materials are small); the slot is reserved first (in memory, so a concurrent upload skips it), then a move renames the source straight to its final `material.N.ext` (never a hidden temp, so a crash leaves a visible material at worst missing its filename entry), else the file is copied via a hidden temp and the source deleted off the loop, best-effort: `originalKept` is true only when that delete failed (false for copy and a renamed move); creates a missing lecture dir, notifies `tree`; the filename sidecar write is strict, and a failure undoes the whole import (a moved source put back, else `import_source_stranded` `{kept}` naming the visible material) with `tree` notified only for the stranded case; refusals reuse the video import's `import_*` codes (`import_source_is_link` covers a `move` of a symlink too) plus `400` `material_type_unsupported` `{file, ext}` and `400` `material_extension_missing` `{file}` |
| `PATCH  /courses/{course}/lectures/{lecture}/materials/{name}` | body `{attach: bool}` sets the meta flag; `204`; `404` `file_not_found` for a non-material or absent name; `400` `bad_request_body` for another body; `500` `file_write_failed` if the sidecar can't be written |
| `PUT    /courses/{course}/lectures/{lecture}/summary-materials` | body `{materials: [str], sections?: [str]}` records what the current `summary.md` was built with (`sections`: the titles of the user's own sections); `204`; `404` if the lecture is missing; `400` `bad_request_body` for another body |
| `POST   /courses/{course}/assignments/{name}/files`        | raw body, `?filename=` (required), optional `?source=`; name sanitized for NTFS like folder names, then saved collision-free (`stem (2).ext`); returns `{assignment, name}` (effective folder and file names), then notifies; `400` `unsafe_path_segment` for a bad filename; a manifest write that still fails after retries removes the saved file and answers `423` `file_locked` (Windows sharing violation; its `file` is the hidden sidecar `.assignment_files.json`, usually held by an indexer or antivirus, not a file the user opened) or `400` `file_write_failed` |
| `PATCH  /courses/{course}/assignments/{name}`              | rename an assignment folder (`{name}`), files, sidecars and `.done` carried; `200 {name}` with the sanitized folder name, then notifies; `409` `name_taken` / `name_reserved`; `404` `lecture_not_found` if missing; `423` `folder_in_use` |
| `PUT    /courses/{course}/assignments/{name}/done`         | mark studied (creates `.done`); idempotent `204`, then notifies; `404` `lecture_not_found` if the assignment is missing |
| `DELETE /courses/{course}/assignments/{name}/done`         | clear studied (removes `.done`); idempotent `204`, then notifies; `404` `lecture_not_found` if the assignment is missing |
| `GET    /courses/{course}/assignments/{name}/files/{file}/path` | `{path}`, the absolute path; `404` `file_not_found`; `400` `unsafe_path_segment` for a dotfile |
| `GET    /courses/{course}/assignments/{name}/files/{file}` | the bytes, media type from `mimetypes.guess_type`; `404` `file_not_found` |
| `GET    /courses/{course}/assignments/{name}/files/{file}/text` | `{content}`, the file's Markdown transcription; `404` `file_not_found` while none; `400` `unsafe_path_segment` for a dotfile |
| `PUT    /courses/{course}/assignments/{name}/files/{file}/text` | raw utf-8 Markdown body; `204`, then notifies; `404` `file_not_found` for a file not in the manifest, `404` `lecture_not_found` for a missing assignment (never created); `423` `file_locked` |
| `PATCH  /courses/{course}/assignments/{name}/files/{file}` | body `{attach: bool}` (the send-to-Gemini switch); `204`, then notifies; `404` `file_not_found` for an absent file; `400` `bad_request_body` for another body |
| `PUT    /courses/{course}/assignments/{name}/lectures`     | body `{lectures: [{name, kind}]}` replaces the course-material selection; `204`, then notifies; `400` `bad_request_body` |
| `GET    /courses/{course}/assignments/{name}/docs/{doc}`   | `{content, hasOriginal}` for `doc` in `intuition`, `solution`; `404` `file_not_found` without the `.md` or for another doc |
| `PUT    /courses/{course}/assignments/{name}/docs/{doc}`   | write `{doc}.md` (raw utf-8) with the `PUT …/summary` snapshot rules, `?fresh=true` drops the snapshot; `204`, then notifies; `404` `lecture_not_found` if the assignment is missing |
| `DELETE /courses/{course}/assignments/{name}/docs/{doc}`   | restore from `original_{doc}.md`; `204`, then notifies |
| `GET\|PUT\|DELETE /courses/{course}/assignments/{name}/generated/{file}` | bytes of one `.generated/` file, `file` in `{doc}.pdf`, `{doc}.pdf_warning`, `{doc}.pdf_build.tex`, else `400` `unsafe_path_segment`; `404` `file_not_found` on GET; writes notify and `423` `file_locked`; deleting `{doc}.pdf` also drops `{doc}.pdf_warning` |
| `GET    /courses/{course}/assignments/{name}/generated/{file}/path` | `{path}`, absolute, for the launcher's open and reveal; `404` `file_not_found` |
| `POST   /courses/{course}/lectures/{lecture}/removed`      | delete intermediates (`{files}`, each `video.mp4` or `audio.mp3`); see Write semantics |
| `PUT    /courses/{course}/lectures/{lecture}/files/{name}` | write one file, body streamed to a hidden temp, then replaces the file; a failed upload leaves the old file untouched; neutral; `404` if the lecture is missing; `423` if it is open in another program |
| `HEAD   /courses/{course}/lectures/{lecture}/files/{name}` | 200 if present, else 404                                                  |
| `GET    /courses/{course}/lectures/{lecture}/files/{name}` | stream one file                                                           |
| `GET    /courses/{course}/lectures/{lecture}/files/{name}/path` | `{path}`, the absolute on-disk path; 404 if absent                   |
| `GET    /courses/{course}/lectures/{lecture}/video/path`  | `{path}`, `video.mp4`'s absolute path (`?kind=`); `404` `file_not_found` `{file}`; `400` `file_read_failed`. Backend-only, see below |
| `DELETE /courses/{course}/lectures/{lecture}/files/{name}` | delete one file; `423` if it is open in another program                   |
| `PUT    /courses/{course}/lectures/{lecture}/figures/{name}` | write one summary figure (raw body); `name` must be `fig<N>.<pdf\|png\|jpg\|jpeg\|gif>`, else `400` `figure_name_invalid` `{name}`; creates `figures/` on demand, never the lecture (`404` `lecture_not_found`); neutral, no notify; `423` if locked |
| `GET    /courses/{course}/lectures/{lecture}/figures/{name}` | the bytes, media type from `mimetypes.guess_type`; `400` `figure_name_invalid`; `404` `file_not_found` |
| `GET    /courses/{course}/lectures/{lecture}/figures`      | `{figures: [name, …]}` in natural order (`fig2` before `fig10`); `[]` for a missing lecture or folder |
| `DELETE /courses/{course}/lectures/{lecture}/figures`      | clear every figure and the folder; idempotent `204`; `404` `lecture_not_found`; all-or-nothing on locks (`423`) |
| `GET    /courses/{course}/lectures/{lecture}/summary`      | `{content, hasOriginal}`                                                  |
| `PUT    /courses/{course}/lectures/{lecture}/summary`      | write `summary.md` (raw utf-8); `?fresh=true` drops the snapshot and `.summary_materials.json`; `404` if the lecture is missing |
| `DELETE /courses/{course}/lectures/{lecture}/summary`      | revert to `original_summary.md`                                           |
| `GET    /courses/{course}/summaries`                       | every non-empty summary in a course; 404 if the course is missing         |
| `PUT    /courses/{course}/overview/files/{name}`           | write a course-level file; 404 if the course is missing; `423` if it is open in another program |
| `GET    /courses/{course}/overview/files`                  | list overview files                                                       |
| `GET    /courses/{course}/overview/files/{name}`           | stream a course-level file                                                |
| `GET    /courses/{course}/overview/files/{name}/path`      | `{path}`, the absolute on-disk path; 404 if absent                        |
| `GET    /courses/{course}/overview/meta`                   | `{meta}` (`{}` when absent)                                               |
| `PATCH  /courses/{course}/overview/meta`                   | merge one slug's entry (`{slug, entry}`)                                  |
| `GET    /courses/{course}/headings`                        | `{headings: {"lecture:<name>"\|"recitation:<name>": text}}`, each item's first `summary.md` line starting `#` (hashes and whitespace stripped); items with no summary, no such line, an empty heading or undecodable bytes are omitted; `404` `course_not_found`; read-only, no notify |
| `GET    /courses/{course}/merged`                          | `{merged: [item, …]}` newest first by `created_at`; only entries whose `{name}.pdf` exists; `404` `course_not_found` |
| `GET    /courses/{course}/merged/{title}`                  | `{name, entry}`: the sanitized name and the item, `entry` null with no meta entry or no pdf; `400` for an unsanitizable title |
| `PUT    /courses/{course}/merged/{title}/pdf`              | write `merged/{name}.pdf` (raw body), creating `merged/`; `404` course; `400` `merged_title_reserved`; `423` if locked; notifies |
| `PATCH  /courses/{course}/merged/meta`                     | `{title, entry}`: set the entry under `safe_name(title.strip())`, replacing it wholly; `204`; `400` `merged_title_reserved`; notifies |
| `GET    /courses/{course}/merged/{title}/pdf`              | stream the pdf (`application/pdf`); `404` `file_not_found`                |
| `GET    /courses/{course}/merged/{title}/pdf/path`         | `{path}`, the absolute on-disk path; `404` if absent                      |
| `PUT/GET /courses/{course}/merged/{title}/markdown`        | the merge's joined-Markdown snapshot (`merged/{name}.md`, raw body); GET `404` `file_not_found` for an old merge; PUT notifies, `400` `merged_title_reserved` |
| `PUT/GET /courses/{course}/merged/{title}/summary/markdown` | the summary md (`{name}.summary.md`); same semantics, incl. `400` `merged_title_reserved` on PUT                     |
| `PUT/GET /courses/{course}/merged/{title}/summary/pdf`     | the summary pdf (`{name}.summary.pdf`); PUT notifies `tree` (`400` `merged_title_reserved`); GET streams `application/pdf`, `404` `file_not_found` |
| `GET    /courses/{course}/merged/{title}/summary/pdf/path` | `{path}`, the summary pdf's absolute path; `404` if absent                |
| `PUT/GET /courses/{course}/merged/{title}/summary/warning` | the summary pdf's LaTeX warning text (`{name}.summary.pdf_warning`, raw body, empty allowed); GET `text/plain`; PUT `400` `merged_title_reserved` |
| `GET    /settings`                                         | the browser-dev settings store; API keys report set/unset only            |
| `PUT    /settings`                                         | merge a partial settings object into the repo-root `.env`                 |
| `GET    /summary-prompt`, `GET /courses/{course}/summary-prompt` | `{settings}`: what the user changed in the summary prompt for every course / for this one, `{}` when nothing; opaque here, only the backend calls it; `423`/`500` when the file is locked or cannot be read, `{}` when it is not valid JSON ([LAYOUT.md](LAYOUT.md#dotfiles)) |
| `PUT    /summary-prompt`, `PUT /courses/{course}/summary-prompt` | body `{settings: {...}}` replaces it whole (`{}` removes the file); `204`, notifies `settings`; `400` `bad_request_body` for another body; `404` `course_not_found` |
| `GET    /course_structure`                                 | `{course_structure}`, the live mode `/tree` resolves against — never null, unlike `/settings`' `.env` view |
| `POST   /settings/data-root/probe`                         | judge a candidate `{data_root}` without creating anything; `200` `{path}`, `422` coded |
| `POST   /config`                                           | apply `{data_root, error_reports, course_structure}` to the running process |
| `GET    /events`                                           | SSE stream of `notify` events                                             |
| `POST   /notify`                                           | broadcast a `notify` event; optional body `{topics}` is relayed ([EVENTS](EVENTS.md)) |

Which routes broadcast a `notify`, and with which topics, is in [EVENTS.md](EVENTS.md).

## Write semantics

The two file-write paths differ on purpose, and confusing them destroys data:

- **`PUT /…/video`** is the downloader's fresh-source path. It erases every predefined file plus
  `original_summary.md`, the partial-transcript meta, both pdf dotfiles, `.figures_pending` and the `figures/` folder — they all belong to
  the _old_ video. Materials stay: they are attached, not derived. The wipe is all-or-nothing: the whole set is probed for locks first, so one
  file open in a viewer answers `423` with the lecture untouched rather than half-wiped.
  It creates the lecture dir on demand (the downloader uploads to brand-new lectures) but never the course: a missing one is `404` `course_not_found`.
  The body streams to disk, never held whole: chunks go off the event loop into a hidden `.video.<random>.tmp` staged in `DATA_ROOT` (so an unfinished upload never creates a lecture dir and a course rename mid-stream cannot strand it), and only after the last one is the lecture dir made, the wipe run and the temp renamed to `video.mp4` (the temp is first renamed into the lecture dir as a hidden staging file, or copied there on `EXDEV` such as a course that is a link to another volume, before the wipe, so a failure keeps the old video and the final rename cannot fail; a failure removing the source temp afterwards is logged and retried once by the handler, never fails the upload). The reserved-name and missing-course checks run before the first body byte; locks are decided only by the wipe's probe after the body, since one can clear during a long download; a refusal, a failure to create or open the staging temp, or a chunk write that fails mid-body, first reads and discards the rest of the body, because closing with it unread resets the connection and loses the coded reply (a client disconnect is not drained). The downloader and the frontend's browser upload call `GET …/video/check` first so a refusal never costs a download; the probe after the body stays for a lock that appears mid-download. A client that disconnects mid-body leaves the old video and every derived file untouched and the temp removed; a `.video.*.tmp` left by a killed process directly in the `DATA_ROOT` root is deleted when the service starts (never from `POST /config`, which could race a live upload; a root set there is swept on the next launch; never in lecture dirs, where an import may have stranded the user's own source under that name).
- **`PUT /…/files/{name}`** is neutral. The body streams to disk in chunks off the event loop, never held whole (a whole-body `audio.mp3` is 30-100 MB), into a unique hidden `.upload.<random>.tmp` beside the target, and only after the last chunk is it `os.replace`d over the target, so a failed or disconnected body leaves the old file untouched and the temp is removed (a failed unlink is logged; a temp stranded by a hard kill or a lecture renamed mid-body is swept at startup, from every lecture and recitation dir). If the replace is denied (Windows: a `GET` or another program holds the target) the upload fails at once, no retry and no in-place copy (which could lose the old file): a sharing violation answers `423` `file_locked`, after the body, and the old file stays. It never creates the lecture dir (`404` `lecture_not_found`); the name check and the lecture-dir check happen before the body is read, and a refusal, or a chunk write that fails mid-body (ENOSPC/EIO), discards the rest of the body so the coded `file_write_failed` reply is not lost (a client disconnect is not drained).
- **`POST /…/video/import`** shares the PUT's checks and wipe (`check_video_target`, `make_lecture_dir(d, True)`, `wipe_for_new_video`) but copies in chunks off the event loop into a unique hidden `.video.<random>.tmp` (`place_source` wipes, then renames it), so a failure or a client abort before the wipe deletes the temp and leaves the source and the old video untouched. The worker starts when the response is built, not when the client first reads it, so even a client gone before the first line releases the claim (the import then runs to its end). A failure or abort into a lecture folder this import created also removes that folder if still empty, so no ghost row stays; a `PUT …/video`, another import or `create_lecture` that touched the folder meanwhile adopts it, and it is kept. Once the wipe has started (after the lock probe passed) the old video is gone and a later failure, such as an unlink error, can leave the lecture without one: that is rare, and `tree` is notified on any outcome once the wipe began, so the UI is never stale. `move` first tries a same-volume rename of the source into the temp (the stream then holds only the final progress line) and puts it back if placement fails (if even that fails, the file stays in the lecture dir under its temp name, is deleted by no import or wipe (only deleting the lecture removes it), and the error line is `import_source_stranded` `{kept}` with that name); otherwise it copies, then unlinks the source, and a failed unlink still succeeds with `originalKept: true`. It writes no `.video_source.json` and tags `tree` itself, from the worker's completion, so a client abort cannot skip it. The preparation (source stat, target checks) runs in the threadpool too, since a source read can hang on a macOS privacy prompt and must not freeze other routes. Everything decidable before a byte moves answers a plain coded HTTP error before the stream starts (`400` for the codes below and `bad_request_body`, `409` `name_reserved`, `404` `course_not_found`, `423` `file_locked`); once streaming (status `200`) only a copy or placement failure remains, as an error line. Lines: `{"copied": n, "total": n}` (at most four a second, plus one unthrottled `copied == total` line sent right before placement, on the copy and the rename path alike: the cut-off is the worker's last `cancelled` check, just before the line is queued: a cancel arriving while the line is in flight is ignored, the video lands and `tree` is notified; an earlier cancel deletes the temp on the copy path and puts the source back on the rename path), then exactly one of `{"done": true, "originalKept": bool}` or `{"error": {code, params, message}}` (`video_import_failed` `{file: "video.mp4", detail}`, or a coded error from the placement such as `file_locked`). Codes, all `400` with `{file}` the source's file name only unless noted: `import_source_missing` (absent or not absolute), `import_source_not_a_file`, `import_source_not_mp4` (the path or its resolved symlink target does not end in `.mp4`, case-insensitive), `import_source_unreadable`, `import_source_is_target` (the source already is this lecture's `video.mp4`), `import_source_is_link` (a `move` of a symlink, which would take the linked file and leave the link dangling; `copy` follows the link), `import_mode_unknown` `{mode}`. A source path never appears in params, messages or logs, because the Sentry scrubber only redacts `DATA_ROOT` paths.
- **Source uploads:** `PUT …/audio` and `POST …/audio/import` share the video's code path (`_put_source`, `place_source`, `prepare_import`), so wipe, locks, temp staging and cancel behave identically; after placement any material byte-identical to the new source is deleted (migration, docs/MIGRATIONS.md).
- **Security of `POST /…/video/import` (and the audio one, for its audio types):** it reads, and with `move` may delete, any `.mp4` path the caller names; that is acceptable only because `X-FastStudy-Secret` gates every route in the packaged app, and the `.mp4` check stays strict.
- **`POST /…/skipped`** runs on the event loop with no `await` between read and write, so concurrent batches (server auto-skip, frontend Skip all) never lose refs. Sidecar: [LAYOUT.md](LAYOUT.md#dotfiles).
- **`PUT /…/video`'s `?source=`** replaces the old ref: the old sidecar is dropped in the wipe (strictly, lock probe included), then the new one is written after the bytes best-effort. A failed write is logged and the upload still succeeds, leaving no ref, never the previous video's. It does not notify (the uploader tells the backend, whose run notifies).
- **`POST /…/materials`** appends an attached file (a `lib/materials` type), allocating its name server-side (see
  [LAYOUT.md](LAYOUT.md#materials)) and returning it. An optional `?source=` records the opaque download source,
  echoed as `source` on the entry, and `?filename=` is echoed as `filename`; a byte-identical source-less material is adopted instead of duplicated. Like the video upload, it creates the lecture dir on demand, never the course. Callers that already know
  the exact filename keep using `PUT /…/files/{name}`; delete/get/head go through the files
  routes unchanged. `GET /…/materials` returns the same entries the tree inlines, so a caller
  needing one lecture's materials doesn't pull the whole tree; a missing lecture yields `[]`
  rather than 404, matching how the tree degrades.
- **`PUT /…/files/{name}`** is the backend pipeline's path (`audio.mp3`, `transcript.txt`,
  `summary.pdf`, `drive_url.txt`, …). It is strictly neutral; wiping here would erase earlier
  outputs of the run in progress. It never creates the lecture dir: a step finishing after its
  lecture was deleted or renamed answers `404` `lecture_not_found` instead of resurrecting a ghost.
- **`POST /…/removed`** is the auto-remove path: body `{files: [...]}`, `204` on success. A name other
  than `video.mp4`/`audio.mp3` is `400` `file_not_removable` `{file}` with nothing touched; a non-list
  body is `400` `bad_request_body`; a missing lecture is `404` `lecture_not_found`. Like the video wipe it
  probes every present file first, so one open elsewhere answers `423` `file_locked` with nothing
  deleted. Any other failed unlink is `400` `file_delete_failed` naming that file. An absent file is not
  an error, so a repeat is a no-op. The route keeps no record: the tree's `removed` field is derived from
  the files on disk ([LAYOUT.md](LAYOUT.md#removed-intermediates)).

Small writes (`write_bytes`) are in place and `GET` streams with `FileResponse`, which sends the stat'd size as Content-Length. A `GET` overlapping a write gets a short body: uvicorn logs "Response content shorter than Content-Length" and drops the connection (clients see a reset). Accepted: in the app a reader rarely overlaps (the backend notifies only after the `PUT` completes, the PDF URL is cache-busted by mtime), so the worst case is a preview that fails until the next render (on Windows a backend `PUT …/files` overlapping a streaming `GET` instead fails `423` `file_locked`). `PUT …/files/{name}` stages a temp and replaces; when Windows denies the replace it fails `file_locked` and keeps the old file. A client polling a file during a write must treat a dropped read like a `404`: not ready yet.

Every route that writes or deletes a file answers `423 Locked` when Windows refuses the operation
because another process holds the file open — a native PDF viewer left open on `summary.pdf` is the
everyday cause, since the app opens PDFs in the user's own registered app. The `{error}` text names
the file and the fix, and the backend passes it straight through into the pipeline step error — a hop
that loses the status, so `file_locked` is what survives it. It carries `{file}` even though today's
sentence already names the file, so the client can gain the filename without a contract change.

Detecting it takes two checks, because the two ways to reach the filesystem report a lock
differently. `os.unlink`/`os.replace` go through Win32 and carry `winerror`
(`ERROR_SHARING_VIOLATION` 32 / `ERROR_LOCK_VIOLATION` 33). `open()`/`write_bytes()` go through the
CRT, which sets `errno=EACCES` and leaves `winerror` unset — indistinguishable from a real denial
until the alternatives are excluded, so on Windows an `EACCES` naming an existing, writable regular
file counts as a lock too. A denied `os.replace` over a held target arrives as `winerror` 5
(`EACCES`) and is judged by the same stat check, on the target, not the temp source. Everything else stays a `400`: POSIX has no mandatory locking, and a
read-only file, or a directory outside the folder-rename case below, is a genuine permissions
problem that mislabelling would send the user chasing the wrong thing.

Renaming a course or lecture folder is the one exception: on Windows it fails with `winerror` 5
(`ERROR_ACCESS_DENIED`) whenever any file beneath it, at any depth, is open — even one shared for
read/write/delete, so no pre-probe of the files catches it. The rename routes answer `423`
`folder_in_use` `{name}` for exactly that case and leave every other `PermissionError` a `400`.

`DELETE /…/files/summary.md` additionally drops `.summary_materials.json` and `.figures_pending` (the backend writes and deletes that empty marker with plain `PUT`/`DELETE /…/files/.figures_pending`; the tree reports it as `figuresPending`); `GET /…/files/{name}` (and the overview twin) takes its media type from `mimetypes.guess_type`. `DELETE /…/files/summary.pdf` additionally drops `.pdf_warning`. `crud.delete_file` is the single
chokepoint for that rule — a warning describes THIS pdf and cannot outlive it — so backend
teardown, frontend deletes, and re-render resets all get it without repeating the logic.

Merged PDFs (`overview/merged/`, see OVERVIEW.md) have no delete route either. A title is percent-encoded
into the URL path; one containing `/` cannot be addressed (the router answers an uncoded `404`).

There is deliberately **no delete route for overview files**. Adding one must drop the pdf's
`.{slug}.pdf_warning` the same way.

The two `GET /…/files/{name}/path` routes hand back the absolute on-disk path instead of bytes, so
the Electron launcher can `shell.openPath` a file in the user's own registered app without
re-deriving the layout this service owns. The name is validated first — `shell.openPath` _launches_
what it is given, so an unchecked `..\` or `C:\…` would be an open-any-file primitive.

## In-place video read (deliberate exception)

`GET /…/video/path` (and `GET /…/audio/path` for the original audio) lets the backend's ffmpeg read `video.mp4` where it lies. A semester is hundreds of
0.5-2 GB videos, and streaming each through HTTP into backend RAM and a temp dir cost a 1-2 GB spike plus a
second full SSD write per Extract Audio run. The backend still holds no path convention (this service computes
the path); it only reads, and relies on every service sharing one machine. The exception is `video.mp4` and the original audio,
read-only: the backend uses only these dedicated routes (the generic `GET /…/files/{name}/path` serves the launcher's open/reveal). On Windows, while ffmpeg holds the
file open, a lecture rename fails as `folder_in_use`, and a replace, re-download or delete of `video.mp4` or the original audio as `file_locked`.

## Summary editing

`PUT /…/summary` renames the existing `summary.md` to `original_summary.md` on the _first_ edit
only, so the pipeline's untouched output stays recoverable however many times the user edits.
`hasOriginal` drives the revert affordance; `DELETE` restores and removes the original.

`?fresh=true` is the pipeline's write of new AI output: it deletes any `original_summary.md` and
writes without snapshotting, since a snapshot of the replaced summary would make restore bring that
back. Both files are probed for locks first, so a `423` leaves the snapshot in place. Like the files
route, it never creates the lecture dir.

Summary writes never go through the generic files route — that would skip the snapshot.

## Summary figures

`figures/` under a lecture or recitation dir holds the crops the backend's summarize step links from
`summary.md` as `![caption](figures/fig1.pdf)`. The backend calls `DELETE …/figures` before writing a
fresh set; the database's own `PUT …/summary?fresh=true` does not touch them. Only the video `PUT`
wipes them (in the same lock-probed all-or-nothing set). They are not a tree row, a material or a
predefined file, and `Restore original` leaves them alone.

## No outbound calls

This service calls nobody (root `CLAUDE.md`). Whoever uploads a video reports it to the backend
itself: "a video arrived, so run the pipeline" is backend policy (`AUTO_RUN`), not the store's.

## Settings

The settings store is the repo-root `.env` rather than anything under `DATA_ROOT`; its fields,
merge semantics and `DATA_ROOT` validation live in [SETTINGS.md](SETTINGS.md).

| Route           | Answers                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `GET /settings` | `200` with every field, `null` when unset; `500` `settings_store_io_failed` if the store is unreadable   |
| `PUT /settings` | `200` with the same shape; `400` on a rejected value                                                     |
| `POST /config`  | `204`, clearing the unconfigured state; `400` on a data root that is relative, not a dir, or unwritable, or a non-boolean `error_reports` (`setting_must_be_boolean`), or a `course_structure` off the list (`setting_invalid_choice`) |
| `POST /settings/data-root/probe` | `200` `{path}`; `422` `data_root_*` coded failure; `400` `bad_request_body` without `data_root` |

A rejected value names which rule it broke: `setting_must_be_string`, `setting_must_be_boolean`,
`setting_must_be_integer`, `setting_may_not_contain_quotes` and `unknown_setting` all carry `{field}`,
and the data root's own four are `data_root_empty`, `data_root_not_absolute`,
`data_root_not_a_directory` and `data_root_not_writable` (the last three carry `{path}`).

## Access logging

[`lib/logging`](../../lib/logging/CLAUDE.md)'s `setup_logging()`, called at `database_main.py`
import. The lines it drops — every `HEAD`, `OPTIONS` and 2xx `GET` — are here the frontend's
existence probes, CORS preflights and tree reads; failing GETs and every write are logged.

## Trust model

Localhost only, and loopback is not itself a defence: when `FASTSTUDY_SECRET` is set, the launch
secret is what keeps another local process or page off the API. The check and its rules — header or
`?secret=`, the `/health` exemption, the `401` shapes — are
[`lib/runtime`](../../lib/runtime/CLAUDE.md)'s `install_secret_check`, installed before
`CORSMiddleware` so a `401` carries CORS headers.

CORS allows `http://localhost:5173` (browser dev) and `app://bundle` (the packaged frontend, matched
verbatim — root `CLAUDE.md`), plus any `http://localhost:<port>` in dev (no `FASTSTUDY_SECRET`) so
parallel dev stacks work; the backend and downloader call server-to-server and need no entry.

Every caller-supplied file name goes through `check_safe_segment` before it is joined onto a
resolved directory, on every resolver and mutator, answering `400`. It matters most on the `/path`
routes, whose answer the launcher hands to `shell.openPath`, but a write or delete is the same
primitive. Course and lecture names need no separate guard: `safe_name()` drops separators.
