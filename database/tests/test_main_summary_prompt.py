"""The summary-prompt store: one opaque object for every course and one per course."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

GENERAL = "/summary-prompt"
COURSE = "/courses/Algo/summary-prompt"
CHANGES = {"length": "short", "instructions": "שורה\nעוד שורה"}


@pytest.fixture
def client(data_root):
    import database_main

    (data_root / "Algo").mkdir()
    return TestClient(database_main.app)


@pytest.mark.parametrize("url,where", [(GENERAL, "."), (COURSE, "Algo")])
def test_round_trip_and_an_empty_object_removes_the_file(client, data_root, url, where):
    stored = data_root / where / ".summary_prompt.json"
    assert client.get(url).json() == {"settings": {}}
    assert client.put(url, json={"settings": CHANGES}).status_code == 204
    assert client.get(url).json() == {"settings": CHANGES}
    assert stored.is_file()
    assert client.put(url, json={"settings": {}}).status_code == 204
    assert not stored.exists()


def test_scopes_are_separate_and_a_rename_carries_the_course_one(client):
    client.put(COURSE, json={"settings": CHANGES})
    assert client.get(GENERAL).json() == {"settings": {}}
    client.patch("/courses/Algo", json={"name": "Algo 2"})
    assert client.get("/courses/Algo 2/summary-prompt").json() == {"settings": CHANGES}


def test_the_general_file_is_no_course(client):
    client.put(GENERAL, json={"settings": CHANGES})
    assert [c["name"] for c in client.get("/tree").json()] == ["Algo"]


@pytest.mark.parametrize("method", ["get", "put"])
def test_a_missing_course_is_404(client, method):
    body = {"json": {"settings": {}}} if method == "put" else {}
    r = getattr(client, method)("/courses/Gone/summary-prompt", **body)
    assert (r.status_code, r.json()["code"]) == (404, "course_not_found")


@pytest.mark.parametrize("body", [{}, {"settings": []}, [], {"settings": None}])
def test_another_body_is_refused_and_keeps_what_is_stored(client, body):
    client.put(GENERAL, json={"settings": CHANGES})
    r = client.put(GENERAL, json=body)
    assert (r.status_code, r.json()["code"]) == (400, "bad_request_body")
    assert client.get(GENERAL).json() == {"settings": CHANGES}


def test_corrupt_json_reads_as_nothing(client, data_root):
    (data_root / ".summary_prompt.json").write_text("{nope")
    assert client.get(GENERAL).json() == {"settings": {}}


def test_an_unreadable_file_fails_instead_of_reading_as_nothing(client, monkeypatch):
    client.put(GENERAL, json={"settings": CHANGES})
    real = Path.read_text

    def denied(self, *args, **kwargs):
        if self.name == ".summary_prompt.json":
            raise OSError("I/O error")
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", denied)
    r = client.get(GENERAL)
    assert (r.status_code, r.json()["code"]) == (500, "file_read_failed")
