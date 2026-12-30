# Course overview

`course/` aggregates across a whole course's lectures; the per-lecture side is [PIPELINE.md](PIPELINE.md). It mirrors `pipeline/` in shape (registry + workers + runner) but is keyed by `(course, slug)` instead of `(course, lecture, kind)`, so it runs on a job engine of its own rather than the per-lecture one.

Outputs land in `{DATA_ROOT}/{course}/overview/` via the database service's overview endpoints.

## Extractors and phases

`course/overview.py` is a **pure registry** — it declares extractors and their phase chains and imports NO worker module, because every worker imports it back.

- `Phase` is a value-type enum: each member carries `.id` (wire/CSV/status string) and `.suffix` (on-disk output suffix). `EXTRACT`→`.txt`, `ANALYZE`/`TOPICS`/`COMPILE`→`.md`, `TO_PDF`→`.pdf`.
- `Extractor` declares `phases` as a ClassVar tuple — phase order is intrinsic to each extractor, there is **no global phase-order table**. `phases_from(from_phase)` yields the sub-chain to run; `output_file(phase)` is `f"{slug}{phase.suffix}"`.
- `PatternExtractor` (exam-hints, student-qa, pitfalls): EXTRACT → ANALYZE → TO_PDF. Its Gemini prompt is `assets/instructions/overview/{slug}.md`.
- `ImmediateExtractor` (topics): TOPICS → TO_PDF. It **collects, it doesn't analyze** — `collect.py` reads each `summary.md` directly and writes `topics.md`, then reuses the shared `to_pdf` phase. No LLM call.
- `CompileExtractor` (all-lectures): COMPILE → TO_PDF. Same idea as topics but keeps the section **bodies**: `merge.py` merges every lecture `summary.md` into one full-course `all-lectures.md`. No LLM call.

An extractor only runs phases it declares, so a topics-only run never fetches transcripts and a pattern-only run never enters topics.

### Slug is the identity

Each extractor's kebab-case `slug` is the on-disk file stem, the status-map key, and the `?extractors=` CSV value. The human `title` appears only in the UI and the report header — never in a filename, where it would desync on-disk `exam-hints.txt` from a frontend lookup of `Exam Hints.txt`. Keep filenames slug-based across backend, database, and frontend.

## Phase workers

Each worker is pure work returning a `"done"`/`"skipped"` status dict, raising on failure. The runner owns the loop, status, notify, and failure isolation.

- `extract.py` — `fetch_sources` reads every transcript once; `run_extractor` writes `{slug}.txt`. Whisper transcripts are near-unbroken blobs, so windowing is by **sentence, never by line**. One window per matched sentence (`before`/`after` context), overlapping windows merged so clustered matches yield one snippet. Hebrew patterns are unanchored substrings so prefixed forms (ו/ה/ש/ב) match for free.
- `analyze.py` — reads `{slug}.txt`, sends it to Gemini with the extractor's prompt, writes `{slug}.md`. Missing `.txt` → skipped. A Gemini 503 walks the user-ordered fallback list (`GEMINI_FALLBACK_MODELS`) and raises a `model_fallback` notice on the course's overview status ([PIPELINE.md](PIPELINE.md)). A Gemini failure raises `analysis_failed` with the provider's text as `detail`, as summarize's `summarization_failed` does; a quota, key, timeout or network failure keeps `llm_client`'s own code, and a transient one is re-run by [Auto retry](PIPELINE.md#auto-retry).
- `merge.py` — merges every LECTURE `summary.md` into `all-lectures.md` (recitations excluded — this is the lecture content — except in a lectures-only course, where they join in merged order under their own `# תרגול N` heading): one `# הרצאה N` heading per lecture, its summary demoted a level (H1→H2, saturating at H6) so it nests under that heading, built-in sections dropped whole, and entries separated by a `---` rule. The prompt allows `---` in a summary only around its block of topics, never between two of them, so every in-summary rule is dropped and the only rules left are the inter-entry ones. Fenced code is opaque — a `## x` or `---` inside a block survives verbatim. Callout divs (`::: definition`) pass through so the merged PDF renders the same boxes, but the div depth is tracked per entry: any still-open div is closed at the end of its section and an orphan `:::` is dropped, so one entry's box can never swallow the next.
- `collect.py` — distills every `summary.md` into `topics.md` as **headers only** (H2 topics + nested H3 subtopics; built-in sections from `summarize.md` dropped): lectures, a `---` rule, then recitations — or one merged list with no rule in a lectures-only course. Entry headings are translated to Hebrew הרצאה/תרגול for display while sorting stays on the original English name so numeric order is unaffected. PDF's direction comes from polyglossia's `\setmainlanguage{hebrew}`, which ignores the text.
- `to_pdf.py` — renders `{slug}.md` → `{slug}.pdf` through `pipeline/to_pdf.py`'s `convert_to_pdf`. Missing `.md` → skipped. Distinct from `pipeline/to_pdf.py`: this is the per-course phase worker, that is the per-lecture md→PDF primitive it reuses. A recovered render's warning lands in `.{slug}.pdf_warning` (see [PDF.md](PDF.md)).

`summary_md.py` — the shared summary.md vocabulary both consumers need: `BUILTINS` (the summarize.md boilerplate section names), `read_course_node` (the course's `/tree` node as it is now), `lecture_content` (a summary without the user's own sections recorded with it, [PIPELINE.md](PIPELINE.md#summary-prompt)), the heading/rule regexes, the callout `DIV_MARKER_RE` (re-exported from `pipeline/pdf/text.py`, which needs the same pattern), natural sort, the overview order (`ordered_entries`, and `merged_key` for a lectures-only course), the English→Hebrew display label, and the code-fence-aware line iterator. It exists so the built-in section names have exactly one definition — collect and merge must never disagree on what is boilerplate.

`ranges.py` snapshots a source set's lecture/recitation number range (first dotted-number token per name, natural-sorted min–max, no contiguity check).

**Lectures-only course** — the database's `lectures_only` flag on the `/tree` course node (the backend never reads the setting). Merged order mirrors the frontend's: by the name's trailing whole number, a lecture before a recitation on it, then the `.sub` (Lecture 3.1, Lecture 3.2, Recitation 3, Lecture 4), then names with no trailing number by name. Recitations keep `kind=recitation` and their תרגול label. Overview files already generated are not regenerated when the flag changes.

## meta.json

`overview/meta.json` holds a per-slug snapshot of the source lecture/recitation ranges + `generated_at`. `all-lectures`' recitation range is `null` in a split course and filled in a lectures-only one, so the two ranges always name exactly the sources in the document. It is patched only when a slug's **extract**, **topics** or **compile** phase produces output — never on skip, never on a later-phase re-run — so the range is set by the first phase that ran, and later phases only build on its output. When a later phase then fails, the snapshot already names the new range while the PDF on disk is still the old one; this is accepted. While the backend runs, the mismatch shows as that slug's failure; after a restart, the frontend shows it as the stale-PDF badge. Retrying the failed phase brings the PDF in line. The merge is server-side and atomic, so parallel per-slug PATCHes of the same course can't clobber each other.

## Run model

One `generate` trigger is one `OverviewRun`. The run owns its selection (slugs, `from_phase`, `skip_existing`) and the transcript `sources` — fetched ONCE, lazily on the first slug entering extract, memoized on the instance. It does **not** own status.

State is the `engine` in `course/runner.py`, a [job engine](PIPELINE.md#job-engine) built with `errors_stay_live`: an entry outlives its run and carries the run's error itself.

- `engine.locks[(course, slug)]` — persists across runs so same-slug triggers serialize.
- `engine.live[(course, slug)]` — the shared store runs write into; entry is `{"status", "phase"?, "message"?, "code"?, "params"?, "started_at"?}`; `code` and flat `params` sit beside `message` on every skipped or errored entry ([docs/ERROR-CODES.md](../../docs/ERROR-CODES.md)). It survives after a run finishes so `get_status` can read it. `running` is DERIVED (any entry running); `phase` is per-entry and is always the **string** `phase.id` — a `Phase` object must never reach the JSON-serialized store. `started_at` is stamped once when a slug enters its chain and carried across every phase's entry rebuild, so the UI clocks the branch rather than the phase.

`execute` is slug-by-slug in declaration order. For each slug it does a non-blocking `lock.locked()` check then `async with lock`; an un-held `asyncio.Lock` acquires without yielding, so with no await in between the skip-on-collision is atomic. TOPICS and COMPILE read the course's `/tree` node as they start, not the trigger's: a lecture re-summarized while other slugs ran has new `summarySections`. A course gone by then fails the phase `course_not_found`.

**Locks are per-(course, slug), not per-course.** A run holds only the CURRENT slug's lock, so a separate trigger (the user regenerating one slug) runs a different slug of the same course fully in parallel — "let the user lead". Same slug + same course serialize; same slug in different courses run in parallel for free.

**Collision rule — first-come keeps it, other skips.** A run reaching a slug whose lock is already held by another run skips it and leaves its entry untouched; the lock-holder owns that entry. No waiting, no double work, no clobber. `try_run_generate` seeds `pending` synchronously only for slugs not already in flight, and returns `"busy"` iff every requested slug's lock is held.

Because a slug holds its lock across its whole phase chain, the UI shows one spinner per slug with no false "done" flicker between phases.

**Failure isolation.** A (slug, phase) failure marks that entry `error`, stops that slug's chain (no `to_pdf` on a failed analyze) and leaves the other slugs running. A worker exception that names itself carries its own code and params through; only a truly untyped one falls back to `internal_error` with `str(e)` as `detail`. A worker's `skipped` (e.g. `no_snippets_found`) stops the chain the same way, since it wrote no output — so the entry keeps the originating reason instead of a downstream `missing_prerequisite`. A continue-mode keep (`already_generated`) is not a dead end: its output is on disk, so the chain goes on. A failure outside any phase (e.g. the continue-mode snapshot) marks every slug the run left `pending` as `error`, so none strands the course in `overview_running`.

`db_client.notify()` fires when a trigger seeds its pending entries (`runner`), after each (slug, phase) work unit (`runner`+`tree`: the phase wrote its file or error; a kept phase wrote nothing, so `runner` alone) and once at run end (`runner`+`tree`); topics per `database/docs/EVENTS.md`. `active_courses()` (pending entry or held lock) feeds `GET /status`'s `overview_running`.

## from_phase and skip_existing

`from_phase` makes the run START at that phase and continue through `to_pdf`. Earlier phases are skipped, so their `.txt`/`.md` files are kept (never deleted); a missing input just yields the phase's usual `skipped`. A `from_phase` an extractor doesn't declare falls back to that extractor's full chain. It is parsed at the HTTP boundary by `resolve_from_phase` so `backend_main.py` stays thin route glue.

`skip_existing` (default `false`) is a **continue** mode:

- `false` — every participating phase overwrites its output. The per-slug ↺ re-generate flows rely on this.
- `true` — snapshots the overview dir once at run start and keeps any participant whose output file already exists, marking it `skipped` "already generated" without running its worker. A kept extractor stays a participant for later phases (a kept `.txt` still lets analyze run if `.md` is missing) and is never an error. A fully-done slug ends `skipped`; one whose missing tail regenerated ends `done`.
