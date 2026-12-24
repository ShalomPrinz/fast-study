# delivery/

Build-time inputs that turn the repo into a Windows installer and a macOS arm64 app and prove both. Nothing here ships or
runs at runtime, and no dev command touches it. Owned by `delivery-dev`, together with
`.github/workflows/{build,publish,smoke,smoke-suite-win,smoke-suite-mac}.yml`: `smoke-suite-win.yml` and `smoke-suite-mac.yml` each hold one
job, which `build.yml` and the dispatch-only `smoke.yml` both call — the latter on an earlier run's installers.

| File                                | What it is                                                                   |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| `services.spec` + `entry.py`        | The PyInstaller one-dir bundle holding `backend/` and `database/`, `argv[1]` |
| `stage.mjs`                         | Assembles `stage/`, the tree electron-builder ships as `resources/`          |
| `extension-version.mjs`             | Computes the packaged extension's version against the previous Release       |
| `prune.mjs`                         | What a pruned copy drops (and a staged node_modules), shared by the two above |
| `ffmpeg-mac.sh`                     | Compiles the macOS ffmpeg with a static LAME; its flags are RELEASE.md's      |
| `ffmpeg-win.sh`                     | Cross-compiles the Windows ffmpeg (mingw, static LAME and zlib); RELEASE.md's |
| `prime_cache.py`                    | Fills tectonic's LaTeX package cache with everything the app can render      |
| `kitchen-sink.md` + `probe.{png,pdf}` | The document the prime renders and its two figures                         |
| `cache-supplement.txt`              | Cache files the sink does not pull, added by name                            |
| `tectonic-cache-filelist-linux.txt` | A sink-only primed cache's contents, kept as a diff baseline                 |
| `smoke/`                            | The release smoke suite and its fixtures, with its own `package.json` + lock |
| `boot-timing.mjs`                   | Collects main's boot timings into a git-ignored store and serves their chart |

## Commands

```bash
cd backend && uv run --with pyinstaller pyinstaller ../delivery/services.spec   # freeze
cd backend && uv run python ../delivery/prime_cache.py <out-dir> [--filelist f] # prime
node delivery/stage.mjs delivery/stage [<extension-version>]                    # stage
node delivery/extension-version.mjs <prev-tag> [<recorded>]                     # extension version
cd delivery/smoke && npm ci && npx playwright test --list                       # parse the suite
node delivery/boot-timing.mjs [collect|view] [--repo owner/name]               # boot-time chart
```

Only `.github/workflows/build.yml` produces a release, on `windows-latest` and `macos-15`: neither
PyInstaller nor electron-builder's NSIS and dmg targets cross-compile, so WSL can freeze a Linux
bundle, prime and stage, but never build or run either one. No Mac exists outside the runner, so a
macOS failure is debugged from the job log and the evidence in the step summary. A freeze needs `backend/credentials.json` on disk; a Linux freeze
is checked by running `backend/dist/services/faststudy-services database|backend` with
`FASTSTUDY_PORT=0` for the port line and `/health`.

## Rules

- **Reproducible from committed content.** Everything a workflow reads is tracked, except
  `backend/credentials.json`, which arrives as the `GOOGLE_CREDENTIALS_JSON` secret and is required:
  without it the workflow and `services.spec` both fail rather than ship an installer that cannot
  connect Drive. The Sentry secrets
  (`FASTSTUDY_SENTRY_DSN`, `SENTRY_AUTH_TOKEN`) are inputs of the same kind: without them the
  installer reports nothing and no source maps upload ([RELEASE.md](docs/RELEASE.md#error-reporting)).
- **Published bytes are the bytes the smoke job tested.** `publish.yml` never builds and takes no
  input; no build step may run after the smoke job — [RELEASE.md](docs/RELEASE.md#build-test-publish).
- **Pinned tool versions are measured claims** — moving one re-opens what it was measured against
  ([RELEASE.md](docs/RELEASE.md#pinned-tool-versions)).
- **The spec's invariants bind `backend/` and `database/`** — see below. Not this folder's to relax.
- **The packaged tree is [`electron/docs/BOOT.md`](../electron/docs/BOOT.md#dev-and-packaged-spawns)'s.**
  `stage.mjs` builds it and the smoke suite asserts it; every name in it belongs to a consumer.
- **The smoke suite's dependencies are its own** — nothing it installs reaches `resources/`.

## The frozen bundle's invariants

`backend/` and `database/` ship as **one** PyInstaller one-dir bundle, `services`, with the service
picked by `argv[1]`; `services.spec` is the build and `entry.py` its entry point.

The build runs out of `backend/`'s environment, which works only because **`database/`'s
dependencies are a strict subset of `backend/`'s**. That is an invariant nothing checks: a
dependency added to `database/` alone would be absent from the bundle and fail at runtime on a
clean machine, so it has to be added to `backend/pyproject.toml` too.

PyInstaller's module graph is flat, so no top-level module name may appear in both services. That is
why the entry points are `backend_main.py` and `database_main.py` rather than two `main.py`, and it
is a live constraint on every new top-level module: `backend/` owns `backend_replies`, `course`, `pipeline`,
`services`, `timing`; `database/` owns `database_replies`, `events`, `fs`, `settings`, `settings_schema`. The generic names on the
`database/` side are the ones a future dependency could collide with — `fs` is a real PyPI package.

Freezing moves `__file__` inside the bundle, so **every read-only file that ships with the code
resolves through `resource_path()`** (`backend/services/resources.py`), never a `__file__` walk —
`assets/` and `credentials.json` (the one exception is `lib/materials`' `materials.json` and `sources.json`,
which read `sys._MEIPASS` themselves; the spec ships them at the bundle root). Binaries are not among them: they resolve
through `lib/tools/` off `FASTSTUDY_BIN_DIR`, which freezing does not affect.

## Docs

| Doc                                | Covers                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| [RELEASE.md](docs/RELEASE.md)      | The installer, the companion APK, the macOS app, both ffmpeg builds, build → test → publish, versions, pins, the frozen bundle, stage |
| [LATEX.md](docs/LATEX.md)          | Priming the shipped tectonic cache: the sink, the supplement, the baseline      |
| [SMOKE.md](docs/SMOKE.md)          | The release smoke suite's scope, rules and the macOS suite, what only a runner proves          |
