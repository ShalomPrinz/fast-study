# Course overview

`/course/:course/overview` — per-course cross-lecture summaries ("extractors"), one branch each.

## Shape

`GET /overview/extractors` returns `{ slug, title, phases[] }`. `OVERVIEW_STEPS` maps each phase to its
output file (`{slug}.txt` / `.md` / `.pdf`) and label, and `stepsFor(phases)` picks one extractor's subset.
Everything derived (`generatedFiles`, `lastGeneratedFile`, `startedSlug`, `branchStatus`) goes through
`stepsFor`, so a new phase is a one-table change. The backend's `title` is English developer copy:
`extractorTitle` names each slug from the catalog and falls back to `title` only for a slug it does not know.

`CourseOverviewContext` is data-only: extractors, the `overview/` listing, meta and status. On a notify
it refetches what the topics name — `runner` the status, `tree` the listing and meta, untagged all three — behind
`useNewestRequest` and applies them in one render. Status lands alone only on a `runner`-only notify, which senders
send only when nothing was written since their last notify ([../../database/docs/EVENTS.md](../../database/docs/EVENTS.md)),
so a finished extractor never shows "Generate" again beside a stale listing; a
side that fails alone keeps its last value, and a triple fetched before a course switch is dropped.
`generate(names?, fromPhase?, skipExisting?)` triggers and refreshes — refused or not — but never toasts;
the caller toasts a `busy` `RunInitResult` and the rejection a refused run throws.

## The view

`CourseView` shares the lecture view's frame: a `PageHeader` (the generating extractor, lecture and
recitation counts, how many are fully processed, `GenerateAllButton`) over `CurrentStudy` — one centred
nav tile per track — then one `.pipeline-card` of branch rows. Each tile names and opens its track's current item
([LECTURES.md](LECTURES.md) §Tree pane); with none — all done, or the track is empty — it disables, and one
green line beneath both tiles joins each such track's note. A lectures-only course has one track, so one
tile and no recitation count. A running branch shows its phase and a clock counting up from `startedAt` where a lecture shows an
ETA — elapsed, since `timing.db` records no overview operation to estimate from. A branch waiting on a Gemini auto retry (`extractors[slug].retry`) shows `RetryLine` under its row,
whose menu runs it now (`runOverviewRetryNow`) or cancels it (`cancelOverviewRetry`). Expanding a branch shows
its phases as nodes over its files as monospace chips; only the branch's final PDF opens.

## Generate vs. continue vs. re-generate

The distinction is `skip_existing`, the feature's core rule:

- **Header button** — `skipExisting=true`, no filter: "Generate Course Overviews", then "Continue Generating" once any
  output exists, then a disabled "All Generated"; only the two enabled labels carry a hover hint. It only fills gaps, so it never overwrites and needs
  no confirm.
- **Row "Generate"** (a branch not fully done — fresh, failed or partial) — `generate([slug], undefined, true)`: skips
  every phase whose output already exists and rewrites nothing, so it needs no confirm; on a fresh branch it runs every phase.
  Like the header button it keeps an existing output even when it is older than its input.
- **Per-extractor ↺** — `generate([slug])`, overwriting; the confirm lists every `{slug}.*` rebuilt.
- **Per-phase** — `generate([slug], phase)`: that phase and every later one. A completed phase node is
  itself the control; the confirm lists that suffix.

Explicit overwriting is always per-slug or per-phase and always behind a confirm.

## Per-slug gating

`GET /overview/status` returns an aggregate `running` plus per-slug `{ status, phase, startedAt }`,
because several extractors can run on one course at once. Only the header gates on the aggregate; each row
gates on its own slug, so one branch can be re-generated while another churns. `startedAt` is stamped once
per chain, so the clock counts the whole branch.

`branchStatus` is the single derivation of a row's `{ running, done, error, warning }`: `done` means the
extractor's _last_ file exists, and `warning` is the neutral channel — a skipped phase's reason, else a
`{slug}.pdf` that rendered despite LaTeX errors. Either way the row stays green, with a ⚠
`PdfWarningBadge` and no toast. A skip is not a failure, so `no_snippets_found`, `no_summaries_found` and
the overview's `missing_prerequisite` read through `serviceErrors.ts` onto that badge rather than an error
toast; `already_generated` is suppressed, since the row already reads as done and every "Generate Course Overviews"
pass re-stamps it. With no warning, `branchBadge` shows the ≠ stale badge when an earlier output is newer than
`{slug}.pdf` — a failed analyze/to_pdf over an already-moved meta range, which survives a backend restart.
Errors toast once per `(course, slug, failure)` through `useReportOnce` — a transient Gemini code as one
`failedRunSentence` naming the phase, branch and course, any other led by the branch title — pruned only
within the current course so switching back does not re-toast. The toast's send also reports a row-less failure
to Sentry, so only a failure that actually toasts is reported; a failure with no code and no prose (`isBare`) shows
just the translated `failed` and is not reported.

`overview/meta` gives per-slug lecture/recitation ranges and `generatedAt`, rendered by `formatRange`
("Lectures 2-9, Recitations 1-4"; a lectures-only course shows one "Lectures 1-9" span over both
ranges, whatever meta it was generated with) and a short date with the full timestamp on hover.
