# CLAUDE.md — frontend

React + Vite + TypeScript SPA driving the lecture pipeline. It calls the FastAPI backend (:8000) for runs
and the course tree, the database service (:8001) for every other filesystem read and write, and the two
downloader services (:3052, :3053) for the downloads page; the Vite dev server only serves the SPA.

## Running

```bash
npm run dev      # localhost:5173
npm run build    # tsc -b && vite build → dist/
npm run test     # vitest run
npm run extract  # update the Lingui catalogs — see docs/I18N.md
```

The frontend reads no env var beyond the dev-only `VITE_*_URL` service overrides and the build-time
Sentry ones ([docs/SERVICES.md](docs/SERVICES.md) §sentry.ts). Service URLs, the launch
secret and everything else packaged come from the Electron preload bridge (`services/runtime.ts`), falling
back to those overrides, then the dev ports — see
[docs/SERVICES.md](docs/SERVICES.md).

## Docs

| Doc                                        | Covers                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md)    | layering, SSE refresh, routes, error boundary, Combobox/Select, ordered lists, segmented switches, styling, test ids    |
| [SERVICES.md](docs/SERVICES.md)            | the boundary rule, http client and errors, each service, the bridge, URL encoding |
| [LECTURES.md](docs/LECTURES.md)            | pipeline constants, lecture view, materials, Study with AI, runner state, sidebar, tree pane |
| [EDITOR.md](docs/EDITOR.md)                | the summary editor: save cycle, `PdfViewer`, `MarkdownEditor`                     |
| [OVERVIEW.md](docs/OVERVIEW.md)            | course overview: extractors, generate/continue/re-generate, per-slug gating       |
| [MERGED-PDFS.md](docs/MERGED-PDFS.md)      | the merged-PDF history page, one merge's page and the create page: run state, picker, drag-and-drop order, submit |
| [DOWNLOADS.md](docs/DOWNLOADS.md)          | downloads page: tabs, auth, the Moodle lock, session, discovery, row edits, already-downloaded rule |
| [EXTENSION.md](docs/EXTENSION.md)          | the Downloads Extension tab's guide: steps, bridge-absent state, screenshot drop-in |
| [JOBS.md](docs/JOBS.md)                    | following a download: the jobs reflection, grouping by `ref`, bars, retry         |
| [BULK.md](docs/BULK.md)                    | a section's or playlist's "Download all": the reflected run, derived outcome, passcode |
| [SETTINGS.md](docs/SETTINGS.md)            | the settings, the store, the first-run wall, prerequisites, accounts, Drive consent |
| [CUSTOMIZE-SUMMARY.md](docs/CUSTOMIZE-SUMMARY.md) | the summary-prompt page: the scope card, autosave store, new sections, the length range, the live preview |
| [REMOTE.md](docs/REMOTE.md)                | the Remote access page: sidebar row, one QR slot (install or pair), phones with access |
| [SEARCH.md](docs/SEARCH.md)                | client-side corpus, find → group → build, snippets, paging                        |
| [I18N.md](docs/I18N.md)                    | translated chrome vs. untranslated data, Hebrew voice and vocabulary, extract, RTL |
| [TOUR.md](docs/TOUR.md)                    | the first-launch guided tour: steps, callout placement, seen flag, recapture                |
| [TESTING.md](docs/TESTING.md)              | vitest conventions, verifying layout with Playwright, stable selectors            |

There are no sub-services under `frontend/` — this is the only CLAUDE.md.

## Rules

- Each file under `services/` is the single boundary for one external concern — no raw `fetch`,
  `EventSource` or `react-toastify` at call sites.
- Open every file and outside link through `services/open.ts` — never `window.open`, `target="_blank"` or
  an outside `href` without `preventDefault()`. Packaged, the first two do nothing; the last loads the site
  in the app window, secret included.
- A progress bar always gets the full width its row offers, never a column beside other content ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) Styling).
- Render a lecture's stages and state from its `progress`, never from its files ([docs/LECTURES.md](docs/LECTURES.md)); step wording is in
  `features/lectures/pipeline/pipeline.ts`; build URLs with `shared/utils/url.ts`;
  route patterns come from `shared/utils/routes.ts`.
- Every user-facing string goes through a Lingui macro, every direction-sensitive CSS declaration is a
  logical property bar the exceptions listed there, and an input with suggestions takes the UI direction, not `dir="auto"` ([docs/I18N.md](docs/I18N.md)).
- A service failure renders through `shared/i18n/serviceErrors.ts` and `ServiceError`, never its raw
  `message`; adding a failure means a row there and one in [../docs/ERROR-CODES.md](../docs/ERROR-CODES.md),
  which `shared/i18n/errorCodeDrift.test.ts` holds in step with what the services emit.
- Inside a feature, folders are sub-features (components, `.css`, logic, hooks and tests together), never file
  types; shared logic sits at the feature root ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §Folder layout).
- `shared/` and `services/` never import from `features/` (`eslint.config.js`); a module a second other feature needs moves to `shared/`.
- UI lives in components, not contexts or hooks — those expose state and callbacks only.
- An empty or no-results state is always an `EmptyCard` (`shared/components/EmptyCard.tsx`), never a bare string; `compact` shrinks it for a sidebar, modal or popover list.
- Import via `@/` (`src/*`, set in `tsconfig.json` and `vite.config.ts`) for anything outside the current
  directory; siblings may be relative.
- Tests assert decisions, never markup, CSS or translated copy; a UI-state bug fix moves the deciding
  logic into a pure function and tests it in the same change ([docs/TESTING.md](docs/TESTING.md)).
- A new UI state needs a stable selector; `data-testid` is reserved for the smoke suite
  ([docs/TESTING.md](docs/TESTING.md)).
- A component's styles live in `X.css` beside `X.tsx`, or in a named `src/styles/*.css` when 2+ components
  share the class; every component imports every stylesheet that affects it. There is no global stylesheet
  beyond `styles/tokens.css`, and cross-file rules disambiguate by specificity, never source order.
- Every colour, size and space step comes from a `styles/tokens.css` custom property — no new hex, no
  off-scale padding. The one exception mirrors another service's constant and names its source in a
  comment (`MarkdownEditor.css`'s callout tints). Buttons are `.btn` + a variant (`--primary` once per view, except that each not-yet-downloaded recording row's Download is primary; a second main action is `--secondary`), state labels `.chip` + a
  variant, run state `StatusNode` ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §Styling). Buttons use the palette: blue (`--accent` family), white and their tints, with green (`--success`) and red (`--danger`) kept for done and destructive states; no black or near-black button unless the user explicitly asks.
- A hover hint is `<Tooltip>`, never a DOM `title` ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §Styling).
- Hooks and components keep a narrow surface: more than ~5 returned fields or ~5 props is a design smell —
  split it or reconsider the boundary.
- Multi-window use is unsupported: a raw database write or delete that sends no notify leaves a second window stale ([docs/SERVICES.md](docs/SERVICES.md) §`database.ts`).
- When a change makes these docs stale, update them in the same pass.
