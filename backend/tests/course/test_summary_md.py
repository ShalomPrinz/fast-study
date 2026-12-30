"""Tests for course/summary_md.py's overview ordering — merged_key and ordered_entries."""

import pytest
from course.summary_md import (
    drop_sections,
    lecture_content,
    merged_key,
    ordered_entries,
    parse_lecture_number,
)
from services import db_client


def _order(items):
    return [n for n, k in sorted(items, key=lambda t: merged_key(*t))]


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("הרצאה 3", (3, None)),
        ("שיעור 11 — מבוא", (11, None)),
        ("הרצאה 1.2", (1, 2)),
        ("Lecture 3 (part b)", (3, None)),
        ("CS 101 Lecture 3", (3, None)),
        ("Week 2 Lecture 5", (5, None)),
        ("שיעור 3 — פרק 2", (3, None)),
        ("Lecture 4.1 part 2", (4, 1)),
        ("סיכום 2024", None),
        ("Intro 3", (3, None)),
        ("3", None),
    ],
)
def test_parse_lecture_number(name, expected):
    assert parse_lecture_number(name) == expected


class TestMergedKey:
    def test_lecture_before_recitation_on_same_number(self):
        items = [
            ("Recitation 1", "recitation"),
            ("Lecture 2", "lecture"),
            ("Lecture 1", "lecture"),
        ]
        assert _order(items) == ["Lecture 1", "Recitation 1", "Lecture 2"]

    def test_numbers_compare_numerically_and_dotted(self):
        items = [
            ("Lecture 10", "lecture"),
            ("Recitation 2.2", "recitation"),
            ("Lecture 2", "lecture"),
        ]
        assert _order(items) == ["Lecture 2", "Recitation 2.2", "Lecture 10"]

    def test_whole_number_then_kind_then_sub(self):
        items = [
            ("L 4", "lecture"),
            ("R 3", "recitation"),
            ("L 3.2", "lecture"),
            ("L 3.1", "lecture"),
        ]
        assert _order(items) == ["L 3.1", "L 3.2", "R 3", "L 4"]

    def test_keyword_number_wins_over_other_numbers(self):
        items = [
            ("CS 101 Lecture 7", "lecture"),
            ("Lecture 3 (part b)", "lecture"),
            ("סיכום 2024", "lecture"),
            ("Intro 4", "lecture"),
        ]
        assert _order(items) == [
            "Lecture 3 (part b)",
            "Intro 4",
            "CS 101 Lecture 7",
            "סיכום 2024",
        ]

    def test_unnumbered_after_numbered_by_name(self):
        items = [
            ("Summary", "lecture"),
            ("Intro", "recitation"),
            ("Recitation 9", "recitation"),
        ]
        assert _order(items) == ["Recitation 9", "Intro", "Summary"]


class TestOrderedEntries:
    LEC = [("Lecture 2", "a"), ("Lecture 1", "b")]
    REC = [("Recitation 1", "c")]

    def test_split_lectures_then_recitations(self):
        names = [n for n, _, _ in ordered_entries(self.LEC, self.REC, merged=False)]
        assert names == ["Lecture 1", "Lecture 2", "Recitation 1"]

    def test_merged_interleaves_and_keeps_kind(self):
        out = ordered_entries(self.LEC, self.REC, merged=True)
        assert [(n, k) for n, k, _ in out] == [
            ("Lecture 1", "lecture"),
            ("Recitation 1", "recitation"),
            ("Lecture 2", "lecture"),
        ]


MD = "# T\n\n## שאלות\n\nא\n\n### תת\n\nב\n\n---\n\n## נושא\n\n```\n## שאלות\n```\n\nג\n\n## שאלות \n\nד\n"


def test_drop_sections_takes_each_up_to_the_next_heading_and_ignores_code():
    assert drop_sections(MD, ["שאלות"]) == "# T\n\n## נושא\n\n```\n## שאלות\n```\n\nג\n"
    assert drop_sections(MD, []) == MD


def test_lecture_content_drops_the_sections_the_summary_was_written_with(monkeypatch):
    """Not today's settings: a section renamed since must still go, and a topic that happens to carry
    a new section's title in an older summary must stay."""

    monkeypatch.setattr(db_client, "get_summary", lambda *a: MD)
    entry = {"name": "L1", "summarySections": ["שאלות"]}
    assert "ד" not in lecture_content("C", entry, "lecture")
    assert lecture_content("C", {"name": "L1"}, "lecture") == MD
