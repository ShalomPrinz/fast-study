"""HTTP-level checks that the /path routes report absolute on-disk paths and 404 on a missing file."""

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client(data_root):
    """TestClient over the app."""

    import database_main

    return TestClient(database_main.app)


def test_lecture_file_path(client, data_root):
    d = data_root / "Algo" / "Lecture 1"
    d.mkdir(parents=True)
    (d / "summary.pdf").write_bytes(b"%PDF-")

    r = client.get("/courses/Algo/lectures/Lecture 1/files/summary.pdf/path")
    assert r.status_code == 200
    assert r.json() == {"path": str(d / "summary.pdf")}


def test_recitation_file_path(client, data_root):
    d = data_root / "Algo" / "Recitations" / "Rec 1"
    d.mkdir(parents=True)
    (d / "video.mp4").write_bytes(b"mp4")

    r = client.get(
        "/courses/Algo/lectures/Rec 1/files/video.mp4/path",
        params={"kind": "recitation"},
    )
    assert r.status_code == 200
    assert r.json() == {"path": str(d / "video.mp4")}


def test_overview_file_path(client, data_root):
    d = data_root / "Algo" / "overview"
    d.mkdir(parents=True)
    (d / "exam-hints.pdf").write_bytes(b"%PDF-")

    r = client.get("/courses/Algo/overview/files/exam-hints.pdf/path")
    assert r.status_code == 200
    assert r.json() == {"path": str(d / "exam-hints.pdf")}


# The four sites that answer "not found" for a file that isn't there, lecture and overview alike.
MISSING = (
    "/courses/Algo/lectures/Lecture 1/files/summary.pdf",
    "/courses/Algo/lectures/Lecture 1/files/summary.pdf/path",
    "/courses/Algo/overview/files/exam-hints.pdf",
    "/courses/Algo/overview/files/exam-hints.pdf/path",
)


@pytest.mark.parametrize("url", MISSING)
def test_missing_file_is_404_with_a_coded_body(client, data_root, url):
    (data_root / "Algo" / "Lecture 1").mkdir(parents=True)

    r = client.get(url)

    assert r.status_code == 404
    assert r.json() == {
        "error": "Not found",
        "code": "file_not_found",
        "params": {"file": url.split("/files/")[1].removesuffix("/path")},
    }


def test_head_keeps_its_bodyless_404(client, data_root):
    (data_root / "Algo" / "Lecture 1").mkdir(parents=True)

    r = client.head("/courses/Algo/lectures/Lecture 1/files/summary.pdf")

    # Absence is this route's normal answer, not a failure, so it carries no envelope.
    assert r.status_code == 404
    assert r.content == b""


def test_video_path_lecture(client, data_root):
    d = data_root / "Algo" / "Lecture 1"
    d.mkdir(parents=True)
    (d / "video.mp4").write_bytes(b"mp4")

    r = client.get("/courses/Algo/lectures/Lecture 1/video/path")

    assert r.status_code == 200
    assert r.json() == {"path": str(d / "video.mp4")}


def test_video_path_recitation(client, data_root):
    d = data_root / "Algo" / "Recitations" / "Rec 1"
    d.mkdir(parents=True)
    (d / "video.mp4").write_bytes(b"mp4")

    r = client.get(
        "/courses/Algo/lectures/Rec 1/video/path", params={"kind": "recitation"}
    )

    assert r.status_code == 200
    assert r.json() == {"path": str(d / "video.mp4")}


def test_video_path_absent_is_404(client, data_root):
    (data_root / "Algo" / "Lecture 1").mkdir(parents=True)

    r = client.get("/courses/Algo/lectures/Lecture 1/video/path")

    assert r.status_code == 404
    assert r.json() == {
        "error": "Not found",
        "code": "file_not_found",
        "params": {"file": "video.mp4"},
    }


def test_video_path_unsafe_lecture_is_not_escaped(client, data_root):
    (data_root / "Algo" / "Lecture 1").mkdir(parents=True)
    (data_root / "video.mp4").write_bytes(b"mp4")

    r = client.get("/courses/Algo/lectures/..%2F..%2F/video/path")

    assert r.status_code in (400, 404)
    assert str(data_root / "video.mp4") not in r.text


def test_video_path_is_absolute_for_relative_data_root(client, data_root, monkeypatch):
    d = data_root / "Algo" / "Lecture 1"
    d.mkdir(parents=True)
    (d / "video.mp4").write_bytes(b"mp4")
    monkeypatch.chdir(data_root.parent)
    monkeypatch.setattr("fs.paths._data_root", data_root.relative_to(data_root.parent))

    r = client.get("/courses/Algo/lectures/Lecture 1/video/path")

    assert r.json() == {"path": str(d.resolve() / "video.mp4")}
