"""The summary prompt under the user's settings: what is resolved, and what Gemini is then told."""

import hashlib
from unittest.mock import patch

import pytest
from pipeline import summarize as summarize_mod
from pipeline import summary_prompt as sp
from pipeline.summary_prompt import DEFAULTS, build, length_budget, resolve

RECORDED, MATERIALS = summarize_mod.PROMPT_FILE, summarize_mod.MATERIALS_PROMPT_FILE


def _sent(changes=None, file=RECORDED):
    settings = resolve(DEFAULTS, changes or {}, "own-")
    return build(file, settings) + length_budget(settings.length)


def _structure(prompt):
    """The headings and rules of the structure Gemini is asked for, in order."""

    asked = prompt.split(sp.STRUCTURE_HEADING)[1].split("LENGTH BUDGET")[0]
    return [ln for ln in asked.splitlines() if ln.startswith(("## ", "---"))]


def _title_rule():
    titles = ", ".join(sp.BUILTIN_TITLES.values())
    return f"nor any of these, even one the structure does not have: {titles}.\n"


def _merged(settings=DEFAULTS):
    with patch.object(summarize_mod, "_generate", lambda prompt, *_a, **_k: prompt):
        return summarize_mod.summarize_merged("# x", 3, settings)


# With nothing customized the prompt must not move by a byte. After an intended edit of an instruction
# file, replace its hash; a change here without one is a bug in how the prompt is put together.
@pytest.mark.parametrize(
    "prompt,digest",
    [
        (
            lambda: _sent(),
            "1718110095fe2ecae84655789d611879b6a665e2892f8974de2ba8011540442c",
        ),
        (
            lambda: _sent(file=MATERIALS),
            "c6f7e447b43f6a52f8b9ce12713ccd3a25050a06a23e223c23c9aead73fa455c",
        ),
        (
            _merged,
            "0f0a488f53afc24bce643a2476ef220cf41b01b8f1eaf21a7615efa469a2daf0",
        ),
    ],
    ids=["recorded", "materials", "merged"],
)
def test_an_uncustomized_prompt_is_the_default_one(prompt, digest):
    assert hashlib.sha256(prompt().encode("utf-8")).hexdigest() == digest


def test_only_the_length_changes_the_page_numbers_and_adds_the_title_rule():
    normal, long = _sent(), _sent({"length": "long"})
    start = long.index("## User custom instructions")
    end = long.index(sp.STRUCTURE_HEADING)
    block, long = long[start:end], long[:start] + long[end:]
    assert _title_rule() in block
    assert "Write only" not in block and "user's wording" not in block
    assert "Target 4–7 PDF pages. Hard maximum: 8 pages" in long
    assert "exceeding 7 pages" in long and "the 4–7 page target" in long
    assert "aim for 4-7 PDF pages.Never exceed 8 pages" in long
    changed = [
        a for a, b in zip(normal.splitlines(), long.splitlines(), strict=True) if a != b
    ]
    assert len(changed) == 3


@pytest.mark.parametrize(
    "length,pages",
    [
        ("short", (1, 2, 3)),
        ({"min": 2, "max": 4}, (2, 4, 4)),
        ({"min": 3, "max": 3}, (3, 3, 3)),
    ],
)
def test_page_ranges(length, pages):
    assert sp.page_range(length) == pages


@pytest.mark.parametrize("file", [RECORDED, MATERIALS])
@pytest.mark.parametrize("low,high,asked", [(5, 9, "5{}9"), (3, 3, "3")])
def test_an_own_range_is_named_everywhere_and_never_exceeded(file, low, high, asked):
    sent = _sent({"length": {"min": low, "max": high}}, file)
    assert (
        f"Target {asked.format('–')} PDF pages. Hard maximum: {high} pages.**" in sent
    )
    assert f"aim for {asked.format('-')} PDF pages.Never exceed {high} pages.If" in sent
    assert "unusually dense" not in sent


def test_sections_follow_the_switches_and_the_order():
    prompt = _sent(
        {
            "sections": {
                "abstract": {"on": False},
                "own-1": {"title": "שאלות", "text": "חמש שאלות"},
            },
            "order": ["own-1", "tasks", "topics", "personal"],
        }
    )
    assert _structure(prompt) == [
        "## שאלות",
        "## משימות נדרשות",
        "---",
        "## [First Topic — clear heading]",
        "## [Second Topic — clear heading]",
        "## [Continue as needed]",
        "---",
        "## הערות אישיות והדגשות המרצה",
        "## סיכום",
    ]
    assert (
        "(1) between the משימות נדרשות section and the first topic, and "
        "(2) between the last topic and the הערות אישיות section." in prompt
    )
    assert "not before/after the title, שאלות, משימות נדרשות, or סיכום." in prompt


@pytest.mark.parametrize(
    "off,order,rule",
    [
        (["abstract"], [], "**exactly one** horizontal-rule separator"),
        (["personal", "summary", "tasks"], [], "**exactly one** horizontal-rule"),
        (["abstract", "personal", "summary", "tasks"], [], "**no** horizontal-rule"),
    ],
)
def test_the_separator_rule_counts_what_is_shown(off, order, rule):
    prompt = _sent({"sections": {i: {"on": False} for i in off}, "order": order})
    assert rule in prompt
    shown = _structure(prompt).count("---")
    assert shown == {"**no**": 0}.get(rule.split(" ")[0], 1)


def test_the_users_wording_replaces_a_sections_and_loses_to_the_format_rules():
    prompt = _sent(
        {"sections": {"summary": {"text": "שלוש נקודות"}, "topics": {"text": "בקצרה"}}}
    )
    assert "## סיכום\n\nשלוש נקודות\n" in prompt
    assert "## [First Topic — clear heading]\n\nבקצרה\n" in prompt
    assert "One or two paragraphs covering" not in prompt
    assert "always win over the user's wording" in prompt


@pytest.mark.parametrize("file", [RECORDED, MATERIALS])
@pytest.mark.parametrize(
    "changes",
    [
        {"sections": {"abstract": {"on": False}}},
        {"sections": {"own-1": {"title": "שאלות"}}},
        {"instructions": "x"},
        {"length": "short"},
    ],
    ids=["built-in off", "own section", "instructions", "length"],
)
def test_no_topic_may_take_a_built_in_title(file, changes):
    assert _title_rule() in _sent(changes, file)


def test_free_instructions_sit_under_their_title_before_the_structure():
    prompt = _sent({"instructions": "  להוסיף דוגמאות {pages}\n"})
    block = prompt.index("## User custom instructions")
    assert (
        block < prompt.index("להוסיף דוגמאות {pages}") < prompt.index("## Required Out")
    )
    assert _structure(prompt) == _structure(_sent())


def test_blank_instructions_change_nothing():
    assert _sent({"instructions": "  \n"}) == _sent()


def test_a_materials_only_lecture_never_asks_for_personal_notes():
    changes = {"sections": {"personal": {"text": "הכול"}, "summary": {"on": False}}}
    prompt = _sent(changes, MATERIALS)
    assert "הערות אישיות" not in prompt.split(sp.STRUCTURE_HEADING)[1]
    assert "between the last topic and the משימות נדרשות section" in prompt


def test_a_merge_keeps_the_entries_structure_until_it_is_customized():
    assert "keep the structure the entries follow" in _merged()
    settings = resolve(DEFAULTS, {"sections": {"tasks": {"on": False}}}, "own-")
    assert "write the Required Output Structure above" in _merged(settings)


# ---- resolve ----


def _course(general, course):
    return resolve(resolve(DEFAULTS, general, "own-"), course, "course-")


def test_a_course_changes_one_part_and_follows_the_rest():
    general = {
        "length": "short",
        "instructions": "כללי",
        "sections": {"summary": {"text": "כללי", "on": False}},
    }
    settings = _course(general, {"sections": {"summary": {"on": True}}})
    summary = next(s for s in settings.sections if s.id == "summary")
    assert (summary.on, summary.text, summary.changed) == (True, "כללי", ("on",))
    assert (settings.length, settings.instructions, settings.changed) == (
        "short",
        "כללי",
        (),
    )


def test_a_course_change_to_a_deleted_general_section_is_ignored():
    left = {"own-1": {"title": "ישן", "text": "x"}, "course-1": {"title": "של הקורס"}}
    settings = _course({}, {"sections": left})
    assert [s.id for s in settings.sections if s.own] == ["course-1"]
    assert sp.own_titles(settings) == ["של הקורס"]


def test_a_general_section_added_later_joins_a_course_with_its_own_order():
    general = {"sections": {"own-1": {"title": "חדש"}}}
    settings = _course(general, {"order": ["tasks", "topics"]})
    ids = [s.id for s in settings.sections]
    assert ids == ["tasks", "topics", "abstract", "personal", "summary", "own-1"]


def test_two_sections_that_came_to_share_a_title_are_asked_for_once():
    general = {"sections": {"own-1": {"title": "שאלות", "text": "א"}}}
    made = {"course-1": {"title": "שאלות", "text": "של הקורס"}}
    prompt = build(RECORDED, settings := _course(general, {"sections": made}))
    assert _structure(prompt).count("## שאלות") == 1
    assert "## שאלות\n\nשל הקורס\n" in prompt
    assert sp.own_titles(settings) == ["שאלות"]
