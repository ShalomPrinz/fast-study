# What is faked, and how

| Third party         | Faked by                                                              | Attached through                               |
| ------------------- | --------------------------------------------------------------------- | ---------------------------------------------- |
| Groq, Gemini        | `fakes/providers.mjs` — both wire formats, real SDKs reach it         | `services.providers`' base URLs, rewritten     |
| Google Drive        | an in-process fake service writing `drive/store.json` + `ops.jsonl`   | `googleapiclient.discovery.build`, replaced    |
| Drive OAuth consent | a pending → connected flow with no browser and no account            | `services.google_auth`, four functions replaced |
| The lecture site    | `fakes/site.mjs` — Moodle WS, pluginfile files, media, over http + TLS | every non-loopback socket, redirected          |
| `curl`, `yt-dlp`    | `fakes/tool.mjs` — writes the fixture the URL names (PDF or video) in slices, to the `-o` file or to stdout for `--output -`, asking the fake site only for its live settings; a file auto streams (`/moodle/file/<id>`) is fetched for real, honouring `--fail` (exit 22, no body) and `--dump-header` (status plus every header, `X-FastStudy-Error` included) | first on `PATH`, where `toolPath()` looks      |
| The Moodle login    | a pre-seeded WS token for the fake site, naming it as its `site`; Connect mints the same one from the fake `launch.php` | `state/auth/moodle-token.json`; auto/'s browsers, below |

The two shims (`shim/sitecustomize.py` on `PYTHONPATH`, `shim/node.mjs` through `NODE_OPTIONS`)
patch imported modules from outside. **No production file is edited, and none may be** — a mock
switch inside shipped code is exactly what `services/providers.py` keeps the base URL in its table
to avoid.

The Node shim works at the socket, not at `fetch`: the services import `spawn`, `request` and
friends as ESM named bindings, which a module-object patch cannot reach.

## auto/'s browsers

The browsers `downloader-auto` launches are processes of their own, out of the socket patch's reach,
so in that service alone the shim also patches `BrowserType.launch` in auto/'s `playwright-core`.
That one prototype covers every launch — `launchBrowser` (the login and the plain capture session), the
channel probe, the zoom launcher — and rewrites each: always headless, always the chromium
`browser.mjs` picks (`channel` dropped, so the run does not depend on the box's Chrome; with `hb no-browser on` a launch that names a `channel` instead throws Playwright's "Chromium distribution 'chrome' is not found at …", so `/prereqs/browser` reports `browser_missing` — the flag is `<harness>/no-browser`, `on` restarts downloader-auto because the probe is cached per process, and a reseed removes it),
`--ignore-certificate-errors` for the fake's self-signed cert, and `--host-resolver-rules` mapping
every host the fake site serves to its TLS port and every other name to `NOTFOUND`. Chromium honours
the port in a `MAP` rule, so no proxy is needed; the cost is that a plain `http://` URL to a served
host lands on the TLS port and fails `ERR_EMPTY_RESPONSE` — every fixture URL is https. A browser
cannot write `network.log`, so each context it opens logs an http(s) request that failed
`ERR_NAME_NOT_RESOLVED` as `downloader-auto REFUSED host:port (browser)`.

The shim holds every Gemini auto-retry timer (the backend arms them all in `services/job_engine.py`) instead of arming it: the retry's `at` is the real setting (default 10 min), so `/status` and the UI show a true countdown, `.cancel()` works as in the product, and nothing fires on its own. `POST <backend>/__harness/retries/fire[?key=…]` runs the held retries' own `_fire_retry` on the backend's loop and answers `{"fired": [keys]}` (`course/lecture/kind` for a lecture step, `course/slug` for an overview; `key` fires only those under it, `course/lecture` included; a cancelled retry is never fired). `hb retry fire [key]` wraps it, and specs call `fireRetries(key)` from `lib/api.mjs`. A spec pins the page countdown with Playwright `page.clock`, and `GET <providers>/hits` (`providerHits()`) counts the calls each fake's rule saw, to prove nothing re-ran.

The shim also cuts auto/'s Moodle-lock cooldown from 3 s to 200 ms. The harness shortens the app's
delays rather than removing them, so the lock still reads busy for a moment after each request and a
row's Download still waits it out; the lock itself — one request at a time, `moodle_busy` for a racing
one — is unchanged.

So Connect runs auto/'s real login: the fake site answers `launch.php` with a 302 to
`moodlemobile://token=…` carrying `FAKE_WSTOKEN`, auto/ captures it and finishes the login by itself,
calling site info through the Node shim, where the site's `/control` modes apply unchanged. There is
no window to finish and no button to press; the outcome arrives on `/auth/events`. With the site in
`blocked_ws`, the token is kept unverified and a second window opens on the site root; switch the site
back to `ok` and press the unverified state's button to verify.

`blocked` challenges everything but a top-level browser navigation (`Sec-Fetch-Mode: navigate`, so `server.php`, the probes, Node and `launch.php` are walled while the site root loads); `blocked_ws` challenges only `/webservice/`, for every client alike. `radware` is the real shape: any request
without the `harness_clearance` cookie is sent with a 302 to a captcha page on
`validate.perfdrive.com` (served by the fake, so the shim maps it), and only a browser that solves it
gets the cookie. Node never does, so Node's calls stay blocked while auto/'s challenge window (its
persistent profile, launched through `launchPersistentContext`, patched like `launch`) passes. Nothing
can click in that window, so the captcha page polls the site: `/control {"solve":true}` arms one solve,
the page takes it, visits `/__harness/clear` for the cookie and lands on the site root. The cookie
lives in `$FASTSTUDY_STATE_DIR/moodle-profile`, so a reopened window passes hidden until Disconnect
deletes the profile or `/control {"revoke":true}` (a reset too) makes every cookie handed out stale
and disarms an unused solve: the next walled call meets a captcha again, window open or not.

The shim leaves auto/'s 10-minute captcha wait (`captchaMs`) alone, the time an agent has to send the
solve. `--restart downloader-auto HARNESS_CAPTCHA_MS=<ms>` cuts it, `HARNESS_CAPTCHA_MS=` puts it
back, as the timeout spec does.

A zoom share runs auto/'s real `ZoomExtractor` in that same patched browser. The `הרצאות` section's
summary lists `https://zoom.us/rec/share/harness-05` under the label `הרצאה מספר 5`, and the fake site
serves it on the `zoom.us` host as a passcode gate (`input#passcode`, `#passcode_btn`) taking only
`harness` (`ZOOM_PASSCODE`, `lib/env.mjs`). The first Download asks for a passcode (`missing`), a wrong
one keeps the gate up (`incorrect`), and the right one swaps it for a `<video>` whose `/rec/play/….mp4`
request auto/ captures and the fake tool downloads. The passcodes land in
`$FASTSTUDY_STATE_DIR/auth/zoom-passcodes.json`, which a reseed deletes; a capture auto/ already
replays skips the gate until `hb forget-probes`.

A videostream recording needs no browser. The fake course lists one `videostream` activity
(`הקלטה 4 — גרפים`), and the site answers its `tool_mobile_get_content` call — a POST naming
`mod_videostream`/`view_videostream` with the course's and module's ids among the args, anything else
`invalidrecord` — with an app template whose `<source>` names an `.mp4` on
`harness.compat.objectstorage.il-jerusalem-1.oraclecloud.com`, the Oracle object storage BIU's
recordings live on. The fake serves that host too, outside every mode, wall and hold, so auto/ hands
the URL to curl as is and the download never meets the captcha its resolve did.
`core_course_get_course_module` answers for that cmid too, for a resolve that arrives without the
course id. Site info lists both functions.

The sidebar video block has no WS function: `GET /blocks/video/ajax/get_video_data_biu.php?course=course-101`
answers JSON under `text/html` with one `zoomvideos` entry (`תרגול 2 - אוהד`, a recitation), any other
course an empty list. Its file is `video_bucket/<filename>.mp4` on `axt1t2yu790u.compat.objectstorage.…`,
a second object-store host the fake serves outside every mode, wall and hold (`biu-video-block.spec.mjs`).
