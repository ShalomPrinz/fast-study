# Tests and e2e specs

```bash
npm run test:harness     # from the repo root: node:test, then pytest — seconds, no stack
```

`tests/` unit-tests the harness's own logic: the providers' rule parsing, whole-segment `match`
and `times` draining, the site's `/control`, its Moodle `hold`, clearance `revoke` and one-time `/die/` drop, the fake tool's argv and
failure table, `hb state`'s diff, the env and baseline helpers, `start`'s port handshake (reuse, the fallback on a held port, a
child that never reports, a restart that keeps its port), and the DOM timeline's retention,
change and flicker logic (its recorder and replay run in a browser, so the live stack proves them), and `hb`'s
browser actions — real `hb.mjs` argv against a stand-in session, so what it receives is exactly what was typed. Each fake keeps
that logic in a side-effect-free sibling (`provider-rules.mjs`, `site-control.mjs`,
`tool-args.mjs`, `figure-calls.mjs`, `summary-calls.mjs`) so a test imports it without a port or a fixture. `test_shim.py` runs the real
Python shim in a child interpreter per case, since its patches are process-wide: lock globs as tail
matches, the Windows `winerror` 32 and 5 refusals, and `fs.crud` reading `win32`. `netns.test.mjs` covers
the isolate-or-fall-back decision and the relays' byte-for-byte piping, SSE and WebSocket upgrade included.

They run in CI's `internal-tests` job beside the lib tests.

The end-to-end specs live in [`e2e/`](../e2e/) — pipeline success (`hb-pipeline`), assignment AI docs (`hb-assign`: a file switched off, a lecture chosen, guide
generated, edited, regenerated, copied for Study with AI, a failed solution), failure surfacing
(`hb-fail`), Gemini model order (`gemini-model-order`: Settings reorder, save, a busy top model falls to the next, the unused one is never called), Gemini auto retry (`gemini-auto-retry`: model fallback off via `gemini_fallback_models: []`; the wait on `/running` and the step row, the re-run landing a PDF, cancel), download (`hb-dl`), a locked `summary.pdf`, "Run these now" joining a live run
(its own two-lecture course in `data-empty`, so its queue holds nothing else), a recitation from
bare video to Drive, a video dropped on a tree row (new and replacing), a course created, filled
and renamed from the tree, a summary edited, reloaded over another window's edit and restored, a
materials-only lecture made from course PDFs attached in Downloads, lecture materials (chips by original name, the Gemini switch, a pptx sent as text, an unsupported zip's disabled Download button with its tooltip, the 10 MB refusal), course
assignments (listed by section in Downloads, downloaded into the tree's group, opened by name), the first-run wall then a
data-folder switch, a section's bulk "Download all", the course switch (`course-loading`: skeleton and loadbar while the new course is pending, an inline coded error that keeps the box on it, Try again), a local audio file as a lecture's source (`audio-source`: a real ffmpeg-made `.m4a` imported from Downloads runs Prepare audio to a PDF on Drive; added to a lecture holding a video it confirms and replaces the video), a lecture site's audio (`audio-download`: auto lists it under the Audio group; downloading it makes it the lecture's `sourceAudio` and runs to a summary, and the row then reads downloaded), a videostream and a PDF row each waiting
out the site's captcha (and failing `site_captcha_timeout` unsolved), the smart Downloads page's New view (`smart-downloads`: first-load checked rows with the unsupported material's box disabled and unchecked, skip and restore, a subset downloaded with the dead link auto-skipped; it restarts auto and the server per test, since their probe cache and last run would pre-decide that row), the Manual tab's File from computer (`manual-file-import`: a chosen .mp4 Copied by upload with Move off without the desktop app, a dropped unsupported type toasting, a second video warning and disabling import), summary figures (`summary-figures`: slide PDF and PPTX materials give cropped figures in the editor's PDF pane, and deleting a figure line then saving drops it), the summary prompt (`customize-summary`: a built-in section off and an own one added for all courses, an own page range for one, kept over a reload; the preview shows them, a move included, without asking Gemini, and the next real summary in that course is asked for exactly them; the course then goes back to the general settings), merged PDFs (`merged-pdfs`: two summaries picked, dragged into order and merged, the row opening the merge's page for Open and Re-create, stale and replaced; then that page's Summarize through the summary preview and both Study with AI copies, whose pdf step needs pandoc's full data files, as CI has), study progress (done
marks, the current arrow, the counts and the overview's current-item buttons), the studied fold (`studied-fold`: done lectures collapse into one summary row, a fresh mark stays visible until the tree remounts) and the first-run tour
(seven-step guided modal over two screenshots: auto-show, Next to Done, Skip, seen after a reload, Settings replay, URL unchanged) — and run with
`npm run test:e2e` from the repo root against a live stack, `HARNESS_DIR` set to one
`setup.mjs --harness DIR` started. Run only the touched specs (`npm run test:e2e -- <spec files>`) as one foreground call only if it finishes under ~120 s, else shard it (`--shard=i/N`) or split the list across calls; run the full suite as `npm run test:e2e -- --shard=1/3`, `--shard=2/3`, `--shard=3/3`, one foreground call each, because a subagent's foreground call moves to the background after 180 s whatever its `timeout`: raise the shard count when a shard nears 120 s (about 100 s each now); the report, traces and screenshots land in `$HARNESS_DIR/evidence/`.
CI's [`e2e.yml`](../../../.github/workflows/e2e.yml) runs them on pushes to every branch, with real ffmpeg (a pinned FFmpeg-Builds static build of the shipped major.minor), pandoc and tectonic, installed by the composite action
[`harness-setup`](../../../.github/actions/harness-setup/action.yml) that other workflows reuse. The
release smoke suite stays separate: the shims cannot reach the frozen `faststudy-services.exe` without a
production override, which [SMOKE.md](../../../delivery/docs/SMOKE.md) rules out.

Three rules decide what earns a spec. First, it drives a flow a real user reaches in the shipped app,
through its UI or the files and sites it reads; a state only the harness can produce has no spec. One
service restarting alone is such a state: the launcher has no respawn, so a dead service stays dead until
the app restarts. Second, it covers the app's main flows, not edge cases: a lecture deleted mid-run, a
provider quota, a mid-run consent prompt or a refused rename belong in the owning service's unit tests.
A distinct but ordinary flow, such as a materials-only lecture, is in scope. Third, it proves a fact that
holds from source: the bundled binaries, the shipped tectonic cache, keys encrypted in `settings.json`, a
real Windows lock, the launcher's boot and the updater belong to the release smoke suite, per the root
`CLAUDE.md`'s test boundaries.

Every browser the harness opens (e2e pages and `hb` sessions) has `fast-study:tour-dismissed` preset
so the tour overlay never blocks a drive; `tour.spec.mjs` opts out with
`test.use({ tourDismissed: false })`, and `HB_TOUR=1` does the same for `hb` sessions.

The launcher's `window.faststudy.services` bridge is stubbed only for a spec that opts in with
`test.use({ launcherBridge: true })` (opt-in because a bridge makes Restart appear on every service banner):
`page.evaluate(n => window.__fsStop(n), 'backend')` fires every `onStopped` callback, and each `restart()`
call lands on `window.__fsRestarts` (`service-banner.spec.mjs`).

`e2e/fixtures.mjs` holds what more than one spec needs: the stack's levers (`providers`, `site`, `lock`,
`reseed`, `reset`), a lecture view's `step` rows and `expectRunComplete` (the header's "Complete", Drive included; any step's `lecture-error` fails it at once), `treeLecture` over the database's
`/tree`, `driveFile` walking the fake Drive's folder chain, and `dropFile`, which drops a local file on an
element the way a drag from the file manager does. `lib/downloads.mjs` picks a course in the combobox (`pickCourse`), loads its recordings
and finds or downloads a row by title, for the specs and `hb download` alike; it switches the loaded list to the All scope by button position, not text, so it works in Hebrew (the New view hides the cards the specs drive). `openEditor(card)` unfolds a row's target editor (the `.recording-target` chip, or the pencil of a done row), the only place the kind toggle, name input and material count are mounted. The fake course's `ערוץ חיצוני` section holds one lone playlist row, `ערוץ הקורס ביוטיוב`, for the New view's select-all rule.
