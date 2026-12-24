# CLAUDE.md

Top-level guidance for Claude Code in this repo. Service-specific docs live next to each service.

## What this project is

A four-service app that turns a Hebrew video lecture into a structured written summary (and uploads it to Google Drive). The video → audio → transcript → summary → PDF → Drive pipeline lives in `backend/`; a web UI for driving it lives in `frontend/`; a Chrome extension + helper server for grabbing source videos (and PDFs) off lecture sites lives in `downloader/`; and all filesystem reads/writes under `DATA_ROOT` (plus the cross-service SSE notify channel) are owned by `database/`.

`site/` is the public download page on GitHub Pages — static, no build, deployed by `.github/workflows/pages.yml` with the latest release's version stamped in ([`site/CLAUDE.md`](site/CLAUDE.md)).

## Shared data layout

All services read the same `.env` at the repo root and share one on-disk layout under `DATA_ROOT`:

```
{DATA_ROOT}/{course}/{lecture}/...                  # lectures
{DATA_ROOT}/{course}/Recitations/{name}/...         # recitations
```

`database/` is the single source of truth for this layout. When changing paths, file names, or course/recitation conventions, update it there — the other services hold no path conventions and reach disk only by calling the database service. The one exception is reading a large file in place: the backend asks the database for `video.mp4`'s path and ffmpeg reads it directly, so a multi-GB video is never copied through RAM and a temp dir — why and where are in [`database/docs/API.md`](database/docs/API.md#in-place-video-read-deliberate-exception).

Beyond that, `downloader/` also calls `backend/` to record download durations into `timing.db`, so the frontend can show a calibrated ETA for a download the same way it does for a pipeline step.

## Service call graph

The graph must stay acyclic: `frontend/` and `downloader/` call `backend/` and `database/`, `backend/` calls `database/`, and `database/` calls nobody. The packaged build binds every service to `127.0.0.1:0` and spawns `database → backend` with `auto` alongside them (it calls no peer), then `server` once all three are healthy, handing each service the ports of the peers it calls as plain env vars — a cycle would have no valid spawn order and would force a post-boot port exchange.

So never add an outbound call from `database/` to a peer, and treat a proposal to add one as a packaging blocker, not a style preference. If `database/` needs to tell a peer something, either the peer calls in or the fact rides the existing SSE `/events` channel peers already subscribe to.

Assume every service is up. When one is down the remedy is restarting the app, which the frontend's service banner offers ([`electron/docs/BOOT.md`](electron/docs/BOOT.md)), so never add a fallback that keeps a feature working without a peer, and a feature lost while one is down is not a bug: with the backend down the frontend's course tree does not load, by design. Fallbacks already documented stay. A brief gap while a service starts or restarts must still recover by itself.

The acyclic rule is about _outbound HTTP calls_, so `lib/` is outside it entirely: services depend on a shared module at build time, never over the wire, and a build-time dependency can no more create a cycle than an import can.

## Packaged launch contract

Every service carries its own module named `runtime` (`runtime.py` / `runtime.js` / `runtime.ts`, one per package — never shared across a `node_modules` boundary) implementing the same names verbatim. They are independent files that merely agree on a contract; write a new one from scratch rather than copying a sibling's.

| Thing                    | Name                                                                            |
| ------------------------ | ------------------------------------------------------------------------------- |
| Listen port, in env      | `FASTSTUDY_PORT` — `0` asks for ephemeral, unset keeps the per-service default  |
| Port report, on stdout   | `FASTSTUDY_PORT=<n>` alone on a line, matched `^FASTSTUDY_PORT=(\d+)$`          |
| Launch secret, in env    | `FASTSTUDY_SECRET` — unset means no enforcement, which is dev                   |
| Secret header            | `X-FastStudy-Secret`                                                            |
| Secret query param       | `secret`, for `EventSource`, which cannot set a header                          |
| Launcher lifeline, env   | `FASTSTUDY_LIFELINE=1` — POSIX only: stdin is a pipe the launcher holds, and its EOF SIGKILLs the service's group. Unset means no watch, which is a service run by hand |
| Writable state root, env | `FASTSTUDY_STATE_DIR` — unset falls back to `.state/` at the repo root          |
| State join               | `statePath(...parts)` / `state_path(*parts)` — a pure join that creates nothing |
| Bundled binary dir, env  | `FASTSTUDY_BIN_DIR` — unset means resolve off PATH, which is dev                |
| Binary join              | `toolPath(name)` / `tool_path(name)` — adds `.exe` on Windows only              |
| Preload bridge           | `window.faststudy`                                                              |
| Packaged frontend origin | `app://bundle` — exactly, no trailing slash                                     |
| Native messaging host    | `com.faststudy.bridge` — the Chrome and Edge host the extension asks for the server port |

A service that spells any of these differently cannot be launched or called by its peers, so treat a change to a name or a rule as a cross-service change and surface it rather than editing one service's `runtime` alone. Per-service specifics (which routes, which files) live in each service's `CLAUDE.md` and `docs/`.

`app://bundle` is frozen as a literal, never computed — why is in [`electron/docs/RENDERER.md`](electron/docs/RENDERER.md).

The state root separates read-only installed resources from per-user writable state, and only the services that write outside `DATA_ROOT` have a state join (`backend/`, both `downloader/` services). Dev deliberately uses the same layout with no fallback to the old scattered locations, so a layout bug surfaces on a dev machine rather than only in an installer build. The packaged `%LOCALAPPDATA%\FastStudy` default is intentionally in no service — the Electron launcher passes `FASTSTUDY_STATE_DIR` explicitly.

`FASTSTUDY_BIN_DIR` is the same shape one level down: set, every external tool (`ffmpeg`, `pandoc`, `tectonic`, `yt-dlp`) is spawned by absolute path out of it, with the `yt-dlp` and `curl` exceptions explained in [`lib/tools/CLAUDE.md`](lib/tools/CLAUDE.md). Each service probes its own tools in the background at startup and reports them on `GET /tools`, which the frontend reads after load to toast each broken tool; a missing binary disables one feature, never the service. Every binary here ships in the installer, so before adding one, check whether a short in-process parse would do and say what the binary costs in installer size.

## The frozen Python bundle — `delivery/`

`backend/` and `database/` ship as **one** PyInstaller bundle, so they share three invariants nothing checks: `database/`'s dependencies stay a strict subset of `backend/`'s, no top-level module name appears in both, and shipped read-only files resolve through `resource_path()`. The why is in [`delivery/CLAUDE.md`](delivery/CLAUDE.md#the-frozen-bundles-invariants).

## The launcher — `electron/`

The desktop shell that spawns the four services and opens the window; it holds no product logic and never touches `DATA_ROOT`. Its one HTTP surface is the phone gateway (`electron/gateway/`): off until a phone is paired, it forwards an allow-list of routes to `database/`, `backend/` and `downloader/server`, and no service calls it, so the call graph stays acyclic. Read [`electron/CLAUDE.md`](electron/CLAUDE.md) before changing anything there — the names it spells are the launch contract above.

## Mobile companion — `mobile/`

An Android app (Capacitor + Vite + React) for a phone on the same Wi-Fi as a running FastStudy. It talks only to the desktop's gateway, takes nothing from `frontend/` but `import type` from `frontend/src/types.ts`, and keeps its own Lingui catalog. Read [`mobile/CLAUDE.md`](mobile/CLAUDE.md) before changing anything there.

## Sentry auto-fix — `sentry-relay/`

A Cloudflare Worker that relays each new or regressed `faststudy` Sentry issue to `.github/workflows/sentry-autofix.yml`, which runs Claude Code on it and opens a draft PR. It is outside the app and the call graph, and no service agent owns it. Setup and trust model: [`sentry-relay/README.md`](sentry-relay/README.md).

## Shared modules — `lib/`

`lib/<name>/` holds the modules more than one service needs, each subfolder a self-contained package
that splits its halves into a `py/` and a `js/` package with the shared `CLAUDE.md` at the parent:
`lib/runtime/` (the launch contract — port handshake, launch-secret check, state root; Python + JS),
`lib/tools/` (external-binary resolution and the boot-time version probe; Python + JS),
`lib/logging/` (`setup_logging()`; Python only, so its `js/` slot stays empty — the Node services use
plain `console`) and `lib/sentry/` (Sentry policy with no SDK — the scrubber, tags and init options
for all six runtimes, `electron/` and `frontend/` included; Python + JS). Consumers declare a real
dependency (editable path deps for Python, `file:` deps for the JS packages), so every runtime
resolves one copy.

A module earns a place there when a second service needs it _and_ divergence between copies would be
a defect; a helper with one consumer stays in its service. Read [`lib/CLAUDE.md`](lib/CLAUDE.md) and
the per-module ones before changing anything there — an edit under `lib/` is live in four services at once.

## Wire types

Each Python service declares what its JSON routes answer in `<service>_replies.py`, and `npm run types` (`scripts/api-types.mjs`) turns both OpenAPI specs into `frontend/src/generated/{database,backend}.ts`, which the window and the phone import through `frontend/src/types.ts`. Never edit a generated file: change the declaration, run `npm run types` and commit both, since CI's `api-types` job fails on a stale one.

The declarations describe a reply and never touch it: a route passes its shape as `responses=answers(X)`, never `response_model=`, which would filter fields, convert values and walk the whole tree on every read. What keeps them true is each service's `tests/conftest.py`, which checks every JSON reply any test reads against its route's shape, extra fields included. The Node services have no spec, so their types stay by hand in `frontend/src/services/`.

## Settings rules

`scripts/settings-schema.mjs` is the one place a setting's name, type, choices, range, default and owning service are written. `npm run types` (`scripts/settings-generate.mjs`) writes it out as a table for each reader: `electron/settingsSchema.js`, `database/settings_schema.py`, `backend/services/settings_schema.py` and `frontend/src/generated/settings.ts`. Change a rule there, run it and commit the tables with it; the `api-types` job fails on a stale one. The tables are generated, not read from one shared file at run time, so nothing extra has to ship in the frozen bundle or the installer.

What a service does with a rule stays its own: the launcher's store refuses an integer outside its range, the browser-dev store keeps any integer, and the backend clamps it.

## Error codes

Every failure a service reports carries a stable machine `code` and a flat `params` object beside its
English prose, and the frontend renders the sentence from its own Lingui catalogs. The services author
no user-facing wording; their prose is the developer-facing description and the fallback an unknown
code renders. Third-party text — ffmpeg, Gemini, yt-dlp, the OS — is never translated: it rides as a
`detail` param and renders verbatim beneath a translated headline.

The whole vocabulary, per channel and per service, is in [`docs/ERROR-CODES.md`](docs/ERROR-CODES.md),
with the excluded set and the reason each row is excluded. Adding a failure means adding a row there
and a catalog entry in `frontend/`; adding one without the catalog entry is supported — it falls back
to the English prose — but is not finished. `frontend/src/shared/i18n/errorCodeDrift.test.ts` holds
the three in step: it greps the services for emitted codes and fails when one is undocumented, or
when the doc calls a code user-reachable and no catalog row says it.

## Extension version

`build.yml` stamps `downloader/extension/manifest.json`'s `version` into the staged copy, bumping it at
most once per release and only when a shipped extension file changed since the previous Release, so
the committed patch means nothing; only a major.minor raise is made by hand. The rule is in
[`delivery/docs/RELEASE.md`](delivery/docs/RELEASE.md).

## Migrations

Code that only patches data an older version wrote is temporary: list it in
[`docs/MIGRATIONS.md`](docs/MIGRATIONS.md) in the same change, with the condition that makes it
safe to delete, and point at that file from a one-line comment on the code.

## Service subagents

Each service has a dedicated dev subagent (in `.claude/agents/`) that owns all work within that service's directory — code, bug fixes, features, refactors, tests, config, and keeping that service's README/CLAUDE.md current. `downloader/` is split three ways — `downloader-server-dev` (`server/` plus the workspace root), `downloader-auto-dev` and `downloader-extension-dev` — and each reports a follow-up in a sibling package rather than editing it. Route any work touching a service through its subagent, with a brief written by the [`delegate`](.claude/skills/delegate/SKILL.md) skill; `.claude/ownership.json` says which agent owns which path. Subagents never commit; the main session commits what they report.

A service agent reports in 300 words or fewer: files changed, docs updated and why, test and lint results, deviations and decisions made, follow-ups another owner needs, and anything left open. A brief or an agent file may ask for more; `reviewer` has its own format.

`reviewer` is the exception: read-only, owning nothing, it reviews uncommitted diffs before the main session commits them, as the [`git-commit`](.claude/skills/git-commit/SKILL.md) skill sets out.

`lib-dev` owns `lib/`, `electron-dev` owns `electron/` and `delivery-dev` owns `delivery/` plus `.github/workflows/{build,publish,smoke,smoke-suite-win,smoke-suite-mac}.yml`, all under the same one difference: none edits a consumer. `lib/`'s packages are live in all four services at once, the launcher spells the same launch contract from the other side, and `delivery/` builds and smoke-tests a tree whose every name a service or the launcher owns — so each reports the follow-up a service needs and that follow-up goes to that service's subagent.

`site-dev` owns `site/` and `.github/workflows/pages.yml` under the same rule: the page describes what `electron/`, `delivery/` and the services own, so a claim or a name that needs changing there is reported, not edited.

`mobile-dev` owns `mobile/` and `.github/workflows/mobile.yml`, which builds its APK; the gateway routes it calls are `electron-dev`'s and the release's `workflow_call` of that workflow is `delivery-dev`'s, so either change is reported, not edited.

`harness-dev` owns `.claude/harness/`, the `app-harness` skill and `.github/workflows/e2e.yml` under the same rule: it develops the harness and its e2e suite, and a spec that fails on service behaviour is reported to that service's subagent, not patched around. Using the harness is not its job — every agent runs it through the `app-harness` skill to build and verify its own features and fixes.

## Running Python

Anything that imports a service's code runs through `uv` from that service's directory — `cd database && uv run pytest tests/ -q`. Bare `python3` is the system 3.10 with none of the service's dependencies, so it dies at the first import.

Everything else — a throwaway one-liner, a standalone script that imports no service code — is plain `python3`; `python` is not aliased on this WSL setup.

## Reading `DATA_ROOT`

The repo-root `.env` is permission-denied — it holds the Groq/Gemini keys, so it is blocked wholesale. Read the resolved value from `curl -s localhost:8001/settings` instead; the database service reports both keys as set/unset and never returns them.

## When to ask

Whether to ask is decided before the work starts, by how the task arrives (two exceptions: a handoff's skill asks nothing and defers every question to the prompt file, and a [review and fix](#review-and-fix) asks at the end):

- **A plain task**, any request not structured like a Markdown file: before starting, ask about every architecture and product decision it involves, small or big — what the user sees, a cross-service contract, the shape of the system — with 2-3 options and their tradeoffs, and wait for the answers. I prefer being sure of what's going to happen before you do it, so no redundant work is ever done.
- **A detailed task**, structured like a Markdown file (a prompt file, a written plan with sections), is already planned: implement it without asking. Ask only the open questions it carries itself, before the work they block.

Code-level choices with a clear best practice (where a fix lives, fixing a shared helper at its root rather than patching a caller) are yours: decide, and name the choice in one line of the final report.
When you catch yourself reading a phrase like "if possible I'd like X" or "what do you recommend" as approval to implement X — it isn't. Answer the question, then wait.

## Review and fix

"Fix bugs in X", "review and fix X" and any request like them (X being a PR, a branch or an area) always run in this order, without asking first:

1. Run a code review on X (Claude Code's built-in `code-review` skill) and confirm each finding in the code.
2. Fix every correctness bug whose fix is not a product decision (step 3), on X's own branch when the git rules allow it, else say where the fixes landed. A correctness bug is code that does something no one would choose, such as lost data, a crash, a wrong result or a broken documented rule.
3. Raise at the end, unfixed, every finding whose fix is a product decision (what the user sees, a cross-service contract, a tradeoff the author made on purpose), each with 2-3 options and their tradeoffs, and wait for the answers.

## Documentation and code style

- A comment describes what a function does and the idea behind it — plus the non-obvious WHY when there is one: a hidden constraint, a subtle invariant, a workaround for a specific bug. Skip comments that just restate the code.
- Commenting everything is noise. Comment what a reader would otherwise get wrong, and leave the rest bare.
- Keep it short: one line is the default, two is the maximum. Never write multi-paragraph docstrings or multi-line comment blocks to fill space. Architecture belongs in the service's `docs/`.
- Docs, comments, and every `CLAUDE.md` describe the _current_ state and the durable WHY — never implementation plans, phase/step numbers, plan references, or "was TODO / now done". When behavior changes, edit the affected line to read as if it always worked that way. History lives in git; once a plan ships, fold its durable knowledge into docs and drop the narrative.
- **A doc link in a `CLAUDE.md` never carries an `@` prefix.** `@path` is an import: the file is inlined into context on every session that loads that `CLAUDE.md`, whether or not the task goes near it. Point at `docs/` with plain relative links so the docs stay lazy and `CLAUDE.md` stays the index — a doc table of four `@` links silently costs several hundred lines on every unrelated edit.
- **Never write documentation inside a data string** — a LaTeX/SQL/shell/template literal the program feeds to a tool is production content, not a place to explain yourself. The rationale goes in the service's `docs/`; if the string itself needs a pointer, put a one-line source comment above the assignment, in the host language.

## UI palette

Every button on every UI surface — `frontend/`, the extension popup, the Electron boot screen, `site/` — uses the app palette: blue (`--accent` family), white and their tints, with green and red kept for done and destructive states.
No black or near-black button unless the user explicitly asks for one.

## Disabled controls

Every disabled button or form control (input, checkbox, radio, select, combobox) on every UI surface carries a tooltip saying why it is disabled, so the user is never left guessing what to do to enable it.
A control exempt from this is exempt only where its own service docs say so, with the reason.

## Architecture Preferences

- Prefer push-based (SSE/WebSocket/event emitter) designs over polling for progress and status updates. Do not propose polling as the default; if polling seems necessary, state explicitly why push is not viable.
- Implement the simplest version of this that fully satisfies the requirement. No caching layers, no factory splits, no abstraction with a single caller. After implementing, list the complexity you deliberately left out and what signal would justify adding each one later. That list is for _optional additions_ only — user-visible behavior your own change broke is a regression, not a trade-off, and it gets fixed in the same pass rather than listed.

## Workflow

- For non-trivial changes, ground yourself in the actual code first; whether to stop and ask before implementing is in [When to ask](#when-to-ask).
- Write every reply in the caveman mode the plugin's hooks announce each turn (default set in `.caveman.json`), explanations and reports included, until the user says "stop caveman" or "normal mode"; only the exceptions the plugin itself lists get plain prose.
- Send no status updates mid-task. Report once, after the main session and every subagent it started have finished.
- When a workaround fails twice, stop implementing and research the root cause — official docs, the API surface, community threads — instead of trying a third variant.
- Before surfacing an incidental finding — git history, branch state, earlier attempts, side effects — ask whether the user would decide or act differently knowing it. If yes, say it in one line with what it changes; if not, drop it, from replies and prompt files alike.
- Commit as you go, one commit per concern, following the [`git-commit`](.claude/skills/git-commit/SKILL.md) skill — no need to be asked. Only the main session commits, reviewed as that skill sets out; never `push`/`stash`/`checkout`/`reset`/merge/rebase.
- Verify empirically — start the service, curl it, kill it, quote the exact output — rather than asserting it works. For anything a user would see, run it on the `app-harness` skill's private offline stack ([`.claude/harness/`](.claude/harness/CLAUDE.md)).
- WSL interop is off, so no `.exe` runs from this shell — but the user has a Windows machine with PowerShell and Claude Code. When something needs verifying on Windows, ask them to run it there: give exact PowerShell commands or a self-contained prompt for that Claude Code, rather than leaving the Windows behavior unproven. That Claude Code is allowed to access this repo too, so when a check needs the code on the Windows side, tell the user it should work from the repo.

## Cloud sessions

In a cloud session (`CLAUDE_CODE_REMOTE=true`), [`docs/CLOUD.md`](docs/CLOUD.md) overrides the matching rules here, pushing included.

## Test boundaries

Each fact is tested once, at the cheapest layer that can prove it — broad tests are slow and brittle, so a fact proven twice is paid for twice and fails twice:

1. **Unit tests**, in the owning service: anything one module can get wrong on its own, edge cases included.
2. **The app-harness E2E specs** ([`.claude/harness/docs/TESTS.md`](.claude/harness/docs/TESTS.md)): a main user flow across services, run from source with every third party faked. They never assert what only the installed app has — bundled binaries, the frozen bundle, DLL imports, the launcher, the installer, the updater.
3. **The release smoke suite** ([`delivery/docs/SMOKE.md`](delivery/docs/SMOKE.md)): whether build, freeze, stage and install produced the app the source tests proved. Each test names a failure only packaging can cause, and never re-proves flow behaviour — UI wording, step order, how an error code renders.

A check that needs both splits: the flow goes in the harness, and smoke keeps only the packaging fact. Smoke may read a step status, an error code or a third party's verbatim text as the evidence of that fact, never assert the flow around it. A flow check smoke holds because no harness spec covers it yet is named as such in its own doc. Each suite's own doc holds its detailed scope.

## Linting

Every service is linted, and new code must land lint-clean — `npm run lint` from the repo root runs both linters over everything.

Both catch bugs, never style — undefined names, unused symbols and arguments (a load-bearing unused name takes a `_` prefix), plus ruff's bugbear — so they run in about a second. Reach for an inline `eslint-disable` / `noqa` only with a reason on the same line; if a rule is wrong repo-wide, change the config instead.

Style is separate and automatic: `ruff format` + import sort for Python, prettier for JS/TS/CSS (`.prettierrc` keeps `frontend/` and `mobile/` semicolon-free and `downloader/` semicolon'd, matching what each already was). Never hand-format — `.claude/hooks/format.sh` rewrites changed files at the end of every turn.

`.claude/hooks/lint.sh` runs both linters on changed files at the end of every turn and every subagent, and `.claude/hooks/typecheck.sh` typechecks `frontend/` and `mobile/` the same way. A green hook means the code parses and typechecks — never that it works. `.claude/hooks/extract.sh` re-extracts the Lingui catalogs when `frontend-dev` finishes and blocks on a missing Hebrew translation. How the hooks work is in [`.claude/hooks/CLAUDE.md`](.claude/hooks/CLAUDE.md), and a hook never lands or changes behaviour without its tests in `.claude/hooks/tests/`.
