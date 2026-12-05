# Stack: ports, baseline, guarantees

## Ports

Every service, fake and browser session binds its own port and reports it, the packaged launcher's
handshake: started with `FASTSTUDY_PORT=0`, it prints `FASTSTUDY_PORT=<n>` alone on a line (the fake
site's TLS listener adds `HARNESS_SITE_TLS_PORT=<n>`, and vite's banner `Local: http://127.0.0.1:<n>/`
stands in for the dev server's), and `setup.mjs` reads it off the service's log. So no port is ever
chosen in one process and bound in another, and no other stack can take it in between. They start in
dependency order — fakes, `database`, `backend`, `downloader-auto`, `downloader-server`, `frontend` —
each once the ones before it reported, so it is handed their real URLs. The ports land in
`<harness>/ports.json`; nothing is on a default dev port, so a plain `npm run dev` and any number of
other harnesses run beside it. A re-run on the same root asks each child for the port it had last
time, so links the seed wrote stay valid, and a child that cannot bind it (`EADDRINUSE`, noted in its
log as `# harness: retrying on any free port`) is started again on 0.

```bash
node .claude/harness/hb.mjs --harness DIR url             # every name and its URL
node .claude/harness/hb.mjs --harness DIR url providers   # one, e.g. for curl $(hb url providers)/control
```

Names: `database`, `backend`, `server` (downloader), `auto`, `frontend`, `providers` (fake Groq +
Gemini), `site` and `siteTls` (the fake lecture site over http, and over TLS where a redirected
`:443` lands), and `browser-<tag>` per session; a session's port is kept across setups and asked
for again when that tag reopens. The Python services run through their `__main__` entry
(`uv run python database_main.py`), which binds through `runtime.serve()` as the packaged build does.
They learn their peers from `DATABASE_URL`, `BACKEND_URL` and `AUTODL_URL`, and the SPA its services'
from `VITE_*_URL` — all passed by `setup.mjs`. The dev server runs without the Node shim: it serves
the SPA and talks to nobody, and `NODE_OPTIONS` would ride into every tool vite spawns. No `FRONTEND_URL` is passed, since the SPA starts last:
open the app at `http://localhost:<frontend>`, which in dev (`FASTSTUDY_SECRET` unset) every
service's CORS takes on any port, and `127.0.0.1` is not that origin. Vite listens on `127.0.0.1`
only (`--host`), so `localhost` reaches it on IPv4 even where it resolves to `::1` first.

`setup.mjs` is a plain foreground command: it returns once `harness ready` printed, with exit 0, and
the stack keeps running in its own process groups (give the Bash call `timeout: 600000`; it takes about 15–20 s, self-check included).
Never background, `nohup` or `&` it. A failure exits non-zero and tears down
what it started. Run on a root whose stack is alive it prints that stack's summary and exits 0; it
refuses only a setup still in progress, `--reseed` (the live data is not its to wipe; use
`hb reseed`) and `--browsers` tags the stack lacks (use `hb browser <tag>`). No process holds the
stack: per-service output is in `<harness>/logs/`.

It records each service's exact spawn spec
(command, cwd, full environment) and process group in `<harness>/stack.json`. `--down` and
`--restart` act on that record — browser sessions included, killing whole process groups — the `uv`/`npm` parent with the
server it wraps — so nothing is found by port or by `pkill -f`. `--restart` takes a service name as
recorded (`fake-providers`, `fake-site`, `database`, `backend`, `downloader-server`,
`downloader-auto`, `frontend`), lays any `ENV=val` over its recorded environment, notes the restart
in that service's log and waits for its health URL. It binds the port recorded for it, never a new
one, since its peers and the SPA were started pointing there; a port taken meanwhile fails the
restart naming the service. A restarted `backend` or `database` then gets the
scratch `.env`'s current settings pushed through `POST /config` (`downloader-auto` too, for
`MOODLE_SITE`), since its recorded environment is the boot one — so `hb set`, `hb wall` and a reseed survive it, and an `ENV=val` given still wins. `--down` also ends a setup still holding the
foreground. Both need the same `--harness` (or `HARNESS_DIR`) the stack was started with.

Re-running against the same harness directory keeps the data the last run left, which is usually
what you want when chasing a bug; `--reseed` (or `hb reseed` on a live stack) starts from the
baseline again.

## The baseline, and one course per flow

A seed wipes both scratch roots and restores everything a flow can change: the scratch `.env` (fake
keys, the backend's first `/config/options` model, Drive on under `Harness`, `AUTO_RUN=full`, `AUTO_REMOVE=off`, `SUMMARY_FIGURES=false`, `AUTO_RETRY=true` (3 re-runs, 10 min), `GEMINI_AUTO_FALLBACK=true`, `COURSE_STRUCTURE=split` (`AI_PROVIDER` has no baseline value; a reseed clears it),
`MOODLE_SITE=https://lemida.biu.ac.il`) pushed to the running backend, database and auto-downloader through
`POST /config`, the Moodle token (after
`/auth/disconnect`, the only thing that clears the auto-downloader's in-memory "expired"), both
fakes' modes, the fake Drive store, and Drive **connected**. It then seeds, through `database/`'s
routes, one course per flow so parallel agents on one stack never share data. A transcribed seed
holds `audio.mp3` too, as a run leaves it, so no seeded file reads as removed. The courses are
named for `/hunt-bugs`' flows, and any task can use them as ready-made fixtures:

| Course         | For                           | What it holds                                                                 |
| -------------- | ----------------------------- | ----------------------------------------------------------------------------- |
| `hb-mgmt`      | course and lecture management | a video lecture, `שיעור 10` / `שיעור 10 - המשך`, a very long name, a Latin name, a recitation |
| `hb-dl`        | downloads                     | the fake site as `source_url`; `שיעור 1` has a video, so recording 1 reads as downloaded |
| `hb-dl-fresh`  | the New view's first-load checked rows | the same fake site as `source_url` and no lectures, so nothing is recognised by ref |
| `hb-edit`      | editor and PDF                | three lectures with video, audio, transcript and `summary.md`                 |
| `hb-nav`       | search, materials, links      | `שיעור 1` finished (fixture `summary.pdf`, `drive_url.txt`, a material), `שיעור 2` summarised with a material, one empty |
| `hb-pipeline`  | pipeline and course overview  | one lecture per stage, two video-only for queue + lock, a recitation          |
| `hb-fail`      | failure surfacing             | video-only, transcribed and summarised lectures to fail at each step          |
| `hb-assign`    | assignment AI docs            | two summarised lectures and `תרגיל בית 1` (a PDF and a text file)             |
| `hb-assign-docs` | assignment AI docs, already generated | one summarised lecture and `תרגיל בית 1` (a PDF, a text file) holding both `intuition.md` and `solution.md` (the fixtures) |
| `hb-prog`      | sidebar section progress      | two lectures, 8 recitations (5 studied), 5 assignments (2 studied)            |
| `hb-stats`     | sidebar section progress      | one lecture, 7 recitations (all studied), 4 assignments (none studied)        |
| `hb-algo`      | sidebar section progress      | one lecture, 6 recitations (none studied), 6 assignments (all studied)        |
| `hb-merge`     | merged PDFs                   | `שיעור 1`, `שיעור 2` and recitation `תרגול 1` with a valid `summary.pdf` (nested outline), `שיעור 3` summarised without a PDF |
| `hb-selfcheck` | the self-check's pipeline run | not a flow's — leave it alone                                                 |

Every seeded `summary.pdf`, material and assignment PDF is `fixtures/handout.pdf`, built by `lib/pdf.mjs`: a valid one-page PDF with a nested outline, so pypdf (the merge) and pdf.js both open it. A spec that writes a lecture's PDF through the database sends `POST /notify` after it, as the backend's pdf step does.

A reseed also replaces `<harness>/state/timing.db`'s rows with realistic samples (8 / 12 / 20 s at 1 / 5 / 20 MB, scaled per operation) for `audio`, `transcribe`, `summarize`, `pdf`, `drive`, `assignment_intuition`, `assignment_solution` and `merge_pdf` (`lib/timing.mjs`), so an ETA reads seconds to minutes; `download:*` has none.

The seeded `drive_url.txt` points at the fake providers' `/drive/view/…`, a page the fake providers serve,
so "Open in Drive" never leaves the machine. `<harness>/data-empty` is a second marked root, empty
after every seed, for the data-folder switch.

The backend's in-memory job history and queue survive a live reseed; reseed between tasks, not
mid-run, or restart `backend` for a clean runner.

## The guarantees, each proved before handover

`setup.mjs` aborts unless all of these hold, because a silently broken shim costs more than no
harness: before anything launches, every `frontend/` and `downloader/` `node_modules` entry matches
its `package-lock.json` version, the failure naming each missing or stale package (a stale tree
otherwise shows only as a dev-server 500 behind "never listed course"); the fakes answer; a Python
process and a Node process are both refused off loopback, the Python refusal logged in
`network.log`, while
the fake site still serves a redirected `https://lemida.biu.ac.il`, and auto/'s `POST /site/probe`
reads it as `supported` with the seeded token connected; both services log the harness
keys (the repo `.env` lost the `load_dotenv` race); a settings save lands in the scratch `.env` and
leaves the real one untouched (a tree with no repo `.env` passes); Connect through auto/'s real login and browser saves the fake
token by itself, `missing_function` refuses it with `moodle_site_unsupported`, and no browser escapes;
Groq's `429`, `500`, `empty` and `slow`, Gemini's those and `invalidkey`, a targeted rule and a
draining one, and the site's `blocked`, `invalidtoken`, `missing_function`, `downloads_disabled`,
`not_moodle`, `mobile_service_off` and `downloadMs` each change the answer they should and switch
back — Gemini's `429min` and the site's `blocked_ws`, `radware`, `no_enrol_function`, `hold`,
`solve` and `revoke` are not; Drive disconnects and reconnects through
the backend's routes, left connected; the app, loaded in headless chromium from this stack's
frontend, lists every course and reaches each service's `/health` from that origin, so
a CORS allowlist that refuses its port, or a SPA pointed at another stack, fails here
(`evidence/selfcheck-app.png`);
and `audio` (real ffmpeg) → `transcribe` (fake Groq) runs green.

`DATA_ROOT` is a tree the harness made, marked with `.harness-scratch`; it refuses to run against
a data root without that marker.
