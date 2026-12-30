# CLAUDE.md — electron (the launcher)

## What this is

The desktop shell: one Electron main process that opens a window on its launch screen, starts the
four services, waits for them to be healthy, and navigates that window to the built frontend. It
holds no product logic — no pipeline, no paths, and no HTTP surface of its own but the phone gateway.
What it owns is the launch: the per-launch secret, the spawn order, the port handshake, the settings
store the children's environment comes from, and killing everything on quit.

| File          | Owns                                                                            |
| ------------- | ------------------------------------------------------------------------------- |
| `main.js`     | The launch order: secret, state paths, the macOS handoff, the boot and restart, every quit path |
| `services.js` | The four children: specs, shared env, spawns, port parse, health wait, launch-screen state, bridge file, stopping them |
| `window.js`   | The window and the IPC behind `window.faststudy`: open, folder picker, phones, its size on exit |
| `diagnostics.js` | `launch.log` and main's Sentry SDK: the init, `beforeSend`'s scrub and log tail |
| `protocol.js` | The `app://bundle` scheme and serving `frontend/dist` over it                   |
| `store.js`    | The settings store — JSON under `userData`, API keys and the gateway key through `safeStorage` |
| `settingsSchema.js` | Every setting's rules, generated (root [CLAUDE.md](../CLAUDE.md#settings-rules)); never edited by hand |
| `reports.js`  | The error-reports switch — the child env, the settings write that applies it live |
| `teardown.js` | Stopping the children — SIGTERM, then SIGKILL after the grace (POSIX)           |
| `keepAwake.js` | Holding off automatic sleep while the backend has work running or queued ([BOOT.md](docs/BOOT.md#keeping-the-computer-awake)) |
| `updater.js`  | The update check — electron-updater against GitHub Releases; the app's update state and Restart now |
| `updatePhases.js` | Mapping updater events to the phases the launch screen shows (pure, tested)   |
| `macUpdate.js` | The macOS install step — the verified download, the staged bundle, the swap helper |
| `macPending.js` | The staged macOS update's record across a quit — its tree digest, the launch-time install decision |
| `appFs.js` | `fs` for any `.app` tree — `original-fs` inside Electron, since the patched `fs` reads `app.asar` as a directory |
| `macHandoff.js` | The keys' way across a macOS update — the framing, the inherited pipe, the Safe Storage delete |
| `macMove.js` | The macOS offer to move into an Applications folder at launch — the copy, the relaunch helper |
| `extension.js` | The browser extension's shipped copy, the bridge file, the native host's registration |
| `bridge/host.js` | The native host Chrome or Edge runs — staged to `resources/bridge/`, not in the asar |
| `windowState.js` | The window's size and maximized flag across launches — `window-state.json` under `userData` |
| `dataFiles.js` | Resolving a data-file target to its path through `database/`, Windows' Open with, and reveal in the file manager |
| `checks.js`   | The startup checks — the machine-level facts the app degrades on                |
| `gateway/index.js` | The phone gateway — pairing, auth, the listener's lifecycle, the proxy     |
| `gateway/routes.js` | The gateway's allow-list and path-segment checks (pure, tested)           |
| `gateway/devices.js` | `devices.json` — the saved port, paired devices, token hashes             |
| `gateway/cert.js` | The gateway's self-signed certificate, hand-built as DER; its key kept through an injected `keyStore` |
| `preload.js`  | `window.faststudy` — URLs, secret, settings backing, checks, default data root, error reports, packaged, platform, updates, services (stopped, restart), open, folder picker, file path, extension, phones (list, pair, cancel, revoke, subscribe, language) |
| `boot.html`   | The launch screen — what is on screen while the four children start             |
| `boot.js`     | Its renderer: the snapshot, the pushes, Try again and Quit                      |

| Doc                                | Covers                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------ |
| [BOOT.md](docs/BOOT.md)            | The launch sequence, launch screen, child env, spawns, keeping awake, teardown, the log |
| [RENDERER.md](docs/RENDERER.md)    | `app://bundle`, `window.faststudy`, open, folder picker, file path, Sentry, checks, settings store |
| [UPDATES.md](docs/UPDATES.md)      | How a packaged app updates itself                                        |
| [EXTENSION.md](docs/EXTENSION.md)  | The extension copy, `bridge.json`, the `com.faststudy.bridge` host and its registration |
| [GATEWAY.md](docs/GATEWAY.md)      | The phone gateway: pairing, auth, certificate, allow-list, lifecycle, state, codes |

## Run

```bash
npm run app                  # from the repo root: builds frontend/dist, then launches
npm --prefix electron start  # launch alone, against whatever frontend/dist already holds
```

There is no dev server in this path: the window loads the **built** bundle over `app://bundle`, so a
frontend change needs `npm --prefix frontend run build` before it shows up. `npm run dev` at the repo
root is the other way to work — five processes, the Vite origin, no launcher, no secret — and both
stay supported.

## Verifying a change

Two checks, because the package is two kinds of code.

**The boot path is verified by a real launch and its log** — what it does is spawn four real
processes and wait on them, so nothing short of that proves it. The WSL dev box runs WSLg
(`DISPLAY=:0`, `/mnt/wslg`), so a real window opens here.

Launch it with `npm --prefix electron start` and read `<state root>/logs/launch.log`. A healthy dev
run ends with all four `ready on http://127.0.0.1:<port>`; `{"secureStorage":false}` in the
startup-checks line is the expected WSL result and not a failure, since `safeStorage` has no keyring
to bind to there.

**Teardown is verified by signalling the electron main process itself** — never by wrapping the
launch in `timeout`, which signals `npm`, leaving electron to die _by_ SIGTERM with its
`process.on('SIGTERM')` handler never running, so `killChildren()` never fires and all four children
are orphaned.

```bash
electron/node_modules/electron/dist/electron . &        # the real binary — .bin/electron is a node shim whose pid is not main's
kill -TERM "$(pgrep -f 'electron/dist/electron \.$')"   # once the log shows all four ready
pgrep -af 'services|database_main|backend_main|app.js|src/index.js'   # must find nothing after
```

The log then ends with `[server] exited (SIGTERM)`. That `pgrep` pattern matches the same processes
under any launch, so a concurrent `npm run dev` — including one in a sibling worktree — shows up as
hits that are not orphans; tell them apart by `/proc/<pid>/cwd` rather than reading the check as a
failure.

**The pure logic has a test suite** — `npm --prefix electron test`, `node --test` with no dependency,
covering `resolveWithin`'s path containment, the store's tables and refusal rules, the error-reports
switch's env and its push to each service's `/config` (against local HTTP stubs), the window size's clamp and fallback, and the teardown's
SIGTERM→SIGKILL escalation against real `sh` process groups and its expected-exit rule, and the native host driven over framed stdin/stdout with its registration and the extension copy, and the macOS update's sha512 check and its swap helper run under real `sh`, and the pending update's launch decision and tree digest, and the key handoff's framing, pipe and delete loop, and the macOS move's decisions behind faked dialog, copy and folders, and the phone gateway over real HTTPS against local stub services (pairing, auth, allow-list, SSE, revoke, the hand-built certificate), and the keep-awake hold against stub `/events` and `/status` servers. It runs under plain `node` with no display: `tests/stubElectron.js` puts a fake
`electron` in the module cache before the module under test is required, which is also how the
unavailable-keystore and failed-decrypt paths are reached. Nothing that spawns a service is in it.

## CommonJS, deliberately

Every other JS package in the repo is ESM; this one is not. A sandboxed preload script cannot be an
ES module — Electron loads ESM preloads only with an `.mjs` extension and an unsandboxed renderer —
and splitting one package across both module systems to gain nothing is worse than matching
Electron's own default. `eslint.config.js` gives `electron/**/*.js` its own
`sourceType: 'commonjs'` block for the same reason. The ESM `@faststudy/sentry` loads through
`require(esm)` (Node 24 in Electron 44) — synchronous, which the Sentry init before `ready` needs.

## What it must not become

- **No product logic.** A rule about courses, lectures, paths or the pipeline belongs in the service
  that owns it. Main is a launcher and a window.
- **No HTTP surface but the phone gateway.** `gateway/` is the one listener, off until a phone is
  paired, and only phones call it; it forwards an allow-list to the services and adds no route of its
  own beyond pairing ([`docs/GATEWAY.md`](docs/GATEWAY.md)).
- **No second writer of the on-disk layout.** Main never touches `DATA_ROOT`; the services reach
  disk through `database/`, and main only passes the root down as an env var.
- **No spelling of its own for the launch contract.** `FASTSTUDY_PORT`, `FASTSTUDY_SECRET`, `FASTSTUDY_LIFELINE` (POSIX only: Windows' kill-on-close job already reaps children),
  `FASTSTUDY_STATE_DIR`, `FASTSTUDY_BIN_DIR`, `X-FastStudy-Secret`, `app://bundle` and the
  `^FASTSTUDY_PORT=(\d+)$` line are the same names `lib/runtime/` implements on the service side, and
  the native host `com.faststudy.bridge` is spelled independently by the extension. A change to any
  of them is a cross-service change, not an edit here.
- **Buttons use the app palette** (blue, white, their tints): no black or near-black button on `boot.html` unless the user explicitly asks.

## Packaging

`npm run dist` runs electron-builder for Windows and produces an unsigned **one-click per-user** NSIS
installer (`oneClick: true`, `perMachine: false`): it installs into `%LOCALAPPDATA%\Programs\faststudy`
with no wizard, no directory choice and no UAC prompt on top of SmartScreen. The directory is fixed
because a folder chosen under `C:\` inherits an ACL other local accounts can write to, so another
account could swap a shipped binary such as `resources/bin/ffmpeg.exe`. The whole configuration is
the `build` block in `package.json`.

`npm run dist:mac` builds the macOS arm64 app on a Mac: `FastStudy-mac-arm64.dmg` for the download,
`FastStudy-mac-arm64.zip` and `latest-mac.yml` for the updater. The names carry no version, like
`FastStudy-Setup.exe`, so `releases/latest/download/<name>` is a stable link.

- **macOS is ad-hoc signed** (`mac.identity: "-"`), with no Developer ID and no notarization.
  `hardenedRuntime` is off because under it library validation rejects ad-hoc signed libraries.
  electron-builder signs every binary file under `Contents/`, the staged `extraResources` included,
  then seals the bundle, so nothing inside may change after it runs.
- **`mac.signIgnore` skips `puppeteer-extra-plugin-stealth/evasions/chrome.app`**, a folder of JS
  the signer takes for an app bundle by its suffix; under `Contents/Resources` the seal covers its
  files as plain resources.
- **`dmg.writeUpdateInfo` is off**, so `latest-mac.yml` lists the zip alone and no dmg blockmap is
  written. The zip's own `.blockmap` is still emitted and unused: the updater downloads the whole zip
  ([`docs/UPDATES.md`](docs/UPDATES.md#the-macos-install-step)).
- **`assets/icon.icns` comes from `assets/make_icon.py`**, like the `.ico`, inset to Apple's 824 of
  1024 grid.
- **The install-directory leaf is `name` (`faststudy`), not `productName`.** For a one-click
  per-user build `NsisTarget.js` calls `getWindowsInstallationDirName(appInfo, !oneClick ||
  isPerMachine)`, which returns `sanitizedName` when false. `userData` and the state root are named
  from `productName` and do not move; the exe and uninstaller inside stay `FastStudy.exe` /
  `Uninstall FastStudy.exe` (`common.nsh` uses `PRODUCT_FILENAME`).

- **The asar holds this package's own files only.** The four services, the built frontend, the
  binaries and the LaTeX cache ship as `extraResources` from `delivery/stage/`
  ([`RELEASE.md`](../delivery/docs/RELEASE.md#staging)), in exactly the tree
  [`docs/BOOT.md`](docs/BOOT.md#dev-and-packaged-spawns) lists, under `process.resourcesPath`.
- **`files` is globbed — `*.js`, `gateway/*.js`, `*.html`, `package.json` — never a hand-listed set.** A source file
  missing from that list is simply absent from the asar, and the only symptom is `Cannot find
  module` on the first launch of a packaged build: dev and lint both stay green, and WSL cannot
  produce the failure. `*.js` matches top-level files only, so a source folder needs its own glob, as `gateway/` has. The globs match every top-level source file, `gateway/`'s, and nothing else — `node_modules`
  electron-builder force-excludes and collects separately from `dependencies`, `dist/` is the
  output directory, and `assets/`, `docs/`, `tests/` and `package-lock.json` match neither. The trade
  is that a top-level `.js` added here that is _not_ meant to ship would ship. The `file:` dep
  `@faststudy/sentry` is a symlink after a plain `npm ci`, and electron-builder still packs it as
  real files. The two negations drop `node_modules` source maps and `.d.cts`/`.d.mts`, which the
  runtime never reads and electron-builder's default ignore (`.d.ts` only) misses.
- **The packaged Sentry DSN is stamped at build** (`-c.extraMetadata.sentryDsn`), never committed;
  main reads `FASTSTUDY_SENTRY_DSN` first, then `package.json`'s `sentryDsn`, and hands it to every child
  whether the user's `error_reports` switch is on or off — off is a transport gate, not a missing DSN
  ([`RENDERER.md`](docs/RENDERER.md#error-reporting-sentry)).
- **No `asarUnpack`.** Playwright's driver needs a real filesystem path, and `auto/` is
  extraResources — already outside the asar. Nothing that ships inside the asar spawns anything.
- **Updates are packaged-only, shown as the sidebar's update row (and on a failed boot's screen)**, and replace `resources/` wholesale — see
  [`docs/UPDATES.md`](docs/UPDATES.md).
- **`scripts/afterPack.js` (`build.afterPack`) deletes `dxcompiler.dll` and `dxil.dll` from the Windows output** (-6.9 MB installer, -26.5 MB installed): they are WebGPU's D3D12 shader compiler and the app uses no WebGPU. It throws when neither is found, so an Electron upgrade that renames them is noticed; it lives in `scripts/` because `files` ships every top-level `*.js`.
- **The icon is `assets/icon.ico`, named explicitly** rather than left to electron-builder's default
  `buildResources` directory: that default is `build/`, and the repo's root `.gitignore` ignores
  `build/` wholesale as PyInstaller's output. The output directory stays the default `dist/`, which
  the same file already covers.
- **`assets/installer.nsh` (`nsis.include`) recreates a missing Start menu shortcut on every install
  and update**, since a one-click reinstall keeps shortcuts and never recreates a lost one; the
  Desktop shortcut keeps electron-builder's behavior, so a user's deliberate deletion stands. Its
  `customUnInstall` deletes the native host's Chrome and Edge HKCU keys on uninstall, not on update
  ([`EXTENSION.md`](docs/EXTENSION.md)).
