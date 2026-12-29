# Driving failures

The fakes take a mode, so the quota and outage flows need no real quota:

```bash
P=$(node .claude/harness/hb.mjs url providers); S=$(node .claude/harness/hb.mjs url site)
curl -s $P/control -d '{"gemini":"429"}'   # every call; `429min` is Gemini's per-minute quota; groq: ok | 429 | 500 | empty
curl -s $P/control -d '{"gemini":"invalidkey"}'  # gemini also: invalidkey
curl -s $P/control -d '{"gemini":"503"}'  # overloaded UNAVAILABLE on every model
curl -s $P/control -d '{"gemini":{"mode":"503","model":"gemini-3.8-flash"}}'  # only that model; a fallback to another succeeds
curl -s $P/control -d '{"gemini":{"mode":"504","match":"hb-fail/שיעור 2","times":1}}'  # transient: 504 timeout, `reset` drops the connection, `503`/`429min` too; the first `times` calls fail
curl -s $P/control -d '{"gemini":{"mode":"429","match":"hb-fail/שיעור 4","times":1}}'
curl -s $P/control -d '{"groq":{"mode":"slow","ms":20000,"match":"hb-pipeline/שיעור 4"}}'  # held, then ok
curl -s $P/control -d '{"reset":true}'     # every provider back to ok
curl -s $S/control -d '{"mode":"blocked"}' # ok | blocked | blocked_ws | radware | invalidtoken | not_moodle | mobile_service_off | missing_function | downloads_disabled | no_enrol_function
curl -s $S/control -d '{"solve":true}'     # radware: the open captcha page solves itself
curl -s $S/control -d '{"revoke":true}'    # radware: every clearance stale, an unused solve disarmed
curl -s $S/control -d '{"downloadMs":60000}' # how long each download takes (3000)
curl -s $S/control -d '{"hold":true}'      # park every Moodle-host request until {"hold":false}
curl -s $S/control -d '{"fault":{"match":"pluginfile.php/","status":502,"times":1}}'  # any route; `match` is a substring of the path or the Moodle `wsfunction`
curl -s $S/control -d '{"fault":{"match":"core_course_get_contents","status":200,"body":"<html>wall</html>"}}'  # `body` goes out as text/html; no `times` = every request
curl -s $S/control -d '{"clearFaults":true}'  # drop the fault rules alone
curl -s "$S/hits?match=pluginfile&since=0"  # every request the site served: seq, at, method, host, path, wsfunction, status (null while in flight, "aborted" when the socket closed before the answer finished)
curl -s $S/control -d '{"reset":true}'     # mode ok, 3000 ms, hold off, revoked, every /die/ re-armed, faults and the log cleared
```

Fault rules apply before routing to every site request except `/control`, `/health`, `/hits` and `/tool`; several coexist, the first match answers, and `times` counts the requests that got the fault. A HEAD or `bytes=0-0` probe never matches or spends a `times`, as for `/deny/`. A rule without `body` answers JSON `{"error":"harness fault"}`. `/hits` keeps the last 500 requests (`since` is the last `seq` seen, non-numeric answers 400; `match` also tests the host; the captcha page's `/harness/solved` polling is not logged), so a resend's count and timing read from `at`.

The four modes after `invalidtoken` are a site auto/ must refuse. `not_moodle` answers the probe's
`service-nologin.php` with a 404 page and `mobile_service_off` with `enablemobilewebservice: 0` — the
pre-login probe (the settings field) says `unsupported`. `missing_function` drops
`core_course_get_contents` from site info and `downloads_disabled` sets `downloadfiles: 0`, which only
the post-login check reads — Settings → University account → Connect shows its refusal. `no_enrol_function`
drops `core_enrol_get_users_courses`: the site still connects, and the next Connect saves the course
picker as unavailable, so Downloads offers only the paste input. An unknown mode is answered 400.

The shim also serves every `*.example` host, for a University "Other…" name (`exampleSite` in `fakes/site-control.mjs`): `notmoodle.example` answers 404 to everything, any other `*.example` host answers as Moodle, its `service-nologin.php` reporting that host's own origin as `wwwroot` and `launchurl`.

A provider's rule is `{mode, match, times, model}` (`model` only with Gemini `503`); a bare string is `{mode}`, every call. Nothing the
SDKs send names the lecture, so the shim stamps each call a pipeline step or an overview makes with
an `x-harness-lecture` header — its path, `course/lecture` or `course/Recitations/name`, or the
course alone for an overview — and `match` hits when its whole segments appear there: `hb-fail`
is that course, `שיעור 4` that name in any course, never `שיעור 40`. A key probe carries no path,
so only an untargeted rule reaches it. `times` counts the calls the rule failed (one per Groq
chunk, one per Gemini request) and puts the provider back to `ok` at zero. A mode applies where it
means something: `429` and `empty` to transcription and generation, `429min` and `503` to generation alone (the real 503 `UNAVAILABLE` body),
`504` (the real `DEADLINE_EXCEEDED` body) and `reset` (the socket destroyed, no response) to generation alone, `500` to both and to the key probe, `invalidkey` to every Gemini route — the real 400 `API_KEY_INVALID` body, so the first
upload of a run is what fails. `slow`, on transcription and generation, holds each matched call
`ms` and then answers as `ok` — sooner if a `/control` sets that provider's rule or resets — a step that stays in flight long enough to cancel, rename, reload or
queue behind; Groq is held once per chunk, so a lecture's step takes `ms` × its chunks. The shim cuts
transcribe's chunks to 8 s overlapping by 2 s, so the 20 s fixture video transcribes in several chunks, as a
real lecture does in many. The Drive
upload is an in-process fake in the backend, outside `/control`, so it has no `slow`. An unknown
mode or field is answered 400. `/health` shows each rule
and `hb state` diffs it field by field.

Any key containing `bad` gets 401 on every route whatever the mode — what Groq sends for an unknown
key; type one into the settings screen for the rejected-key path.

Each fake's fields set only themselves; `hb reseed` sends both resets, and the providers' also
restarts the fake transcript at its first paragraph. `downloadMs` is read by the
fake tool as each download starts, so a slow download for "reload mid-download" needs no restart.

The account is enrolled in four courses (`core_enrol_get_users_courses`): the fake course, a bilingual
one (shortname `868922001`, a multilang `fullname` the fake reduces to `moodlewssettinglang` when
`moodlewssettingfilter=true`), one ended (`enddate` a year ago) and one hidden, so Downloads' course
picker shows two current courses and two under "Show past courses". `core_course_get_contents` answers the fake course's rows for any enrolled
id and `invalidrecord` for any other, so a pasted unknown id reads as not accessible.

Every module carries Moodle's unix-seconds `timemodified` (each `contents[]` entry, each file of a multi-file resource; `contentsinfo.lastmodified` on the content-less videostream and on resources), ascending in listing order from 2026-02-22, so Downloads rows show a last-modified time. Zoom links in a section summary are not modules and have none.

The fake course has a row per failure, each a URL switch (titles in `FAILURE_ROWS`, `lib/env.mjs`;
the self-check proves all three are listed):

- `/gone/` — the site answers 404, so the resolve probe calls the link dead before any download.
- `/deny/` — probes as a video, then the download fails 403. auto streams a Moodle-host file through
  `/moodle/file/<id>`, which the fake curl fetches for real, so the site plants this on the GET auto
  makes (a HEAD or `bytes=0-0` probe passes); the fake curl exits 22 on it under `--fail`. The 403 is
  a plain upstream answer `/moodle/file` passes through with the site's body, so no `X-FastStudy-Error`:
  the dump holds only the status and server takes its status-only branch. A proxied capture always
  counts as cached, so the 403 drives the downloader's one silent re-resolve, which fails again
  "authentication failed" (logged `♻️` in `downloader-server.log`).
- `/die/` — the site drops the download halfway the first time per path, until a reset; the
  downloader's own silent re-fetch (logged `♻️`) succeeds, so the row lands.
- `/cut/` — the fake curl or yt-dlp drops the transfer halfway every time (curl exit 18, the partial
  body already written); the site probes it as a video. Not a seeded row and no spec: the downloader's unit tests own the abort on a cut stream.

## Materials, assignments and Gemini uploads

Section `חומרי עזר` holds `resource` rows of every type, each served by `/pluginfile.php/.../<filename>`
with its real mime type (`lib/course-files.mjs`; setup builds the bytes under `fixtures/`, none committed):
`סיכום שיעור 1` and `דפי תרגול` (PDFs), `lecture3-slides.pptx` (a minimal valid pptx, via `lib/zip.mjs`),
`diagram.png`, `code-samples.zip`, `big-appendix.pdf` (11 MB, over Gemini's 10 MB limit, generated at setup)
and `lecture3-audio.mp3`, which auto lists under Audio as a lecture source, never as a material.

The harness does not duplicate a file whose owner already has it: `setup.mjs` copies it from the owner into the stack's fixtures (the `econ-slides` decks come from `backend/tests/fixtures/`).

`mod_assign_get_assignments` lists `תרגיל בית 1` (a PDF and a `.py`) in section `חומרי עזר` and
`תרגיל בית 2` (a PDF) in section `תרגולים`; each `cmid` is the id of a bare `assign` module in that
section's contents, so auto's `/list` gives them `media: 'assignment'` with the matching `section`.

The fake Gemini records each Files API upload as `{mimeType, size, lecture}`: the mime type the backend
declared and the bytes it sent. `GET $(hb url providers)/uploads` returns `{uploads: [...]}` in order;
specs call `geminiUploads()` from `e2e/fixtures.mjs`. `/control {"reset":true}` (so `reset()`) clears it.
`GET $(hb url providers)/generate-models` returns `{models: [...]}`: the model of every `generateContent` call in order, failed ones included (`reset` clears it).
`GET $(hb url providers)/summary-prompts` returns `{prompts: [...]}`: the whole prompt of every answered summary request (a lecture's, a materials-only one's, a merge's, a test summary's) in order, recognised by the first line of the backend's instructions file (`fakes/summary-calls.mjs`; `reset` clears it).

An assignment doc's `generateContent` (its last text part starts with the first line of the backend's `assignment_intuition.md` / `assignment_solution.md`, read from `backend/assets/instructions`) answers `fixtures/assignment-intuition.md` / `assignment-solution.md` (short Hebrew, a formula and a callout) instead of the summary, and is recorded as `{doc, files, summaries}` — the attached files' mime types (an Office file's extracted text is uploaded as `text/plain`) and each `<lecture kind title>` summary part. `GET $(hb url providers)/assignment-calls` returns `{calls: [...]}` in order (answered calls only; `reset` clears it). The shim stamps an assignment's calls `course/Assignments/name`, so `{"gemini":{"mode":"500","match":"Assignments"}}` fails them alone and a lecture-targeted rule never reaches them. Matching and recording live in `fakes/assignment-calls.mjs`.

## Summary figures

With `SUMMARY_FIGURES` on, the fake Gemini answers a summary call carrying `FILE …`/`PICTURE …` label parts with the fixture summary plus standalone figure lines naming the materials as attached: each PDF's `#page=1` and `#page=2`, then the first PPTX picture. The box call (its first text part is `figure_boxes.md`) gets `found` for every `Figure <id>:` at the graph box of `econ-slides` page <id> (`fakes/figure-calls.mjs`). `econ-slides.pdf` and `.pptx` are the backend's test decks (`backend/tests/fixtures/`), copied to the stack's fixtures on setup; `hb set SUMMARY_FIGURES=true` turns the feature on.

## Inspecting a PDF

The box has no `pdftotext` or `pdftoppm`. PyMuPDF is a backend test extra and pypdfium2 a runtime dependency (CI syncs only the latter); read text and render
pages through the backend's environment, adding `--extra test` for `fitz`:

```bash
cd backend && uv run --extra test python -c "import fitz, sys; d = fitz.open(sys.argv[1]); print(d[0].get_text())" FILE.pdf
cd backend && uv run --extra test python -c "import fitz, sys; fitz.open(sys.argv[1])[0].get_pixmap(dpi=110).save(sys.argv[2])" FILE.pdf page1.png
```

Open the PNG to check the Hebrew RTL layout by eye; `get_text()` returns the logical order.
