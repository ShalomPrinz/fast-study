# auto-downloader

Given a **course URL**, this service authenticates to Moodle's Web-Services API
(a long-lived token, persisted like the backend's Google Drive OAuth), discovers
the course's recordings, and resolves them into the download targets `server/`
then fetches.

A **separate package** so Playwright is imported only here, never by `server/`. Both are
workspaces of `downloader/`, which installs them into one shared `node_modules`.

## Setup

```bash
(cd .. && npm ci)   # from downloader/: installs auto and server together
npx playwright-core install chromium
```

**Google Chrome or Microsoft Edge is required** — every browser here launches whichever
one you have (Chrome first), and bundled Chromium is only a fallback for the Moodle
login window and the bot-challenge window. `GET /prereqs/browser` reports which was found. On Linux, zoom recording capture
additionally needs `Xvfb`; on Windows the window is hidden off-screen instead, and on macOS the browser app is hidden as Cmd+H would.

## Run

```bash
npm start   # HTTP service on port 3053 (app.js)
```

The service holds one persistent browser per profile (the zoom profile runs headed
but hidden — see `docs/SESSIONS.md`) and exposes
auth / `/list` / `/list/expand` / `/close` for the frontend (CORS:
`http://localhost:5173` and `app://bundle`) and `/resolve` for `server/`. It listens on `127.0.0.1`
only; override the port with `AUTODL_PORT` in the repo-root `.env`, or with
`FASTSTUDY_PORT` in the environment, which wins.

The HTTP surface is **mechanism-agnostic**: `/list` and `/list/expand` return
uniform `Item = { ref, title, kind, media, resolvedMedia?, expandable, section, likelyRecording }` and `/resolve` takes
`{ ref, … }`. The download mechanism (videostream / youtube / zoom) is hidden
inside the opaque `ref` (base64url of the internal `Recording`, see `src/lib/ref.js`)
— the frontend round-trips `ref` and never parses it.

## One MFA, then a long-lived token

Login involves MFA, which can't be automated — but you only do it once:

- **First run / expired token:** a **headed** browser opens so you complete the
  university login + MFA by hand **once**; the Moodle Web-Services token is saved
  to `auth/moodle-token.json` under the state root. The university's Moodle site
  is a setting (`MOODLE_SITE`, pushed live through `POST /config`); changing it
  keeps the token, which is dropped only on Disconnect or a Connect to another site.
- **Every run after:** that token drives Moodle's stateless REST API with no
  browser and no re-MFA (Moodle default lifetime: 12 weeks). When it expires the
  UI shows Reconnect and one more MFA re-grabs it.

The state root — `.state/` at the repo root, or wherever `FASTSTUDY_STATE_DIR`
points — holds your live token (and any zoom passcodes) and is gitignored; treat
it as a secret. If the university's bot protection blocks the app, a Chrome
window opens on the site (on screen only when there is a captcha to solve) and
Moodle calls go through it until it closes; its profile lives there too, as
`moodle-profile/`, and Disconnect deletes it.

## More

See `CLAUDE.md` (run instructions + HTTP surface) and `docs/` (auth, browsing,
zoom, and session internals).
