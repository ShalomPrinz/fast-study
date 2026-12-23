"""Replies no other test reads whole; conftest's fixtures do the shape check on every one."""

from unittest.mock import patch

import backend_main
import pytest
from course import assignment_text, merged, merged_summary, overview
from fastapi.testclient import TestClient
from pipeline.material_types import supported_extensions
from services.errors import CodedError

client = TestClient(backend_main.app)


def test_supported_materials():
    assert client.get("/materials/supported").json() == {
        "extensions": supported_extensions()
    }


def test_overview_extractors():
    listed = client.get("/overview/extractors").json()["extractors"]
    assert [e["slug"] for e in listed] == overview.ALL_SLUGS


def test_a_video_arriving_with_auto_run_off(monkeypatch):
    monkeypatch.setenv("AUTO_RUN", "off")
    response = client.post("/courses/C/lectures/L/video-arrived")
    assert response.json() == {"status": "off"}


def test_run_all_with_nothing_pending():
    with patch.object(backend_main.runner.db_client, "get_tree", return_value=[]):
        assert client.post("/run-all").json() == {"status": "empty_queue"}


@pytest.fixture
def held_engines(monkeypatch):
    """The course-level engines with their runs never spawned, so an entry stays as its start wrote it."""

    for module in (merged, merged_summary, assignment_text):
        monkeypatch.setattr(module.engine, "spawn", lambda coro: coro.close())
        monkeypatch.setattr(module.engine, "live", {})
        monkeypatch.setattr(module.engine, "errors", {})
    with patch.object(backend_main.runner.db_client, "notify"):
        yield


def test_status_carries_every_kind_of_course_level_run(held_engines):
    merged.try_start("C", "T", "T", [])
    merged_summary.try_start("C", "T")
    assignment_text.try_start("C", "A1", "hw.pdf")
    in_flight = client.get("/status").json()["in_flight"]
    assert [e["kind"] for e in in_flight] == [
        "merged",
        "merged_summary",
        "assignment_file",
    ]


def test_status_carries_a_file_failure(held_engines):
    error = CodedError("Gemini returned no text", "empty_file", file="hw.pdf")
    key = assignment_text.skey("C", "A1", "hw.pdf")
    assignment_text.engine.errors[key] = assignment_text._error_record(
        "C", "A1", "hw.pdf", error
    )
    assert client.get("/status").json()["errors"][key]["file"] == "hw.pdf"
