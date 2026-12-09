"""Generic lecture file PUT: streamed into a hidden temp, then replaced over the target; a failed body keeps the old file."""

import pytest
from fastapi.testclient import TestClient

URL = "/courses/Algo/lectures/L1/files/audio.mp3"


@pytest.fixture
def client(data_root):
    """TestClient over the app, with a lecture dir present."""

    import database_main

    (data_root / "Algo" / "L1").mkdir(parents=True)
    return TestClient(database_main.app)


def test_round_trip_multi_chunk(client, data_root):
    """A body spanning several chunks lands whole and leaves nothing else behind."""

    body = b"abc" * 1_000_000
    r = client.put(
        URL, content=(body[i : i + 65536] for i in range(0, len(body), 65536))
    )
    assert r.status_code == 204
    assert client.get(URL).content == body
    assert [p.name for p in (data_root / "Algo" / "L1").iterdir()] == ["audio.mp3"]


def test_small_and_empty_bodies(client):
    """Small and empty bodies keep working."""

    assert client.put(URL, content=b"hi").status_code == 204
    assert client.get(URL).content == b"hi"
    assert client.put(URL, content=b"").status_code == 204
    assert client.get(URL).content == b""


def test_mid_stream_failure_keeps_old_file(client, data_root, monkeypatch):
    """A body that dies mid-stream leaves the old content untouched and no temp."""

    client.put(URL, content=b"old")

    async def dropped(_self):
        yield b"new-partial"
        raise ConnectionError("client disconnected")

    monkeypatch.setattr("starlette.requests.Request.stream", dropped)
    r = client.put(URL, content=b"ignored")
    assert (r.status_code, r.json()["code"]) == (400, "file_write_failed")
    assert [p.name for p in (data_root / "Algo" / "L1").iterdir()] == ["audio.mp3"]
    assert (data_root / "Algo" / "L1" / "audio.mp3").read_bytes() == b"old"


def test_denied_replace_keeps_old_file_and_leaves_no_temp(
    client, data_root, monkeypatch
):
    """A denied os.replace never copies into the target: the old content stays and the temp is removed."""

    client.put(URL, content=b"old")

    def denied(*_a, **_k):
        raise PermissionError(13, "denied")

    monkeypatch.setattr("os.replace", denied)
    r = client.put(URL, content=b"new")
    assert (r.status_code, r.json()["code"]) == (400, "file_write_failed")
    d = data_root / "Algo" / "L1"
    assert (d / "audio.mp3").read_bytes() == b"old"
    assert [p.name for p in d.iterdir()] == ["audio.mp3"]


def test_missing_lecture_not_created(client, data_root):
    """A vanished lecture answers lecture_not_found and is never recreated."""

    r = client.put("/courses/Algo/lectures/Gone/files/audio.mp3", content=b"x")
    assert (r.status_code, r.json()["code"]) == (404, "lecture_not_found")
    assert not (data_root / "Algo" / "Gone").exists()


def test_unsafe_name_rejected(client, data_root):
    """A name that is not a single safe segment is refused and writes nothing."""

    r = client.put("/courses/Algo/lectures/L1/files/..\\x.exe", content=b"x")
    assert r.status_code == 400
    assert list((data_root / "Algo" / "L1").iterdir()) == []
