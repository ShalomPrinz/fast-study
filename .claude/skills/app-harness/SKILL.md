---
name: app-harness
description: Run the real app — all four services and the SPA, every third party faked, fully offline — on a private stack with its own ports and scratch data, and drive it through a headless browser. Use for development (see a change in the running app), verification (prove a change works end to end before calling it done) and debugging (reproduce a reported bug, force provider/site failures, a locked file, a vanished lecture). Several agents can each run their own stack at once.
---

The harness lives in `.claude/harness/`; its [CLAUDE.md](../../harness/CLAUDE.md) indexes the reference pages —
what is faked and how ([FAKES](../../harness/docs/FAKES.md)), the `hb` helpers ([HB](../../harness/docs/HB.md)), every fake mode ([FAILURES](../../harness/docs/FAILURES.md)), the seeded courses ([STACK](../../harness/docs/STACK.md#the-baseline-and-one-course-per-flow)), the blind spots. This
skill is the short path through it. Run `node .claude/harness/hb.mjs help` once at the start: it is the
complete command list, and use an `hb` command wherever one exists, not a curl or script against a service.

## Start your own stack

One stack per agent: pick a harness root nobody else uses, under your scratchpad. Share one only when your brief hands you its root; settings are global on it.

```bash
node .claude/harness/setup.mjs --harness <scratchpad>/harness --browsers main
```

Run it in the foreground with Bash `timeout: 600000`. It returns on its own once the stack is ready
(about 15–20 s, self-check included) and the stack keeps
running after it exits. Never background it, `nohup` it or end it with `&`. A failed self-check
exits non-zero, names the assumption that broke and leaves nothing running; fix that first. Run on
a live root it prints that stack's summary and exits 0. Stop the stack with `--down`.

It runs the code of the checkout it lives in, so in a worktree run the worktree's own
`.claude/harness/setup.mjs`.

## Drive it

```bash
export HARNESS_DIR=<scratchpad>/harness
hb() { node .claude/harness/hb.mjs "$@"; }
hb url                                   # every URL of this stack; `hb url <name>` prints one
hb goto /course/hb-edit/overview         # actions take plain arguments, no JSON to escape
hb click 'text=…'
hb fill 'input[placeholder="Course name…"]' 'קורס'
hb press Enter --shot saved              # goto, click, fill and press take --shot NAME; all take --browser TAG (also before the command)
hb screenshot after-save                 # the full window now, no action
hb shot dialog --before --setup "await page.click('text=…')"  # en+he, before+after → evidence/main-dialog-[before-]<lang>.png
hb download hb-dl 'הקלטה 4 — גרפים'      # Downloads → pick the course in the combobox → press that row's Download
hb eval <<'JS'                           # JS on stdin (or as one argument), given page and context
return page.url()
JS
B=$(hb url browser-main)                 # every other route over curl; a failed hb action exits 1
curl -s $B/text
curl -s $B/dom -d '{"selector":".toast","since":"-10000"}'  # always-on DOM timeline: what it matched over time
curl -s $B/dom/flicker -d '{"selector":".focus-card"}'      # content gone and back within 300 ms
```

Screenshots are always the full app window (1400×900), never cropped to an element. Take every one
with `hb shot <name>` (en+he by default), or `--shot NAME` on a click/fill/press; add `--before` for a before/after.

The browser runs in its own network namespace; a `# harness: browser not network-isolated (<reason>)` line means it fell back to the host, where a host network change can fail a load with `net::ERR_NETWORK_CHANGED` — rerun the load.

Drive the UI only through a browser session, never your own Playwright script. Every answer ends
with the console errors and failed requests the command caused. Service logs are in
`$HARNESS_DIR/logs/`.

The seeded `hb-*` courses are ready-made fixtures ([the table](../../harness/docs/STACK.md#the-baseline-and-one-course-per-flow) says what each holds). Force a
failure with `curl -s $(hb url providers)/control …` or `$(hb url site)/control …`, or with
`hb lock` (the file refuses writes with `423 file_locked`, its lecture and course folders refuse a
rename with `423 folder_in_use` while that file exists on disk) / `hb rm-lecture`. The site also takes
`{"fault":{"match":"pluginfile.php/","status":502,"times":1,"body":"<html>…"}}` (`match`: a path or Moodle
`wsfunction` substring; `{"clearFaults":true}` drops them) and (no `body` answers JSON `{"error":"harness fault"}`) and logs each request (host, path, `status`; `"aborted"` if cut off before answered) at `GET $(hb url site)/hits[?match=…&since=seq]`. The site's
`radware` mode walls Moodle until a captcha is solved with `{"solve":true}`; `{"revoke":true}` makes
the next call meet a fresh captcha, with no reseed. Restart one service after a code change with
`node .claude/harness/setup.mjs --harness $HARNESS_DIR --restart <service>` (names in `hb help`). Put the baseline back
with `hb reseed`. `hb no-browser on|off` makes auto/ find no installed Chrome/Edge (restarts it; a reseed clears it). A University "Other…" `*.example` host answers as Moodle, `notmoodle.example` as not Moodle. A Gemini auto retry only waits and shows its countdown; `hb retry fire [key]` runs it now.

Nothing a run shows is real provider behaviour: transcripts, summaries and downloads are fixtures.

The Playwright e2e specs run against your stack in the foreground, never backgrounded. Only the specs you touched: `HARNESS_DIR=$HARNESS_DIR npm run test:e2e -- <spec files>` as one call only if it finishes under ~120 s, else shard it (`--shard=i/N`) or split the list across calls. The full suite: three calls in order, `HARNESS_DIR=$HARNESS_DIR npm run test:e2e -- --shard=1/3`, then `--shard=2/3`, then `--shard=3/3`, each `timeout: 175000`.
A subagent's foreground call moves to the background after 180 s whatever its `timeout`, so each shard must finish well under that (about 100 s now); raise the shard count when one nears 120 s.
The suite reseeds the stack (wipes scratch data, resets settings, locks and fakes), so run it on a stack whose state you don't need.

A spec that needs the launcher's service bridge sets `test.use({ launcherBridge: true })`: it stubs `window.faststudy.services`, `window.__fsStop(name)` fires a service stop and `window.__fsRestarts` lists the `restart()` calls.

## Tear down

```bash
node .claude/harness/setup.mjs --harness $HARNESS_DIR --down
```

This stops every service, fake and browser session of that stack and no other.
Run it as its own Bash call, and report only after it returns.

