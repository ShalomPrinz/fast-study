# PDF rendering — pandoc + tectonic

`pipeline/to_pdf.py` preprocesses the markdown with the pure helpers in `pipeline/pdf/`, then renders with pandoc → tectonic under polyglossia's `\setmainlanguage{hebrew}`, using the bundled fonts, the template in `assets/templates/` and the Lua filter in `assets/filters/`. Getting Hebrew RTL with English islands right — engine limits, the filter, the preprocessing chain, and how to verify a fix — is [BIDI.md](BIDI.md).

Tectonic is a self-contained XeTeX: same engine and output — verified glyph-for-glyph against xelatex over 85,492 glyphs — but it resolves LaTeX packages from its own cache instead of a system TeX Live, which is what makes the toolchain shippable.

## The render

`convert_to_pdf(md_path) -> (pdf_path, warning|None)` runs the two tools itself rather than letting pandoc drive the engine:

1. **pandoc → `build.tex`** (no `--pdf-engine`), so the generated LaTeX is a file we own. This is `build_tex(markdown, build)`, a seam a second caller can reuse; it takes **pandoc-ready** markdown — preprocessing is the caller's. It writes `--to=latex-smart`: with the writer's `smart` on, pandoc turns a typed `“…”` into `` ``…'' ``, which only a `Ligatures=TeX` font curls — and the Hebrew/English families have none, because TeX ligatures would also curl every ASCII `'` and `"`, i.e. Hebrew geresh and gershayim (`ג'`, `ד"ר`). Off, the quotes reach the font as themselves.
2. **`tectonic --keep-logs -Z continue-on-errors build.tex`, once** — tectonic reruns TeX to convergence itself, so there is no second pass to drive.

Both run in one tempdir as cwd, so no aux file leaks beside the markdown; `build.pdf` is moved onto the output path at the end.

Two flags are load-bearing. **`--keep-logs`**, or tectonic discards `build.log` — where every recoverable error and missing font is reported. **`-Z continue-on-errors`** replaces xelatex's `-interaction=nonstopmode`: without it a recoverable error yields no PDF and the warning path below is unreachable. Tectonic labels it unstable, which is why the version is [pinned](../../delivery/docs/RELEASE.md#pinned-tool-versions); if it goes away the fallback is hard-fail-only rendering with no `.pdf_warning`.

**The fonts travel with the build.** The four `.ttf`s are copied into the build tempdir and the header's `Path=` is `./`. fontspec folds `Path=` and the font name into one bracketed spec — `[C:/…/Font.ttf]/OT` — which tectonic hands to Win32 as a filename; with `C:` out of drive position Windows rejects it (`os error 123`), and with backslashes verbatim `\Users` is read as a control sequence. `./` is the same on both platforms and either engine, so it is unbranched.

**A concurrent first-ever render can lose the format-build race** on Windows (`failed to persist temporary file`); the rename is atomic, so one retry runs warm.

### Timeouts

Every tool call goes through `_run_tool`, which turns a `TimeoutExpired` into a `PdfRenderError` (carrying the `.tex` when pandoc produced one). The caller holds a per-lecture lock across the render, so an unbounded hang would leave the lecture permanently `busy`.

pandoc is bounded at 60s. The render is bounded at 60s **when the cache is frozen** — `TECTONIC_CACHE_DIR` set, which only the launcher does, and `--only-cached` then forbids any fetch — and at 900s otherwise. A real summary renders in ~3s against a warm cache, so 60s is already wedged; but a dev cache starts empty and the first render fetches the LaTeX bundle, which takes minutes once per machine.

**A timeout the machine slept through is rendered once more.** On Windows the clock behind the limit keeps counting during sleep, so a healthy render can wake up already over it. A real hang is stopped about at its limit, so a tool that ends more than `_SLEEP_MARGIN_SECONDS` past it is taken as slept through, and `convert_to_pdf` runs the whole attempt again; a second timeout fails normally, which keeps the lock bounded. The retry sits outside `@timed_pipeline`, so the slept-through try is not recorded in `timing.db` as an hours-long render that skews the ETA.

## The pandoc pin and the template

The pin is pandoc 3.13 on every platform, and `assets/templates/pandoc_template.tex` is that version's stock `pandoc -D latex` unchanged. 3.x splits the template into partials that `-D` does not expand; pandoc resolves a partial next to `--template` first and falls back to the one embedded in the binary, so the only partial shipped is `fonts.latex`, carrying the one local edit: `\usepackage[no-math]{fontspec}` in place of `unicode-math`, because the math path is the 8-bit `lmodern`/`amssymb` one ([LATEX.md](../../delivery/docs/LATEX.md)). Every other partial moves with the binary.

`build_tex` passes `--data-dir=<build dir>` (which never has a `templates/`), so a user's own pandoc data dir can't shadow the built-in partials.

Moving the pin means re-diffing `pandoc -D latex` and `--print-default-data-file templates/fonts.latex` against these two files, then the golden below.

**The filter needs pandoc 3.13 or newer.** `text_direction.lua` opens with `PANDOC_VERSION:must_be_at_least '3.13'`, so an older pandoc stops with its own version error instead of a nil index inside `Table`.

**A row-spanning cell in a grid table renders flush left.** Pandoc 3.13's LaTeX writer hard-codes `\raggedright` inside `\multirow{N}{=}{…}` and ignores the cell's alignment, so the filter cannot change it.

## Figures

`_exec_pdf` downloads the summary's `figures/*` into `figures/` beside the markdown it writes, and `convert_to_pdf` stages that folder (when it exists) as `figures/` in the build dir, so `![caption](figures/fig1.pdf)` resolves relative to the tectonic cwd. `assets/filters/drop_missing_images.lua`, the first `--lua-filter`, removes every `Image` whose `src` is not a file in the build dir (`..` and directory targets count as missing), and the `Figure` or image-only paragraph it leaves empty, so a link to a deleted figure, a URL or a mistyped path vanishes instead of failing the render, however its caption nests brackets, and a file in `figures/` nothing links is never read. An image whose file exists in the build dir (`probe.png` beside the `.tex`) always reaches LaTeX, wherever it sits; the filter checks existence only, so one LaTeX cannot load (an empty or corrupt PNG: "Unable to load picture"; a non-image such as `input.md` or `header.tex`: "Cannot determine size of graphic") fails the render with `latex_error`. A summary with nothing left after the drop (only missing images) fails `pdf_engine_no_output`, the same as an empty markdown. It works on the AST, so fenced code is untouched, and drops silently, with no warning marker. It has no version check, unlike `text_direction.lua`. Deleting a link in the editor removes the figure from the next render.

pandoc's `implicit_figures` makes a `\begin{figure}` with a `\caption{…}` of an image alone in its paragraph. The caption is the stock LaTeX one, which polyglossia's Hebrew renders as `איור N: <caption>` under the figure; the bidi chain wraps Latin runs in the caption like any prose. Size comes from `LATEX_HEADER`, which redefines pandoc's `\pandocbounded` (wrapped around every `\includegraphics`, defined in pandoc's default template) with the height bound `0.4\textheight` instead of `\textheight`: a figure shrinks to fit inside the line width and 40% of `\textheight` — the text area, not the paper — aspect kept, and a smaller one keeps its natural size, never enlarged. pandoc wraps only images with no size attribute: one written `{width=…}` or `{height=…}` gets a bare `\includegraphics` with pandoc's own `\textheight` bound, not the 40% cap. Internals used: `\Gscale@div`, `\scalebox`, `\sbox` (all from `graphicx`, already loaded whenever the document has an image); no new package, so nothing extra for the tectonic cache.

## The LaTeX golden

`tests/pipeline/pdf/test_render_golden.py` runs `golden/summary.md` (the [BIDI.md](BIDI.md) cases and the block shapes `delivery/kitchen-sink.md` uses: mixed phrases, inline and fenced code, aligned and unaligned tables, a long pipe table (wrapped columns), pseudocode and bash fences, the three callouts and an unknown one, inline and display math, lists, footnote, link, image; not the sink's math-helper and LaTeX-specials lines, which are tectonic-cache prime coverage owned by `delivery/`) through the app's own path — `apply_outside_fences(…, preprocess_markdown)` then `build_tex` — and diffs the LaTeX against the committed `golden/summary.tex`. Pandoc only, no tectonic, so it runs in `test.yml` on every push against the pinned pandoc; skipped when pandoc is missing. `FASTSTUDY_BLESS=1 uv run pytest tests/pipeline/pdf/test_render_golden.py` rewrites the golden — review the diff before committing it. The image path stays as written (`probe.png`), so output has no tmp paths or dates.

Also in the suite: an instrumented copy of `text_direction.lua` wraps every top-level handler it finds and logs whether it acted, so a handler the fixture never exercises fails the test; and real pandoc failures (a syntax-broken filter, a missing template) assert `build_tex`'s `pdf_pandoc_failed` code and `detail` param.

## The font allowlist

`tests/pipeline/pdf/test_font_allowlist.py` compiles the golden fixture from a fresh build dir (so pass 1 runs), logs every NFSS shape TeX selects on pass 1 only (later passes write nothing), and fails on any outside the allowlist: `NotoSansHebrew-Regular(*)`, `MiriamMonoCLM-Book(*)` (fontspec's `(0)`/`(1)` suffixes) and exactly `TU/lmr/m/n/10`, which loads at `\begin{document}` and is never drawn. The allowlist (in the test only) is the only text-font shapes pass 1 may select; math fonts never go through `\selectfont`, so the guard does not see them. When a font is added to `LATEX_HEADER` (or a package starts drawing another), extend the allowlist in the test. It needs pandoc and tectonic and renders against the dev cache (the test unsets `TECTONIC_CACHE_DIR`); `test.yml` installs the pinned tectonic, so it runs on every push; skipped when either tool is missing. Mechanism of the leak it catches: [BIDI.md](BIDI.md).

## Outcomes

`-Z continue-on-errors` lets TeX skip past an error and **still emit a PDF** — and still exit **0**. So the outcome is read out of `build.log`, never off the return code, which would drop the warning on exactly the runs it exists for.

| Outcome                                   | Result                                                          |
| ----------------------------------------- | --------------------------------------------------------------- |
| no `! …` in the log, exit 0               | success, `warning is None`                                      |
| a `! Font …` in the log                   | `PdfRenderError` — never a warning, see below                   |
| any other `! …`, PDF exists and non-empty | accepted, returned with the classified warning                  |
| no `! …` but non-zero exit                | accepted, warned with tectonic's own `error:` lines             |
| a `Missing character` in the log          | accepted, warned with a fixed marker; characters go to the log |
| no PDF, or a 0-byte PDF                   | `PdfRenderError`; `require_nonempty` agrees                    |
| either tool times out                     | `PdfRenderError`, carrying the `.tex` if pandoc produced one; one retry first if the machine slept |

A damaged region renders wrong or blank while the rest is fine — far more robust than guessing which source line to excise.

The missing character warning is the fixed `to_pdf.MISSING_CHARS_WARNING` (no characters in it); the first five codepoints and the count go to the `pdf` log, and the frontend translates it by exact match (`pdfWarningText.ts`), so editing it needs the frontend too. It joins any other warning with `; `. It is a glyph a *loaded* font lacks (`→`, `≤`, emoji, CJK), drawn as an empty box: the damage is visible on the page, so unlike a missing font it warns rather than refuses. The fix is a font covering it, which costs installer size, so none ships.

### A missing font is a hard failure

A font the engine cannot load is dropped **glyph by glyph**: exit 0, a plausible PDF, and an `$N$` silently gone from a heading. Every other recoverable error is visible — a bad page announces itself — but a dropped glyph is invisible by construction: the sentence reads, only the symbol it was about is missing. A warning on that is a corruption channel, so `! Font …` lines raise instead. This is also the only check covering content nobody has written yet, which makes it the last line of defence for the shipped LaTeX cache.

### Reading tectonic's streams

Tectonic sends `note:` to stdout but `error:`, `warning:` and panics to **stderr**. Two failures name their cause nowhere else: a cold-cache panic exits 101 with no `build.log`, and an unrecoverable font failure writes a log with **zero `!` lines** ending `Output written on build.xdv` — reading like success for a render that produced nothing.

`_tectonic_errors` extracts `^error:` lines rather than tailing: a failed run can emit ~1000 `Missing character` lines, burying the one that matters. **Non-empty stderr is not failure** on either platform — Windows always emits a Fontconfig complaint, Linux `warning:` lines even on a clean run. Success is the exit code plus `built_pdf.exists()`.

## The warning markers

`_exec_pdf` persists the outcome as two dotfiles in the lecture dir (the pipeline function stays pure):

- `.pdf_warning` — the one-line warning, written after the PDF upload succeeds and deleted on a clean render, so it never outlives or precedes its PDF. The database inlines it onto the `summary.pdf` tree entry.
- `.pdf_build.tex` — the generated LaTeX, kept only on a hard failure, carried out of the tempdir by `PdfRenderError.tex_source`.

Neither may outlive the build it describes — a warning's `l.<N>` and the surviving `.tex` must come from the same build. A render that produced a PDF drops a stale `.pdf_build.tex`. A hard failure that **stored a new `.pdf_build.tex`** drops the previous PDF's `.pdf_warning`; a failure with no `.tex` (pandoc, a pandoc timeout) or a failed upload leaves the old pair agreeing, so the badge stays. Deleting `summary.pdf` drops both — that rule lives in the database service. Both cleanups are best-effort (`_drop_marker`): the real outcome is already persisted, and a failing delete must not restate a good render as an error and skip its `notify()`.

**Course overview PDFs** (`course/to_pdf.py`) keep the warning in `.{slug}.pdf_warning`, again written only after the upload, but a clean render writes it **empty** rather than deleting it — the database has no overview delete route, and reads an empty marker as no warning. There is no `.pdf_build.tex` equivalent: a hard failure is the slug's error.

## Failure messages

Errors and warnings alike are classified by `pipeline/pdf/tex_errors.py` into one short line — first `! …` error, its line, the error point, a count of the rest — because they reach the user as a toast. `l.<N>` indexes the **generated** `.tex`, never `summary.md`, which is why a hard failure keeps it as `.pdf_build.tex`.

A `PdfRenderError` also carries the same facts as a machine `code` and flat `params` ([docs/ERROR-CODES.md](../../docs/ERROR-CODES.md)): `latex_error` with `{message, line, at, more_count}` whenever a `! …` was parsed — `message` and `at` being the engine's own untranslated text — and otherwise the caller's own code, `pdf_pandoc_failed`, `pdf_engine_no_output`, `pdf_tool_timeout`, `pdf_missing_font` or `pdf_asset_missing`. The `.pdf_warning` marker stays a plain line: it rides the tree as a string the database inlines, not one of the wire channels that carry a code.

pandoc's failure is classified over both its streams; the render over `build.log`, falling back to tectonic's `^error:` lines when the log has no `! …` — the two describe different failures, so neither substitutes for the other. With neither, the log **tail** is kept, capped at 2000 chars. A missing binary never reaches this path: `subprocess.run` raises `FileNotFoundError` first, and the startup probe has already reported it on `/tools`.
