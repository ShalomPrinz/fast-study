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


@pytest.mark.parametrize("name", ["Lecture.mp4", "tool.exe"])
def test_rejects_unsupported_type(client, lecture, tmp_path, name):
    p = tmp_path / name
    p.write_bytes(b"x")
    r = client.post(URL, json={"path": str(p), "mode": "move"})
    assert r.status_code == 400
    assert r.json()["code"] == "material_type_unsupported"
    assert p.exists()
    assert list(lecture.iterdir()) == []


def test_rejects_missing_extension(client, lecture, tmp_path):
    p = tmp_path / "noext"
    p.write_bytes(b"x")
    r = client.post(URL, json={"path": str(p), "mode": "move"})
    assert r.status_code == 400
    assert r.json()["code"] == "material_extension_missing"
    assert r.json()["params"] == {"file": "noext"}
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
    import database_main
    from fs import material_import, materials

    calls = []
    monkeypatch.setattr(database_main, "broadcast_notify", lambda *t: calls.append(t))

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
    assert r.json()["params"]["kept"] == "material.pdf"
    assert (lecture / "material.pdf").read_bytes() == b"%PDF-bytes"
    assert calls == [("tree",)]


def test_same_volume_move_renames_straight_to_final_name(
    client, lecture, src, monkeypatch
):
    from fs import material_import

    seen = []
    real = material_import._rename_into

    def spy(a, b):
        seen.append(b.name)
        return real(a, b)

    monkeypatch.setattr(material_import, "_rename_into", spy)
    r = client.post(URL, json={"path": str(src), "mode": "move"})
    assert r.json() == {"name": "material.pdf", "originalKept": False}
    assert seen == ["material.pdf"]
    assert sorted(p.name for p in lecture.iterdir()) == [
        ".materials.json",
        "material.pdf",
    ]


def test_material_missing_from_sidecar_is_listed(client, lecture):
    (lecture / "material.pdf").write_bytes(b"x")
    mats = client.get("/courses/Algo/lectures/L1/materials").json()["materials"]
    assert [m["name"] for m in mats] == ["material.pdf"]


def test_concurrent_reservations_get_distinct_names(lecture):
    from fs import materials

    with materials.reserve_material(lecture, "a.pdf") as a:
        with materials.reserve_material(lecture, "b.pdf") as b:
            assert (a, b) == ("material.pdf", "material.2.pdf")
            # An upload while both are in flight skips them too.
            assert (
                materials.write_material("Algo", "L1", "lecture", b"x")
                == "material.3.pdf"
            )
    with materials.reserve_material(lecture, "c.pdf") as c:
        assert c == "material.4.pdf"


def test_reservation_released_on_failure(lecture):
    from fs import materials

    with pytest.raises(RuntimeError):
        with materials.reserve_material(lecture, "a.pdf"):
            raise RuntimeError
    with materials.reserve_material(lecture, "a.pdf") as n:
        assert n == "material.pdf"


UPLOAD = "/courses/Algo/lectures/L1/materials"


@pytest.mark.parametrize("name", ["clip.mp4", "tool.exe", "a.verylongextension"])
def test_upload_rejects_unsupported_type(client, lecture, name):
    r = client.post(UPLOAD, params={"filename": name}, content=b"x")
    assert r.status_code == 400
    assert r.json()["code"] == "material_type_unsupported"
    assert r.json()["params"]["file"] == name
    assert list(lecture.iterdir()) == []


def test_upload_rejects_missing_extension(client, lecture):
    r = client.post(UPLOAD, params={"filename": "noext"}, content=b"x")
    assert r.status_code == 400
    assert r.json()["code"] == "material_extension_missing"
    assert r.json()["params"] == {"file": "noext"}
    assert list(lecture.iterdir()) == []


def test_upload_without_filename_is_pdf(client, lecture):
    r = client.post(UPLOAD, content=b"x")
    assert r.status_code == 200
    assert r.json() == {"name": "material.pdf"}


@pytest.fixture
def link(src, tmp_path):
    """A symlink to the source pdf, or skip where symlinks cannot be made."""

    p = tmp_path / "link.pdf"
    try:
        p.symlink_to(src)
    except OSError:
        pytest.skip("symlinks unavailable")
    return p


def test_move_of_symlink_refused_and_nothing_moved(client, lecture, src, link):
    r = client.post(URL, json={"path": str(link), "mode": "move"})
    assert r.status_code == 400
    assert r.json()["code"] == "import_source_is_link"
    assert r.json()["params"] == {"file": "link.pdf"}
    assert src.read_bytes() == b"%PDF-bytes"
    assert link.is_symlink()
    assert list(lecture.iterdir()) == []


def test_relative_move_naming_a_symlink_is_missing(client, lecture, link, monkeypatch):
    monkeypatch.chdir(link.parent)
    r = client.post(URL, json={"path": link.name, "mode": "move"})
    assert r.json()["code"] == "import_source_missing"


def test_copy_of_symlink_copies_target_bytes(client, lecture, src, link):
    r = client.post(URL, json={"path": str(link), "mode": "copy"})
    assert r.status_code == 200
    assert (lecture / "material.pdf").read_bytes() == b"%PDF-bytes"
    assert src.exists() and link.is_symlink()


def test_type_refusal_reports_resolved_suffix(client, lecture, tmp_path):
    target = tmp_path / "tool.exe"
    target.write_bytes(b"x")
    p = tmp_path / "alias.pdf"
    try:
        p.symlink_to(target)
    except OSError:
        pytest.skip("symlinks unavailable")
    r = client.post(URL, json={"path": str(p), "mode": "copy"})
    assert r.status_code == 400
    assert r.json()["code"] == "material_type_unsupported"
    assert r.json()["params"]["ext"] == "exe"
