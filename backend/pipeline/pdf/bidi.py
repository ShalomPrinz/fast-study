import re

from pipeline.pdf.text import (
    _DOUBLE_CODE_BODY,
    _HEBREW,
    _INLINE_CODE_BODY,
    _LATIN,
    _latex_escape,
    split_protected,
)

_INLINE_CODE_RE = re.compile(
    r"``(" + _DOUBLE_CODE_BODY + r")``|`(" + _INLINE_CODE_BODY + r")`"
)

# A possessive after a sibilant ("Bayes' Rule") glues across the space; the s/x/z lookbehind
# keeps a closing quote between Latin words ("’word’ here") outside the run.
_POSSESSIVE = r"(?<=[sxzSXZ])['’](?=[ \t]+[" + _LATIN + r"])"
# A `#` glued after a letter stays in the token (PKCS#5, C#); a lone or heading `#` never matches.
_HASH = r"(?<=[" + _LATIN + r"])#(?![#])"
# A markdown-escaped `\*` or `\_` glued (`\< \^ \~ \|` only between word chars, `\>` also trailing, for `List<int>`) to a token (`A\*`, `WA\*`, `a\*b`, `foo\_`) is part of it; a bare `*` is emphasis.
_ESC_STAR = r"(?:\\[*_>])*"
# One Latin token: optional numeric prefix / leading slash glued to a letter, then word chars
# with separators only when more follow. Why each piece is shaped so: docs/BIDI.md.
_WORD = (
    r"(?:[0-9]+(?:[.,][0-9]+)*(?:/[0-9]+(?:[.,][0-9]+)*)?(?:-|['’](?=[sS]\b))?)?"
    r"(?:(?<![" + _HEBREW + r"])/)?[" + _LATIN + r"]"
    r"(?:["
    + _LATIN
    + r"0-9_]|[\-/.'’](?=["
    + _LATIN
    + r"0-9])|(?:\\[*_<>^~|])+(?=["
    + _LATIN
    + r"0-9])|"
    + _POSSESSIVE
    + r"|"
    + _HASH
    + r")*"
    + _ESC_STAR
)
# A bare URL is one token, so its `:`/`?`/`=`/`&` stay in the LTR run; it never takes `*` or ends on
# `_`/punctuation, so emphasis markers stay outside. A balanced `(…)` joins it (Foo_(bar)).
_URL_CHAR = r"[^\s<>\[\]()`\"*" + _HEBREW + r"]"
_URL_PAREN = r"\(" + _URL_CHAR + r"*\)"
_URL = (
    r"(?:https?://|www\.)(?:" + _URL_CHAR + r"|" + _URL_PAREN + r")*"
    r"(?:[^\s<>\[\]()`\"*'’.,;:!?_" + _HEBREW + r"]|" + _URL_PAREN + r")"
)
# A link destination `](…)` and an autolink `<…>` must reach pandoc untouched, or the href breaks.
_LINK_TARGET_RE = re.compile(r"(\]\([^)\n]*\)|<(?:https?://|www\.)[^>\s]*>)")
# A number joins a phrase as a CONTINUATION only, never an anchor — so a lone
# Hebrew-adjacent number ("5 שקלים") stays untouched in the RTL run.
_NUM = r"[0-9]+(?:[.,][0-9]+)*(?:/[0-9]+(?:[.,][0-9]+)*)*"
# A markdown soft line break is a space, so a Latin phrase wraps across it — unless the next line
# opens a block (heading, quote, table, list, fence, rule, blank line).
_SOFT_BREAK = r"[ \t]*\n(?![ \t]*(?:[#>|]|[-*+][ \t]|[0-9]+[.)][ \t]|:::|```|~~~|---|===|\n))[ \t]*"
# `. ` glues after an abbreviation shape, never after other words (Python. Java); lookbehinds are fixed-width, so one per length.
_NB = r"(?<![" + _LATIN + r"0-9_.])"
_LOWER_NEXT = r"(?<=[A-Za-z])\.[ \t]+(?=[a-z])"
_DOTTED = [
    rf"(?<={_NB}" + r"\.".join(f"[A-Za-z]{{{n}}}" for n in segs) + ")"
    for segs in ([1, 1], [1, 1, 1], [2, 1], [1, 2], [2, 2])
]
_TITLES = [
    rf"(?<={_NB}{t})"
    for t in (
        "[Dd]r",
        "[Mm]r",
        "[Mm]rs",
        "[Mm]s",
        "[Pp]rof",
        "[Ss]t",
        "approx",
        "vs",
        "cf",
        "resp",
        "Fig",
        "Eq",
    )
]
# Before a digit or a lone capital only, so `sort. Then` and `data. TCP` split.
_NUM_OR_CAP = r"(?=[0-9]|[A-Z](?![" + _LATIN + r"]))"
_SHORT_LOWER = [rf"(?<={_NB}[a-z]{{{n}}})" for n in range(1, 5)]
_TITLE_NUM = [rf"(?<={_NB}[A-Z][a-z]{{{n}}})" for n in range(0, 4)]
_ABBREV_DOT = (
    r"(?:"
    + _LOWER_NEXT
    + r"|(?:"
    + "|".join(_DOTTED + _TITLES)
    + r")\.[ \t]+|(?:"
    + "|".join(_SHORT_LOWER + _TITLE_NUM)
    + r")\.[ \t]+"
    + _NUM_OR_CAP
    + ")"
)
# Separators kept INSIDE one \LR run, but only when another Latin token follows —
# a sentence-final period/comma is left for the trailing \RL{} group.
_SEP = r"(?:[ \t]+-[ \t]+|,[ \t]+|[ \t]+|" + _ABBREV_DOT + r"|" + _SOFT_BREAK + r")"
# A quote may hug a group's tokens, so console.log('hi') stays one run.
_QUOTED = r"['’\"]?(?:" + _WORD + r"|" + _NUM + r")['’\"]?"
_GROUP_BODY = r"['’\"]?" + _WORD + r"['’\"]?(?:" + _SEP + _QUOTED + r")*"
# A balanced (…) or […] group joins the run whole, so its neutral delimiters can't
# reorder. Requiring the matching closer keeps a lone one on the Hebrew side out.
_GROUP = r"(?:\(" + _GROUP_BODY + r"\)|\[" + _GROUP_BODY + r"\])"
# Glued to a word, a group may also hold just a number (W[1], arr[0], f(2)); alone, `(1)` stays out.
_GLUED_GROUP = (
    r"(?:\((?:"
    + _GROUP_BODY
    + r"|"
    + _NUM
    + r")\)|\[(?:"
    + _GROUP_BODY
    + r"|"
    + _NUM
    + r")\])"
)
# A group directly after a word belongs to it — console.log('hi'), arr[i], grep [pattern].
# A raw LaTeX command (`\newpage`, `\end{document}`) is one token, so its backslash is escaped
# to a literal inside the \LR run and pandoc never sees a `\command` to treat as raw TeX.
_CMD = r"\\[" + _LATIN + r"]+\*?(?:\{[^{}\n]*\}|\[[^\]\n]*\])*"
_ITEM = (
    r"(?:"
    + _CMD
    + r"|"
    + _URL
    + r"|"
    + _WORD
    + r"(?:"
    + _GLUED_GROUP
    + r")*|"
    + _GROUP
    + r")"
)
_CONT = r"(?:" + _ITEM + r"|" + _NUM + r")"
# The LLM sometimes emphasises with LaTeX instead of markdown; rewritten to markdown so it
# renders as emphasis. Next to a marker or brace (already emphasised, nested) it stays a _CMD.
_EMPH_ARG = r"\{([^{}\n]*[^{}\s][^{}\n]*)\}"
# One pass over the original text, so a rewritten neighbour's `*` never blocks the next command;
# back-to-back same-kind commands form one run, since `*a**b*` would not parse as two emphases.
_EMPH_RUN_RE = re.compile(
    r"(?<![*_{])(?:((?:\\textbf" + _EMPH_ARG + r")+)"
    r"|((?:\\(?:textit|emph)" + _EMPH_ARG + r")+))(?![*_{}])"
)
_EMPH_ARG_RE = re.compile(_EMPH_ARG)


def _emphasis_to_markdown(m: re.Match) -> str:
    marker = "**" if m.group(1) else "*"
    body = "".join(_EMPH_ARG_RE.findall(m.group(0))).strip()
    return marker + body + marker


_MULTI_LATIN_RE = re.compile(r"(" + _ITEM + r"(?:" + _SEP + _CONT + r")*)([.,;:!?]*)")
_HEADING_LINE_RE = re.compile(r"[ \t]{0,3}#{1,6}([ \t]|$)")
_LEADING_PUNCT_RE = re.compile(r"^([.,;:!?]+)")
# A run ENDING in `<digit>)` mirrors that paren inside a bare \LR{} — the neutral sits
# on the run's RTL boundary. Mid-run it is safe: raise(SIGUSR1) needs no help.
_DIGIT_PAREN_END_RE = re.compile(r"[0-9]\)$")


_ESCAPED_RE = re.compile(r"\\([*_<>^~|])")


def _unescape(m: re.Match) -> str:
    # `*` is shielded from _latex_escape (it stays a literal `*` in the run).
    return "\x01" if m.group(1) == "*" else m.group(1)


def wrap_english_phrases(text: str) -> str:
    """Wrap Latin runs in \\LR{} so they don't reorder inside the RTL paragraph."""

    # Original text of the current line before the chunk being substituted; chunks start mid-line.
    line_before = [""]

    def emit(phrase: str, punct: str) -> str:
        # Latin tokens carry LaTeX-special chars (the _ in x86_64 enters math mode unescaped).
        body = _latex_escape(_ESCAPED_RE.sub(_unescape, phrase)).replace("\x01", "*")
        # The language switch turns mirroring off, which \LR alone cannot do.
        if _DIGIT_PAREN_END_RE.search(phrase):
            result = r"\LR{\textenglish{" + body + "}}"
        else:
            result = r"\LR{" + body + "}"
        if punct:
            result += r"\RL{" + punct + "}"
        return result

    def build(phrase: str, punct: str, prefix: str, suffix: str) -> str:
        # A heading is one line and a table row never continues: no join across such a line.
        if "\n" in phrase:
            head, brk, tail = phrase.partition("\n")
            if _HEADING_LINE_RE.match(prefix + head) or "|" in prefix:
                kept = head.rstrip()
                return (
                    emit(kept, "")
                    + head[len(kept) :]
                    + brk
                    + build(tail, punct, "", suffix)
                )
            if "|" in suffix:
                head, brk, tail = phrase.rpartition("\n")
                kept = head.rstrip()
                return (
                    build(kept, "", prefix, "")
                    + head[len(kept) :]
                    + brk
                    + emit(tail, punct)
                )
        return emit(phrase, punct)

    def replace(m: re.Match) -> str:
        prefix = line_before[0] + m.string[: m.start()]
        prefix = prefix[prefix.rfind("\n") + 1 :]
        rest = m.string[m.end() :]
        suffix = rest[: rest.find("\n")] if "\n" in rest else rest
        return build(m.group(1), m.group(2), prefix, suffix)

    # Split on math/code spans so _MULTI_LATIN_RE never touches them: odd indices are
    # protected passthrough, even ones get substituted.
    parts = split_protected(text)
    out = []
    pos = 0  # offset of the current chunk in text
    for i, part in enumerate(parts):
        chunk_start = pos
        pos += len(part)
        if i % 2 == 1:
            out.append(part)
        else:
            # Punctuation right after a protected span would attach to the LTR island via
            # bidi. Force it RTL — after the Latin sub, else the regex matches the "RL".
            leading = ""
            if i > 0:
                m = _LEADING_PUNCT_RE.match(part)
                if m:
                    leading = r"\RL{" + m.group(1) + "}"
                    part = part[m.end() :]
                    chunk_start += m.end()
            # Odd pieces are link targets, passed through like protected spans.
            pieces = _LINK_TARGET_RE.split(part)
            start = chunk_start
            for j in range(0, len(pieces)):
                if j % 2:
                    start += len(pieces[j])
                    continue
                line_before[0] = text[text.rfind("\n", 0, start) + 1 : start]
                start += len(pieces[j])
                piece = _EMPH_RUN_RE.sub(_emphasis_to_markdown, pieces[j])
                pieces[j] = _MULTI_LATIN_RE.sub(replace, piece)
            out.append(leading + "".join(pieces))
    return "".join(out)


_HEBREW_RE = re.compile("[" + _HEBREW + "]")
# Escape pairs are consumed first, so a delimiter is one after an even backslash run.
_DOLLAR_RE = re.compile(r"\\[\s\S]|(\$)")
# Markdown-active chars an unwrapped span must keep literal; `\<punct>` pairs pass, and `_` between alphanumerics, `]` outside `](`/`]{` and `[` stay bare so the Latin run stays whole. Why: docs/BIDI.md.
_LITERAL_RE = re.compile(
    r"\\[!-/:-@\[-`{-~]|([*<>~^|]|(?<![^\W_])_|_(?![^\W_])|\](?=[({]))"
)
# A `[label]:` at line start would open a reference definition; only a wholly Latin label is left as is, since its Latin run takes the `[…]` group.
_REF_DEF_RE = re.compile(r"\[[^\]\n]*\](?=:)")
_LINE_PREFIX_RE = re.compile(r" {0,3}(?:> ?)*")
_BLOCK_START_RE = re.compile(r"(?:[#>]|[-*+](?= )|\d+(?=[.)] ))")


def unwrap_hebrew_code(text: str) -> str:
    """Drop the backticks of an inline code span whose body has a Hebrew letter, so the text is
    prose (RTL body font, `$…$` as math) — an LLM's backticked editorial note is not code."""

    parts = split_protected(text)
    for i in range(1, len(parts), 2):
        m = _INLINE_CODE_RE.fullmatch(parts[i])
        if not m:
            continue
        raw = m.group(1) if m.group(1) is not None else m.group(2)
        if _HEBREW_RE.search(raw):
            if raw.startswith(" ") and raw.endswith(" ") and raw.strip():
                raw = raw[1:-1]
            # An odd `$` would pair with later math.
            if sum(m.group(1) is not None for m in _DOLLAR_RE.finditer(raw)) % 2:
                raw = _DOLLAR_RE.sub(lambda m: r"\$" if m.group(1) else m.group(0), raw)
            # The span was code: its characters stay literal. Inside `$…$` math they stay as typed.
            bits = split_protected(raw)
            for j in range(0, len(bits), 2):
                bits[j] = _LITERAL_RE.sub(
                    lambda m: "\\" + m.group(1) if m.group(1) else m.group(0),
                    bits[j],
                )
            raw = "".join(bits)
            # At line start (after indent or `>`), block syntax would be read as a heading, quote or list.
            before = parts[i - 1]
            if ("\n" in before or i == 1) and _LINE_PREFIX_RE.fullmatch(
                before[before.rfind("\n") + 1 :]
            ):
                m2 = _BLOCK_START_RE.match(raw)
                if m2:
                    k = m2.end() if raw[0].isdigit() else 0
                    raw = raw[:k] + "\\" + raw[k:]
                m3 = _REF_DEF_RE.match(raw)
                if m3 and (
                    _HEBREW_RE.search(m3.group())
                    or not re.search("[" + _LATIN + "]", m3.group())
                ):
                    raw = raw[: m3.end() - 1] + "\\" + raw[m3.end() - 1 :]
            parts[i] = raw
    return "".join(parts)


def force_ltr_inline_code(text: str) -> str:
    """Render inline code as \\LR{\\textenglish{\\codespan{...}}} — the language switch makes the
    local base direction LTR (as text_direction.lua does for blocks), anchoring weak digits/neutrals."""

    def repl(m: re.Match) -> str:
        raw = m.group(1) if m.group(1) is not None else m.group(2)
        # Markdown strips one padding space from each end of a span that has both.
        if raw.startswith(" ") and raw.endswith(" ") and raw.strip():
            raw = raw[1:-1]
        return r"\LR{\textenglish{\codespan{" + _latex_escape(raw) + "}}}"

    # The shared splitter, rewriting the protected halves rather than skipping them. Math must
    # still split, else a `$…$` inside a code span cuts it in two.
    parts = split_protected(text)
    for i in range(1, len(parts), 2):
        m = _INLINE_CODE_RE.fullmatch(parts[i])
        if m:
            parts[i] = repl(m)
    return "".join(parts)
