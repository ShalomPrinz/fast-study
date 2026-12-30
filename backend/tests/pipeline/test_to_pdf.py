import os
import shutil
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import to_pdf
from pipeline.pdf.math_fixes import merge_ltr_math, merge_rtl_math_number
from to_pdf import (
    BUILD_FONTS_PATH,
    DIRECTION_FILTER,
    FONTS_DIR,
    LATEX_HEADER,
    PdfRenderError,
    build_tex,
    convert_to_pdf,
)
from tools import tool_path

# ---------------------------------------------------------------------------
# Preprocessing chain order
# ---------------------------------------------------------------------------

# Inputs in post-wrap_math_text_dir shape (the \RL{} is already on the Hebrew body),
# spanning both adjacencies: number before/after the \text{}, zero-gap and spaced,
# \LR{} on either side, and an \LR{} body ending in a digit.
MERGE_INPUTS = [
    r"\LR{\textenglish{\codespan{cells}}} $240 \text{\RL{תאים}}$",
    r"\LR{\textenglish{\codespan{cells}}} $240\text{\RL{תאים}}$",
    r"\LR{\textenglish{\codespan{cells}}}$240 \text{\RL{תאים}}$",
    r"\LR{\textenglish{\codespan{cells}}} $\text{\RL{תיוג}}\  1$",
    r"$\text{\RL{תיוג}}\  1$ \LR{\textenglish{\codespan{cells}}}",
    r"$240 \text{\RL{תאים}}$ \LR{RDI}",
    r"\LR{v2}$5 \text{\RL{תאים}}$",
    r"\LR{240} $\text{\RL{תאים}}$",
    r"$240 \text{\RL{תאים}}$",
]


class TestMergesCommute:
    """`preprocess` runs merge_rtl_math_number then merge_ltr_math, but that order is
    not load-bearing today — this fails loudly if a change ever makes it so."""

    @pytest.mark.parametrize("text", MERGE_INPUTS)
    def test_either_order_gives_the_same_result(self, text):
        assert merge_ltr_math(merge_rtl_math_number(text)) == merge_rtl_math_number(
            merge_ltr_math(text)
        )

    def test_chain_order_output_is_pinned(self):
        # Both sides being equally broken would satisfy commutativity — pin the value.
        assert merge_ltr_math(merge_rtl_math_number(MERGE_INPUTS[0])) == (
            r"\LR{\textenglish{\codespan{cells}} $\text{\RL{\ensuremath{240} תאים}}$}"
        )


# ---------------------------------------------------------------------------
# Lua filter — integration test via `pandoc --to=latex`
# ---------------------------------------------------------------------------


def _pandoc_available():
    return shutil.which(tool_path("pandoc")) is not None


def _run_pandoc_latex(md: str) -> str:
    """Run pandoc with text_direction.lua and return the LaTeX body."""
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".md", delete=False, encoding="utf-8"
    ) as f:
        f.write(md)
        md_path = f.name
    try:
        result = subprocess.run(
            [
                tool_path("pandoc"),
                md_path,
                "--to=latex",
                f"--lua-filter={DIRECTION_FILTER}",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",  # the LaTeX we assert on is Hebrew
        )
        assert result.returncode == 0, f"pandoc failed:\n{result.stderr}"
        return result.stdout
    finally:
        os.unlink(md_path)


@pytest.mark.skipif(not _pandoc_available(), reason="pandoc not installed")
class TestLuaFilterLtrCodeBlock:
    def test_code_block_wrapped_in_english(self):
        # Core structure: every code block must be wrapped in
        # \begin{english}...\end{english} (polyglossia language switch).
        # This sets the LOCAL base direction to LTR, which both fixes word
        # order AND disables character mirroring inside fancyvrb's Verbatim.
        # \begin{LTR} (bidi run direction) alone fixes word order but NOT
        # mirroring — see text_direction.lua for the full rationale.
        latex = _run_pandoc_latex("```\nGET /index.html HTTP/1.1\n```\n")
        assert r"\begin{english}" in latex
        assert r"\end{english}" in latex

    def test_english_wraps_verbatim_for_plain_blocks(self):
        # Plain code block (no language tag) → verbatim is inside english.
        latex = _run_pandoc_latex("```\nsome code\n```\n")
        assert latex.index(r"\begin{english}") < latex.index(r"\begin{verbatim}")
        assert latex.index(r"\end{verbatim}") < latex.index(r"\end{english}")

    def test_english_wraps_shaded_for_highlighted_blocks(self):
        # Syntax-highlighted block (language tag) → Shaded/Highlighting inside
        # english. Highlighting is preserved (colours still work); english
        # wraps the whole thing.
        latex = _run_pandoc_latex("```python\nimport os\n```\n")
        assert r"\begin{Shaded}" in latex
        assert latex.index(r"\begin{english}") < latex.index(r"\begin{Shaded}")
        assert latex.index(r"\end{Shaded}") < latex.index(r"\end{english}")

    def test_code_block_content_preserved(self):
        latex = _run_pandoc_latex("```\nGET /index.html HTTP/1.1\n```\n")
        assert "GET /index.html HTTP/1.1" in latex

    def test_brackets_in_source_unmangled(self):
        # The literal bracket characters must appear in the LaTeX source.
        # The polyglossia english environment around them disables XeTeX
        # character mirroring at render time.
        latex = _run_pandoc_latex("```javascript\napp.get('/', (req, res) => {\n```\n")
        assert "(" in latex
        assert "{" in latex
        # The earlier \LTRverbatim attempt caused "undefined" errors — guard.
        assert r"\begin{LTRverbatim}" not in latex

    def test_json_block_syntax_highlighted(self):
        # JSON block must use Shaded/Highlighting (colours preserved).
        md = '```json\n{\n  "method": "GET",\n  "url": "/index.html"\n}\n```\n'
        latex = _run_pandoc_latex(md)
        assert r"\begin{english}" in latex
        assert r"\begin{Shaded}" in latex
        # Content appears in tokenised form (e.g. \StringTok, \DataTypeTok)
        assert '"method"' in latex
        assert '"GET"' in latex

    def test_multiple_code_blocks_each_wrapped(self):
        md = "```\nblock one\n```\n\nsome prose\n\n```\nblock two\n```\n"
        latex = _run_pandoc_latex(md)
        assert latex.count(r"\begin{english}") == 2
        assert latex.count(r"\end{english}") == 2

    def test_prose_without_code_block_not_wrapped(self):
        # Plain paragraphs must not get spurious english-env wrapping.
        latex = _run_pandoc_latex("Just a paragraph with no code.\n")
        assert r"\begin{english}" not in latex

    def test_filter_file_exists(self):
        assert DIRECTION_FILTER.exists(), f"filter missing: {DIRECTION_FILTER}"


@pytest.mark.skipif(not _pandoc_available(), reason="pandoc not installed")
class TestLuaFilterHeadingBookmark:
    """pandoc's bookmark half of a heading drops raw TeX, so an `\\LR{}` run needs its plain text."""

    def test_lr_run_reaches_the_plain_half(self):
        latex = _run_pandoc_latex("## רשת (\\LR{Hub} ו\\LR{a\\_b})\n")
        assert r"\texorpdfstring{\LR{Hub}}{Hub}" in latex
        assert r"\texorpdfstring{\LR{a\_b}}{a\_b}" in latex

    def test_inline_code_run_keeps_only_its_text(self):
        latex = _run_pandoc_latex("## רשת \\LR{\\textenglish{\\codespan{x\\_y}}}\n")
        assert r"\texorpdfstring{\LR{\textenglish{\codespan{x\_y}}}}{x\_y}" in latex

    def test_punctuation_run_between_islands_is_kept(self):
        latex = _run_pandoc_latex("## מנגנון \\LR{Ports}\\RL{,} \\LR{MAC}\n")
        assert r"\texorpdfstring{\RL{,}}{,}" in latex

    def test_caret_and_tilde_escapes_are_unescaped(self):
        latex = _run_pandoc_latex(
            "## רשת \\LR{a\\textasciicircum{}b\\textasciitilde{}c}\n"
        )
        assert r"}{a\^{}b\textasciitilde c}" in latex

    def test_textenglish_without_texttt_and_escaped_braces(self):
        latex = _run_pandoc_latex(
            "## רשת \\LR{\\textenglish{raise(SIGUSR1)}} \\LR{\\textenglish{\\codespan{f\\{x\\}}}}\n"
        )
        assert (
            r"\texorpdfstring{\LR{\textenglish{raise(SIGUSR1)}}}{raise(SIGUSR1)}"
            in latex
        )
        assert r"}{f\{x\}}" in latex

    def test_run_with_math_is_left_alone(self):
        latex = _run_pandoc_latex("## רשת \\LR{$x$}\n")
        assert r"\LR{$x$}" in latex and r"\texorpdfstring{\LR{$x$}" not in latex

    def test_body_paragraph_untouched(self):
        assert r"\texorpdfstring{\LR{Hub}" not in _run_pandoc_latex("שלום \\LR{Hub}\n")


@pytest.mark.skipif(not _pandoc_available(), reason="pandoc not installed")
class TestLuaFilterTableAlignment:
    """Column alignment is what makes a table read RTL — bidi already reverses the
    column order, but pandoc's `l` for an unaligned column leaves cells flush left."""

    def test_unaligned_columns_become_right_aligned(self):
        md = "| א | ב |\n| --- | --- |\n| ערך | value |\n"
        assert r"\begin{longtable}[]{@{}rr@{}}" in _run_pandoc_latex(md)

    def test_explicit_alignments_are_kept(self):
        md = "| א | ב | ג |\n| :--- | ---: | :---: |\n| x | y | z |\n"
        assert r"\begin{longtable}[]{@{}lrc@{}}" in _run_pandoc_latex(md)

    def test_cell_content_preserved(self):
        md = "| עמודה | column |\n| --- | --- |\n| ערך | value |\n"
        latex = _run_pandoc_latex(md)
        assert "עמודה" in latex
        assert "value" in latex


# ---------------------------------------------------------------------------
# Mono font for code blocks — must cover Hebrew
#
# Code blocks are wrapped in \begin{english} (text_direction.lua), and fancyvrb's
# Verbatim uses the GLOBAL \ttfamily — NOT polyglossia's \englishfonttt gloss.
# A Latin-only mono (Noto Sans Mono / Latin Modern Mono) makes Hebrew comments
# render as notdef boxes. The fix bundles the dual-script monospace Miriam Mono
# CLM and points \setmonofont at it. These guard against a silent regression to
# a Hebrew-less mono.
# ---------------------------------------------------------------------------


class TestMonoFontWiring:
    def test_miriam_mono_files_bundled(self):
        for name in ("MiriamMonoCLM-Book.ttf", "MiriamMonoCLM-Bold.ttf"):
            assert (FONTS_DIR / name).exists(), f"missing bundled mono font: {name}"

    def test_setmonofont_points_at_miriam(self):
        # Verbatim picks up the global mono font, so it must be set explicitly.
        assert r"\setmonofont{MiriamMonoCLM-Book}" in LATEX_HEADER

    def test_no_hebrewless_system_mono(self):
        # Noto Sans Mono has no Hebrew glyphs — must not be the code font.
        assert "Noto Sans Mono" not in LATEX_HEADER


# ---------------------------------------------------------------------------
# Full PDF render — the canonical bidi/font verification (see docs/PDF.md).
# Glyph fallback happens at render time; string-level tests cannot catch
# a missing-Hebrew mono. Gated on the real toolchain (tectonic + pandoc + fitz).
# ---------------------------------------------------------------------------


def _tectonic_available():
    return shutil.which(tool_path("tectonic")) is not None


def _pymupdf_available():
    try:
        import fitz  # noqa: F401

        return True
    except ImportError:
        return False


@pytest.mark.skipif(
    not (_tectonic_available() and _pandoc_available() and _pymupdf_available()),
    reason="needs tectonic + pandoc + pymupdf to render and inspect a real PDF",
)
class TestHebrewInCodeBlockRenders:
    # Hebrew comment inside an assembly block — the exact regression report.
    MD = (
        "הפרולוג מייצר את מסגרת המחסנית החדשה עם כניסתנו לפונקציה:\n"
        "```assembly\n"
        "pushq %rbp          # שמירת בסיס המחסנית הישן של הפונקציה הקוראת\n"
        "movq %rsp, %rbp     # הגדרת בסיס המחסנית החדש במיקום הנוכחי של RSP\n"
        "```\n"
    )

    def _render_text(self) -> tuple[str, str | None]:
        import fitz

        with tempfile.TemporaryDirectory() as d:
            md_path = os.path.join(d, "snippet.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write(self.MD)
            # Keep the render warning so a failure shows its cause, not just the symptom.
            pdf_path, warning = convert_to_pdf(md_path)
            try:
                return fitz.open(pdf_path).load_page(0).get_text(), warning
            finally:
                os.unlink(pdf_path)

    def test_no_notdef_glyphs_in_code_block(self):
        text, warning = self._render_text()
        # ￿ is what pymupdf emits for a notdef (missing) glyph — the bug.
        assert "￿" not in text, f"notdef glyph in code block; render warning: {warning}"

    def test_hebrew_comment_words_rendered(self):
        text, warning = self._render_text()
        # Words from the Hebrew comments must be present (PDF text order is
        # visual, so check membership of whole words, not the full line).
        for word in ("שמירת", "בסיס", "המחסנית", "הגדרת"):
            assert word in text, (
                f"Hebrew word {word!r} missing from rendered code block; "
                f"render warning: {warning}"
            )


@pytest.mark.skipif(
    not (_tectonic_available() and _pandoc_available()),
    reason="needs tectonic + pandoc to render",
)
@pytest.mark.parametrize("src", ["nothere.png", "https://example.com/a.png"])
def test_a_missing_image_outside_figures_is_dropped_and_the_render_succeeds(
    tmp_path, src
):
    md_path = tmp_path / "s.md"
    md_path.write_text(f"hello\n\n![x]({src})\n", encoding="utf-8")
    pdf_path, _ = convert_to_pdf(str(md_path))
    assert os.path.getsize(pdf_path) > 0


@pytest.mark.skipif(
    not (_tectonic_available() and _pandoc_available() and _pymupdf_available()),
    reason="needs tectonic + pandoc + pymupdf to render and inspect a real PDF",
)
class TestTypedCharactersRender:
    def _render(self, md: str) -> tuple[str, str | None]:
        import fitz

        with tempfile.TemporaryDirectory() as d:
            md_path = os.path.join(d, "s.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write(md)
            pdf_path, warning = convert_to_pdf(md_path)
            return fitz.open(pdf_path).load_page(0).get_text(), warning

    def test_curly_quotes_render_as_typed(self):
        text, warning = self._render('המרצה אמר \u201cזה חשוב\u201d בסוף. ד"ר\n')
        assert "\u201c" in text and "\u201d" in text
        assert "``" not in text and "''" not in text
        assert warning is None

    def test_a_glyph_the_font_lacks_warns(self):
        _, warning = self._render("מיון מהיר \u2192 מיון מיזוג\n")
        assert warning == to_pdf.MISSING_CHARS_WARNING


@pytest.mark.skipif(
    not (_tectonic_available() and _pandoc_available() and _pymupdf_available()),
    reason="needs tectonic + pandoc + pymupdf to render and inspect a real PDF",
)
class TestBidiOrderingRenders:
    # The canonical bidi verification for the five overview→PDF ordering bugs.
    # We read glyphs in TRUE visual (x-coordinate) order (see docs/PDF.md): RTL
    # Hebrew comes out reversed, but the ORDER/ADJACENCY of the LTR islands is
    # faithful — which is exactly what these fixes are about. A get_text()
    # substring check would lie here (docs/PDF.md, PyMuPDF caveat).
    def _visual_text(self, md: str) -> str:
        from collections import defaultdict

        import fitz

        with tempfile.TemporaryDirectory() as d:
            md_path = os.path.join(d, "s.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write(md)
            pdf_path, _ = convert_to_pdf(md_path)
            try:
                page = fitz.open(pdf_path).load_page(0).get_text("rawdict")
            finally:
                os.unlink(pdf_path)
        lines = defaultdict(list)
        for b in page["blocks"]:
            for l in b.get("lines", []):
                for s in l["spans"]:
                    for c in s["chars"]:
                        lines[round(c["origin"][1])].append((c["origin"][0], c["c"]))
        return "\n".join(
            "".join(ch for _, ch in sorted(lines[y])) for y in sorted(lines)
        )

    def test_issue1_math_text_islands_keep_source_order(self):
        # English \text{} islands inside display math stay in source order; the
        # middle multi-word island is not reversed.
        md = (
            "$$S = \\{M(x) = 1 \\text{ within } 2^{g} "
            "\\text{ steps and using at most } g \\text{ space}\\}$$\n"
        )
        vis = self._visual_text(md)
        assert "steps and using at most" in vis
        assert "most at using and steps" not in vis

    def test_issue2_number_list_in_code_ordered(self):
        vis = self._visual_text("בטראק `98, 183, 37` הבא\n")
        assert "98, 183, 37" in vis
        assert ",98 ,183" not in vis

    def test_issue3_parenthesized_acronym_ordered(self):
        vis = self._visual_text("עקרון (FIFO - First-In, First-Out) כאן\n")
        assert "FIFO - First-In, First-Out" in vis

    def test_issue4_number_unit_ordered(self):
        vis = self._visual_text("בין 4KB ל-64KB כאן\n")
        assert "4KB" in vis and "64KB" in vis
        assert "KB4" not in vis

    def test_issue5_underscore_identifier_literal(self):
        # _exit / _Exit render as literal identifiers, not "subscript e + xit".
        vis = self._visual_text("ש-$_exit$ (או $_Exit$) היא\n")
        assert "_exit" in vis and "_Exit" in vis

    def test_issue6_hebrew_math_text_keeps_rtl_order(self):
        # A Hebrew \text{} body forced into \LR renders "ואילך 2 שלב"; \RL keeps
        # the RTL word order (x-order below is each word reversed, as expected).
        vis = self._visual_text("$$A = \\text{שלב 2 ואילך}$$\n")
        assert "ךליאו2בלש" in vis
        assert "בלש2ךליאו" not in vis

    def test_issue7_possessive_phrase_is_one_island(self):
        # "Bayes' Rule" as two islands reverses to "(Rule 'Bayes)".
        vis = self._visual_text("חוק בייס (Bayes' Rule)\n")
        assert "(Bayes' Rule)" in vis
        assert "(Rule 'Bayes)" not in vis

    def test_url_renders_as_one_island(self):
        # Split into Latin tokens, the URL printed "2=b&1=a?/example.com/path/:https".
        vis = self._visual_text(
            "ראו https://example.com/path?a=1&b=2 לפרטים.\n\n"
            "האתר הרשמי: https://docs.python.org/3/library/os.html לקריאה נוספת.\n"
        )
        assert "https://example.com/path?a=1&b=2" in vis
        assert "https://docs.python.org/3/library/os.html" in vis

    def test_bold_url_paren_url_and_textbf_render(self):
        # A bold URL keeps its `**` outside, a paren URL stays whole, \textbf{} renders bold.
        vis = self._visual_text(
            "ראה **https://x.com/a** וגם https://en.wikipedia.org/wiki/Foo_(bar) "
            "ואז \\textbf{שלום} סוף.\n"
        )
        assert "https://x.com/a" in vis and "*" not in vis
        assert "https://en.wikipedia.org/wiki/Foo_(bar)" in vis
        assert "textbf" not in vis and "\\" not in vis

    # The inline-code paths below pin what force_ltr_inline_code's \LR{\textenglish{\codespan{}}}
    # wrapper buys at render time, so a change to the wrapper is judged here.

    def test_code_span_adjacent_to_math_keeps_source_order(self):
        # merge_ltr_math fuses the code \LR{} with the touching $…$ into ONE island;
        # left as two, RTL bidi would order them right-to-left and swap the pair.
        vis = self._visual_text("המערך `cells` $240$ מכיל נתונים\n")
        assert "cells 240" in vis
        assert "240 cells" not in vis
        vis = self._visual_text("הערך $240$ `cells` מופיע כאן\n")
        assert "240 cells" in vis
        assert "cells 240" not in vis

    def test_latex_specials_in_code_span_render_literally(self):
        # The span body is LaTeX-escaped, so `_` must not become a subscript and the
        # escapes themselves must not leak as text.
        vis = self._visual_text("המעבד `x86_64` והנתיב `C:\\dir\\{x}` מופיעים כאן\n")
        assert "x86_64" in vis
        assert "C:\\dir\\{x}" in vis
        assert "textbackslash" not in vis

    def test_doubled_backtick_span_renders_inner_backtick(self):
        # ``a `b`` is markdown's literal-backtick span: the inner ` is content, and
        # matching the inner pair instead would print the \LR{\textenglish{\codespan{}}} verbatim.
        vis = self._visual_text("הכתיבה ``a `b`` נפוצה כאן\n")
        assert "a `b" in vis
        assert "texttt" not in vis and "\\LR" not in vis

    def test_hebrew_inside_code_span_renders(self):
        # \texttt resolves through the global \setmonofont, so a Latin-only mono would
        # leave the Hebrew as notdef boxes (see docs/PDF.md).
        vis = self._visual_text("הפקודה `print שלום עולם` מדפיסה\n")
        assert "￿" not in vis
        assert "print" in vis
        # Inside the LTR run the word order is kept and each Hebrew word's glyphs come
        # out reversed in x-order — "שלום עולם" read left to right.
        assert "םולש" in vis and "םלוע" in vis


# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# The render: pandoc → build.tex, then one tectonic run. Every subprocess is
# mocked — no real pandoc/tectonic here (the real-toolchain renders above cover
# that).
# ---------------------------------------------------------------------------

ERROR_LOG = "! Undefined control sequence.\nl.417 \\Pi\n"
# A font the engine cannot load. The render still exits 0 and writes a plausible PDF, with the
# characters that font carried silently absent — which is why this is a hard failure.
FONT_LOG = (
    "! Font TU/MiriamMonoCLM-Book(1)/m/n/10=[./MiriamMonoCLM-Book.ttf]/OT at 10.0pt "
    "not loadable: canonical font not found.\nl.81 \\texttt\n"
)
TECTONIC = "tectonic"


@pytest.fixture
def no_bin_dir(monkeypatch):
    """Strip the env so FakeRun tests see bare tool names; real-tool tests don't request it
    and follow the env."""

    monkeypatch.delenv("FASTSTUDY_BIN_DIR", raising=False)
    monkeypatch.delenv("TECTONIC_CACHE_DIR", raising=False)


class FakeRun:
    """Stand-in for subprocess.run that materialises what each tool would leave in cwd."""

    def __init__(
        self,
        *,
        pandoc_rc=0,
        tectonic_rc=0,
        tectonic_stderrs=("",),
        pdf_bytes=b"%PDF-1.4 stub",
        log_text="",
        pandoc_stderr="",
        tex_text="\\documentclass{article}\\begin{document}x\\end{document}",
        hangs=(),
        slept=0,
    ):
        assert not {"FASTSTUDY_BIN_DIR", "TECTONIC_CACHE_DIR"} & os.environ.keys(), (
            "request the no_bin_dir fixture"
        )
        self.pandoc_rc = pandoc_rc
        self.tectonic_rc = tectonic_rc
        self.tectonic_stderrs = list(tectonic_stderrs)
        self.pdf_bytes = pdf_bytes
        self.log_text = log_text
        self.pandoc_stderr = pandoc_stderr
        self.tex_text = tex_text
        # Tools that time out instead of returning: "tectonic" on every call, "tectonic:2"
        # only on its second.
        self.hangs = set(hangs)
        # Seconds asleep on top of a hang's timeout; `clock` is the monotonic time it leaves.
        self.slept = slept
        self.clock = 0
        self.calls = []
        # What sat beside build.tex when the engine ran — the fonts have to be among it.
        self.build_files = []

    def __call__(
        self,
        cmd,
        capture_output=False,
        text=False,
        encoding=None,
        errors=None,
        cwd=None,
        timeout=None,
    ):
        self.calls.append((list(cmd), cwd))
        nth = sum(1 for c, _ in self.calls if c[0] == cmd[0])
        d = Path(cwd)
        if cmd[0] in self.hangs or f"{cmd[0]}:{nth}" in self.hangs:
            self.clock += timeout + self.slept
            raise subprocess.TimeoutExpired(cmd, timeout)
        if cmd[0] == "pandoc":
            if self.pandoc_rc == 0:
                (d / "build.tex").write_text(self.tex_text, encoding="utf-8")
            return SimpleNamespace(
                returncode=self.pandoc_rc, stdout="", stderr=self.pandoc_stderr
            )
        self.build_files = sorted(p.name for p in d.iterdir())
        (d / "build.log").write_text(self.log_text, encoding="utf-8")
        if self.pdf_bytes is not None:
            (d / "build.pdf").write_bytes(self.pdf_bytes)
        stderr = self.tectonic_stderrs[min(nth - 1, len(self.tectonic_stderrs) - 1)]
        return SimpleNamespace(returncode=self.tectonic_rc, stdout="", stderr=stderr)

    @property
    def pandoc_cmd(self):
        return self.calls[0][0]

    @property
    def tectonic_cmds(self):
        return [cmd for cmd, _ in self.calls if cmd[0] == TECTONIC]


@contextmanager
def _render(fake: FakeRun, md: str = "שלום world\n"):
    """Run convert_to_pdf over a temp markdown file with `fake` standing in for subprocess."""

    with tempfile.TemporaryDirectory() as d:
        md_path = Path(d) / "summary.md"
        md_path.write_text(md, encoding="utf-8")
        with patch("subprocess.run", fake):
            yield str(md_path)


@pytest.mark.usefixtures("no_bin_dir")
class TestInvocation:
    def test_pandoc_writes_tex_not_pdf_and_drops_pdf_engine(self):
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        cmd = fake.pandoc_cmd
        assert cmd[cmd.index("-o") + 1] == "build.tex"
        # pandoc no longer runs the engine — that is the render pass's job.
        assert not any(a.startswith("--pdf-engine") for a in cmd)

    def test_pandoc_keeps_every_existing_flag(self):
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        cmd = fake.pandoc_cmd
        assert "--from=markdown-smart" in cmd
        # The writer's smart off: typed curly quotes reach the .tex as themselves, not ``…''.
        assert "--to=latex-smart" in cmd
        assert "--standalone" in cmd
        assert any(a.startswith("--template=") for a in cmd)
        assert any(a.startswith("--include-in-header=") for a in cmd)
        assert any(a.startswith("--lua-filter=") for a in cmd)
        assert cmd.count("-V") == 2
        assert "geometry:margin=2.5cm" in cmd
        assert "linestretch=1.3" in cmd

    def test_pandoc_data_dir_is_the_build_dir_so_user_templates_never_apply(self):
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        cmd = fake.pandoc_cmd
        build = str(Path(cmd[1]).parent)
        assert f"--data-dir={build}" in cmd

    def test_the_engine_runs_once(self):
        # Tectonic reruns TeX to convergence itself, so there is no second pass to drive.
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        assert len(fake.tectonic_cmds) == 1

    def test_the_engine_carries_the_recovery_and_log_flags(self):
        # --keep-logs or build.log is discarded as an intermediate, and the log is where every
        # recoverable error and every missing font is reported.
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        cmd = fake.tectonic_cmds[0]
        assert cmd[0] == TECTONIC
        assert "--keep-logs" in cmd
        assert cmd[cmd.index("-Z") + 1] == "continue-on-errors"
        assert cmd[-1] == "build.tex"

    def test_a_dev_cache_may_still_fetch(self):
        # Unset TECTONIC_CACHE_DIR is dev, where the cache starts empty and has to fill itself.
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        assert "--only-cached" not in fake.tectonic_cmds[0]

    def test_a_frozen_cache_forbids_fetching(self, monkeypatch, tmp_path):
        # The launcher sets TECTONIC_CACHE_DIR at the shipped, complete cache; a gap in it must
        # fail loudly rather than hang on a network the user may not have.
        fake = FakeRun()
        monkeypatch.setenv("TECTONIC_CACHE_DIR", str(tmp_path))
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        assert "--only-cached" in fake.tectonic_cmds[0]

    def test_fonts_are_copied_beside_the_generated_tex(self):
        # fontspec folds Path= and the name into one bracketed XeTeX spec, which Windows rejects
        # as a filename when it holds a drive letter — so the fonts travel with the build.
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        expected = sorted(p.name for p in FONTS_DIR.glob("*.ttf"))
        assert expected, "no fonts bundled to copy"
        assert set(expected) <= set(fake.build_files)

    def test_the_header_points_at_the_build_dir_not_an_absolute_path(self):
        header = LATEX_HEADER.replace("FONTS_DIR_PLACEHOLDER", BUILD_FONTS_PATH)
        assert "Path=./" in header
        assert str(FONTS_DIR) not in header

    def test_aux_files_stay_in_a_tempdir_and_pdf_lands_on_output_path(self):
        fake = FakeRun()
        with _render(fake) as md_path:
            pdf_path, warning = convert_to_pdf(md_path)
            assert pdf_path == str(Path(md_path).with_suffix(".pdf"))
            assert Path(pdf_path).read_bytes() == b"%PDF-1.4 stub"
            assert warning is None
            # Nothing but the markdown and the PDF beside it — the build dir is gone.
            assert sorted(p.name for p in Path(md_path).parent.iterdir()) == [
                "summary.md",
                "summary.pdf",
            ]
        build_dir = fake.calls[0][1]
        assert not Path(build_dir).exists()


class _SnapshotRun(FakeRun):
    """A FakeRun that also records what pandoc was handed: its input markdown and staged figures."""

    def __call__(self, cmd, *args, cwd=None, **kwargs):
        if cmd[0] == "pandoc":
            d = Path(cwd)
            self.input_md = (d / "input.md").read_text(encoding="utf-8")
            self.staged = (
                sorted(p.name for p in (d / "figures").iterdir())
                if (d / "figures").is_dir()
                else None
            )
        return super().__call__(cmd, *args, cwd=cwd, **kwargs)


@pytest.mark.usefixtures("no_bin_dir")
class TestFigures:
    MD = "פסקה.\n\n![איור](figures/fig1.pdf)\n\n![נעלם](figures/fig2.pdf)\n\n![x](http://e/x.png)\n"

    def _convert(self, fake, with_figure=True):
        with _render(fake, self.MD) as md_path:
            figures = Path(md_path).parent / "figures"
            if with_figure:
                figures.mkdir()
                (figures / "fig1.pdf").write_bytes(b"%PDF-1.4 fig")
                (figures / "fig9.pdf").write_bytes(b"%PDF-1.4 unlinked")
            convert_to_pdf(md_path)
            # The figures folder beside the markdown is never written to or removed.
            assert figures.exists() == with_figure

    def test_figures_beside_the_markdown_are_staged_in_the_build_dir(self):
        fake = _SnapshotRun()
        self._convert(fake)
        assert fake.staged == ["fig1.pdf", "fig9.pdf"]
        assert "figures" in fake.build_files

    def test_the_image_filter_runs_before_the_direction_filter(self):
        # Dropping unstaged images is the filter's job (test_drop_missing_images.py); here only the wiring.
        fake = _SnapshotRun()
        self._convert(fake)
        filters = [a for a in fake.pandoc_cmd if a.startswith("--lua-filter=")]
        assert filters == [
            f"--lua-filter={to_pdf.IMAGE_FILTER}",
            f"--lua-filter={to_pdf.DIRECTION_FILTER}",
        ]

    def test_the_header_caps_figures_at_forty_percent_of_the_text_height_and_never_enlarges(
        self,
    ):
        assert r"\Gscale@div\@tempa{0.4\textheight}" in LATEX_HEADER
        assert r"\Gscale@div\@tempb{\linewidth}" in LATEX_HEADER
        assert r"\setkeys{Gin}" not in LATEX_HEADER


@pytest.mark.usefixtures("no_bin_dir")
class TestBuildTexSeam:
    """build_tex is the shared pandoc pass — convert_to_pdf and the build-time cache primer
    both go through it, so it must take its markdown verbatim."""

    def test_the_markdown_reaches_pandoc_unpreprocessed(self):
        # The primer feeds it raw markdown on purpose: wrap_english_phrases would mangle an
        # image link into \LR{} fragments, and the run would never load graphicx.
        fake = FakeRun()
        raw = "![alt](img.png) and English words\n"
        with tempfile.TemporaryDirectory() as d:
            with patch("subprocess.run", fake):
                build_tex(raw, Path(d))
            assert (Path(d) / "input.md").read_text(encoding="utf-8") == raw

    def test_it_returns_the_generated_tex_and_stages_the_build(self):
        fake = FakeRun(tex_text="\\documentclass{article}")
        with tempfile.TemporaryDirectory() as d:
            with patch("subprocess.run", fake):
                assert build_tex("x\n", Path(d)) == "\\documentclass{article}"
            staged = sorted(p.name for p in Path(d).iterdir())
        assert {"header.tex", "input.md", "build.tex"} <= set(staged)
        assert set(p.name for p in FONTS_DIR.glob("*.ttf")) <= set(staged)

    def test_a_missing_font_or_filter_fails_before_pandoc_runs(self):
        fake = FakeRun()
        for attr, message in (
            ("HEBREW_FONT", "Font not found"),
            ("HEBREW_FONT_BOLD", "Font not found"),
            ("DIRECTION_FILTER", "Lua filter not found"),
        ):
            with tempfile.TemporaryDirectory() as d:
                with patch("subprocess.run", fake):
                    with patch.object(to_pdf, attr, Path(d) / "gone"):
                        with pytest.raises(PdfRenderError, match=message) as e:
                            build_tex("x\n", Path(d))
                        assert e.value.code == "pdf_asset_missing"
                        assert e.value.params == {"asset": "gone"}
        assert fake.calls == []

    def test_a_pandoc_failure_is_a_render_error(self):
        fake = FakeRun(pandoc_rc=1, pandoc_stderr="pandoc: boom")
        with tempfile.TemporaryDirectory() as d:
            with patch("subprocess.run", fake):
                with pytest.raises(PdfRenderError, match="pandoc failed"):
                    build_tex("x\n", Path(d))


@pytest.mark.usefixtures("no_bin_dir")
class TestRenderRecovery:
    def test_an_error_in_the_log_warns_even_though_the_engine_exited_zero(self):
        # -Z continue-on-errors makes a run that errored still exit 0, so judging by the return
        # code would drop the warning on exactly the runs it exists for.
        fake = FakeRun(tectonic_rc=0, log_text=ERROR_LOG)
        with _render(fake) as md_path:
            pdf_path, warning = convert_to_pdf(md_path)
            assert Path(pdf_path).exists()
        assert warning == r"LaTeX error: Undefined control sequence (line 417: \Pi)"

    def test_nonzero_exit_without_reported_error_still_warns(self):
        fake = FakeRun(tectonic_rc=1, log_text="no bang lines here\n")
        with _render(fake) as md_path:
            _, warning = convert_to_pdf(md_path)
        assert warning and "exited 1" in warning

    def test_nonzero_exit_prefers_the_engines_own_error_line(self):
        fake = FakeRun(tectonic_rc=1, tectonic_stderrs=("error: something broke\n",))
        with _render(fake) as md_path:
            _, warning = convert_to_pdf(md_path)
        assert warning == "error: something broke"

    def test_no_pdf_raises_with_classified_message(self):
        fake = FakeRun(tectonic_rc=1, pdf_bytes=None, log_text=ERROR_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError, match="Undefined control sequence") as e:
                convert_to_pdf(md_path)
        # A parsed `! …` names itself; only an unclassifiable log stays pdf_engine_no_output.
        assert e.value.code == "latex_error"
        assert e.value.params["message"] == "Undefined control sequence"
        assert e.value.params["line"] == 417

    def test_a_missing_markdown_input_names_itself(self):
        """A caller that lost its own input is a bug in ours, so it carries a dev code."""

        with pytest.raises(PdfRenderError, match="File not found") as e:
            convert_to_pdf("/nonexistent/summary.md")
        assert e.value.code == "internal_missing_input"
        assert e.value.params == {"file": "summary.md"}

    def test_empty_pdf_is_fatal(self):
        fake = FakeRun(tectonic_rc=1, pdf_bytes=b"", log_text=ERROR_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError):
                convert_to_pdf(md_path)

    def test_a_log_that_reads_like_success_still_fails_on_the_stderr_cause(self):
        # An unrecoverable font failure writes a log with zero `!` lines that ends "Output
        # written on build.xdv", for a render that produced no PDF at all.
        log = "Output written on build.xdv (12 pages, 41231 bytes).\n"
        stderr = 'error: Cannot proceed without .vf or "physical" font for PDF output\n'
        fake = FakeRun(
            tectonic_rc=1, pdf_bytes=None, log_text=log, tectonic_stderrs=(stderr,)
        )
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError, match="Cannot proceed without") as e:
                convert_to_pdf(md_path)
        assert e.value.code == "pdf_engine_no_output"
        assert e.value.params == {"detail": stderr.strip()}

    def test_the_cause_is_extracted_from_stderr_not_tailed(self):
        # A failed run emits ~1000 `Missing character` lines; a tail would bury the one line
        # that says what went wrong behind kilobytes of them.
        noise = "warning: Missing character: no glyph for U+05D0\n" * 1000
        stderr = "error: the real cause\n" + noise
        fake = FakeRun(
            tectonic_rc=1, pdf_bytes=None, log_text="", tectonic_stderrs=(stderr,)
        )
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError) as exc:
                convert_to_pdf(md_path)
        assert "error: the real cause" in str(exc.value)
        assert "Missing character" not in str(exc.value)

    def test_hard_failure_carries_the_generated_tex(self):
        fake = FakeRun(tectonic_rc=1, pdf_bytes=None, log_text=ERROR_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError) as exc:
                convert_to_pdf(md_path)
        # The .tex dies with the build dir, so the exception is what carries it out.
        assert exc.value.tex_source == fake.tex_text

    def test_pandoc_failure_raises_before_any_render(self):
        fake = FakeRun(pandoc_rc=1, pandoc_stderr="template not found")
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError, match="template not found") as e:
                convert_to_pdf(md_path)
        assert e.value.code == "pdf_pandoc_failed"
        assert e.value.params == {"detail": "template not found"}
        assert fake.tectonic_cmds == []

    def test_pandoc_failure_with_tex_error_is_classified(self):
        fake = FakeRun(pandoc_rc=1, pandoc_stderr=ERROR_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError, match="Undefined control sequence"):
                convert_to_pdf(md_path)

    def test_pandoc_failure_message_is_truncated(self):
        # It reaches the user as a toast, so the unclassifiable case keeps the tail only.
        fake = FakeRun(pandoc_rc=1, pandoc_stderr="x" * 10_000)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError) as exc:
                convert_to_pdf(md_path)
        assert len(str(exc.value)) < 10_000
        assert str(exc.value).count("x") == 2000


MISSING_CHAR_LOG = (
    "Missing character: There is no \u2192 (U+2192) in font [./NotoSansHebrew-Regular.ttf\n"
    "]/OT:script=hebr;language=dflt;!\n"
    "Missing character: There is no \u2264 (U+2264) in font [./NotoSansHebrew-Regular.ttf\n"
    "Missing character: There is no \u2192 (U+2192) in font [./NotoSansHebrew-Regular.ttf\n"
)


@pytest.mark.usefixtures("no_bin_dir")
class TestMissingCharactersWarn:
    """A glyph the loaded font lacks is drawn as an empty box while the run exits 0, so only the
    log says the page shows the wrong content."""

    def test_each_missing_character_is_logged_once(self, caplog):
        fake = FakeRun(tectonic_rc=0, log_text=MISSING_CHAR_LOG)
        with _render(fake) as md_path:
            pdf_path, warning = convert_to_pdf(md_path)
            assert Path(pdf_path).exists()
        assert warning == to_pdf.MISSING_CHARS_WARNING
        assert "font lacks 2 characters: U+2192, U+2264" in caplog.text

    def test_a_long_list_is_capped(self, caplog):
        log = "".join(
            f"Missing character: There is no {chr(c)} (U+{c:04X}) in font [x]\n"
            for c in range(0x2190, 0x2198)
        )
        fake = FakeRun(tectonic_rc=0, log_text=log)
        with _render(fake) as md_path:
            _, warning = convert_to_pdf(md_path)
        assert warning == to_pdf.MISSING_CHARS_WARNING
        assert (
            "font lacks 8 characters: U+2190, U+2191, U+2192, U+2193, U+2194"
            in caplog.text
        )
        assert "U+2195" not in caplog.text

    def test_it_rides_beside_a_latex_error(self):
        fake = FakeRun(tectonic_rc=0, log_text=ERROR_LOG + MISSING_CHAR_LOG)
        with _render(fake) as md_path:
            _, warning = convert_to_pdf(md_path)
        assert warning.startswith("LaTeX error: Undefined control sequence")
        assert warning.endswith("; " + to_pdf.MISSING_CHARS_WARNING)


@pytest.mark.usefixtures("no_bin_dir")
class TestMissingFontIsFatal:
    """A font the engine cannot load is dropped glyph by glyph: the run exits 0 and writes a
    plausible PDF with characters silently absent. It is the one damage a reader cannot see —
    the page is intact, the sentence reads, and only the symbol it was about is gone — so the
    PDF is refused rather than shipped with a warning."""

    def test_a_font_error_is_a_hard_failure(self):
        fake = FakeRun(tectonic_rc=0, log_text=FONT_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError, match="characters would be dropped"):
                convert_to_pdf(md_path)

    def test_no_pdf_is_left_beside_the_markdown(self):
        fake = FakeRun(tectonic_rc=0, log_text=FONT_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError):
                convert_to_pdf(md_path)
            assert not Path(md_path).with_suffix(".pdf").exists()

    def test_the_message_names_the_font(self):
        fake = FakeRun(tectonic_rc=0, log_text=FONT_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError) as exc:
                convert_to_pdf(md_path)
        assert "MiriamMonoCLM-Book" in str(exc.value)
        assert exc.value.code == "pdf_missing_font"
        # The engine's own line, untranslated, is what names which font went missing.
        assert "MiriamMonoCLM-Book" in exc.value.params["detail"]

    def test_it_carries_the_generated_tex(self):
        fake = FakeRun(tectonic_rc=0, log_text=FONT_LOG)
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError) as exc:
                convert_to_pdf(md_path)
        assert exc.value.tex_source == fake.tex_text

    def test_an_ordinary_tex_error_is_still_only_a_warning(self):
        # The distinction is the point: a bad page announces itself, a dropped glyph does not.
        fake = FakeRun(tectonic_rc=0, log_text=ERROR_LOG)
        with _render(fake) as md_path:
            _, warning = convert_to_pdf(md_path)
        assert warning is not None


@pytest.mark.usefixtures("no_bin_dir")
class TestFormatBuildRace:
    """Two concurrent first-ever renders each build the format into a temp file and rename it
    onto the final name; on Windows the loser hits the winner's open handle. The rename is
    atomic, so the surviving .fmt is never corrupt and one retry runs warm."""

    RACE = "error: failed to persist temporary file: Access is denied. (os error 5)\n"

    def test_the_race_is_retried_once(self):
        fake = FakeRun(tectonic_stderrs=(self.RACE, ""))
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        assert len(fake.tectonic_cmds) == 2

    def test_the_retry_result_is_what_is_reported(self):
        fake = FakeRun(tectonic_stderrs=(self.RACE, ""))
        with _render(fake) as md_path:
            _, warning = convert_to_pdf(md_path)
        assert warning is None

    def test_a_clean_run_is_not_retried(self):
        fake = FakeRun()
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        assert len(fake.tectonic_cmds) == 1

    def test_a_persistent_race_is_not_retried_forever(self):
        # The window is the first-ever build only, so a second failure is a real one.
        fake = FakeRun(tectonic_stderrs=(self.RACE,))
        with _render(fake) as md_path:
            convert_to_pdf(md_path)
        assert len(fake.tectonic_cmds) == 2


@pytest.mark.usefixtures("no_bin_dir")
class TestToolTimeout:
    """A wedged tool would hold the caller's per-lecture lock forever, so it is bounded and
    surfaces as an ordinary render failure."""

    def test_pandoc_hang_raises_before_any_render(self):
        fake = FakeRun(hangs=("pandoc",))
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError, match="pandoc timed out after 60s") as e:
                convert_to_pdf(md_path)
        assert e.value.code == "pdf_tool_timeout"
        assert e.value.params == {"tool": "pandoc", "seconds": 60}
        assert fake.tectonic_cmds == []

    def test_a_render_hang_raises_and_carries_the_generated_tex(self):
        fake = FakeRun(hangs=(TECTONIC,))
        with _render(fake) as md_path:
            with pytest.raises(PdfRenderError, match="tectonic timed out") as e:
                convert_to_pdf(md_path)
        # pandoc already produced the .tex, so a timeout keeps it debuggable like any other
        # hard failure.
        assert e.value.tex_source == fake.tex_text

    def test_a_frozen_cache_bounds_the_render_tightly(self, monkeypatch, tmp_path):
        # It renders against a complete cache and can never fetch, so a minute is already wedged.
        fake = FakeRun()
        monkeypatch.setenv("TECTONIC_CACHE_DIR", str(tmp_path))
        timeouts = []

        def spy(cmd, **kwargs):
            timeouts.append(kwargs.get("timeout"))
            return fake(cmd, **kwargs)

        with tempfile.TemporaryDirectory() as d:
            md_path = Path(d) / "summary.md"
            md_path.write_text("שלום world\n", encoding="utf-8")
            with patch("subprocess.run", spy):
                convert_to_pdf(str(md_path))
        assert timeouts == [60, 60]

    def test_a_cold_dev_cache_is_given_room_to_fill_itself(self):
        # The first render on a dev machine fetches the LaTeX bundle over the network — minutes,
        # once per machine. The packaged app never reaches this path.
        fake = FakeRun()
        timeouts = []

        def spy(cmd, **kwargs):
            timeouts.append(kwargs.get("timeout"))
            return fake(cmd, **kwargs)

        with tempfile.TemporaryDirectory() as d:
            md_path = Path(d) / "summary.md"
            md_path.write_text("שלום world\n", encoding="utf-8")
            with patch("subprocess.run", spy):
                convert_to_pdf(str(md_path))
        assert timeouts == [60, 900]

    def test_every_tool_call_is_bounded(self):
        # pandoc + the render — no unbounded call may slip back in.
        fake = FakeRun()
        timeouts = []

        def spy(cmd, **kwargs):
            timeouts.append(kwargs.get("timeout"))
            return fake(cmd, **kwargs)

        with tempfile.TemporaryDirectory() as d:
            md_path = Path(d) / "summary.md"
            md_path.write_text("שלום world\n", encoding="utf-8")
            with patch("subprocess.run", spy):
                convert_to_pdf(str(md_path))
        assert all(t is not None for t in timeouts)
        assert len(timeouts) == 2


FIVE_HOURS = 5 * 60 * 60


@pytest.mark.usefixtures("no_bin_dir")
class TestSleptThroughTimeout:
    """On Windows a sleeping machine uses up a tool's time limit, so such a timeout gets one more try."""

    @pytest.fixture
    def run(self, monkeypatch):
        def convert(fake):
            clock = SimpleNamespace(monotonic=lambda: fake.clock)
            monkeypatch.setattr(to_pdf, "time", clock)
            with _render(fake) as md_path:
                return convert_to_pdf(md_path)

        return convert

    @pytest.mark.parametrize("tool", ["pandoc", TECTONIC])
    def test_a_timeout_slept_through_is_rendered_again(self, run, tool):
        fake = FakeRun(hangs=(f"{tool}:1",), slept=FIVE_HOURS)
        _, warning = run(fake)
        assert warning is None
        assert sum(cmd[0] == tool for cmd, _ in fake.calls) == 2

    def test_a_real_hang_is_not_retried(self, run):
        # Killing a wedged tool takes a moment, so it ends slightly past its limit.
        fake = FakeRun(hangs=(TECTONIC,), slept=1)
        with pytest.raises(PdfRenderError, match="tectonic timed out"):
            run(fake)
        assert len(fake.tectonic_cmds) == 1

    def test_a_second_timeout_fails_even_when_slept_through(self, run):
        fake = FakeRun(hangs=(TECTONIC,), slept=FIVE_HOURS)
        with pytest.raises(PdfRenderError, match="tectonic timed out") as e:
            run(fake)
        assert e.value.code == "pdf_tool_timeout"
        assert len(fake.tectonic_cmds) == 2

    def test_only_the_retry_is_timed(self, run, monkeypatch):
        # The slept-through try would record hours as a render and skew every later PDF's ETA.
        recorded = []
        monkeypatch.setattr("timing._record", lambda *args: recorded.append(args))
        run(FakeRun(hangs=(f"{TECTONIC}:1",), slept=FIVE_HOURS))
        assert len(recorded) == 1


@pytest.mark.skipif(
    not (_tectonic_available() and _pandoc_available() and _pymupdf_available()),
    reason="needs tectonic + pandoc + pymupdf to render and inspect a real PDF",
)
class TestRawLatexPrintsLiterally:
    MD = "טקסט פתיחה\n\n\\newpage\n\n\\end{document}\n\nמשוואה $x^2$ בסוף\n"

    def test_commands_print_as_typed_and_math_renders(self):
        import fitz

        with tempfile.TemporaryDirectory() as d:
            md_path = os.path.join(d, "raw.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write(self.MD)
            pdf_path, warning = convert_to_pdf(md_path)
            try:
                doc = fitz.open(pdf_path)
                text = "".join(p.get_text() for p in doc)
            finally:
                os.unlink(pdf_path)
        assert doc.page_count == 1, f"\\newpage was executed; warning: {warning}"
        assert "\\newpage" in text
        assert "\\end{document}" in text
        assert "x" in text and "משוואה" in text


@pytest.mark.skipif(
    not (_tectonic_available() and _pandoc_available() and _pymupdf_available()),
    reason="needs tectonic + pandoc + pymupdf to render and inspect a real PDF",
)
class TestInlineCodeLineBreaks:
    # Margins are 70.87pt on a 612pt page; the text block ends at 541.13.
    RIGHT_MARGIN = 541.2

    def _chars(self, md: str):
        import fitz

        with tempfile.TemporaryDirectory() as d:
            md_path = os.path.join(d, "s.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write(md)
            pdf_path, _ = convert_to_pdf(md_path)
            try:
                page = fitz.open(pdf_path).load_page(0).get_text("rawdict")
            finally:
                os.unlink(pdf_path)
        return [
            c
            for b in page["blocks"]
            for l in b.get("lines", [])
            for s in l["spans"]
            for c in s["chars"]
        ]

    def test_a_span_that_fits_a_line_never_splits(self):
        # Sweep the prose length so the span lands at every distance from the line end;
        # unboxed, some of these break at its inner space.
        for n in range(0, 12):
            prose = " ".join(["בעזרת"] * (14 + n))
            chars = self._chars(f'{prose} `;use "filename.sml"`.\n')
            span = [c for c in chars if c["c"] in "filename.sml"]
            ys = {round(c["origin"][1]) for c in span}
            assert len(ys) == 1, f"span split across lines at n={n}: {ys}"

    def test_a_span_wider_than_a_line_still_breaks_and_stays_in_the_margin(self):
        long_span = "aaaa_bbbb " * 20
        chars = self._chars(f"מלל `{long_span}` מלל\n")
        ys = {round(c["origin"][1]) for c in chars}
        assert len(ys) >= 2
        assert max(c["bbox"][2] for c in chars) <= self.RIGHT_MARGIN

    def test_a_span_just_under_the_line_width_with_trailing_punctuation_stays_in_the_margin(
        self,
    ):
        # A glued `.` has no break point before it, so the unbreakable box needs slack for it.
        words = "abcd efg hij klmn opq rst uvw xyz "
        for n in range(60, 90):
            span = (words * 4)[:n].rstrip()
            span = span[:-1] + "x" if not span.endswith("x") else span
            chars = self._chars(f"`{span}`.\n")
            right = max(c["bbox"][2] for c in chars)
            assert right <= self.RIGHT_MARGIN, f"overflow at n={n}: {right}"
