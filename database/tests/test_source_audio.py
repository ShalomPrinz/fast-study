"""Original audio as a lecture source: upload, import, wipes, tree, removal, and the material migration."""

import json

import pytest
from fastapi.testclient import TestClient

L = "/courses/Algo/lectures/Lecture 1"


@pytest.fixture
def client():
    """TestClient over the app."""

    import database_main

    return TestClient(database_main.app)


@pytest.fixture
def lec(data_root):
    """An existing lecture dir."""

    d = data_root / "Algo" / "Lecture 1"
    d.mkdir(parents=True)
    return d


def put(client, ext="m4a", body=b"aud", **q):
    """PUT the original audio."""

    return client.put(f"{L}/audio", params={"ext": ext, **q}, content=body)


def test_put_audio_stores_original_format(client, lec):
    assert put(client, "M4A", source="ref1").status_code == 204
    assert (lec / "source_audio.m4a").read_bytes() == b"aud"
    assert json.loads((lec / ".audio_source.json").read_text()) == {
        "ext": "m4a",
        "source": "ref1",
    }


@pytest.mark.parametrize("ext", [None, "", "webm", "mp4", "exe", "../x"])
def test_put_audio_refuses_unsupported_ext(client, lec, ext):
    r = client.put(
        f"{L}/audio", params={} if ext is None else {"ext": ext}, content=b"x"
    )
    assert r.status_code == 400
    assert r.json()["code"] == "audio_type_unsupported"
    assert not list(lec.glob("source_audio*"))


def test_mp3_source_never_clobbers_prepared_audio_and_wipes_it(client, lec):
    (lec / "audio.mp3").write_bytes(b"prepared")
    (lec / "transcript.txt").write_text("t")
    assert put(client, "mp3", body=b"orig").status_code == 204
    # The prepared audio.mp3 is derived from the old source, so the fresh source wipes it; the original sits under its own stem.
    assert not (lec / "audio.mp3").exists()
    assert not (lec / "transcript.txt").exists()
    assert (lec / "source_audio.mp3").read_bytes() == b"orig"


def test_prepared_audio_is_not_mistaken_for_a_source(client, lec):
    (lec / "audio.mp3").write_bytes(b"prepared")
    t = client.get("/tree").json()[0]["lectures"][0]
    assert t["sourceAudio"] is None
    assert client.get(f"{L}/audio/path").status_code == 404


def test_audio_replaces_video_and_video_replaces_audio(client, lec):
    (lec / "video.mp4").write_bytes(b"v")
    (lec / "summary.md").write_text("s")
    (lec / "material.pdf").write_bytes(b"%PDF")
    (lec / ".done").touch()
    (lec / ".video_source.json").write_text('{"source": "vref"}')
    put(client, "wav")
    assert not (lec / "video.mp4").exists()
    assert not (lec / "summary.md").exists()
    assert not (lec / ".video_source.json").exists()
    assert (lec / "material.pdf").exists() and (lec / ".done").exists()
    assert (lec / "source_audio.wav").exists()

    (lec / "summary.md").write_text("s")
    r = client.put(f"{L}/video", params={"source": "v2"}, content=b"vid")
    assert r.status_code == 204
    assert not list(lec.glob("source_audio*"))
    assert not (lec / ".audio_source.json").exists()
    assert not (lec / "summary.md").exists()
    assert (lec / "video.mp4").read_bytes() == b"vid"


def test_new_audio_of_another_ext_replaces_the_old(client, lec):
    put(client, "mp3")
    put(client, "ogg", body=b"new")
    assert [p.name for p in lec.glob("source_audio*")] == ["source_audio.ogg"]


def test_audio_upload_without_source_drops_the_old_ref(client, lec):
    put(client, "mp3", source="a")
    put(client, "mp3")
    assert json.loads((lec / ".audio_source.json").read_text()) == {"ext": "mp3"}


def test_check_audio(client, lec):
    assert client.get(f"{L}/audio/check").status_code == 204
    assert client.get(f"{L}/audio/check", params={"ext": "flac"}).status_code == 204
    r = client.get(f"{L}/audio/check", params={"ext": "webm"})
    assert r.json()["code"] == "audio_type_unsupported"
    r = client.get("/courses/Nope/lectures/X/audio/check")
    assert r.status_code == 404 and r.json()["code"] == "course_not_found"


def test_audio_path(client, lec):
    put(client, "m4a")
    r = client.get(f"{L}/audio/path")
    assert r.json() == {"path": str((lec / "source_audio.m4a").resolve()), "ext": "m4a"}


def test_tree_surfaces_audio(client, lec):
    put(client, "m4a", source="ref")
    e = client.get("/tree").json()[0]["lectures"][0]
    assert e["sourceAudio"]["name"] == "source_audio.m4a"
    assert e["sourceAudio"]["ext"] == "m4a"
    assert e["sourceAudio"]["size"] == 3
    assert e["audioSource"] == "ref"
    assert "source_audio.m4a" not in e["files"]
    # An audio-source lecture never had a video to remove.
    (lec / "audio.mp3").write_bytes(b"p")
    e = client.get("/tree").json()[0]["lectures"][0]
    assert e["removed"] == []


def test_remove_original_audio_keeps_its_ref(client, lec):
    put(client, "m4a", source="ref")
    r = client.post(f"{L}/removed", json={"files": ["source_audio.m4a"]})
    assert r.status_code == 204
    assert not (lec / "source_audio.m4a").exists()
    assert (lec / ".audio_source.json").exists()
    # An audio-sourced lecture never had a video, so only audio.mp3 reads as removed.
    (lec / "transcript.txt").write_text("t")
    assert client.get("/tree").json()[0]["lectures"][0]["removed"] == ["audio.mp3"]
    (lec / "audio.mp3").write_bytes(b"p")
    assert client.get("/tree").json()[0]["lectures"][0]["removed"] == []
    r = client.post(f"{L}/removed", json={"files": ["source_audio.webm"]})
    assert r.json()["code"] == "file_not_removable"


def test_materials_refuse_audio_and_video(client, lec):
    for fn in ("a.mp3", "a.mp4"):
        r = client.post(f"{L}/materials", params={"filename": fn}, content=b"x")
        assert r.json()["code"] == "material_type_unsupported"


# --- same-bytes material adoption -----------------------------------------


def test_upload_removes_identical_material_only(client, lec):
    (lec / "material.mp3").write_bytes(b"aud")
    (lec / "material.2.pdf").write_bytes(
        b"aud"
    )  # same bytes, still a duplicate by content
    (lec / "material.3.pdf").write_bytes(b"other")
    (lec / ".materials.json").write_text(
        json.dumps(
            {"material.mp3": {"filename": "x.mp3"}, "material.3.pdf": {"source": "s"}}
        )
    )
    put(client, "mp3")
    assert not (lec / "material.mp3").exists()
    assert (lec / "material.3.pdf").exists()
    assert json.loads((lec / ".materials.json").read_text()) == {
        "material.3.pdf": {"source": "s"}
    }


def test_video_upload_also_adopts(client, lec):
    (lec / "material.mp4").write_bytes(b"vid")
    client.put(f"{L}/video", content=b"vid")
    assert not (lec / "material.mp4").exists()


# --- import ------------------------------------------------------------------


def lines(r):
    """Decode an NDJSON body."""

    return [json.loads(x) for x in r.text.splitlines()]


@pytest.fixture
def song(tmp_path):
    """A local audio file."""

    p = tmp_path / "picked" / "Rec.M4A"
    p.parent.mkdir()
    p.write_bytes(b"audio bytes")
    return p


def test_import_audio_copy_and_move(client, lec, song):
    (lec / "video.mp4").write_bytes(b"v")
    r = client.post(f"{L}/audio/import", json={"path": str(song), "mode": "copy"})
    out = lines(r)
    assert out[-1] == {"done": True, "originalKept": False}
    assert (lec / "source_audio.m4a").read_bytes() == b"audio bytes"
    assert not (lec / "video.mp4").exists()
    assert song.exists()
    r = client.post(f"{L}/audio/import", json={"path": str(song), "mode": "move"})
    assert lines(r)[-1]["done"] is True
    assert not song.exists()


def test_import_audio_removes_identical_material(client, lec, song):
    (lec / "material.m4a").write_bytes(b"audio bytes")
    client.post(f"{L}/audio/import", json={"path": str(song), "mode": "copy"})
    assert not (lec / "material.m4a").exists()


def test_import_audio_refuses_non_audio_and_target(client, lec, tmp_path, song):
    mp4 = tmp_path / "v.mp4"
    mp4.write_bytes(b"x")
    r = client.post(f"{L}/audio/import", json={"path": str(mp4), "mode": "copy"})
    assert r.status_code == 400 and r.json()["code"] == "import_source_not_audio"
    # And the video route still refuses audio.
    r = client.post(f"{L}/video/import", json={"path": str(song), "mode": "copy"})
    assert r.json()["code"] == "import_source_not_mp4"
    client.post(f"{L}/audio/import", json={"path": str(song), "mode": "copy"})
    r = client.post(
        f"{L}/audio/import",
        json={"path": str(lec / "source_audio.m4a"), "mode": "copy"},
    )
    assert r.json()["code"] == "import_source_is_target"


def test_import_audio_mp3_over_prepared_mp3(client, lec, tmp_path):
    (lec / "audio.mp3").write_bytes(b"prepared")
    p = tmp_path / "x.mp3"
    p.write_bytes(b"orig")
    client.post(f"{L}/audio/import", json={"path": str(p), "mode": "copy"})
    assert not (lec / "audio.mp3").exists()
    assert (lec / "source_audio.mp3").read_bytes() == b"orig"


# --- material -> source -------------------------------------------------------


def test_material_to_source_audio(client, lec):
    (lec / "material.mp3").write_bytes(b"old audio")
    (lec / "material.2.pdf").write_bytes(b"%PDF")
    (lec / ".materials.json").write_text(
        json.dumps(
            {"material.mp3": {"filename": "x.mp3"}, "material.2.pdf": {"source": "s"}}
        )
    )
    (lec / "transcript.txt").write_text("t")
    r = client.post(f"{L}/materials/material.mp3/source", params={"replace": "true"})
    assert r.status_code == 200 and r.json() == {"file": "source_audio.mp3"}
    assert (lec / "source_audio.mp3").read_bytes() == b"old audio"
    assert not (lec / "material.mp3").exists()
    assert not (lec / "transcript.txt").exists()
    assert json.loads((lec / ".materials.json").read_text()) == {
        "material.2.pdf": {"source": "s"}
    }


def test_material_to_source_video(client, lec):
    (lec / "material.mp4").write_bytes(b"vid")
    r = client.post(f"{L}/materials/material.mp4/source")
    assert r.json() == {"file": "video.mp4"}
    assert (lec / "video.mp4").read_bytes() == b"vid"


def test_material_to_source_needs_confirmation_to_replace(client, lec):
    (lec / "video.mp4").write_bytes(b"old")
    (lec / "summary.md").write_text("s")
    (lec / "material.m4a").write_bytes(b"a")
    r = client.post(f"{L}/materials/material.m4a/source")
    assert r.status_code == 409
    assert r.json()["code"] == "source_exists"
    assert r.json()["params"] == {"file": "video.mp4"}
    assert (lec / "material.m4a").exists() and (lec / "summary.md").exists()
    r = client.post(f"{L}/materials/material.m4a/source", params={"replace": "true"})
    assert r.status_code == 200
    assert not (lec / "video.mp4").exists()
    assert (lec / "source_audio.m4a").exists()
    assert not (lec / "summary.md").exists()


def test_material_to_source_refusals(client, lec):
    (lec / "material.pdf").write_bytes(b"%PDF")
    r = client.post(f"{L}/materials/material.pdf/source")
    assert r.status_code == 400 and r.json()["code"] == "material_not_a_source"
    assert (lec / "material.pdf").exists()
    r = client.post(f"{L}/materials/material.mp3/source")
    assert r.status_code == 404 and r.json()["code"] == "file_not_found"
    (lec / "video.mp4").write_bytes(b"v")
    r = client.post(f"{L}/materials/video.mp4/source", params={"replace": "true"})
    assert r.status_code == 404
    r = client.post("/courses/Algo/lectures/Nope/materials/material.mp3/source")
    assert r.status_code == 404 and r.json()["code"] == "lecture_not_found"


def test_material_to_source_notifies_tree(client, lec, monkeypatch):
    import database_main

    calls = []
    monkeypatch.setattr(database_main, "broadcast_notify", lambda *t: calls.append(t))
    (lec / "material.mp3").write_bytes(b"a")
    client.post(f"{L}/materials/material.mp3/source")
    assert calls == [("tree",)]


# --- durable audio-source marker and replace confirmation -------------------


def test_every_placement_writes_marker_ext(client, lec, song):
    put(client, "M4A")
    assert json.loads((lec / ".audio_source.json").read_text()) == {"ext": "m4a"}
    put(client, "mp3", source="r")
    assert json.loads((lec / ".audio_source.json").read_text()) == {
        "ext": "mp3",
        "source": "r",
    }
    client.post(f"{L}/audio/import", json={"path": str(song), "mode": "copy"})
    assert json.loads((lec / ".audio_source.json").read_text()) == {"ext": "m4a"}
    (lec / "material.ogg").write_bytes(b"a")
    client.post(f"{L}/materials/material.ogg/source", params={"replace": "true"})
    assert json.loads((lec / ".audio_source.json").read_text()) == {"ext": "ogg"}
    client.put(f"{L}/video", content=b"v")
    assert not (lec / ".audio_source.json").exists()


def test_removed_audio_source_never_reports_video_removed(client, lec):
    put(client, "m4a")
    (lec / "audio.mp3").write_bytes(b"p")
    (lec / "transcript.txt").write_text("t")
    client.post(f"{L}/removed", json={"files": ["source_audio.m4a", "audio.mp3"]})
    e = client.get("/tree").json()[0]["lectures"][0]
    assert e["sourceAudio"] is None
    assert e["sourceIsAudio"] is True
    assert e["removed"] == ["audio.mp3"]


def test_source_is_audio_false_for_video_lecture(client, lec):
    client.put(f"{L}/video", content=b"v")
    assert client.get("/tree").json()[0]["lectures"][0]["sourceIsAudio"] is False


@pytest.mark.parametrize(
    "derived", ["audio.mp3", "transcript.txt", "summary.md", "drive_url.txt"]
)
def test_move_asks_when_source_gone_but_derived_files_remain(client, lec, derived):
    (lec / derived).write_text("x")
    (lec / "material.m4a").write_bytes(b"a")
    r = client.post(f"{L}/materials/material.m4a/source")
    assert r.status_code == 409 and r.json()["code"] == "source_exists"
    assert r.json()["params"] == {"file": derived}
    assert (lec / derived).exists() and (lec / "material.m4a").exists()
    r = client.post(f"{L}/materials/material.m4a/source", params={"replace": "true"})
    assert r.status_code == 200 and not (lec / derived).exists()


@pytest.mark.parametrize(
    "marker", [".audio_source.json", ".video_source.json", ".pdf_warning"]
)
def test_move_skips_ask_when_only_hidden_markers_remain(client, lec, marker):
    (lec / marker).write_text("{}")
    (lec / "material.m4a").write_bytes(b"a")
    r = client.post(f"{L}/materials/material.m4a/source")
    assert r.status_code == 200
    assert (lec / "source_audio.m4a").exists()


def test_move_asks_when_figure_remains(client, lec):
    (lec / "figures").mkdir()
    (lec / "figures" / "f1.png").write_bytes(b"x")
    (lec / "material.m4a").write_bytes(b"a")
    r = client.post(f"{L}/materials/material.m4a/source")
    assert r.status_code == 409 and r.json()["params"] == {"file": "f1.png"}
