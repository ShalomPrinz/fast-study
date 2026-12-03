# Browser sessions: browser.mjs

One long-running headless chromium on this stack's frontend, driven over HTTP, so an agent keeps
one page across many calls. Never write your own driver; start sessions through the harness so
`--down` stops them:

```bash
node .claude/harness/setup.mjs --harness DIR --browsers main          # at startup
node .claude/harness/hb.mjs --harness DIR browser other               # later, one more
```

A tag is any name. Each session binds a free port of its own and reports it, recorded in `ports.json` as `browser-<tag>` (and
in `stack.json`), and logs every event to `logs/browser-<tag>.log`.

The common actions have a plain-argument form in `hb` (`node .claude/harness/hb.mjs --harness DIR`), which builds the request itself — so a
selector or value with quotes, Hebrew or newlines is typed as-is. Each goes to the `main` session
unless `--browser TAG` names another (before the command or after it), prints the session's answer, and exits 1 when it failed:

```bash
hb goto /course/hb-mgmt/overview                    # a path on the app (a lecture is /<course>/<lecture>), or a full URL
hb goto / --shot home                               # `--shot NAME` on goto, click, fill and press
hb screenshot after-save                            # the full window now → evidence/<tag>-after-save.png
hb --browser other goto /                           # `--browser TAG` may lead the command
hb click 'text=New course'                          # any Playwright selector
hb fill 'input[placeholder="Course name…"]' hb-mgmt-x
hb press Enter --shot created                       # on the focus, or `hb press <key> <selector>`
hb eval 'await page.waitForTimeout(3000); return page.url()'   # or the JS on stdin: `hb eval <<'JS'`
hb fill input -- --shot                             # `--` ends the flags, for a value that reads like one
hb shot picker --before --setup "await page.click('text=Moodle')"   # → evidence/main-picker-{en,he}.png + main-picker-before-{en,he}.png
```

Every screenshot is the full app window (1400×900), never cropped to an element and never the
whole scrolled page; scroll what a shot is about into view (in `--setup`) instead.

`hb shot <name>` shoots the session's current page once per `--langs` locale (`en,he`): it sets the
locale, reloads, runs `--setup` (an async function body given `page` and `context`, or `-` for stdin)
to rebuild the state the reload undid, and shoots. `--before [ref]` (default `HEAD`) does the same
against a second vite serving `frontend/` as the ref had it — copied with `git archive` under
`$HARNESS_DIR/before/`, never swapped into the live tree — and warns about every other changed file,
since the services and installs run as the working tree has them. Afterwards the page and locale
are back where they were — `--setup`'s state is not kept — and the last line prints the URL and
locale the session was left at.

Every route, those included, is also plain HTTP on the session's port:

```bash
B=$(node .claude/harness/hb.mjs --harness DIR url browser-main)
curl -s $B/fill -d '{"selector":"input","value":"hb-mgmt-x","screenshot":"filled"}'
curl -s $B/text                                           # body innerText; or {"selector":…}
curl -s $B/eval --data-binary 'await page.waitForTimeout(3000); return page.url()'
curl -s "$B/log?since=0"                                  # every recorded event, numbered
curl -s $B/mutations                                      # every non-GET request, with body and answer
curl -s $B/dom -d '{"selector":".focus-card","since":"-10000"}'  # what it matched over time
curl -s $B/dom/flicker -d '{"selector":".focus-card","maxMs":300}' # each state left and back within maxMs
curl -s $B/dom/at -d '{"t":"2026-10-06T11:42:33.450Z","selector":".toast"}'  # its HTML at that moment
```

A modal's buttons sit in `.modal-actions`: confirm is `.modal-actions .btn--primary`, cancel
`.modal-actions .btn--ghost`, in either language — `ConfirmModal`'s Yes/No and the passcode prompt
alike. Never pick one by text: `has-text("No")` is a case-insensitive substring that also matches
"Recitation", and the confirm button comes first in the DOM.

Arguments ride as a JSON body or query parameters, whatever the method. `/eval`'s raw body is an
async function body given `page` and `context` — the escape hatch for waits and new tabs.
`/screenshot {"name"}` takes one outright. `/goto`, `/click`, `/fill` and `/press` take an optional `screenshot` name, captured once the action settles
(half a second) into `evidence/<tag>-<name>.png`, so a toast that is gone before a
separate call still lands in the evidence.

Each answer ends with any console error or warning, page error, 4xx/5xx or failed request that
happened while the command ran, so a click's fallout arrives with it. `/log` also holds the rest:
all console output and every API request (fetch, xhr, EventSource, document) with its status.
Every non-GET request is appended to `evidence/<tag>-mutations.jsonl` with its body (a binary
upload as its size) and the service's answer, which outlives the session.

Every page of the context is logged, popups included: a popup's document is recorded as `popup <status> <url> <content-type>` and a download it starts as `popup download <url>`. Headless shell neither renders a PDF nor fires a download event for it (the popup's URL stays blank), so the `popup 200 … application/pdf` line is the evidence. A request chromium reports as `ERR_ABORTED` after a 204 is not logged as an abort (`lib/log-filter.mjs`). The context grants `clipboard-read` and `clipboard-write`, as the e2e `context` fixture does.

Every session records a DOM timeline from its first `/goto`, with nothing to switch on, so a
change seen only after the fact can still be asked about: a snapshot per document, then each
MutationObserver batch as id-keyed diffs, plus typed values (a property, never a mutation), pushed
from the page as they happen (`lib/dom-timeline.mjs`). A query rebuilds the DOM in a scratch page
and runs a CSS selector after every batch — Playwright's `text=` engines do not apply — so it
answers about nodes long removed. `/dom` prints one line per change of what the selector matches:
time, frame, then each match's node id, text (a form field's value) and the `attr` asked for;
`(remount)` marks the same content on new nodes, as React's keyed replacement leaves it. `since`
and `t` take ISO, epoch ms, or negative ms back from now. `/dom/flicker` reports each state left
and returned to within `maxMs`, **painted** if a frame passed while it showed, **never painted** if
it came and went between two frames, which no user could have seen. A change made and undone with
no microtask between is never recorded at all. `/dom` alone prints the
recording's extent.

The timeline is memory only and small: about 20 000 nodes plus ops, and two minutes. The page
re-snapshots itself past half of either and the oldest whole segment is dropped, so what is kept
reaches back to the last re-snapshot at least — about a minute, less under a burst of changes; a
long run keeps none of its start. Not recorded: visibility from a
stylesheet (a class toggle shows, `display: none` from a rule does not), shadow roots, iframes,
and script and style text.

After each click the mouse leaves the page, so a tooltip or toast opened under the pointer never
covers the next target. An unexpected native dialog is logged and dismissed — the app uses none.
Chromium runs with every host name but loopback unresolvable, so the page is as offline as the
services; a link off the machine fails as `failed … ERR_NAME_NOT_RESOLVED` in the log.
Every harness Chromium also takes `--no-proxy-server`, the Node shim drops `HTTP(S)_PROXY`/`ALL_PROXY` from each service, and
the services get loopback appended to `NO_PROXY`: a container's proxy would be handed the faked host's name, not its loopback mapping,
so no `NO_PROXY=*` is needed.

The browser also runs in a network namespace of its own (`unshare -rn`), so a host network change
(Wi-Fi roam, DHCP renew, a Windows adapter under mirrored WSL) never aborts its requests with
`net::ERR_NETWORK_CHANGED`: Chromium fails every in-flight request on any IP change, loopback ones
too. `launchChromium` (`lib/browser.mjs`, used by `openBrowser` and `e2e/fixtures.mjs`) launches a
wrapper that enters the namespace, brings `lo` up and relays the page's ports (the four services
and the frontend; never the fakes) through Unix sockets in a temp dir to the real `127.0.0.1`
ports (`lib/relay.mjs`, `lib/netns.mjs`, `lib/netns-inner.mjs`). Only the browser is isolated. The
sockets go when the browser disconnects. Where `unshare -rn` or `ip link set lo up` fails (an Ubuntu 24.04
runner restricts user namespaces), or `HB_BROWSER_NETNS=0` is set, it launches in the host and prints
`# harness: browser not network-isolated (<reason>)` once; that never fails a setup or spec.

The browser is the newest `chromium_headless_shell-*` (else `chromium-*`) in `~/.cache/ms-playwright`
(or `PLAYWRIGHT_BROWSERS_PATH`), not the revision downloader/auto's Playwright pins, which is often
not installed. `playwright-core` is resolved from `downloader/auto`, which finds it in the shared `downloader/node_modules`.
