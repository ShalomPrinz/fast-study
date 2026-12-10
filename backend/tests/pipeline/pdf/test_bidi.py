import re

import pytest
from pipeline.pdf.bidi import (
    force_ltr_inline_code,
    unwrap_hebrew_code,
    wrap_english_phrases,
)
from to_pdf import LATEX_HEADER

# ---------------------------------------------------------------------------
# wrap_english_phrases
# ---------------------------------------------------------------------------


class TestWrapEnglishPhrases:
    # --- Multi-word wrapping ---

    def test_two_word_english_phrase_wrapped(self):
        result = wrap_english_phrases("ביצוע Pull Request")
        assert r"\LR{Pull Request}" in result

    def test_three_word_english_phrase_wrapped(self):
        result = wrap_english_phrases("עם Visual Studio Code")
        assert r"\LR{Visual Studio Code}" in result

    def test_single_english_word_wrapped(self):
        result = wrap_english_phrases("ביצוע Merge")
        assert r"\LR{Merge}" in result

    # --- Digit-hyphen prefix (3-way style) ---

    def test_digit_hyphen_prefix_included(self):
        result = wrap_english_phrases("מיזוג 3-way merge")
        assert r"\LR{3-way merge}" in result

    def test_digit_prefix_single_word(self):
        result = wrap_english_phrases("ביצוע 3-way")
        assert r"\LR{3-way}" in result

    # --- Trailing punctuation in \RL{} ---

    def test_trailing_period_wrapped_in_rl(self):
        result = wrap_english_phrases("Fast Forward.")
        assert r"\LR{Fast Forward}" in result
        assert r"\RL{.}" in result

    def test_trailing_comma_wrapped_in_rl(self):
        result = wrap_english_phrases("Pull Request,")
        assert r"\RL{,}" in result

    def test_trailing_colon_wrapped_in_rl(self):
        result = wrap_english_phrases("Working Directory:")
        assert r"\RL{:}" in result

    def test_no_trailing_punct_no_rl(self):
        result = wrap_english_phrases("git push")
        assert r"\RL{" not in result

    def test_single_word_trailing_period(self):
        result = wrap_english_phrases("Merge.")
        assert r"\LR{Merge}" in result
        assert r"\RL{.}" in result

    # --- LaTeX-special chars inside the phrase are escaped ---

    def test_underscore_in_word_escaped(self):
        # Regression: x86_64 -> \LR{x86_64} fed a bare _ into math mode →
        # "! Missing $ inserted". The _ must be escaped inside \LR{}.
        result = wrap_english_phrases("מעבד x86_64 הוא")
        assert r"\LR{x86\_64}" in result
        assert r"\LR{x86_64}" not in result

    def test_multiple_underscores_in_phrase_escaped(self):
        result = wrap_english_phrases("המשתנה my_var_name חשוב")
        assert r"\LR{my\_var\_name}" in result

    # --- Code spans left untouched ---

    def test_backtick_code_span_not_wrapped(self):
        result = wrap_english_phrases("הפקודה `git push` מעדכנת")
        assert "`git push`" in result
        assert r"\LR{git push}" not in result

    def test_code_span_with_surrounding_english_wrapped(self):
        # "then Pull Request" are consecutive Latin words after the code span — wrapped together
        text = "run `git push` then Pull Request"
        result = wrap_english_phrases(text)
        assert "`git push`" in result
        assert r"\LR{then Pull Request}" in result

    # --- Hebrew text untouched ---

    def test_pure_hebrew_unchanged(self):
        text = "זהו טקסט עברי בלבד ללא מילים באנגלית"
        result = wrap_english_phrases(text)
        assert result == text

    def test_hebrew_with_hyphen_prefix_english(self):
        # ב-Git: the hyphen prefix stays as-is, only "Git" gets wrapped
        result = wrap_english_phrases("ב-Git")
        assert r"\LR{Git}" in result
        assert "ב-" in result

    # --- Trailing hyphen/slash binds to following text, not the LTR run ---

    def test_trailing_hyphen_before_hebrew_excluded(self):
        # Regression: a Latin-Hebrew hyphen was swallowed into \LR{NP-} and jumped left of NP
        # ("-NPשלמות"). It must stay outside.
        result = wrap_english_phrases("NP-שלמות")
        assert r"\LR{NP}" in result
        assert r"\LR{NP-}" not in result
        assert "}-שלמות" in result

    def test_hyphen_both_sides_binds_to_hebrew(self):
        # כ-NP-שלמה: only "NP" is wrapped; both hyphens stay as Hebrew-side text.
        result = wrap_english_phrases("כ-NP-שלמה")
        assert result == r"כ-\LR{NP}-שלמה"

    def test_internal_hyphen_kept(self):
        # NP-hard: hyphen between two Latin runs stays inside the LTR span.
        result = wrap_english_phrases("בעיית NP-hard קשה")
        assert r"\LR{NP-hard}" in result

    def test_trailing_slash_before_hebrew_excluded(self):
        # A trailing slash before Hebrew must not be pulled into the LTR run.
        result = wrap_english_phrases("ה-API/שלו")
        assert r"\LR{API}" in result
        assert r"\LR{API/}" not in result

    # --- Accented Latin letters stay inside the run ---

    def test_accented_letter_kept_in_run(self):
        # Regression: ASCII-only [A-Za-z] cut "Scheffé" -> \LR{Scheff}é, leaving
        # é in the RTL run so it rendered reordered as "éScheff".
        result = wrap_english_phrases("מבחן Scheffé כאן")
        assert r"\LR{Scheffé}" in result
        assert r"\LR{Scheff}é" not in result

    def test_accented_leading_letter_starts_run(self):
        # An accented letter must also be a valid run START, not just a body char.
        result = wrap_english_phrases("העיר Évian יפה")
        assert r"\LR{Évian}" in result

    def test_division_sign_not_treated_as_letter(self):
        # × (U+00D7) and ÷ (U+00F7) sit inside the Latin-1 block but are NOT
        # letters — they must not extend or start a run.
        result = wrap_english_phrases("ביטוי a÷b כאן")
        assert r"\LR{a÷b}" not in result

    # --- Apostrophe possessives/contractions kept as one run ---

    def test_curly_apostrophe_possessive_kept_in_run(self):
        # Regression: Tukey’s used to split into \LR{Tukey}’\LR{s}, leaving the
        # neutral ’ in RTL so it reordered ("s HSD'Tukey"). Must be one run.
        result = wrap_english_phrases("מבחן Tukey’s HSD כאן")
        assert r"\LR{Tukey’s HSD}" in result
        assert r"\LR{Tukey}’" not in result

    def test_straight_apostrophe_contraction_kept_in_run(self):
        result = wrap_english_phrases("the user can't do it")
        assert r"\LR{the user can't do it}" in result

    def test_possessive_before_space_keeps_one_run(self):
        # Regression: "Bayes' Rule" split into \LR{Bayes}' \LR{Rule} — two LTR
        # islands, which RTL orders right-to-left ("Rule' Bayes" in the PDF).
        result = wrap_english_phrases("חוק בייס (Bayes' Rule)")
        assert r"\LR{(Bayes' Rule)}" in result
        assert r"\LR{Bayes}" not in result

    def test_possessive_before_space_outside_parens(self):
        result = wrap_english_phrases("על students' work כאן")
        assert r"\LR{students' work}" in result

    def test_possessive_before_hebrew_still_excluded(self):
        # No Latin token follows, so the apostrophe stays out of the run —
        # the trailing-separator rule must not regress.
        result = wrap_english_phrases("על Bayes' משהו")
        assert r"\LR{Bayes}" in result
        assert r"\LR{Bayes'}" not in result

    def test_closing_quote_between_latin_words_not_swallowed(self):
        # A quote closing a quoted word is not a possessive; only a sibilant
        # before it makes the across-a-space glue fire.
        result = wrap_english_phrases("the ’word’ here")
        assert r"\LR{word}" in result
        assert r"\LR{word’ here}" not in result

    def test_trailing_apostrophe_before_hebrew_excluded(self):
        # An apostrophe NOT followed by a letter/digit (here a closing quote
        # before Hebrew) must stay outside the LTR run.
        result = wrap_english_phrases("ה-class’ שלו")
        assert r"\LR{class}" in result
        assert r"\LR{class’}" not in result

    # --- Markdown structure preserved ---

    def test_heading_marker_preserved(self):
        result = wrap_english_phrases("## Pull Request")
        assert result.startswith("##")

    def test_bold_english_phrase_wrapped_and_markers_preserved(self):
        result = wrap_english_phrases("**Pull Request:**")
        assert "**" in result
        assert r"\LR{Pull Request}" in result

    def test_multiline_text(self):
        text = "שורה ראשונה\nPull Request עם Merge\nשורה שלישית\n"
        result = wrap_english_phrases(text)
        assert r"\LR{Pull Request}" in result
        assert r"\LR{Merge}" in result
        assert "שורה ראשונה" in result
        assert "שורה שלישית" in result

    # --- Math spans left untouched ---

    def test_inline_math_not_wrapped(self):
        result = wrap_english_phrases("ערך $4 \\times 4 = 16$ נכון")
        assert "$4 \\times 4 = 16$" in result
        assert r"\LR{times}" not in result

    def test_display_math_not_wrapped(self):
        result = wrap_english_phrases("$$a \\times b = c$$")
        assert "$$a \\times b = c$$" in result
        assert r"\LR{times}" not in result

    def test_multiline_display_math_not_wrapped(self):
        # Regression: line-by-line splitting leaked Latin tokens inside multi-line $$...$$,
        # giving \LR{W} in math mode -> LaTeX "Missing $ inserted".
        block = (
            "טקסט\n"
            "$$\n"
            "W = (X^T X + \\lambda I)^{-1} X^T Y \\\\\n"
            "= V (D^2 + \\lambda I)^{-1} D U^T Y\n"
            "$$\n"
            "המשך"
        )
        result = wrap_english_phrases(block)
        assert r"\LR{W}" not in result
        assert r"\LR{V}" not in result
        assert r"\LR{D U" not in result
        assert "W = (X^T X" in result

    def test_math_and_english_outside_wrapped(self):
        result = wrap_english_phrases("ראה $x \\times y$ ואז Pull Request")
        assert "$x \\times y$" in result
        assert r"\LR{Pull Request}" in result
        assert r"\LR{times}" not in result

    def test_dollar_code_spans_protected_as_code_not_math(self):
        # Regression: the protection regex paired `$` across two code spans, protecting the Hebrew
        # between them as fake math. The code spans must survive for force_ltr_inline_code.
        result = wrap_english_phrases("הסימן `$` לפני שמו. ללא הסימן `$` סוף")
        assert "`$`" in result
        assert r"\LR{$" not in result

    # --- Abbreviation period kept inside the run ---

    def test_abbreviation_period_kept_in_run(self):
        # Regression: "vs." split into \LR{SMP vs}\RL{.} \LR{AMP}, leaving the
        # neutral period in RTL so it reordered. The whole phrase is one run.
        result = wrap_english_phrases("המושג SMP vs. AMP כאן")
        assert r"\LR{SMP vs. AMP}" in result
        assert r"\RL{.}" not in result

    def test_sentence_end_period_does_not_glue_runs(self):
        for src, glued in [
            (
                "ופורט יעד (Destination Port). 1,024 הפורטים",
                "(Destination Port). 1,024",
            ),
            ("מציע אמינות מלאה (Reliability). TCP לוקח", "(Reliability). TCP"),
            ("עבור ה-ACK. TCP מאפשר", "ACK. TCP"),
        ]:
            result = wrap_english_phrases(src)
            assert glued not in result
        assert r"\LR{TCP}" in wrap_english_phrases("עבור ה-ACK. TCP מאפשר")
        assert r"\LR{ACK}\RL{.}" in wrap_english_phrases("עבור ה-ACK. TCP מאפשר")

    def test_abbreviation_period_still_glues(self):
        assert r"\LR{e.g. x}" in wrap_english_phrases("כמו e.g. x כאן")
        assert r"\LR{i.e. y}" in wrap_english_phrases("כלומר i.e. y כאן")
        assert r"\LR{Fig. 3}" in wrap_english_phrases("ראו Fig. 3 כאן")

    @pytest.mark.parametrize(
        "phrase",
        [
            "E.g. x", "fig. 3", "Figs. 3", "Sec. 3", "Smith et al. 2020", "U.S. Army",
            "p. 5", "cf. Knuth", "Eq. 2", "Eq. A", "Fig. A", "resp. C", "approx. 3",
            "vs. AMP", "Dr. Smith", "Prof. Knuth", "Thm. 2", "Ph.D. Thesis", "al. 2020",
            "resp. TCP", "Fig. Foo",
        ],
    )  # fmt: skip
    def test_abbreviation_shapes_glue(self, phrase):
        assert rf"\LR{{{phrase}}}" in wrap_english_phrases(f"ראו {phrase} כאן")

    @pytest.mark.parametrize(
        "src",
        [
            "ACK. 3 חבילות", "Python. Java", "TCP. UDP", "C. Java", "Python 3. Java",
            "www.x.com. Next", "main.c. Then", "wait... Then", "use merge sort. Then",
            "the data. TCP",
        ],
    )  # fmt: skip
    def test_non_abbreviation_period_splits(self, src):
        result = wrap_english_phrases(f"ראו {src} כאן")
        assert r"\LR{" in result
        assert not [
            run for run in re.findall(r"\\LR\{([^{}]*)\}", result) if ". " in run
        ]

    def test_sentence_final_period_before_hebrew_stays_rl(self):
        # The abbreviation rule must NOT absorb a real sentence period that is
        # followed by Hebrew — it stays RTL so it renders in reading order.
        result = wrap_english_phrases("ראה Foo. עברית")
        assert r"\LR{Foo}" in result
        assert r"\RL{.}" in result

    # --- Parenthesized acronym kept inside the run ---

    def test_parenthesized_acronym_kept_in_run(self):
        # Regression: the parens fell outside the \LR runs, so the two LTR
        # islands and the neutral ( ) reordered to "Multiprocessing Symmetric) SMP".
        result = wrap_english_phrases('כגון "Symmetric Multiprocessing (SMP)" שם')
        assert r"\LR{Symmetric Multiprocessing (SMP)}" in result

    def test_leading_and_trailing_parens_group_wrapped(self):
        # A whole parenthetical English phrase (incl. an abbreviation period)
        # is wrapped as one group; the trailing colon stays in \RL{}.
        result = wrap_english_phrases("עבודה (SMP vs. AMP): המרצה")
        assert r"\LR{(SMP vs. AMP)}" in result
        assert r"\RL{:}" in result

    def test_unbalanced_close_paren_not_swallowed(self):
        # Edge: the ( belongs to the Hebrew side; the matching ) must NOT be
        # pulled into the LTR run (that would orphan a paren in the run).
        result = wrap_english_phrases("טקסט (ראה Pull Request) כאן")
        assert r"\LR{Pull Request}" in result
        assert r"\LR{Pull Request)}" not in result

    # --- Spaced hyphen / comma glue Latin tokens into one run ---

    def test_spaced_hyphen_and_comma_glue_parenthetical(self):
        # Regression: "(FIFO - First-In, First-Out)" split into three \LR runs;
        # the neutral parens/dash/comma reordered to "(First-Out, First-In - FIFO)".
        result = wrap_english_phrases("עקרון (FIFO - First-In, First-Out) כאן")
        assert r"\LR{(FIFO - First-In, First-Out)}" in result

    def test_comma_space_glues_bare_latin_tokens(self):
        result = wrap_english_phrases("המונח First-In, First-Out שם")
        assert r"\LR{First-In, First-Out}" in result

    def test_spaced_hyphen_before_hebrew_not_glued(self):
        # A spaced hyphen leading into Hebrew must NOT pull the dash into the run.
        result = wrap_english_phrases("ראה Foo - עברית")
        assert r"\LR{Foo}" in result
        assert r"\LR{Foo -" not in result

    def test_comma_before_hebrew_stays_rl(self):
        # A comma followed by Hebrew (not another Latin token) stays RTL.
        result = wrap_english_phrases("ראה Foo, עברית")
        assert r"\LR{Foo}" in result
        assert r"\RL{,}" in result

    # --- Token alphabet: fraction prefix, digit possessive, glued '#' ---
    @pytest.mark.parametrize(
        "text, expected",
        [
            (
                "### אלגוריתם כריסטופידס (3/2-Approximation)",
                r"### אלגוריתם כריסטופידס \LR{(3/2-Approximation)}",
            ),
            ("**PKCS#5**", r"**\LR{PKCS\#5}**"),
            ("(1's complement addition)", r"\LR{(1's complement addition)}"),
            ("שפת C# ו-F# טובות", r"שפת \LR{C\#} ו-\LR{F\#} טובות"),
            ("ה-3-way כאן", r"ה-\LR{3-way} כאן"),
            ("שלום # וגם 3/4 כן", "שלום # וגם 3/4 כן"),
            ("# כותרת", "# כותרת"),
            ("C##", r"\LR{C}##"),
            ("C#.", r"\LR{C\#}\RL{.}"),
            ("Dijkstra's אלגוריתם", r"\LR{Dijkstra's} אלגוריתם"),
        ],
    )
    def test_glued_token_parts(self, text, expected):
        assert wrap_english_phrases(text) == expected

    @pytest.mark.parametrize(
        "text, expected",
        [
            ("Software 3/4", r"\LR{Software 3/4}"),
            ("Software 3/4.", r"\LR{Software 3/4}\RL{.}"),
            ("Software 3/4 Design", r"\LR{Software 3/4 Design}"),
            ("Python 3.10/3.11", r"\LR{Python 3.10/3.11}"),
            ("Windows 10/11", r"\LR{Windows 10/11}"),
            ("3/4", "3/4"),
            ("בערך 3/4 מהזמן", "בערך 3/4 מהזמן"),
            ("17/11/2026", "17/11/2026"),
            ("3/4.", "3/4."),
            ("1/2-Approximation", r"\LR{1/2-Approximation}"),
            ("x/y", r"\LR{x/y}"),
            ("TCP/IP", r"\LR{TCP/IP}"),
            ("שלום/hello", r"שלום/\LR{hello}"),
            ("hello/שלום", r"\LR{hello}/שלום"),
        ],
    )
    def test_slash_number_continuation(self, text, expected):
        assert wrap_english_phrases(text) == expected

    # --- Number glued directly to a Latin unit (4KB) ---

    def test_number_glued_to_unit_wrapped(self):
        # Regression: "4KB" -> 4\LR{KB} left the neutral 4 to reorder -> "KB4".
        result = wrap_english_phrases("בין 4KB ל-64KB כאן")
        assert r"\LR{4KB}" in result
        assert r"\LR{64KB}" in result

    def test_decimal_glued_to_unit_wrapped(self):
        # Regression: only the integer part joined, so "0.5ms" printed as "5ms.0".
        result = wrap_english_phrases("זמן התגובה הממוצע היה 0.5ms בשרת")
        assert r"\LR{0.5ms}" in result

    def test_decimal_unit_after_vav_hyphen(self):
        result = wrap_english_phrases("בשרת, ו-2.5GB זיכרון.")
        assert r"ו-\LR{2.5GB}" in result

    def test_decimal_unit_in_table_cell(self):
        result = wrap_english_phrases("| השהיה | 0.25s |")
        assert r"\LR{0.25s}" in result

    def test_comma_decimal_glued_to_unit(self):
        assert r"\LR{2,5GB}" in wrap_english_phrases("נפח 2,5GB כאן")

    def test_bare_decimal_before_hebrew_not_wrapped(self):
        assert r"\LR" not in wrap_english_phrases("ההשהיה היא 0.5 שניות, או 2,5 שקלים.")

    def test_spaced_number_before_hebrew_not_glued(self):
        # A number with a SPACE before the word stays RTL (not glued to a unit).
        result = wrap_english_phrases("עולה 4 שקלים")
        assert r"\LR" not in result

    def test_digit_hyphen_prefix_still_glued_after_change(self):
        # The optional-hyphen numeric prefix must still handle "3-way".
        result = wrap_english_phrases("מיזוג 3-way merge")
        assert r"\LR{3-way merge}" in result

    # --- Backtick spans agree with force_ltr_inline_code about newlines ---

    def test_backticks_across_lines_are_not_protected(self):
        # A backtick pair spanning a newline is not a code span for force_ltr_inline_code
        # either, so protecting it would leave its Latin wrapped by neither helper.
        result = wrap_english_phrases("טקסט `foo\nבדיקה bar baz` טקסט")
        assert r"\LR{foo}" in result
        assert r"\LR{bar baz}" in result

    def test_single_line_code_span_still_protected(self):
        result = wrap_english_phrases("טקסט `bar baz` טקסט")
        assert "`bar baz`" in result
        assert r"\LR" not in result

    # --- URLs ---

    def test_url_with_query_is_one_run(self):
        result = wrap_english_phrases("ראו https://example.com/path?a=1&b=2 לפרטים.")
        assert result == r"ראו \LR{https://example.com/path?a=1\&b=2} לפרטים."

    def test_url_after_hebrew_colon_is_one_run(self):
        result = wrap_english_phrases(
            "האתר הרשמי: https://docs.python.org/3/library/os.html לקריאה נוספת."
        )
        assert (
            result
            == r"האתר הרשמי: \LR{https://docs.python.org/3/library/os.html} לקריאה נוספת."
        )

    def test_sentence_final_period_after_url_stays_outside(self):
        result = wrap_english_phrases("ראו https://example.com/a.")
        assert result == r"ראו \LR{https://example.com/a}\RL{.}"

    def test_closing_paren_after_url_stays_outside(self):
        result = wrap_english_phrases("(ראו https://x.com/a)")
        assert result == r"(ראו \LR{https://x.com/a})"

    def test_url_latex_specials_escaped_inside_run(self):
        result = wrap_english_phrases("ראו https://ex.com/a%20b#sec_1~x כאן")
        assert r"\LR{https://ex.com/a\%20b\#sec\_1\textasciitilde{}x}" in result

    def test_www_url_is_one_run(self):
        result = wrap_english_phrases("ראו www.example.com/a?b=1 כאן")
        assert r"\LR{www.example.com/a?b=1}" in result

    def test_markdown_link_target_untouched(self):
        md = "ראו [האתר](https://example.com/a_b?x=1&y=2) כאן"
        assert wrap_english_phrases(md) == md

    def test_markdown_link_latin_text_wrapped_target_untouched(self):
        result = wrap_english_phrases("ראו [docs site](https://example.com/a) כאן")
        assert result == r"ראו [\LR{docs site}](https://example.com/a) כאן"

    def test_autolink_untouched(self):
        md = "ראו <https://example.com/a> כאן"
        assert wrap_english_phrases(md) == md

    def test_bold_url_markers_stay_outside(self):
        result = wrap_english_phrases("ראה **https://x/a** כאן")
        assert result == r"ראה **\LR{https://x/a}** כאן"

    def test_italic_url_markers_stay_outside(self):
        result = wrap_english_phrases("ראה *https://x/a* כאן")
        assert result == r"ראה *\LR{https://x/a}* כאן"

    @pytest.mark.parametrize(
        "md, expected",
        [
            (
                r"## השוואה אמפירית ו-Weighted A\*",
                r"## השוואה אמפירית ו-\LR{Weighted A*}",
            ),
            (r"בגרסת Weighted A\* מגדירים", r"בגרסת \LR{Weighted A*} מגדירים"),
            (r"ש-WA\* מבטיח", r"ש-\LR{WA*} מבטיח"),
            (r"ראה **Weighted A** כאן", r"ראה **\LR{Weighted A}** כאן"),
            (r"ראה **Weighted A\*** כאן", r"ראה **\LR{Weighted A*}** כאן"),
            (r"ראה *x* כאן", r"ראה *\LR{x}* כאן"),
            (r"ראה *WA\** כאן", r"ראה *\LR{WA*}* כאן"),
            (r"ראה *https://x/a* ו-A\* כאן", r"ראה *\LR{https://x/a}* ו-\LR{A*} כאן"),
        ],
    )
    def test_escaped_star_glued_to_token_stays_inside_island(self, md, expected):
        assert wrap_english_phrases(md) == expected

    def test_underscore_bold_url_markers_stay_outside(self):
        result = wrap_english_phrases("ראה __https://x/a__ כאן")
        assert result == r"ראה __\LR{https://x/a}__ כאן"

    def test_mid_url_underscore_kept(self):
        result = wrap_english_phrases("ראה https://x/a_b כאן")
        assert result == r"ראה \LR{https://x/a\_b} כאן"

    def test_balanced_parens_join_url(self):
        result = wrap_english_phrases("ראה https://en.wikipedia.org/wiki/Foo_(bar) כאן")
        assert result == r"ראה \LR{https://en.wikipedia.org/wiki/Foo\_(bar)} כאן"

    def test_outer_parens_around_url_stay_outside(self):
        assert wrap_english_phrases("(https://x/a)") == r"(\LR{https://x/a})"

    def test_paren_url_inside_outer_parens(self):
        result = wrap_english_phrases("(ראה https://x/Foo_(bar))")
        assert result == r"(ראה \LR{https://x/Foo\_(bar)})"

    def test_sentence_final_period_after_paren_url_stays_outside(self):
        result = wrap_english_phrases("ראה https://x/Foo_(bar).")
        assert result == r"ראה \LR{https://x/Foo\_(bar)}\RL{.}"


# ---------------------------------------------------------------------------
# force_ltr_inline_code
# ---------------------------------------------------------------------------


class TestForceLtrInlineCode:
    def test_two_word_code_wrapped_in_lr_codespan(self):
        # The bug: "void execute" rendered as "execute void" in RTL paragraphs.
        result = force_ltr_inline_code("הפקודה `void execute` מבצעת")
        assert r"\LR{\textenglish{\codespan{void execute}}}" in result
        assert "`void execute`" not in result

    def test_single_word_code_wrapped(self):
        result = force_ltr_inline_code("פקודה `push` כאן")
        assert r"\LR{\textenglish{\codespan{push}}}" in result

    def test_multiple_code_spans_each_wrapped(self):
        result = force_ltr_inline_code("`git push` ואז `git pull`")
        assert r"\LR{\textenglish{\codespan{git push}}}" in result
        assert r"\LR{\textenglish{\codespan{git pull}}}" in result

    def test_latex_special_underscore_escaped(self):
        result = force_ltr_inline_code("`my_var`")
        assert r"\LR{\textenglish{\codespan{my\_var}}}" in result

    def test_latex_special_hash_escaped(self):
        result = force_ltr_inline_code("`#include`")
        assert r"\LR{\textenglish{\codespan{\#include}}}" in result

    def test_latex_special_dollar_escaped(self):
        result = force_ltr_inline_code("`$var`")
        assert r"\LR{\textenglish{\codespan{\$var}}}" in result

    def test_latex_special_backslash_escaped(self):
        result = force_ltr_inline_code("`a\\b`")
        assert r"\LR{\textenglish{\codespan{a\textbackslash{}b}}}" in result

    def test_latex_special_braces_escaped(self):
        result = force_ltr_inline_code("`{x}`")
        assert r"\LR{\textenglish{\codespan{\{x\}}}}" in result

    def test_latex_special_caret_and_tilde_escaped(self):
        result = force_ltr_inline_code("`a^b~c`")
        assert r"\textasciicircum{}" in result
        assert r"\textasciitilde{}" in result

    def test_no_backticks_unchanged(self):
        text = "טקסט ללא קוד"
        assert force_ltr_inline_code(text) == text

    def test_fenced_code_block_not_touched(self):
        # Triple-backtick fences span newlines; the regex only matches inline.
        text = "```\nvoid execute\n```\n"
        assert force_ltr_inline_code(text) == text

    def test_empty_backticks_unchanged(self):
        # An empty `` is not a code span (needs at least one char).
        text = "before `` after"
        assert force_ltr_inline_code(text) == text

    def test_backslash_does_not_re_escape_inserted_underscore(self):
        # If escape order is wrong, `\\` -> `\textbackslash{}` -> the `_`
        # inside that replacement gets escaped again. Guard against that.
        result = force_ltr_inline_code("`\\`")
        assert result == r"\LR{\textenglish{\codespan{\textbackslash{}}}}"

    def test_number_list_kept_in_source_order_by_language_switch(self):
        # Digits are bidi European Numbers and the comma between them is a neutral, so
        # only the \textenglish{} base direction keeps "98, 183, 37" in order.
        result = force_ltr_inline_code("בטראק `98, 183, 37`")
        assert r"\LR{\textenglish{\codespan{98, 183, 37}}}" in result

    def test_comma_directly_before_digit_left_untouched(self):
        result = force_ltr_inline_code("`1,2,3`")
        assert r"\LR{\textenglish{\codespan{1,2,3}}}" in result

    def test_letter_list_comma_left_untouched(self):
        result = force_ltr_inline_code("`foo, bar`")
        assert r"\LR{\textenglish{\codespan{foo, bar}}}" in result

    def test_trailing_comma_left_untouched(self):
        result = force_ltr_inline_code("`a,`")
        assert r"\LR{\textenglish{\codespan{a,}}}" in result

    def test_stray_backtick_in_display_math_does_not_eat_the_closer(self):
        # An odd backtick inside $$…$$ used to pair with the next prose one, swallowing
        # the closing $$ into a \codespan{} (escaped to \$\$) and leaking math mode.
        text = "a $$ x = y` z $$ b and `code` end"
        result = force_ltr_inline_code(text)
        assert "$$ x = y` z $$" in result
        assert r"\$\$" not in result
        assert r"\LR{\textenglish{\codespan{code}}}" in result

    def test_math_inside_a_code_span_does_not_split_it(self):
        # The mirror of the case above: a `$…$` pair living inside a code span. Splitting
        # on math alone cut the span in two and left the wrap off entirely.
        assert force_ltr_inline_code("awk: `awk '{print $1, $2}'` here").endswith(
            r"\LR{\textenglish{\codespan{awk '\{print \$1, \$2\}'}}} here"
        )

    def test_two_code_spans_holding_math_keep_their_own_delimiters(self):
        # With the span split in two, the orphaned backticks paired ACROSS the spans and
        # turned the prose between them into code.
        result = force_ltr_inline_code("`a $x$` and `b $y$`")
        assert (
            result
            == r"\LR{\textenglish{\codespan{a \$x\$}}} and \LR{\textenglish{\codespan{b \$y\$}}}"
        )

    def test_inline_math_is_left_alone(self):
        text = "מחיר $x + y$ כאן"
        assert force_ltr_inline_code(text) == text

    def test_code_span_beside_math_still_wrapped(self):
        # Protecting math must not cost the helper its actual subject.
        result = force_ltr_inline_code("$a$ ואז `push` ואז $b$")
        assert r"\LR{\textenglish{\codespan{push}}}" in result
        assert "$a$" in result and "$b$" in result

    def test_double_backtick_span_is_code_to_both_helpers(self):
        # The two helpers must agree on what a code span is: when the protected-span pattern said
        # prose and force_ltr_inline_code said code, the body got wrapped and its own \LR{} swallowed.
        result = force_ltr_inline_code(wrap_english_phrases("מלל `` code `` מלל"))
        # Delimiters consumed and padding spaces dropped, as pandoc reads the span; leftover
        # backticks would re-parse as code and print the \LR{} literally.
        assert result == r"מלל \LR{\textenglish{\codespan{code}}} מלל"
        assert r"\textbackslash{}LR" not in result

    def test_span_with_inner_space_goes_through_the_measured_macro(self):
        # \codespan boxes the span and keeps it on one line when it fits (LATEX_HEADER).
        result = force_ltr_inline_code('בעזרת הפקודה `;use "filename.sml"`.')
        assert r'\LR{\textenglish{\codespan{;use "filename.sml"}}}' in result

    def test_verbatim_chars_survive_as_a_macro_argument(self):
        result = force_ltr_inline_code(r'`a"b\c{d}#e_f%g`')
        assert (
            result
            == r'\LR{\textenglish{\codespan{a"b\textbackslash{}c\{d\}\#e\_f\%g}}}'
        )

    def test_span_with_no_hebrew_is_still_ltr_wrapped(self):
        assert (
            force_ltr_inline_code("`ls -la`") == r"\LR{\textenglish{\codespan{ls -la}}}"
        )

    def test_codespan_macro_defined_in_header(self):
        assert r"\DeclareRobustCommand\codespan[1]" in LATEX_HEADER
        assert r"\emergencystretch" in LATEX_HEADER

    def test_double_backtick_span_keeps_an_inner_backtick(self):
        # The whole point of the doubled delimiter: a literal backtick in the body.
        assert (
            force_ltr_inline_code("מלל ``a`b`` מלל")
            == r"מלל \LR{\textenglish{\codespan{a`b}}} מלל"
        )


# ---------------------------------------------------------------------------
# wrap_english_phrases — extended token coverage (paths, versions, filenames)
# ---------------------------------------------------------------------------


class TestWrapEnglishPhrasesExtended:
    # --- URL-style paths ---

    def test_url_path_single_segment_wrapped(self):
        # /index.html starts with '/' so the old regex skipped it entirely.
        result = wrap_english_phrases("קרא /index.html")
        assert r"\LR{/index.html}" in result

    def test_url_path_multi_segment_wrapped(self):
        result = wrap_english_phrases("נתיב /api/v2/users")
        assert r"\LR{/api/v2/users}" in result

    def test_http_request_line_wrapped_as_single_phrase(self):
        # The whole line must be one \LR group, not three separate ones,
        # so the BiDi algorithm can't reverse the token order.
        result = wrap_english_phrases("GET /index.html HTTP/1.1")
        assert r"\LR{GET /index.html HTTP/1.1}" in result

    # --- Protocol/version tokens with slashes ---

    def test_protocol_version_wrapped(self):
        result = wrap_english_phrases("פרוטוקול HTTP/1.1")
        assert r"\LR{HTTP/1.1}" in result

    def test_version_string_wrapped(self):
        result = wrap_english_phrases("גרסה v1.0.0")
        assert r"\LR{v1.0.0}" in result

    # --- Dotted names (filenames, package names) ---

    def test_filename_with_extension_wrapped(self):
        result = wrap_english_phrases("קובץ index.html")
        assert r"\LR{index.html}" in result

    def test_nodejs_package_name_wrapped(self):
        result = wrap_english_phrases("ספריית Node.js")
        assert r"\LR{Node.js}" in result

    # --- Underscore identifiers ---

    def test_underscore_identifier_wrapped(self):
        # The _ must be escaped — a bare _ inside \LR{} enters math mode and
        # XeTeX fails with "! Missing $ inserted".
        result = wrap_english_phrases("משתנה my_variable")
        assert r"\LR{my\_variable}" in result

    # --- Trailing-dot still ends up in \\RL{} ---

    def test_http_version_trailing_period_in_rl(self):
        # The sentence dot after "HTTP/1.1" must NOT be consumed as part of
        # the token — it should still land in the punctuation \RL{} group.
        result = wrap_english_phrases("פרוטוקול HTTP/1.1.")
        assert r"\LR{HTTP/1.1}" in result
        assert r"\RL{.}" in result

    def test_dotted_filename_trailing_period_in_rl(self):
        result = wrap_english_phrases("קובץ index.html.")
        assert r"\LR{index.html}" in result
        assert r"\RL{.}" in result

    # --- Existing behaviour is preserved ---

    def test_plain_multi_word_still_wrapped(self):
        result = wrap_english_phrases("ביצוע Pull Request")
        assert r"\LR{Pull Request}" in result

    def test_digit_hyphen_prefix_still_works(self):
        result = wrap_english_phrases("מיזוג 3-way merge")
        assert r"\LR{3-way merge}" in result

    def test_hebrew_prefix_hyphen_word_still_works(self):
        result = wrap_english_phrases("ב-Git")
        assert r"\LR{Git}" in result
        assert "ב-" in result

    # --- Numbers joining a phrase (Software 1.0) ---

    def test_word_then_number_wrapped_together(self):
        # Regression: a lone "1.0" stays a neutral and RTL bidi reorders
        # "Software 1.0" to "1.0 Software".
        result = wrap_english_phrases("גרסת Software 1.0 חדשה")
        assert r"\LR{Software 1.0}" in result

    def test_lone_number_after_hebrew_not_wrapped(self):
        # A number that is not preceded by a Latin word must stay in the RTL run.
        result = wrap_english_phrases("יש 5 סטודנטים")
        assert r"\LR" not in result

    def test_digit_paren_end_switches_language(self):
        # A ) closing the run right after a digit mirrors inside a bare \LR{}; the
        # \textenglish switch turns mirroring off, which \LR alone cannot do.
        result = wrap_english_phrases("תוכנה (Software 1.0): טקסט")
        assert r"\LR{\textenglish{(Software 1.0)}}" in result
        assert r"\RL{:}" in result

    def test_digit_paren_mid_run_stays_bare(self):
        # Only a run-FINAL `<digit>)` sits on the RTL boundary; one mid-run is safe.
        result = wrap_english_phrases("הפונקציה raise(SIGUSR1) twice נקראת")
        assert r"\LR{raise(SIGUSR1) twice}" in result
        assert r"\textenglish" not in result

    def test_letter_paren_group_keeps_parens_inside_run(self):
        # Letter-terminated groups don't mirror — parens stay inside as before.
        result = wrap_english_phrases("עבודה (SMP vs. AMP): המרצה")
        assert r"\LR{(SMP vs. AMP)}" in result

    def test_number_inside_paren_group_with_preceding_word(self):
        result = wrap_english_phrases("המודל (test 1.0) שלנו")
        assert r"\LR{\textenglish{(test 1.0)}}" in result

    # --- Bracket groups and groups attached to their word ---

    def test_bracket_group_joins_the_run(self):
        # Two islands ("search", "file content") separated by the neutral brackets
        # order right-to-left, printing the usage line backwards.
        result = wrap_english_phrases("הפקודה search [file content] מחפשת")
        assert r"\LR{search [file content]}" in result

    def test_several_bracket_groups_join_one_run(self):
        result = wrap_english_phrases("* **add [file name] [text]**")
        assert r"\LR{add [file name] [text]}" in result

    def test_bracket_group_alone_is_wrapped_whole(self):
        result = wrap_english_phrases("הקובץ [file name] נשמר")
        assert r"\LR{[file name]}" in result

    def test_bracket_group_with_hebrew_body_is_left_alone(self):
        # Not a Latin group at all — the brackets belong to the RTL run.
        result = wrap_english_phrases("הפרמטר [file content והסבר] אופציונלי")
        assert r"[\LR{file content} והסבר]" in result

    def test_group_attached_to_word_joins_it(self):
        # `(` broke the run, so console.log and 'hi' reordered to "('hi')console.log".
        result = wrap_english_phrases("הוא כתב: console.log('hi') ושמר")
        assert r"\LR{console.log('hi')}" in result

    def test_quoted_group_body_joins_the_run(self):
        result = wrap_english_phrases('המערכת ("Basics"), כמו')
        assert '\\LR{("Basics")}' in result

    def test_index_bracket_attached_to_word(self):
        result = wrap_english_phrases("המערך arr[i] מכיל")
        assert r"\LR{arr[i]}" in result

    def test_number_only_group_stays_in_the_rtl_run(self):
        # A group body still anchors on a Latin word: a bare "(0)" is Hebrew
        # punctuation around a weak digit and already resolves correctly.
        result = wrap_english_phrases("ואינה מענישה (0) כאשר המודל צודק")
        assert r"\LR" not in result

    # --- Slash bridging Hebrew and English is a separator, not glued ---

    def test_hebrew_slash_english_keeps_slash_in_rtl(self):
        # Regression: \LR{/kernels} put the slash on the run's far edge so it
        # read "גרעינים kernels/". The slash must stay outside the run.
        result = wrap_english_phrases("גרעינים/kernels")
        assert r"/\LR{kernels}" in result
        assert r"\LR{/kernels}" not in result

    def test_space_separated_leading_slash_still_glued(self):
        # A real path slash is preceded by a space, not a Hebrew letter.
        result = wrap_english_phrases("נתיב /kernels")
        assert r"\LR{/kernels}" in result


class TestRawLatexCommands:
    def test_command_is_one_literal_run(self):
        assert wrap_english_phrases(r"\newpage") == r"\LR{\textbackslash{}newpage}"

    def test_command_with_braced_argument(self):
        assert (
            wrap_english_phrases(r"\end{document}")
            == r"\LR{\textbackslash{}end\{document\}}"
        )

    def test_math_span_untouched(self):
        assert wrap_english_phrases(r"$\frac{a}{b}$") == r"$\frac{a}{b}$"

    def test_textbf_hebrew_becomes_markdown_bold(self):
        assert wrap_english_phrases(r"\textbf{שלום} כאן") == "**שלום** כאן"

    def test_textbf_latin_becomes_wrapped_bold(self):
        assert (
            wrap_english_phrases(r"ראה \textbf{word} כאן") == r"ראה **\LR{word}** כאן"
        )

    def test_textit_and_emph_become_markdown_italic(self):
        assert wrap_english_phrases(r"\textit{שלום} כאן") == "*שלום* כאן"
        assert wrap_english_phrases(r"\emph{שלום} כאן") == "*שלום* כאן"

    def test_emphasis_argument_edge_spaces_trimmed(self):
        assert wrap_english_phrases(r"\textbf{ שלום } כאן") == "**שלום** כאן"

    def test_empty_textbf_stays_literal(self):
        assert wrap_english_phrases(r"\textbf{}") == r"\LR{\textbackslash{}textbf\{\}}"

    def test_other_command_still_literal(self):
        assert (
            wrap_english_phrases(r"\textsc{שלום}")
            == r"\LR{\textbackslash{}textsc\{שלום\}}"
        )

    def test_textbf_in_code_span_untouched(self):
        md = r"`\textbf{x}` כאן"
        assert wrap_english_phrases(md) == md

    def test_already_emphasised_command_stays_literal(self):
        assert (
            wrap_english_phrases(r"**\textbf{x}**")
            == r"**\LR{\textbackslash{}textbf\{x\}}**"
        )
        assert (
            wrap_english_phrases(r"*\textit{x}*")
            == r"*\LR{\textbackslash{}textit\{x\}}*"
        )

    def test_nested_braces_not_rewritten(self):
        out = wrap_english_phrases(r"\textbf{\textit{x}}")
        assert "*" not in out and r"\textbackslash{}textbf" in out

    def test_unbalanced_brace_not_rewritten(self):
        out = wrap_english_phrases(r"\textbf{x}}")
        assert "*" not in out and r"\textbackslash{}textbf" in out

    def test_back_to_back_same_kind_commands_merge(self):
        assert wrap_english_phrases(r"\textbf{a}\textbf{b} סוף") == r"**\LR{ab}** סוף"
        assert wrap_english_phrases(r"\emph{a}\textit{b} סוף") == r"*\LR{ab}* סוף"

    def test_back_to_back_mixed_commands_both_rewritten(self):
        assert (
            wrap_english_phrases(r"\textbf{a}\emph{b} סוף") == r"**\LR{a}***\LR{b}* סוף"
        )

    def test_textbf_in_math_untouched(self):
        md = r"$\textbf{x}$ כאן"
        assert wrap_english_phrases(md) == md


class TestSoftBreakLatinRun:
    def test_phrase_across_soft_break_is_one_run(self):
        assert wrap_english_phrases("ב merge\nsort כאן") == "ב \\LR{merge\nsort} כאן"

    def test_block_start_keeps_lines_apart(self):
        for text in [
            "foo\n- bar",
            "foo\n2. bar",
            "foo\n\nbar",
            "foo\n> q",
            "foo\n| a |",
            "foo\n# h",
        ]:
            out = wrap_english_phrases(text)
            assert out.count("\\LR{") == 2, out

    def test_heading_does_not_join_next_line(self):
        assert (
            wrap_english_phrases("# Title foo\nbar") == "# \\LR{Title foo}\n\\LR{bar}"
        )

    def test_heading_with_code_before_run_does_not_join(self):
        assert (
            wrap_english_phrases("# Title `x` foo\nbar")
            == "# \\LR{Title} `x` \\LR{foo}\n\\LR{bar}"
        )
        assert (
            wrap_english_phrases("## כותרת $x$ foo\nbar")
            == "## כותרת $x$ \\LR{foo}\n\\LR{bar}"
        )
        assert (
            wrap_english_phrases("# See [a](http://x) foo\nbar")
            == "# \\LR{See} [\\LR{a}](http://x) \\LR{foo}\n\\LR{bar}"
        )

    def test_pipe_table_rows_stay_apart(self):
        assert (
            wrap_english_phrases("foo | bar\nbaz | qux")
            == "\\LR{foo} | \\LR{bar}\n\\LR{baz} | \\LR{qux}"
        )

    def test_pandoc_keeps_heading_and_table_rows(self):
        import shutil
        import subprocess

        import pytest

        if not shutil.which("pandoc"):
            pytest.skip("pandoc missing")

        def tex(md):
            return subprocess.run(
                ["pandoc", "-f", "markdown", "-t", "latex"],
                input=wrap_english_phrases(md),
                capture_output=True,
                text=True,
            ).stdout

        assert "foo\n" not in tex("# Title `x` foo\nbar").split("\n\n")[0]
        assert "baz" in tex("foo | bar\n--- | ---\nbaz | qux\n")
        assert "baz} | " not in tex("a | b\n--- | ---\nbaz | qux\n")


class TestNumericGlueGroup:
    def test_heading_bracket_number_stays_in_island(self):
        out = wrap_english_phrases("## בעיית Partial Vertex Cover וקושיות W[1]")
        assert r"\LR{W[1]}" in out

    def test_index_bracket(self):
        assert r"\LR{arr[0]}" in wrap_english_phrases("המערך arr[0] ריק")

    def test_call_paren_ends_digit_paren_uses_textenglish(self):
        assert r"\LR{\textenglish{f(2)}}" in wrap_english_phrases("הקריאה f(2) חוזרת")

    def test_big_o_keeps_textenglish(self):
        assert r"\LR{\textenglish{O(1)}}" in wrap_english_phrases("סיבוכיות O(1) בלבד")

    def test_lone_number_untouched(self):
        assert wrap_english_phrases("עלות 5 שקלים") == "עלות 5 שקלים"

    def test_unglued_citation_untouched(self):
        assert wrap_english_phrases("כפי שנאמר [1] שם") == "כפי שנאמר [1] שם"

    def test_unglued_paren_number_after_hebrew_untouched(self):
        assert wrap_english_phrases("סעיף (1) קובע") == "סעיף (1) קובע"

    def test_markdown_link_survives(self):
        out = wrap_english_phrases("ראו [Docs](https://x.com/a) כאן")
        assert "](https://x.com/a)" in out


# ---------------------------------------------------------------------------
# unwrap_hebrew_code
# ---------------------------------------------------------------------------


class TestUnwrapHebrewCode:
    def test_hebrew_note_with_math_becomes_prose(self):
        text = (
            "ושל $O(\\log \\log n)$ בהתאמה `{הערה: התמלול משובש ("
            '"לוג לוג") ולכן $O((\\log \\log n)^2)$ לצד $O(\\log n)$}`.'
        )
        out = unwrap_hebrew_code(text)
        assert "`" not in out
        assert "{הערה: התמלול משובש" in out
        assert force_ltr_inline_code(wrap_english_phrases(out)) == wrap_english_phrases(
            out
        )
        assert "codespan" not in force_ltr_inline_code(wrap_english_phrases(out))

    def test_math_survives_to_pandoc(self):
        import shutil
        import subprocess

        pandoc = shutil.which("pandoc")
        if not pandoc:
            pytest.skip("pandoc missing")
        from to_pdf import preprocess_markdown

        out = preprocess_markdown("שלום `{הערה: ולכן $O(n^2)$ כאן}` סוף")
        tex = subprocess.run(
            [pandoc, "-f", "markdown", "-t", "latex"],
            input=out,
            capture_output=True,
            text=True,
        ).stdout
        assert "codespan" not in tex
        assert "\\(O(n^2)\\)" in tex

    def test_latin_only_span_stays_code(self):
        text = 'השתמש ב-`use "filename.sml"` כאן'
        assert unwrap_hebrew_code(text) == text

    def test_latin_digits_span_stays_code(self):
        text = "הערך `x1 = 42` כאן"
        assert unwrap_hebrew_code(text) == text

    def test_double_backtick_span_unwraps(self):
        assert unwrap_hebrew_code("א ``הערה `x` זו`` ב") == "א הערה `x` זו ב"

    def test_padding_spaces_stripped(self):
        assert unwrap_hebrew_code("א `` הערה `` ב") == "א הערה ב"

    def test_fenced_block_untouched_by_chain(self):
        from pipeline.pdf.text import apply_outside_fences
        from to_pdf import preprocess_markdown

        text = "```\n`שלום`\n```\n"
        assert apply_outside_fences(text, preprocess_markdown) == text

    def test_hebrew_span_inside_latin_sentence(self):
        out = unwrap_hebrew_code("The `מילה` stays here and `code` too")
        assert out == "The מילה stays here and `code` too"

    def test_math_around_latin_code_not_affected(self):
        text = "$a$ ואז `push` ואז $b$"
        assert unwrap_hebrew_code(text) == text

    @staticmethod
    def _pandoc(md):
        import shutil
        import subprocess

        pandoc = shutil.which("pandoc")
        if not pandoc:
            pytest.skip("pandoc missing")
        from to_pdf import preprocess_markdown

        return subprocess.run(
            [pandoc, "-f", "markdown", "-t", "latex"],
            input=preprocess_markdown(md),
            capture_output=True,
            text=True,
        ).stdout

    def test_odd_dollar_escaped_and_even_kept(self):
        assert unwrap_hebrew_code("א `עולה $5 ב` ב") == "א עולה \\$5 ב ב"
        assert unwrap_hebrew_code("א `עולה \\$5 ו-$6 ב` ב") == "א עולה \\$5 ו-\\$6 ב ב"
        assert unwrap_hebrew_code("א `ולכן $x$ ב` ב") == "א ולכן $x$ ב ב"

    def test_odd_dollar_does_not_pair_with_later_math(self):
        tex = self._pandoc("המחיר `עולה $5 לחודש` ואז $x$ ו-$y$ סוף")
        assert tex.count("\\(") == 2
        assert "\\$5" in tex

    def test_pipe_escaped_and_cell_stays_whole(self):
        assert unwrap_hebrew_code("`ערך |x|`") == "ערך \\|x\\|"
        tex = self._pandoc("| א | ב |\n|---|---|\n| `ערך |x|` | 2 |\n")
        assert "ערך \\textbar{}\\LR{x}\\textbar{} & 2 \\\\" in tex

    def test_line_start_block_syntax_escaped(self):
        assert unwrap_hebrew_code("`# כותרת` בשורה") == "\\# כותרת בשורה"
        assert unwrap_hebrew_code("x\n`> ציטוט` ב") == "x\n\\> ציטוט ב"
        assert unwrap_hebrew_code("`- פריט` ב") == "\\- פריט ב"
        assert unwrap_hebrew_code("`1. פריט` ב") == "1\\. פריט ב"
        assert unwrap_hebrew_code("א `# כותרת` ב") == "א # כותרת ב"
        tex = self._pandoc("`# כותרת` בשורה")
        assert "section" not in tex
        assert "\\begin{enumerate}" not in self._pandoc("`1. פריט` ב")

    def test_pipe_inside_math_kept(self):
        assert unwrap_hebrew_code("`הערה $|x|$ ו|`") == "הערה $|x|$ ו\\|"
        assert "\\|" not in self._pandoc("`הערה $|x|$ כאן`")

    def test_double_backslash_dollar_is_a_delimiter(self):
        out = unwrap_hebrew_code("a `הערה \\\\$ x` b $y$ c")
        assert out == "a הערה \\\\\\$ x b $y$ c"
        assert "$y$" in self._pandoc("a `הערה \\\\$ x` b $y$ c")

    def test_indented_or_quoted_line_start_escaped(self):
        assert unwrap_hebrew_code("  `# כותרת` ב") == "  \\# כותרת ב"
        assert unwrap_hebrew_code("> `# כותרת` ב") == "> \\# כותרת ב"
        assert "section" not in self._pandoc("  `# כותרת` ב")

    def test_markdown_active_chars_escaped_outside_math(self):
        assert (
            unwrap_hebrew_code("טקסט `הערה: a*b*c` סוף") == "טקסט הערה: a\\*b\\*c סוף"
        )
        assert (
            unwrap_hebrew_code("`שים לב <b>x</b> כאן`") == "שים לב \\<b\\>x\\</b\\> כאן"
        )
        assert unwrap_hebrew_code("`ראו [a](b) כאן`") == "ראו [a\\](b) כאן"
        assert unwrap_hebrew_code("`הערה ~~x~~ ו-x^2`") == "הערה \\~\\~x\\~\\~ ו-x\\^2"

    def test_math_keeps_its_characters(self):
        assert (
            unwrap_hebrew_code("`הערה $a*b_c^2$ ו-*x*`") == "הערה $a*b_c^2$ ו-\\*x\\*"
        )

    def test_underscore_escaped_only_when_not_intraword(self):
        out = unwrap_hebrew_code("`הערה snake_case ו-_x_`")
        assert out == "הערה snake_case ו-\\_x\\_"

    def test_trailing_underscore_stays_in_the_latin_run(self):
        from to_pdf import preprocess_markdown

        assert preprocess_markdown("א `הערה foo_ ב` ג") == "א הערה \\LR{foo\\_} ב ג"
        assert (
            preprocess_markdown("א `הערה __init__ ב` ג")
            == "א הערה \\_\\_\\LR{init\\_\\_} ב ג"
        )

    def test_ref_def_escape_only_for_hebrew_label(self):
        from to_pdf import preprocess_markdown

        assert unwrap_hebrew_code("`[הערה]: טקסט`") == "[הערה\\]: טקסט"
        assert unwrap_hebrew_code("`[label]: טקסט`") == "[label]: טקסט"
        assert preprocess_markdown("`[label]: טקסט`") == "\\LR{[label]}\\RL{:} טקסט"

    def test_mixed_label_ref_def_is_escaped_and_kept(self):
        assert unwrap_hebrew_code("`[a הערה]: טקסט`") == "[a הערה\\]: טקסט"
        tex = self._pandoc("`[a הערה]: טקסט`\n")
        assert "{[}" in tex and "טקסט" in tex

    def test_label_without_latin_ref_def_is_escaped_and_kept(self):
        assert unwrap_hebrew_code("`[1]: טקסט`") == "[1\\]: טקסט"
        assert unwrap_hebrew_code("`[*]: הערה`") == "[\\*\\]: הערה"
        for src, word in (("`[1]: טקסט`\n", "טקסט"), ("`[*]: הערה`\n", "הערה")):
            tex = self._pandoc(src)
            assert "{[}" in tex and word in tex

    def test_authored_escape_pair_and_lone_backslash_untouched(self):
        assert (
            unwrap_hebrew_code("`הערה \\* ו-\\\\ ו-C:\\dir`")
            == "הערה \\* ו-\\\\ ו-C:\\dir"
        )

    def test_leading_marker_is_escaped_once(self):
        assert unwrap_hebrew_code("`* הערה` ב") == "\\* הערה ב"
        assert unwrap_hebrew_code("`> הערה` ב") == "\\> הערה ב"

    def test_pipe_and_active_chars_together_escape_once(self):
        assert unwrap_hebrew_code("`ערך |a*b|`") == "ערך \\|a\\*b\\|"

    def test_active_chars_render_literally_through_the_chain(self):
        tex = self._pandoc("טקסט `הערה: a*b*c` סוף")
        assert "\\emph" not in tex
        assert "\\LR{a*b*c}" in tex
        tex = self._pandoc("טקסט `שים לב <b>x</b> כאן` סוף")
        assert "\\textless{}" in tex and "\\LR{b>x}" in tex
        tex = self._pandoc("טקסט `הערה ~~x~~ כאן` סוף")
        assert "\\st{" not in tex
        tex = self._pandoc("טקסט `ראו [a](b) כאן` סוף")
        assert "\\href" not in tex

    def test_brackets_stay_bare_unless_they_would_form_syntax(self):
        assert unwrap_hebrew_code("`הערה arr[0] ו-m[i][j]`") == "הערה arr[0] ו-m[i][j]"
        assert unwrap_hebrew_code("`הערה [a]{.x} ו-[b](c)`") == (
            "הערה [a\\]{.x} ו-[b\\](c)"
        )
        assert unwrap_hebrew_code("`[a]: x הערה` ב") == "[a]: x הערה ב"
        assert unwrap_hebrew_code("`[א]: x הערה` ב") == "[א\\]: x הערה ב"
        assert unwrap_hebrew_code("ב `הערה arr[0]: x`") == "ב הערה arr[0]: x"

    def test_bracket_syntax_stays_literal_through_the_chain(self):
        for md in ("טקסט `ראו [a]{.x} כאן` סוף", "`[a]: http://x הערה`\n"):
            tex = self._pandoc(md)
            assert "\\href" not in tex and "\\textbf" not in tex
            assert "\\texttt" not in tex

    def test_latin_runs_with_brackets_and_stars_stay_one_run(self):
        for body, run in (
            ("arr[0]", "\\LR{arr[0]}"),
            ("dict[str, int]", "\\LR{dict[str, int]}"),
            ("a*b*c", "\\LR{a*b*c}"),
            ("List<int>", "\\LR{List<int>}"),
            ("x^2", "\\LR{x\\textasciicircum{}2}"),
            ("a~b|c", "\\LR{a\\textasciitilde{}b|c}"),
        ):
            tex = self._pandoc(f"טקסט `הערה: {body}` סוף")
            assert run in tex, (body, tex)
