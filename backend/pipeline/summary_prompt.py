"""The summary prompt as the user customized it: the general and per-course changes resolved into one set of
settings, and the instruction files filled in from it. Pure; see docs/PIPELINE.md#summary-prompt."""

import re
from dataclasses import dataclass
from pathlib import Path

# The built-in sections' headings, fixed: course overview and merged PDFs skip these sections by title.
BUILTIN_TITLES = {
    "abstract": "תקציר",
    "personal": "הערות אישיות והדגשות המרצה",
    "summary": "סיכום",
    "tasks": "משימות נדרשות",
}
# The lecture's own content: a block of H2s Gemini names itself, so it has no title and is never off.
TOPICS = "topics"
# An own section's id says who made it, so a course's leftover change to a deleted general one is never
# mistaken for a section of the course's own.
GENERAL_PREFIX, COURSE_PREFIX = "own-", "course-"
DEFAULT_ORDER = ("abstract", TOPICS, "personal", "summary", "tasks")

# Preset → (fewest, most) pages to aim for; a dense lecture may take one more.
LENGTHS = {"short": (1, 2), "normal": (2, 4), "long": (4, 7)}
MAX_PAGES = 20

STRUCTURE_HEADING = "## Required Output Structure\n\n"
_RULE = "---"
# How the instruction files name a section in passing, where it is not the full heading.
_SHORT_TITLES = {"personal": "הערות אישיות"}

LENGTH_BUDGET = (
    "\n\nLENGTH BUDGET: aim for {pages} PDF pages."
    "Never exceed {max_pages} pages, and only approach {max_pages} for unusually dense lectures."
    "If a draft is running long, tighten phrasing and drop filler before adding more content."
)


# Allows the maximum for dense lectures alone, which holds when it lies past the asked pages.
_DENSE_ONLY = re.compile(
    r", and only (?:approach \{max_pages\} )?for unusually dense [^.*]+"
)

# A preset's name, or the user's own {"min", "max"} pages.
Length = str | dict[str, int]


@dataclass(frozen=True)
class Section:
    """One section as it applies to a scope; `changed` names the fields that scope itself stores."""

    id: str
    title: str | None = None
    # The user's instructions; None sends the instruction file's own.
    text: str | None = None
    on: bool = True
    changed: tuple[str, ...] = ()

    @property
    def own(self) -> bool:
        return self.id != TOPICS and self.id not in BUILTIN_TITLES


@dataclass(frozen=True)
class PromptSettings:
    """What applies to one scope, sections in the summary's order; `changed` as on Section."""

    sections: tuple[Section, ...]
    length: Length = "normal"
    instructions: str = ""
    changed: tuple[str, ...] = ()


DEFAULTS = PromptSettings(
    tuple(Section(id, BUILTIN_TITLES.get(id)) for id in DEFAULT_ORDER)
)


def in_order(ids: list[str], order: list[str]) -> list[str]:
    """`ids` sorted by `order`; one it does not name goes last, one it names twice or in vain is ignored."""

    known = [i for i in dict.fromkeys(order) if i in ids]
    return known + [i for i in ids if i not in known]


def resolve(base: PromptSettings, changes: dict, own_prefix: str) -> PromptSettings:
    """`base` with one scope's stored changes over it. A section missing from `base` counts only when this
    scope made it (`own_prefix`): a course's change to a since-deleted general section is ignored."""

    stored = changes.get("sections") or {}
    sections = {
        s.id: Section(
            s.id,
            stored.get(s.id, {}).get("title", s.title),
            stored.get(s.id, {}).get("text", s.text),
            stored.get(s.id, {}).get("on", s.on),
            tuple(stored.get(s.id, {})),
        )
        for s in base.sections
    }
    for id, fields in stored.items():
        if id not in sections and id.startswith(own_prefix) and fields.get("title"):
            sections[id] = Section(
                id, fields["title"], fields.get("text", ""), fields.get("on", True)
            )
    order = in_order(list(sections), changes.get("order") or [])
    return PromptSettings(
        tuple(sections[id] for id in order),
        changes.get("length", base.length),
        changes.get("instructions", base.instructions),
        tuple(k for k in ("order", "length", "instructions") if k in changes),
    )


# ---- Building the prompt ----


def page_range(length: Length) -> tuple[int, int, int]:
    """(fewest, most, hard maximum) pages. Nothing exceeds a range the user set."""

    if isinstance(length, dict):
        return length["min"], length["max"], length["max"]
    low, high = LENGTHS[length]
    return low, high, high + 1


def _fill_length(text: str, length: Length, dash: str) -> str:
    low, high, most = page_range(length)
    if most == high:
        text = _DENSE_ONLY.sub("", text)
    pages = str(high) if low == high else f"{low}{dash}{high}"
    return (
        text.replace("{pages}", pages)
        .replace("{max_pages}", str(most))
        .replace("{top_pages}", str(high))
    )


def length_budget(length: Length = "normal") -> str:
    """The page budget appended to every summary request."""

    return _fill_length(LENGTH_BUDGET, length, "-")


def _split_structure(structure: str) -> tuple[str, dict[str, str], str]:
    """An instruction file's Required Output Structure as (title line, {section id: its instructions},
    the topics block). The file stays the one place the built-in wording is written."""

    before, topics, after = structure.strip().split(f"\n\n{_RULE}\n\n")
    title, before = before.split("\n\n", 1)
    ids = {title: id for id, title in BUILTIN_TITLES.items()}
    found = re.findall(
        r"^## ([^\n]+)\n\n(.*?)(?=\n\n## |\Z)", f"{before}\n\n{after}", re.M | re.S
    )
    return title, {ids[heading]: text for heading, text in found}, topics


def _topics_block(text: str) -> str:
    """The topics as the user wants them written, inside the H2-per-topic frame the summary's readers rely on."""

    return (
        f"## [First Topic — clear heading]\n\n{text}\n\n"
        "## [Second Topic — clear heading]\n\nThe same for this topic...\n\n"
        "## [Continue as needed]\n\n..."
    )


def _included(settings: PromptSettings, has_text: dict[str, str]) -> list[Section]:
    """The sections this prompt asks for: on, known to its instruction file, and one per title. A general
    section can come to share a title with one the course made; the course's is the one asked for."""

    asked = [
        s
        for s in settings.sections
        if s.on and (s.id not in BUILTIN_TITLES or s.id in has_text)
    ]
    by_title: dict[str | None, str] = {}
    for s in sorted(asked, key=lambda s: not s.id.startswith(COURSE_PREFIX)):
        by_title.setdefault(s.title, s.id)
    return [s for s in asked if by_title[s.title] == s.id]


def own_titles(settings: PromptSettings) -> list[str]:
    """The headings of the user's own sections a summary written now would carry."""

    return [s.title for s in _included(settings, BUILTIN_TITLES) if s.own]


def _separators(sections: list[Section]) -> tuple[str, str]:
    """The rule on where `---` goes, around the topics when something precedes or follows them, and the
    headings it must stay away from."""

    names = [_SHORT_TITLES.get(s.id, s.title) for s in sections]
    at = [s.id for s in sections].index(TOPICS)
    spots = []
    if at > 0:
        spots.append(f"between the {names[at - 1]} section and the first topic")
    if at < len(sections) - 1:
        spots.append(f"between the last topic and the {names[at + 1]} section")
    if len(spots) == 2:
        rule = (
            "The output must contain **exactly two** horizontal-rule separators, and only at the two positions "
            f"shown in the Required Output Structure: (1) {spots[0]}, and (2) {spots[1]}."
        )
    elif spots:
        rule = (
            "The output must contain **exactly one** horizontal-rule separator, and only at the position "
            f"shown in the Required Output Structure: {spots[0]}."
        )
    else:
        rule = "The output must contain **no** horizontal-rule separators."
    away = ["the title", *(n for i, n in enumerate(names) if i not in (at, at + 1))]
    listed = (
        " or ".join(away) if len(away) < 3 else f"{', '.join(away[:-1])}, or {away[-1]}"
    )
    return rule, listed


def _user_block(
    settings: PromptSettings, sections: list[Section], layout_changed: bool
) -> str:
    """What tells Gemini that the user shaped this prompt, or "" with nothing customized. A length alone
    brings only the rule on topic headings."""

    written = [s for s in sections if s.text is not None]
    notes = settings.instructions.strip()
    shaped = bool(written or notes or layout_changed)
    if not shaped and settings.length == DEFAULTS.length:
        return ""
    lines = [
        "## User custom instructions\n",
        "The user who will read this article customized it.\n",
    ]
    if shaped:
        lines.append(
            "- Write only the sections of the Required Output Structure below, in that order, each under its "
            "heading copied word for word. Leave one out only where its own instructions say so."
        )
    lines.append(
        "- Never give a topic (a `##` heading you name yourself) the heading of another section of the "
        f"structure, nor any of these, even one the structure does not have: {', '.join(BUILTIN_TITLES.values())}."
    )
    if written or notes:
        lines.append(
            "- The rules above on language, clean output, separators, math, callout boxes and code blocks, and "
            "the page target, always win over the user's wording. In everything else follow the user, even "
            "where a requirement above says otherwise."
        )
    if written:
        names = ", ".join(s.title or "the topics" for s in written)
        lines.append(
            f"- The user wrote the instructions of these sections: {names}. They describe what to write; "
            "never copy them into the article."
        )
    if notes:
        lines.append(
            f"- The user's instructions for the whole article:\n\n<user_instructions>\n{notes}\n</user_instructions>"
        )
    return "\n".join(lines) + f"\n\n{_RULE}\n\n"


def _is_custom_layout(settings: PromptSettings) -> bool:
    return [s.id for s in settings.sections if s.on] != list(DEFAULT_ORDER)


def build(instructions: Path, settings: PromptSettings) -> str:
    """One instruction file as a prompt under `settings`; with none changed, exactly its default wording."""

    text = instructions.read_text(encoding="utf-8")
    rules, structure = text.split(STRUCTURE_HEADING)
    title, texts, topics = _split_structure(structure)
    sections = _included(settings, texts)
    rule, listed = _separators(sections)
    rules = _fill_length(rules, settings.length, "–")
    rules = rules.replace("{separator_rule}", rule).replace("{no_separator_at}", listed)

    blocks = [title]
    for i, s in enumerate(sections):
        body = s.text.strip() if s.text else ""
        if s.id == TOPICS:
            if i > 0:
                blocks.append(_RULE)
            blocks.append(_topics_block(body) if body else topics)
            if i < len(sections) - 1:
                blocks.append(_RULE)
            continue
        fallback = texts.get(s.id, "Write what this heading calls for.")
        blocks.append(f"## {s.title}\n\n{body or fallback}")
    user = _user_block(settings, sections, _is_custom_layout(settings))
    return rules + user + STRUCTURE_HEADING + "\n\n".join(blocks) + "\n"


def merged_addendum(text: str, count: int, settings: PromptSettings) -> str:
    """The merge's extra instructions; a customized structure replaces the one its entries follow."""

    customized = _is_custom_layout(settings) or any(
        s.text is not None for s in settings.sections if s.on
    )
    structure = (
        "write the Required Output Structure above, whatever structure the entries follow"
        if customized
        else "keep the structure the entries follow"
    )
    return text.strip().replace("{count}", str(count)).replace("{structure}", structure)
