"""POST …/materials/import: copy or move a local file in as the next material, keeping its original name."""

import os

import pytest
from fastapi.testclient import TestClient

URL = "/courses/Algo/lectures/L1/materials/import"


@pytest.fixture
def client(data_root):
    """TestClient over the app."""

    import database_main

    return TestClient(database_main.app)


@pytest.fixture
def lecture(data_root):
    """A course with one empty lecture dir, and its path."""

    d = data_root / "Algo" / "L1"
    d.mkdir(parents=True)
    return d


@pytest.fixture
def src(tmp_path):
    """A source pdf outside the data root."""

    p = tmp_path / "picked" / "Slides Week 1.PDF"
    p.parent.mkdir()
    p.write_bytes(b"%PDF-bytes")
    return p


def test_copy_keeps_source_and_records_filename(client, lecture, src):
    r = client.post(URL, json={"path": str(src), "mode": "copy"})
    assert r.status_code == 200
    assert r.json() == {"name": "material.pdf", "originalKept": False}
    assert src.read_bytes() == b"%PDF-bytes"
    assert (lecture / "material.pdf").read_bytes() == b"%PDF-bytes"
    mats = client.get("/courses/Algo/lectures/L1/materials").json()["materials"]
    assert mats[0]["filename"] == "Slides Week 1.PDF"
    assert "source" not in mats[0]
    assert [p.name for p in lecture.iterdir() if p.name.endswith(".tmp")] == []


def test_move_removes_source(client, lecture, src):
    r = client.post(URL, json={"path": str(src), "mode": "move"})
    assert r.status_code == 200
    assert r.json() == {"name": "material.pdf", "originalKept": False}
    assert not src.exists()
    assert (lecture / "material.pdf").read_bytes() == b"%PDF-bytes"


def test_move_across_volumes_copies_then_deletes(client, lecture, src, monkeypatch):
    from fs import material_import

    monkeypatch.setattr(material_import, "_rename_into", lambda *_: False)
    r = client.post(URL, json={"path": str(src), "mode": "move"})
    assert r.json() == {"name": "material.pdf", "originalKept": False}
    assert not src.exists()
    assert (lecture / "material.pdf").read_bytes() == b"%PDF-bytes"


def test_move_across_volumes_undeletable_source_is_kept(
    client, lecture, src, monkeypatch
):
    from pathlib import Path

    from fs import material_import

    monkeypatch.setattr(material_import, "_rename_into", lambda *_: False)

    def boom(self, *_a, **_k):
        raise PermissionError("held")

    monkeypatch.setattr(Path, "unlink", boom)
    r = client.post(URL, json={"path": str(src), "mode": "move"})
    assert r.status_code == 200
    assert r.json() == {"name": "material.pdf", "originalKept": True}
    assert src.exists()
    assert (lecture / "material.pdf").read_bytes() == b"%PDF-bytes"


def test_numbers_after_existing_materials(client, lecture, src, tmp_path):
    (lecture / "material.pdf").write_bytes(b"a")
    (lecture / "material.2.docx").write_bytes(b"b")
    doc = tmp_path / "Notes.docx"
    doc.write_bytes(b"d")
    r = client.post(URL, json={"path": str(doc), "mode": "copy"})
    assert r.json() == {"name": "material.3.docx", "originalKept": False}


def test_creates_missing_lecture_and_notifies(client, data_root, src, monkeypatch):
    import database_main

    calls = []
    monkeypatch.setattr(database_main, "broadcast_notify", lambda *t: calls.append(t))
    (data_root / "Algo").mkdir()
    assert client.post(URL, json={"path": str(src), "mode": "copy"}).status_code == 200
    assert (data_root / "Algo" / "L1" / "material.pdf").is_file()
    assert calls == [("tree",)]


@pytest.mark.parametrize("name", ["Lecture.mp4", "tool.exe", "noext"])
def test_rejects_unsupported_type(client, lecture, tmp_path, name):
    p = tmp_path / name
    p.write_bytes(b"x")
    r = client.post(URL, json={"path": str(p), "mode": "move"})
    assert r.status_code == 400
    assert r.json()["code"] == "material_type_unsupported"
    assert p.exists()
    assert list(lecture.iterdir()) == []


def test_missing_path(client, lecture, tmp_path):
    r = client.post(URL, json={"path": str(tmp_path / "gone.pdf"), "mode": "copy"})
    assert r.status_code == 400
    assert r.json()["code"] == "import_source_missing"


def test_directory_is_not_a_file(client, lecture, tmp_path):
    d = tmp_path / "dir.pdf"
    d.mkdir()
    r = client.post(URL, json={"path": str(d), "mode": "copy"})
    assert r.json()["code"] == "import_source_not_a_file"


def test_bad_mode_and_body(client, lecture, src):
    assert (
        client.post(URL, json={"path": str(src), "mode": "link"}).json()["code"]
        == "import_mode_unknown"
    )
    assert client.post(URL, json={"mode": "copy"}).json()["code"] == "bad_request_body"


def test_missing_course_leaves_source(client, data_root, src):
    r = client.post(URL, json={"path": str(src), "mode": "move"})
    assert r.status_code == 404
    assert r.json()["code"] == "course_not_found"
    assert src.exists()


@pytest.mark.parametrize("mode", ["copy", "move"])
def test_sidecar_failure_undoes_import(client, lecture, src, monkeypatch, mode):
    from fs import materials

    def boom(*_a, **_k):
        raise OSError("locked")

    monkeypatch.setattr(materials, "write_meta", boom)
    r = client.post(URL, json={"path": str(src), "mode": mode})
    assert r.status_code == 400
    assert src.read_bytes() == b"%PDF-bytes"
    assert not (lecture / "material.pdf").exists()
    assert [p.name for p in lecture.iterdir() if p.name.endswith(".tmp")] == []


def test_failed_restore_reports_stranded(client, lecture, src, monkeypatch):
    from fs import material_import, materials

    def boom(*_a, **_k):
        raise OSError("locked")

    monkeypatch.setattr(materials, "write_meta", boom)
    real = os.replace

    def replace(a, b):
        if str(b) == str(src):
            raise OSError("held")
        return real(a, b)

    monkeypatch.setattr(material_import.os, "replace", replace)
    r = client.post(URL, json={"path": str(src), "mode": "move"})
    assert r.json()["code"] == "import_source_stranded"
    assert (lecture / r.json()["params"]["kept"]).read_bytes() == b"%PDF-bytes"
