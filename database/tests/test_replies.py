"""The routes no other test reads a 200 from; conftest's `replies_match_their_shapes` does the shape check."""

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client(data_root):
    """TestClient over the app, with a course dir already present."""

    import database_main

    (data_root / "C" / "L1").mkdir(parents=True)
    return TestClient(database_main.app)


def test_health(client):
    """The launcher's liveness check answers ok."""

    assert client.get("/health").json() == {"status": "ok"}


def test_course_summaries(client, data_root):
    """A lecture's and a recitation's summaries come back with their kind; an empty one does not."""

    rec = data_root / "C" / "Recitations" / "R1"
    rec.mkdir(parents=True)
    (data_root / "C" / "L2").mkdir()
    (data_root / "C" / "L1" / "summary.md").write_text("# one", encoding="utf-8")
    (data_root / "C" / "L2" / "summary.md").write_text("", encoding="utf-8")
    (rec / "summary.md").write_text("# two", encoding="utf-8")
    assert client.get("/courses/C/summaries").json() == {
        "summaries": [
            {"name": "L1", "kind": "lecture", "content": "# one"},
            {"name": "R1", "kind": "recitation", "content": "# two"},
        ]
    }


def test_overview_meta(client):
    """A patched entry reads back as written, a null range included."""

    entry = {
        "lectures": {"start": "1", "end": "2.2"},
        "recitations": None,
        "generated_at": "2026-01-02T03:04:05+02:00",
    }
    body = {"slug": "topics", "entry": entry}
    assert client.patch("/courses/C/overview/meta", json=body).status_code == 204
    assert client.get("/courses/C/overview/meta").json() == {"meta": {"topics": entry}}


def test_tree_optional_fields(client, data_root, monkeypatch):
    """A video's duration, a rendered PDF's warning and a stopped transcription ride on the tree when known."""

    d = data_root / "C" / "L1"
    (d / "video.mp4").write_bytes(b"v")
    (d / "summary.pdf").write_bytes(b"p")
    (d / ".pdf_warning").write_text("overfull", encoding="utf-8")
    (d / "transcript.partial.meta.json").write_text(
        '{"completed_chunks": 2, "total_chunks": 5}', encoding="utf-8"
    )
    monkeypatch.setattr("fs.tree.read_duration", lambda _p: 61.5)
    [course] = client.get("/tree").json()
    [lecture] = course["lectures"]
    assert lecture["files"]["video.mp4"]["duration"] == 61.5
    assert lecture["files"]["summary.pdf"]["warning"] == "overfull"
    assert lecture["transcribePartial"] == {"completed": 2, "total": 5}
