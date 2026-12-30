"""The summary-prompt API: what each scope answers and what is stored of a change."""

from unittest.mock import patch

import backend_main
import pytest
from fastapi.testclient import TestClient
from pipeline import executors
from services import db_client

client = TestClient(backend_main.app)
URL = "/summary-prompt"


@pytest.fixture(autouse=True)
def store(stored_prompt, monkeypatch):
    monkeypatch.setattr(db_client, "put_summary_prompt", stored_prompt.__setitem__)
    return stored_prompt


def _patch(body, course=None):
    r = client.patch(URL, params={"course": course} if course else {}, json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _add(title, course=None, text=""):
    params = {"course": course} if course else {}
    r = client.post(
        f"{URL}/sections", params=params, json={"title": title, "text": text}
    )
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _section(settings, id):
    return next(s for s in settings["sections"] if s["id"] == id)


def test_the_defaults():
    got = client.get(URL).json()
    assert [(s["id"], s["kind"], s["title"]) for s in got["sections"]] == [
        ("abstract", "builtin", "תקציר"),
        ("topics", "topics", None),
        ("personal", "builtin", "הערות אישיות והדגשות המרצה"),
        ("summary", "builtin", "סיכום"),
        ("tasks", "builtin", "משימות נדרשות"),
    ]
    assert all(
        s["on"] and s["text"] is None and s["changed"] == [] and not s["deletable"]
        for s in got["sections"]
    )
    assert (got["length"], got["instructions"], got["changed"]) == ("normal", "", [])


def test_only_what_differs_is_stored(store):
    _patch(
        {
            "sections": {
                "abstract": {"on": False, "text": "קצר"},
                "tasks": {"on": True},
            },
            "length": "normal",
            "instructions": "",
            "order": ["abstract", "topics", "personal", "summary", "tasks"],
        }
    )
    assert store[None] == {"sections": {"abstract": {"on": False, "text": "קצר"}}}
    got = _patch({"sections": {"abstract": {"on": True, "text": " "}}})
    assert store[None] == {}
    assert _section(got, "abstract")["text"] is None


def test_a_course_stores_its_change_and_null_returns_it_to_the_general_one(store):
    _patch({"length": "short", "instructions": "כללי"})
    own = {"min": 5, "max": 6}
    got = _patch({"length": own, "instructions": ""}, "C")
    assert (got["length"], got["instructions"]) == (own, "")
    assert got["changed"] == ["length", "instructions"]
    assert store["C"] == {"length": own, "instructions": ""}
    assert client.get(URL).json()["length"] == "short"
    got = _patch({"length": None, "instructions": None}, "C")
    assert (got["length"], got["instructions"], got["changed"]) == ("short", "כללי", [])
    assert store["C"] == {}


def test_a_general_change_reaches_a_course_that_changed_another_part():
    _patch({"sections": {"summary": {"on": False}}}, "C")
    _patch({"sections": {"summary": {"text": "חדש"}}})
    summary = _section(client.get(URL, params={"course": "C"}).json(), "summary")
    assert (summary["on"], summary["text"], summary["changed"]) == (
        False,
        "חדש",
        ["on"],
    )


def test_the_order_is_stored_only_while_it_differs(store):
    moved = ["topics", "abstract", "personal", "summary", "tasks"]
    got = _patch({"order": moved})
    assert [s["id"] for s in got["sections"]] == moved
    assert got["changed"] == ["order"]
    got = _patch({"order": ["gone", *moved]}, "C")
    assert got["changed"] == [] and store["C"] == {}


def test_an_own_section_lives_in_the_scope_that_made_it(store):
    general, course = _add("שאלות", text="חמש"), _add("מונחים", "C")
    got = client.get(URL, params={"course": "C"}).json()
    assert [s["id"] for s in got["sections"]][-2:] == [general, course]
    assert [_section(got, i)["deletable"] for i in (general, course)] == [False, True]
    assert all(s["id"] != course for s in client.get(URL).json()["sections"])
    # Followed from the general settings, so a course switches it off instead.
    r = client.delete(f"{URL}/sections/{general}", params={"course": "C"})
    assert (r.status_code, r.json()["code"]) == (404, "summary_section_not_found")
    _patch({"sections": {general: {"on": False}}}, "C")
    assert client.delete(f"{URL}/sections/{general}").status_code == 200
    got = client.get(URL, params={"course": "C"}).json()
    assert [s["title"] for s in got["sections"] if s["kind"] == "own"] == ["מונחים"]
    _patch({"length": "long"}, "C")
    assert general not in store["C"]["sections"]


def test_deleting_a_section_drops_it_from_the_order(store):
    id = _add("שאלות")
    _patch({"order": [id, "abstract", "topics", "personal", "summary", "tasks"]})
    client.delete(f"{URL}/sections/{id}")
    assert store[None] == {}


def test_resetting_a_course_drops_all_it_changed_and_nothing_else(store):
    general = _add("שאלות")
    _add("מונחים", "C")
    _patch({"length": "long", "sections": {general: {"on": False}}}, "C")
    got = client.delete(URL, params={"course": "C"}).json()
    assert got == client.get(URL, params={"course": "C"}).json()
    assert [s["title"] for s in got["sections"] if s["kind"] == "own"] == ["שאלות"]
    assert (store["C"], got["length"], got["changed"]) == ({}, "normal", [])
    assert general in store[None]["sections"]
    # The general settings are never dropped whole.
    assert client.delete(URL).status_code == 422


@pytest.mark.parametrize("title", ["", "  ", "# ", "א\nב", "א" * 81])
def test_an_invalid_title_is_refused(title, store):
    r = client.post(f"{URL}/sections", json={"title": title})
    assert (r.status_code, r.json()["code"]) == (400, "summary_section_title_invalid")
    assert store == {}


def test_a_taken_title_is_refused_in_both_scopes():
    id = _add("  שאלות ")
    for title, course in (("סיכום", None), ("שאלות", None), ("שאלות", "C")):
        r = client.post(
            f"{URL}/sections",
            params={"course": course} if course else {},
            json={"title": title},
        )
        assert (r.status_code, r.json()["code"]) == (409, "summary_section_title_taken")
        assert r.json()["params"] == {"title": title}
    got = _patch({"sections": {id: {"title": "שאלות"}}})
    assert _section(got, id)["title"] == "שאלות"


def test_a_reset_onto_a_title_the_course_holds_is_refused_whole(store):
    general = _add("A")
    _patch({"sections": {general: {"title": "B"}}}, "C")
    _add("A", "C")
    before = dict(store["C"])
    r = client.patch(
        URL,
        params={"course": "C"},
        json={
            "length": "long",
            "sections": {general: {"title": None, "text": None, "on": None}},
        },
    )
    assert (r.status_code, r.json()["code"]) == (409, "summary_section_title_taken")
    assert r.json()["params"] == {"title": "A"}
    assert store["C"] == before


def test_a_reset_with_no_clash_takes_the_general_title(store):
    general = _add("A")
    _patch({"sections": {general: {"title": "B"}}}, "C")
    got = _patch({"sections": {general: {"title": None}}}, "C")
    assert _section(got, general)["title"] == "A"
    assert store["C"] == {}


def test_a_section_sharing_a_later_general_title_still_resets(store):
    general = _add("B")
    _add("A", "C")
    _patch({"sections": {general: {"title": "A"}}})
    _patch({"sections": {general: {"text": "t", "on": False}}}, "C")
    reset = {"title": None, "text": None, "on": None}
    got = _patch({"sections": {general: reset, "abstract": {"title": None}}}, "C")
    assert _section(got, general)["changed"] == []


@pytest.mark.parametrize(
    "sections,status",
    [
        ({"topics": {"on": False}}, 400),
        ({"abstract": {"title": "אחר"}}, 400),
        ({"gone": {"on": False}}, 404),
    ],
)
def test_a_change_no_section_allows_is_refused(sections, status, store):
    assert client.patch(URL, json={"sections": sections}).status_code == status
    assert store == {}


@pytest.mark.parametrize(
    "body",
    [
        {"length": {"min": 0, "max": 2}},
        {"length": {"min": 2, "max": 21}},
        {"length": {"min": 4, "max": 3}},
        {"length": {"min": True, "max": 3}},
        {"length": {"max": 3}},
        {"length": 3},
        {"length": "huge"},
        {"x": 1},
    ],
)
def test_a_value_off_the_list_is_refused(body):
    assert client.patch(URL, json=body).status_code == 422


def test_a_missing_course_is_404(monkeypatch):
    def gone(course):
        if course is None:
            return {}
        raise db_client.DbClientError("gone", "course_not_found", course=course)

    monkeypatch.setattr(db_client, "get_summary_prompt", gone)
    r = client.get(URL, params={"course": "Gone"})
    assert (r.status_code, r.json()["code"]) == (404, "course_not_found")


def test_a_storage_failure_is_the_backstops():
    failed = db_client.DbClientError("x", "file_read_failed", file="f")
    quiet = TestClient(backend_main.app, raise_server_exceptions=False)
    with patch.object(db_client, "get_summary_prompt", side_effect=failed):
        r = quiet.get(URL)
    assert (r.status_code, r.json()["code"]) == (500, "storage_unavailable")


@pytest.mark.parametrize("has_transcript", [True, False])
def test_a_summarize_uses_the_courses_settings_and_records_its_sections(
    has_transcript, store, put_materials
):
    store["C"] = {"length": "short", "sections": {"course-1": {"title": "שאלות"}}}
    step = "summarize" if has_transcript else "summarize_materials"
    with (
        patch.object(
            db_client,
            "file_exists",
            lambda c, l, k, n: has_transcript and n == "transcript.txt",
        ),
        patch.object(
            db_client, "list_materials", return_value=[{"name": "m.pdf", "size": 1}]
        ),
        patch.object(db_client, "get_file_bytes", return_value=b"x"),
        patch.object(db_client, "put_summary"),
        patch.object(executors, step, return_value="# s") as summarized,
    ):
        assert executors._exec_summarize("C", "L", "lecture")["status"] == "done"
    assert summarized.call_args.kwargs["settings"].length == "short"
    put_materials.assert_called_once_with("C", "L", "lecture", ["m.pdf"], ["שאלות"])
