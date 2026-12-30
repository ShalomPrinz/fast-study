# Architecture

## Two backends, no Vite backend

The SPA calls the FastAPI backend (:8000) for runs and timing stats and the database service (:8001) for
everything filesystem-backed; the Vite dev server hosts no API. The browser never reads `DATA_ROOT`, so
never add a backend endpoint answering "does file X exist" — that is the database service's job.

## Layering

| Dir                      | Rule                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| root (`App`, `types.ts`) | flat, no subdirs                                                                                 |
| `generated/`             | the services' reply types and the settings rules, written by `npm run types`, never by hand      |
| `styles/`                | `tokens.css` plus the shared-vocabulary stylesheets — see Styling                                |
| `app/`                   | the shell: `Layout` (providers, sidebar, captcha banner, outlet, Drive consent prompt), `InitGate`, error boundary |
| `services/`              | one file per external concern, shared by all features, never split per feature                   |
| `shared/`                | building blocks with cross-feature consumers (components, contexts, hooks, utils, sidebar shell) |
| `features/<x>/`          | one slice per page: flat, or split into sub-features — see Folder layout                        |

- `App.tsx` and `app/` are the composition root: they may import anything from any feature.
- `shared/` and `services/` never import from `features/`; `eslint.config.js` enforces it.
- A module another feature imports stays in its owner's sub-feature folder while one other feature uses it. Once a second other feature, or `shared/` or `services/`, needs it, it moves to `shared/`, into the folder for its kind.

## Folder layout

Inside a feature, folders are sub-features (vertical slices), never file types. A small feature is flat at its root; a larger one is split into sub-features (rule 3). `shared/` is the exception: a cross-feature primitives library, organised by kind (`utils/` is the largest folder and may exceed the ~20-file rule). The rules:

1. A sub-feature folder holds its components, their `.css`, their pure-logic `.ts`, hooks, contexts and tests side by side, so one piece of UI is edited in one folder.
2. Logic or a context used by several sub-features of the feature lives at the feature root, or in a named folder for a concern the whole feature shares (`downloads/session/`). Logic used by one sub-feature lives in it.
3. Split a folder when it passes ~20 files. No `index.ts` barrels.
4. Import with `@/` for anything outside the current directory, relative for siblings.
5. Module paths in one folder (filename without extension or `.test`) must differ by more than case: `CoursePicker.tsx` beside `coursePicker.ts` breaks the Windows and macOS builds (TS1149). `.claude/hooks/lint.sh` enforces it.

`features/downloads/` is the worked example: `account/`, `bulk/`, `captcha/`, `course-picker/`, `folder-pick/`, `jobs/`, `manual/`, `media-note/`, `moodle-lock/`, `recordings/`, `rows/`, `session/`, `source/`, `tabs/`, plus the root files only the view or several sub-features share. `features/lectures/` and `features/settings/` follow the same shape, as do `merged-pdfs/` (`history/`, `create/`, `types.ts`), `customize-summary/` (`sections/`, `preview/`) and `course-overview/` (`extractor/` beside the view, its context and the branch logic), while `search/`, `runner/`, `tour/` and `extension/` are small enough to stay flat; `settings/` has one folder per settings field family (`api-keys/`, `data-root/`, `moodle/`, `summary-models/`, `drive/`, `privacy/`, ...) beside `SettingsView`, `InitWall` and the form logic (`patch`, `required`) both share.

**UI belongs in components.** Contexts and hooks hold state and expose callbacks; they never render toasts
and never import `react-toastify`. A context that must surface a message takes a `sendUpdate(kind,
message)` callback (`Layout` passes `toast`) or returns a result its caller toasts. A provider that owns a
modal (`PendingUploadProvider`) renders it itself.

## SSE-driven refresh

The database service owns one notify channel. `services/events.ts` opens a single `EventSource` on the
first subscriber and closes it on the last, and every open — reconnects included — fires each subscriber,
so notifies lost while the database was down resync; `useNotify(cb, topics?)` is the only interface. `SnapshotProvider`
(behind `CourseTreeContext` and `RunnerStatusContext`) and `CourseOverviewContext` refresh on notify — nothing
polls. The backend notifies on every meaningful state change, and the downloader after a download.

A notify carries topics (`runner`, `tree`, `settings`, `drive`; vocabulary and meaning in
[../../database/docs/EVENTS.md](../../database/docs/EVENTS.md)), and a subscriber that names its topics is called, with the ones
matched, only when the event carries one of them. An untagged event, any unknown topic, unparsable data and every `open` fire everyone
with all its topics, so a missed tag refetches more, never leaves a view stale. `notifyTopicDrift.test.ts` fails on a topic literal
outside the vocabulary at any notify call site.

`SnapshotProvider` fetches the backend's `/status` and `/tree` as one pair and applies both in one render, since pages
combine them — a step's button, the lecture header's state, `/running`'s not-queued list. On mount, every untagged or
both-topic notify and every `refreshCourses()` it refetches both; a `runner`-only notify refetches `/status` alone and a `tree`-only one `/tree` alone
(`shared/utils/refreshSides.ts`). When a read settles, each side is applied unless a newer read's same side already was, so a lone
`/status` never drops an older pair's `/tree`.
One `/tree` read is out at a time, since overlapping full reads slow each other several-fold: refreshes that want a tree meanwhile
share one follow-up sent when its `/tree` settles, whatever its `/status` does, or after 10 s without an answer
(`shared/utils/treeTurns.ts`). A lone `/status` never waits: a `runner`-only notify sends one at once, and so does `markStarted`,
beside its pair, so a step this window started shows without waiting for the tree. Running a lecture's remaining steps shows with the
pair its first step's notify asks for, since the backend lists that run only once it has checked the lecture's files.
Senders include `tree` whenever anything was written since their last notify on that path
(rule in [../../database/docs/EVENTS.md](../../database/docs/EVENTS.md)), so a finished step shows as pending only while a lone `/status`
is ahead of a tree read still out or waiting. If one side fails the other still applies; a failed `/tree`
settles `loaded` and sets `loadFailed` only when no newer `/tree` fetch has been issued or is waiting; a later success clears `loadFailed`.

The downloader server has its own stream, reflected by `DownloadJobsProvider` and `SectionRunsProvider`
([JOBS.md](JOBS.md), [BULK.md](BULK.md)): a contentless ping plus one snapshot fetch per ping and per
connect, since the stream itself is memoryless.

A fetcher that a notify burst can re-trigger wraps its promise in `useLatestRequest()`, which settles only
the newest call (superseded ones resolve `undefined`, even on failure) so a late answer cannot overwrite a
fresher one. The unkeyed merged-PDF and course-heading fetches, and the overview's files-and-meta and status halves,
use `useNewestRequest()` instead: any answer newer than the one shown lands, since under a steady notify stream
an answer can always be overtaken before it arrives, and latest-only would never settle. `SnapshotProvider`
keeps the same rule itself, judged when a pair is applied rather than when each side answers.

Everything that ticks — `ProgressBar`'s ETA, `RetryLine`'s countdown, the overview's elapsed clock — reads
`useNow()` (`shared/hooks/`), one module-level 1 s timer that runs only while a component is subscribed,
so all of them update in one commit and an idle app has no periodic wakeup. A component reads a fresh
clock on mount; `.progress-fill`'s `1s linear` width transition matches the tick, so the bar moves continuously.

## Routes

`react-router-dom` v7, declared in `App.tsx` from the patterns in `shared/utils/routes.ts` (also what
`useMatch`/`matchPath` take). Every route renders inside `Layout`; `/`, the overview and
`/:course/:lecture` also sit under the pathless `LecturesLayout`, which adds the tree pane.

| Path                       | View              |
| -------------------------- | ----------------- |
| `/`                        | empty state       |
| `/course/:course/overview` | `CourseView`      |
| `/course/:course/merged`   | `MergedPdfsView` ([MERGED-PDFS.md](MERGED-PDFS.md)) |
| `/downloads`               | `DownloadsView`   |
| `/downloads/add-course`, `/downloads/edit-source/:course` | `DownloadsView`, nested: its panel pages |
| `/search`                  | `SearchView`      |
| `/running`                 | `RunnerView`      |
| `/remote`                  | `RemoteView`      |
| `/customize-summary`       | `CustomizeSummaryView`, `?course=` for one course ([CUSTOMIZE-SUMMARY.md](CUSTOMIZE-SUMMARY.md)) |
| `/settings`                | `SettingsView`    |
| `/:course/:lecture`        | `MainView`        |
| `/:course/:lecture/edit`   | `EditSummaryView` |
| `/course/:course/assignment/:assignment/edit/:doc` | `EditAssignmentDocView` |
| `*`                        | redirect to `/`   |

`BrowserRouter` runs with `useTransitions={false}`, so a navigation is an ordinary update that commits in
the same render as any state set beside it. As a transition it would commit after them, so a page following a
rename would render the refreshed tree under its old route for a frame — "not found". Nothing here suspends
(no `Suspense`, `lazy` or data router), so a transition bought nothing to give up.

A rename's follow navigates with `replace`, so Back skips the old name's dead URL instead of landing on "not found".

`kind` is the query param `?kind=recitation`, propagated everywhere, never a segment. The static segments
outrank `/:course/:lecture` in v7 ranking, and a pathless layout adds no segment. The overview is three
segments rather than `/course/:course`, which would outrank `/:course/:lecture` and hide every lecture of a
course named `course`.

The sidebar's rows are all routes and exactly one is active per page: the static routes claim
their own, Lectures claims the rest. Leaving `/downloads` unmounts its view, so `Layout` also mounts the
downloads providers, and discovery, edits, jobs and runs outlive the route ([DOWNLOADS.md](DOWNLOADS.md)),
plus the extension's folder-picker listener ([EXTENSION.md](EXTENSION.md)).

Every name param is read through `routeParam`: React Router turns a literal `%2F` inside a decoded segment
into `/`, and a name never holds `/` (the database strips it), so mapping `/` back is exact.

Route params are user-editable, so `MainView`, `EditSummaryView`, `EditAssignmentDocView` and `CourseView` resolve them against
`CourseTreeContext` first: spinner until `loaded`, then `NotFoundPanel` (`shared/utils/notFound.ts`).
`loaded` exists because an unresolved param and an unfetched tree both look empty, so a typo would spin
forever; it flips only when a tree actually lands or the fetch fails, never on a superseded response.
`CourseView` checks above `CourseOverviewProvider`, so a nonexistent course issues no overview requests.

`app/InitGate` wraps the route table and shows the first-run wall until the required settings exist
([SETTINGS.md](SETTINGS.md)).

## Error boundary

`app/ErrorBoundary` wraps `<App/>` inside `BrowserRouter`, so a render error anywhere below becomes a
fallback (timestamp, URL, user agent, both stacks, a copy button) instead of a blank page. It is keyed on
`location.pathname`: the fallback replaces the sidebar too, so its Home link is the only way out and only a
remount clears the error. Malformed escapes like `/a%/b` never reach it — the host rejects them first.

`componentDidCatch` reports each caught error through `services/sentry.ts` unprompted, with the route and
the component stack, so every render crash lands in Sentry. The outcome renders **in place, never as a
toast** — the fallback has replaced the `App` that mounts the `ToastContainer`: the event id on success
(`.error-sent`), or a failure (`.error-sent--failed`) pointing at Copy details. It renders only while
reports are sent (`isReporting()`); browser dev, a DSN-less build and a switched-off launch say nothing.

## Combobox

`shared/components/Combobox({ id, value, options, onChange, onPick?, onBlur?, placeholder?, className?, inputClassName?, ariaLabel?, dir?, autoFocus? })`
is the one free-text ARIA combobox: unedited since focus it lists every option (a prefilled value never hides
the others), typed text filters (`shared/utils/filterOptions`); arrows, Enter and click pick, Escape closes.
`onPick` fires only for a chosen option. The host passes the input's look (`inputClassName`) and layout
(`className` on the wrapper). `autoFocus` focuses it on mount with the caret after its text, which opens the list too;
a download row's name editor uses it.

## Select

`shared/components/Select({ value, options, onChange, id?, label?, variant? })` is the one fixed-set dropdown, replacing
every native `<select>`; the free-text `Combobox` is the other pattern. Options are `{ value, label, lang?,
placeholder?, dividerBefore? }`; `placeholder` greys the closed trigger on its empty-value row. It is a select-only
ARIA listbox: focus stays on the trigger (`aria-activedescendant`), the panel is a `popover="manual"` top-layer
div placed from the trigger's rect (flipping above near the bottom, dividing by an ancestor's CSS `zoom`, as on the
init wall) and closes on Escape, Tab or an outside pointerdown (`isOutsidePress` against trigger and panel).
Arrows, Home/End (`nextIndex`) and type-ahead (`typeAheadIndex`) live in `shared/utils/listbox.ts`. `id` lets a
`<label htmlFor>` name it. `variant="chip"` is the tinted pill Search puts at the end of its field; its panel is
240px, aligned to the trigger's inline-end edge, headed by `label`. The trigger's `data-options` carries every
option label for the settings-page search.

## Ordered lists

A short list the user orders by ▲/▼ takes `shared/hooks/useRowMove` for the move and `shared/components/MoveButtons` for the arrows
(the Settings models, the summary's sections). The moved row and its neighbour slide into each other's place together (FLIP, 200 ms, the moved row on
top), each by its own distance, so rows of different heights land right; a click mid-slide is ignored and reduced motion swaps at once. The top row has
no ▲ and the bottom no ▼, their slots kept empty so the columns line up. The focus stays on the moved row's arrow, or its other one
where that is gone. The rows need `position: relative` and a background, or the slide shows one through the other.

## Segmented switches

`.mode-toggle` is the language switcher's light control (a `--nav-track` track, a white raised active segment); `.mode-toggle--light` is the same control on a page surface, shared by the Downloads page tabs and scope switch, the manual download and each recording's kind toggle so they
read as one family. `.mode-toggle-count` rides a segment's label.

## Styling

No link starts a native drag: `tokens.css` sets `a { -webkit-user-drag: none }`, so no ghost of the page title and URL trails the cursor — in the error boundary too, which renders outside `Layout`. A new link needs no `draggable` attribute.

Plain global CSS whose class names are byte-identical to the `className` strings, so one grep hits markup
and rule. A component's CSS is `X.css` beside `X.tsx`. A class two or more components render lives in a
named `src/styles/` stylesheet, and **every component using it imports it** rather than relying on a
parent — Vite dedupes, and a component's imports stay the exhaustive list of what can style it.
`styles/tokens.css` is the only global sheet (reset, `html/body/#root`, the link-drag rule, custom properties, no class
selector), and `main.tsx` imports only it and the fonts; `.claude/hooks/lint.sh` enforces both, plus the
absence of a root `index.css`. It also blocks when the same selector sets the same property in two stylesheets (an
equal-specificity tie only source order decides); a qualified override is a different selector and passes.

A progress bar (`ProgressBar`, `JobProgressBar`, the import bar) always spans the full width its row offers, below the text it belongs to, never in a column beside a sibling (the sidebar placeholder is only as wide as the sidebar). A step row that wants the ETA label on the step line gives `ProgressBar` `className="pipeline-progress"`; `styles/pipeline-card.css` then turns that row body into a grid (via `:has(> .pipeline-progress)`, so no other row is affected) with the label at the line's end and the track beneath. The lecture and merged-summary pages share it.

Every colour, size and space step resolves to a `tokens.css` property, whose comments give each its role.
The filled primary button is the accent. Buttons use the palette: blue (`--accent` family), white and
their tints, with green (`--success`) and red (`--danger`) kept for done and destructive states; no black
or near-black button unless the user explicitly asks. Fonts are self-hosted through `@fontsource` so the
app renders offline; Heebo is Hebrew-first, JetBrains Mono carries filenames, counts and durations. The
shell scrollers (nav list, tree course list, main column) take one thin thumb from
`styles/scrollbar.css`, imported by `Layout`.

`.btn` + one variant is the whole button vocabulary, `.chip` + five colour variants
the whole state-label vocabulary, and `StatusNode` the six row states (`done`, `running`, `pending`,
`failed`, `quota`, `removed`) at one size. `PageHeader` opens every full-page view with one primary action, and `.pipeline-card` holds its rows on the lecture and overview pages. The toast surface is skinned in
`services/toaster.css`.

The button ladder, highest to lowest: `--primary` (solid blue; the view's main action), `--secondary` (white with a
blue outline; a second main-looking action), `--ghost` (grey outline, blue on hover and focus; row-level and
dense actions), `--info`/`--success` (tinted not-yet/done study state), `--danger` (destructive). One primary per
view; a second main-looking action is secondary.

`shared/components/Tooltip` is the one hover hint: `<Tooltip content={…} placement="top">` wraps a
child that takes a ref, opens after 400 ms on hover or on keyboard focus, and renders nothing for an
empty `content`. `placement` is `top`/`bottom`/`inline-start`/`inline-end`, the logical sides resolved
against the document's `dir`. A disabled button gets its hint on hover only, with no wrapper: it takes no keyboard focus, and Chromium still fires hover on it.
A disabled form control (input, checkbox, radio, select, combobox) gets its hint on the wrapper that contains it (its `<label>`, or the field's container), since a disabled native input does not reliably deliver pointer events.
Every disabled button or form control passes its reason as its `content` while disabled, with the fix when there is one (missing input or prerequisite, lock, unaccepted policy); busy states (saving, checking, a run in progress) say what is busy.
It is `position: fixed`, so it never grows the window's scroll height, and closes on any ancestor scroll.
The pointer can move from the anchor into the hint (`safePolygon`) and drag-select its text; a drag that drifts out does not close it, and one released outside keeps it open while it holds the selection.
A drag-select that starts in a hint stays in it: the page is `user-select: none` for the drag, and past the hint's edge the selection extends to the hint's start or end (`clampedSelectPoint`).
Presses in a hint never reach its anchor's React handlers, and every popover's outside-press check goes through `isOutsidePress` (`shared/utils/tooltip`), which counts a hint as inside.
An icon-only control keeps its accessible name as `aria-label`, since the tooltip only describes it.

**No cross-file rule may depend on source order.** Vite's import order differs between dev (per-module
`<style>` tags) and prod (one concatenated sheet), so equal-specificity rules resolve unpredictably;
disambiguate by specificity. Where two rules genuinely collide at equal specificity (`.pipeline-row` /
`.pipeline-row--running`), both live in one file in winning order with a comment — why a few single-user
classes sit in a shared sheet. Verify a suspected collision against the built bundle.

User-supplied text renders with `dir="auto"` ([I18N.md](I18N.md)).

## Smoke-suite test ids

`data-testid`s exist only as a contract for `delivery/smoke/`, which drives the packaged app and never
reads visible text. Renaming, removing or re-scoping one is a smoke-suite change; add none for anything
else. A value the suite asserts on rides a `data-*` attribute spelled as the code's enum, never a
translated string.

| id                            | extra attributes                                                                                                         | component                                         | marks                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------- |
| `init-wall`                   | —                                                                                                                        | `features/settings/InitWall.tsx`                  | the first-run wall's root                       |
| `init-wall-submit`            | —                                                                                                                        | `features/settings/InitWall.tsx`                  | its save button (`disabled` until complete)     |
| `api-key-input`               | `data-provider`: `gemini` \| `groq`                                                                                      | `features/settings/api-keys/ApiKeyField`        | a key input, wall and `/settings`               |
| `api-key-status`              | `data-provider`; `data-status`: `prefix` \| `checking` \| `valid` \| `rejected` \| `unverified`, absent when blank       | `features/settings/api-keys/ApiKeyField`        | that key's probe line                           |
| `data-root-input`             | —                                                                                                                        | `features/settings/data-root/DataRootField`      | the data folder input, wall and `/settings`     |
| `browser-prereq`              | `data-status`: `checking` \| `available` \| `missing` \| `unknown`; `data-channel`: `chrome` \| `msedge` when available  | `features/settings/browser-prereq/BrowserPrereqField` | the browser prerequisite; on the wall only once missing |
| `browser-prereq-install-link` | —                                                                                                                        | `features/settings/browser-prereq/BrowserPrereqField` | the install link, rendered only when missing    |
| `lecture`                     | `data-course`, `data-lecture`; `data-kind`: `lecture` \| `recitation`                                                    | `features/lectures/sidebar/tree/LectureItem`      | a tree pane lecture row                         |
| `lecture-view`                | `data-course`, `data-lecture`, `data-kind`                                                                               | `features/lectures/MainView.tsx`                  | the lecture page's root                         |
| `step-status`                 | `data-step`: `audio` \| `prepare` \| `transcribe` \| `summarize` \| `pdf` \| `drive`; `data-status`: `done` \| `running` \| `pending` \| `failed` \| `quota` | `features/lectures/MainView.tsx`                  | one pipeline row that has a step                |
| `lecture-error`               | —                                                                                                                        | `features/lectures/MainView.tsx`                  | the lecture's last run error                    |
| `lecture-error-message`       | —                                                                                                                        | `features/lectures/MainView.tsx`                  | that error's sentence, and any raw detail       |
| `pdf-hero` | — | `features/lectures/pdf/PdfHero.tsx` | the lecture's PDF hero, once `summary.pdf` exists |
| `pdf-thumbnail` | — | `features/lectures/pdf/PdfHero.tsx` | its page-1 thumbnail, a button opening the PDF |
| `pipeline-collapsed` | — | `features/lectures/MainView.tsx` | the collapsed "Summary ready" row |
| `pipeline-steps-open` | — | `features/lectures/MainView.tsx` | the collapsed row's button that opens the steps modal |
| `pipeline-steps-modal` | — | `features/lectures/pipeline/PipelineStepsModal.tsx` | the steps modal's panel |
| `pipeline-steps-close` | — | `features/lectures/pipeline/PipelineStepsModal.tsx` | the steps modal's floating Close |
| `drive-consent-modal`         | —                                                                                                                        | `app/DriveConsentPrompt.tsx`                      | the Drive consent modal's body                  |
| `downloads-tab` | `data-tab`: `university` \| `extension` \| `manual` | `features/downloads/tabs/DownloadsTabs.tsx` | one tab trigger |
| `manual-source` | `data-source`: `link` \| `file` | `features/downloads/manual/ManualDownload.tsx` | the Link / File from computer switch |
| `manual-file-input` | — | `features/downloads/manual/ManualFileSource.tsx` | the hidden file input (`setInputFiles`), present in File mode while no file is chosen |
| `manual-course-input` | — | `features/downloads/manual/ManualDownload.tsx` | the course combobox's input; `fill` commits a typed name (a new or existing course), no Enter needed |
| `manual-kind` | `data-kind`: `lecture` \| `recitation` | `features/downloads/manual/ManualDownload.tsx` | the Type buttons, absent while only lectures are allowed |
| `manual-name-input` | — | `features/downloads/manual/ManualDownload.tsx` | the name combobox's input, suggesting the course's items of the chosen kind |
| `manual-import-start` | `data-mode`: `copy` \| `move` | `features/downloads/manual/ManualDownload.tsx` | the Copy / Move buttons (`disabled` with a tooltip until startable) |
| `manual-import` | `data-course`, `data-lecture`, `data-mode`; `data-status`: `running` \| `done` \| `error` \| `cancelled`; `data-original-kept`: `true` \| `false`, only when done; `data-code`: the failure's code, only when error | `features/downloads/manual/ManualImportList.tsx` | one local-file import card |
