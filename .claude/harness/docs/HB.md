# hb: helpers against a live stack

```bash
export HARNESS_DIR=DIR                          # or pass --harness DIR to each call
node .claude/harness/hb.mjs help              # every subcommand, one line each
node .claude/harness/hb.mjs url [name]        # this stack's URLs, or one of them
node .claude/harness/hb.mjs set AUTO_RUN=off  # save settings by .env name, as the settings screen does (also AUTO_RETRY[_COUNT|_MINUTES], GEMINI_AUTO_FALLBACK, AI_PROVIDER, COURSE_STRUCTURE)
node .claude/harness/hb.mjs reseed            # the baseline and the flow courses, stack left running
node .claude/harness/hb.mjs state             # save <harness>/state.json, print what moved since the seed
node .claude/harness/hb.mjs wall              # blank DATA_ROOT, both keys and MOODLE_SITE: reload shows the first-run screen
node .claude/harness/hb.mjs unwall            # put them back to the baseline
node .claude/harness/hb.mjs add-material hb-nav 'שיעור 3' [file] [--filename n]  # attach a material, notify
node .claude/harness/hb.mjs add-assignment-file hb-assign 'תרגיל בית 1' file.pdf  # add an assignment file
node .claude/harness/hb.mjs rm-lecture hb-pipeline 'שיעור 4'          # delete its folder, notify
node .claude/harness/hb.mjs lock 'hb-nav/שיעור 1/summary.pdf'        # held open, Windows-style
node .claude/harness/hb.mjs unlock            # every lock off (or name the globs to drop)
node .claude/harness/hb.mjs no-browser on     # auto/ finds no installed Chrome/Edge until `no-browser off` (restarts downloader-auto)
node .claude/harness/hb.mjs forget-probes     # every probed link back to unprobed ('?')
node .claude/harness/hb.mjs moodle-busy on    # auto/'s Moodle lock held until `moodle-busy off` (≤ 5 min)
node .claude/harness/hb.mjs download hb-dl 'הקלטה 4 — גרפים'          # load a course's recordings, press one row's Download
node .claude/harness/hb.mjs refused --since 2026-09-25T09:00Z        # real escapes only
node .claude/harness/hb.mjs browser dl        # one more browser session, stopped by --down
node .claude/harness/hb.mjs kill database     # take one service down; setup.mjs --restart brings it back
```

A lecture argument is its folder name, or `Recitations/<name>` for a recitation.

`add-material` posts a file (the handout PDF by default) to the database's materials route, named by its basename or `--filename` (the database takes the extension from it), and
then `POST /notify`, as the downloader does — the database announces none of its own writes, so a
caller that skips the notify leaves an open page stale. The app has no UI for attaching one.
`add-assignment-file` posts a file to an assignment under the same naming rule, prints the effective name the route returns, and sends no notify (the route broadcasts itself).

`rm-lecture` deletes the folder under the database's current root directly, since no route deletes
a lecture, and only when that root carries the scratch marker; then it notifies. Use it mid-run to
see what a pipeline step, the editor or an open page does when its lecture vanishes.

`lock` stands in for a PDF viewer holding a file open, which Windows enforces and Linux never does.
Inside the database process the shim fails every write-mode open, delete and rename of a path
matching a glob with the `PermissionError` Windows raises (`winerror` 32), so the database's own
classifier turns it into its real `423 file_locked`, and the backend's pipeline error carries that
code. A glob matches the tail of the path — `hb-nav/שיעור 1/summary.pdf`, or `*/summary.pdf` for
every lecture. Reads still succeed, as they do past a viewer's lock. Renaming any folder holding a
matching file that exists at any depth beneath it — the lecture or its course — fails as Windows fails it,
`PermissionError` `winerror` 5 `[WinError 5] Access is denied: 'old' -> 'new'`, and the shim tells
the database's `fs.crud` alone that it runs on `win32`, so that becomes its real `423 folder_in_use`; a glob naming a file not on disk refuses that file's writes and no rename, since
Windows cannot hold open a missing file. The globs live in
`<harness>/locks.json`, are read on each call, show in `hb state`, and `hb reseed` clears them.

`forget-probes` restarts `downloader-auto`, whose probe verdicts and replayed captures live only in
memory, so a row it classified — the `/gone/` link as "Unsupported" — lists unprobed again and can
be driven through its first probe once more; `hb reseed` leaves both caches alone. The Downloads
page keeps the verdict it was handed until it re-lists, so reload it.

`moodle-busy on` holds auto/'s one Moodle lock for real: it sets the fake site's `hold`, which parks
every request for the Moodle host unanswered, sends auto/ one `GET /courses` that takes the lock, and
returns once `/auth/events` pushes `moodleBusy: true` and the site holds that call parked (it waits
out a cooldown first, and lifts the hold again if the call is refused). The call stays in flight after `hb` exits, so
every frontend Moodle button reads busy and a racing one gets the real 429 `moodle_busy`, while
server/'s own calls queue behind it. `moodle-busy off` lifts the hold, answering every parked request,
and returns once the cooldown ends and `moodleBusy: false` is pushed. A reseed lifts it too. The
held call times out after undici's 5-minute headers limit and frees the lock while `hold` stays on,
so run `off` then `on` again for a longer hold. Only
a row auto/ flags `moodle` locks, so a zoom row's passcode Submit never does; a re-download's
overwrite confirm on the videostream row does.

`download` drives the `main` session (or `--browser TAG`) through `lib/downloads.mjs`, the helpers
the specs import: Downloads → University, the course picked in the `#course-source` combobox (exact name; it loads at once), the media and scope holding the title, its
Download. `pick-course <course>` stops after the pick. An overwrite confirm or a passcode prompt it opens is left for the next action.

`kill` ends one service's whole recorded process group, the server with the `uv`/`npm` parent
wrapping it, so the port stops answering; a bare `kill` of the recorded pid can leave the server up.
Use it to see what the app does while a peer is down, then `setup.mjs --restart` it.

`refused` prints the `REFUSED` lines in `logs/network.log` and exits 1 when there are any. It leaves
out the self-check's two deliberate probes, which log under the service name `selfcheck`. The log
is appended across setup runs on one harness directory, so pass `--since` with the time your
work started. Both shims write it: `<time> <service> REFUSED host:port` for a refusal (`… (browser)` from one of
auto/'s browsers) and, from Node, `REDIRECT` for a connection sent to the fake site.

`set` writes the store with `PUT /settings`, then the owner's `POST /config` (`COURSE_STRUCTURE` and `DATA_ROOT` go to the database, `AI_PROVIDER` nowhere; `MOODLE_SITE` goes to
the auto-downloader, which keeps its token across a site change and drops it on Disconnect or a Connect to another site), so the running service applies
it at once. Settings are global: `AUTO_RUN=off` (`off | audio | full`) stops every video
arrival from queuing a run, for every agent on this stack, so an agent sharing a stack sets it once
for everyone rather than for itself.

`state` diffs against `<harness>/state-seed.json`, written after each seed (after the self-check on
a setup run): fake modes, stored settings (keys as set/unset only), Drive and Moodle status, the
`hb lock` globs, and
each course's lectures with the files they hold.

`wall` edits the scratch `.env` directly for `DATA_ROOT` and `MOODLE_SITE`, because the store refuses
an empty root, and posts blank keys to the backend. The database keeps serving its root in memory and
the auto-downloader its site and token, which a real first boot would not have — so `unwall` puts
the same site back without a reconnect.

A new helper is one entry in `COMMANDS` in `hb.mjs`, with its logic in `lib/`. A helper for a fake's
setting earns one only when the job takes more than one `/control` call or a wait between steps, as
`hb moodle-busy` does; a single setting stays a `curl`. `hb help` also prints the usage rules an agent
needs beyond the list (`set` is global, the service names `kill`/`--restart` take).
