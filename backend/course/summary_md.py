"""Shared vocabulary for reading a summary.md, so collect and merge share one definition of
the built-in sections."""

import re

from pipeline.pdf.text import DIV_MARKER_RE  # noqa: F401 — re-exported for merge.py
from pipeline.summary_prompt import BUILTIN_TITLES
from services import db_client
from services.errors import CodedError

# Built-in H2 sections from summarize.md that are boilerplate, not lecture content.
BUILTINS = frozenset(BUILTIN_TITLES.values())

# Per-entry heading label by kind: "Lecture 5.2" is stored/sorted in English but DISPLAYED "הרצאה 5.2".
_KIND_LABEL = {"lecture": "הרצאה", "recitation": "תרגול"}

HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")

# A markdown horizontal rule on its own line.
RULE_RE = re.compile(r"^(?:-{3,}|\*{3,}|_{3,})$")

# Mirrors the frontend's nextName.ts `parseLectureNumber`; `[^\W_]` stands in for `[\p{L}\p{N}]`,
# `[0-9]` for the ASCII `\d`, `\Z` for JS `$`.
_KW = (
    "lecture|lec|lesson|session|class|recitation|tutorial|הרצאה|שיעור|תרגול|תרגיל|מפגש"
)
_KEY_RE = re.compile(
    rf"(.*?(?<![^\W_])(?:{_KW}))\s*#?\s*([0-9]+)(?:\.([0-9]+))?(?![0-9])", re.IGNORECASE
)
_END_RE = re.compile(r"(.*?)(?<![0-9.])([0-9]{1,3})(?:\.([0-9]+))?\s*\Z")


def parse_lecture_number(name: str) -> tuple[int, int | None] | None:
    """(n, sub) of a name's session number, or None; keyword match first, else a short trailing number."""

    m = _KEY_RE.match(name) or _END_RE.match(name)
    if m is None or not m[1].strip():
        return None
    return int(m[2]), int(m[3]) if m[3] else None


def natural_key(name: str) -> list:
    """Sort key reading digit runs as ints, so "Lecture 2.2" orders before "Lecture 10.1"."""

    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name)]


def merged_key(name: str, kind: str) -> tuple:
    """Lectures-only course order, as the frontend's compareMerged: by number, a lecture before a
    recitation on it, then sub; names with no number after, by name."""

    parsed = parse_lecture_number(name)
    rank = 0 if kind == "lecture" else 1
    if parsed is None:
        return (1, natural_key(name), rank)
    n, sub = parsed
    return (0, n, rank, sub or 0, natural_key(name))


def ordered_entries(
    lectures: list[tuple[str, str]],
    recitations: list[tuple[str, str]],
    merged: bool,
) -> list[tuple[str, str, str]]:
    """(name, kind, summary) in overview order: one merged list for a lectures-only course,
    else natural-sorted lectures then natural-sorted recitations."""

    entries = [(n, "lecture", s) for n, s in lectures] + [
        (n, "recitation", s) for n, s in recitations
    ]
    if merged:
        return sorted(entries, key=lambda e: merged_key(e[0], e[1]))
    return sorted(entries, key=lambda e: (e[1] != "lecture", natural_key(e[0])))


def display_name(name: str, kind: str) -> str:
    """Translate the leading English word by kind: "Lecture 5.2" -> "הרצאה 5.2". Display only —
    sorting stays on the original name so numeric order is unaffected."""

    label = _KIND_LABEL.get(kind)
    return re.sub(r"^(Lecture|Recitation)\b", label, name) if label else name


def bullet(marker: str, text: str, indent: int = 0) -> str:
    """One output line: an indented marker and its text."""

    return " " * indent + marker + " " + text


def lines_with_code_flag(md: str):
    """Yield (line, in_code) for every line, so a `## x` inside a code sample is never a heading.
    Fence lines report in_code=True so they travel with their block."""

    in_code = False
    for line in md.split("\n"):
        if line.strip().startswith("```"):
            in_code = not in_code
            yield line, True
        else:
            yield line, in_code


def headings(md: str) -> list[tuple[int, str]]:
    """Every heading as (level, stripped text) in document order."""

    found: list[tuple[int, str]] = []
    for line, in_code in lines_with_code_flag(md):
        if in_code:
            continue
        m = HEADING_RE.match(line)
        if m:
            found.append((len(m.group(1)), m.group(2).strip()))
    return found


def drop_sections(md: str, titles: list[str]) -> str:
    """`md` without the H2 sections of these titles, each up to the next H1/H2."""

    if not titles:
        return md
    kept: list[str] = []
    skipping = False
    for line, in_code in lines_with_code_flag(md):
        m = None if in_code else HEADING_RE.match(line)
        if m and len(m.group(1)) <= 2:
            skipping = len(m.group(1)) == 2 and m.group(2).strip() in titles
        if not skipping:
            kept.append(line)
    return "\n".join(kept)


def read_course_node(course: str) -> dict:
    """The course's `/tree` node as it is now; `course_not_found` when no course goes by that name."""

    node = next((c for c in db_client.get_tree() if c.get("name") == course), None)
    if node is None:
        raise CodedError(
            f"course not found: {course}", "course_not_found", course=course
        )
    return node


def lecture_content(course: str, entry: dict, kind: str) -> str:
    """The summary of one `/tree` entry without the user's own sections it was written with, which like
    the built-ins are no lecture content. They are the ones recorded with it, not today's settings."""

    summary = db_client.get_summary(course, entry["name"], kind)
    return drop_sections(summary, entry.get("summarySections") or [])
