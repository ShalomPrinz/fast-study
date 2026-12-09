"""HTTP-level checks that a Windows sharing violation answers 423, and a POSIX one still 400."""

import errno
import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


def _locked_body(file: str) -> dict:
    """The exact 423 envelope for a file held open elsewhere: prose, code, and the file it names."""

    return {
        "error": f"{file} is open in another program. Close it and try again.",
        "code": "file_locked",
        "params": {"file": file},
    }


@pytest.fixture
def client(data_root):
    """TestClient over the app."""

    import database_main

    return TestClient(database_main.app)


@pytest.fixture
def lecture(data_root):
    """A lecture dir holding a summary.pdf to write over or delete."""

    d = data_root / "Algo" / "L1"
    d.mkdir(parents=True)
    (d / "summary.pdf").write_bytes(b"%PDF-old")
    return d


def _sharing_violation(*_args, **_kwargs):
    """Raise the PermissionError Windows raises when another program holds the file open."""

    # BaseException instances take attribute assignment, so the winerror the code branches on can
    # be simulated from Linux, where a real PermissionError never carries one.
    e = PermissionError(
        13, "The process cannot access the file because it is being used"
    )
    e.winerror = 32
    raise e


def _plain_permission_error(*_args, **_kwargs):
    """Raise the bare PermissionError POSIX raises for a genuine permissions problem."""

    raise PermissionError(13, "Permission denied")


def _crt_denial(self, *_args, **_kwargs):
    """Raise the winerror-less EACCES the CRT gives open()/write_bytes() on a locked Windows file."""

    # The CRT path is what the real bug was: no winerror at all, so only the filename tells the
    # classifier whether this is a lock or a genuine denial.
    raise PermissionError(errno.EACCES, "Permission denied", str(self))


def _access_denied(*_args, **_kwargs):
    """Raise winerror 5 / EACCES, what a Windows replace over a target held without share-delete raises."""

    e = PermissionError(errno.EACCES, "Access is denied")
    e.winerror = 5
    raise e


@pytest.fixture
def on_windows(monkeypatch):
    """Make the platform check in fs.paths see win32 so CRT-shaped denials can be tested from Linux."""

    monkeypatch.setattr(sys, "platform", "win32")


def _deny_replace(monkeypatch, fail=None):
    """Make os.replace fail with `fail` (default a bare denial), the way a Windows replace over a held file does."""

    def denied(src, dst):
        try:
            if fail:
                fail(Path(dst))
            raise PermissionError(13, "denied")
        except PermissionError as e:
            # Like the real os.replace: filename is the source temp, filename2 the target.
            e.filename, e.filename2 = str(src), str(dst)
            raise

    monkeypatch.setattr("os.replace", denied)


class TestWriteFile:
    def test_sharing_violation_is_423(self, client, lecture, monkeypatch):
        _deny_replace(monkeypatch, _sharing_violation)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")

    def test_plain_permission_error_stays_400(self, client, lecture, monkeypatch):
        _deny_replace(monkeypatch, _plain_permission_error)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 400
        assert "Permission denied" in r.json()["error"]
        assert r.json()["code"] == "file_write_failed"
        assert r.json()["params"]["file"] == "summary.pdf"
        assert "Permission denied" in r.json()["params"]["detail"]


class TestCommitDenied:
    def test_denied_replace_on_win32_is_423_and_keeps_old_file(
        self, client, lecture, on_windows, monkeypatch
    ):
        _deny_replace(monkeypatch, _crt_denial)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")
        assert (lecture / "summary.pdf").read_bytes() == b"%PDF-old"
        assert [p.name for p in lecture.iterdir()] == ["summary.pdf"]

    def test_winerror_5_replace_over_held_target_is_423(
        self, client, lecture, on_windows, monkeypatch
    ):
        _deny_replace(monkeypatch, _access_denied)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")
        assert (lecture / "summary.pdf").read_bytes() == b"%PDF-old"
        assert [p.name for p in lecture.iterdir()] == ["summary.pdf"]


class TestWriteFileCrtDenial:
    """EACCES with no winerror — what a locked file actually raises through open()."""

    def test_writable_file_on_win32_is_423(
        self, client, lecture, on_windows, monkeypatch
    ):
        _deny_replace(monkeypatch, _crt_denial)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")

    def test_same_error_on_posix_stays_400(self, client, lecture, monkeypatch):
        _deny_replace(monkeypatch, _crt_denial)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 400
        assert "Permission denied" in r.json()["error"]
        assert r.json()["code"] == "file_write_failed"
        assert r.json()["params"]["file"] == "summary.pdf"
        assert "Permission denied" in r.json()["params"]["detail"]

    def test_read_only_file_on_win32_stays_400(
        self, client, lecture, on_windows, monkeypatch
    ):
        os.chmod(lecture / "summary.pdf", 0o444)
        _deny_replace(monkeypatch, _crt_denial)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 400
        assert "Permission denied" in r.json()["error"]
        assert r.json()["code"] == "file_write_failed"
        assert r.json()["params"]["file"] == "summary.pdf"
        assert "Permission denied" in r.json()["params"]["detail"]

    def test_read_only_target_with_winerror_5_on_win32_is_400_and_keeps_old_file(
        self, client, lecture, on_windows, monkeypatch
    ):
        os.chmod(lecture / "summary.pdf", 0o444)

        def access_denied(_target):
            """Raise the winerror-5 denial a replace over a read-only target gets."""

            e = PermissionError(errno.EACCES, "Access is denied")
            e.winerror = 5
            raise e

        _deny_replace(monkeypatch, access_denied)

        r = client.put(
            "/courses/Algo/lectures/L1/files/summary.pdf", content=b"%PDF-new"
        )
        assert r.status_code == 400
        assert r.json()["code"] == "file_write_failed"
        assert (lecture / "summary.pdf").read_bytes() == b"%PDF-old"
        assert [p.name for p in lecture.iterdir()] == ["summary.pdf"]

    def test_missing_file_on_win32_stays_400(
        self, client, lecture, on_windows, monkeypatch
    ):
        _deny_replace(monkeypatch, _crt_denial)

        r = client.put("/courses/Algo/lectures/L1/files/gone.pdf", content=b"%PDF-new")
        assert r.status_code == 400
        assert "Permission denied" in r.json()["error"]
        assert r.json()["code"] == "file_write_failed"
        assert r.json()["params"]["file"] == "gone.pdf"
        assert "Permission denied" in r.json()["params"]["detail"]


class TestDeleteFile:
    def test_sharing_violation_is_423(self, client, lecture, monkeypatch):
        monkeypatch.setattr("pathlib.Path.unlink", _sharing_violation)

        r = client.delete("/courses/Algo/lectures/L1/files/summary.pdf")
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")

    def test_plain_permission_error_stays_400(self, client, lecture, monkeypatch):
        monkeypatch.setattr("pathlib.Path.unlink", _plain_permission_error)

        r = client.delete("/courses/Algo/lectures/L1/files/summary.pdf")
        assert r.status_code == 400
        assert "Permission denied" in r.json()["error"]
        assert r.json()["code"] == "file_delete_failed"
        assert r.json()["params"]["file"] == "summary.pdf"
        assert "Permission denied" in r.json()["params"]["detail"]


def _locked_file(name: str):
    """A Path.open replacement that reports {name} as held open and passes everything else through."""

    real_open = Path.open

    def fake_open(self, *args, **kwargs):
        if self.name == name:
            _sharing_violation()
        return real_open(self, *args, **kwargs)

    return fake_open


def _crt_locked_file(name: str):
    """Like _locked_file, but the probe's open() fails the way the CRT really reports a lock."""

    real_open = Path.open

    def fake_open(self, *args, **kwargs):
        if self.name == name:
            _crt_denial(self)
        return real_open(self, *args, **kwargs)

    return fake_open


class TestWriteOverviewFile:
    def test_sharing_violation_is_423(self, client, data_root, monkeypatch):
        (data_root / "Algo").mkdir()
        monkeypatch.setattr("pathlib.Path.write_bytes", _sharing_violation)

        r = client.put("/courses/Algo/overview/files/exam.pdf", content=b"%PDF-new")
        assert r.status_code == 423
        assert r.json() == _locked_body("exam.pdf")

    def test_plain_permission_error_stays_400(self, client, data_root, monkeypatch):
        (data_root / "Algo").mkdir()
        monkeypatch.setattr("pathlib.Path.write_bytes", _plain_permission_error)

        r = client.put("/courses/Algo/overview/files/exam.pdf", content=b"%PDF-new")
        assert r.status_code == 400
        assert "Permission denied" in r.json()["error"]
        assert r.json()["code"] == "file_write_failed"
        assert r.json()["params"]["file"] == "exam.pdf"
        assert "Permission denied" in r.json()["params"]["detail"]


class TestWriteVideo:
    def test_a_locked_artifact_wipes_nothing(self, client, lecture, monkeypatch):
        (lecture / "video.mp4").write_bytes(b"old")
        (lecture / "audio.mp3").write_bytes(b"mp3")
        (lecture / "material.pdf").write_bytes(b"%PDF-")
        monkeypatch.setattr("pathlib.Path.open", _locked_file("summary.pdf"))

        r = client.put("/courses/Algo/lectures/L1/video", content=b"new")
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")
        # The whole wipe set survives, so a re-upload after closing the viewer starts clean.
        assert (lecture / "video.mp4").read_bytes() == b"old"
        assert (lecture / "audio.mp3").exists()
        assert (lecture / "material.pdf").exists()
        assert (lecture / "summary.pdf").exists()

    def test_a_crt_locked_artifact_wipes_nothing(
        self, client, lecture, on_windows, monkeypatch
    ):
        (lecture / "video.mp4").write_bytes(b"old")
        (lecture / "audio.mp3").write_bytes(b"mp3")
        (lecture / "material.pdf").write_bytes(b"%PDF-")
        monkeypatch.setattr("pathlib.Path.open", _crt_locked_file("summary.pdf"))

        r = client.put("/courses/Algo/lectures/L1/video", content=b"new")
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")
        # The probe has to refuse before the unlink loop, so the whole wipe set is still on disk.
        assert (lecture / "video.mp4").read_bytes() == b"old"
        assert (lecture / "audio.mp3").exists()
        assert (lecture / "material.pdf").exists()
        assert (lecture / "summary.pdf").exists()

    def test_a_lock_taken_after_the_probe_is_still_423(
        self, client, lecture, monkeypatch
    ):
        monkeypatch.setattr("pathlib.Path.unlink", _sharing_violation)

        r = client.put("/courses/Algo/lectures/L1/video", content=b"new")
        assert r.status_code == 423
        assert "summary.pdf" in r.json()["error"]

    def test_plain_permission_error_stays_400(self, client, lecture, monkeypatch):
        monkeypatch.setattr("pathlib.Path.unlink", _plain_permission_error)

        r = client.put("/courses/Algo/lectures/L1/video", content=b"new")
        assert r.status_code == 400
        assert "Permission denied" in r.json()["error"]
        assert r.json()["code"] == "file_write_failed"
        assert r.json()["params"]["file"] == "video.mp4"
        assert "Permission denied" in r.json()["params"]["detail"]


def _deny_for(name: str, method: str, raiser=_sharing_violation):
    """A Path.{method} replacement that raises `raiser` for the file {name} and passes others through."""

    real = getattr(Path, method)

    def fake(self, *args, **kwargs):
        if self.name == name:
            raiser(self)
        return real(self, *args, **kwargs)

    return fake


@pytest.fixture
def summarized(data_root):
    """A lecture dir holding a pipeline summary.md that has never been edited."""

    d = data_root / "Algo" / "L1"
    d.mkdir(parents=True)
    (d / "summary.md").write_text("pipeline", encoding="utf-8")
    return d


class TestPutSummary:
    def test_locked_first_edit_rename_is_423(self, client, summarized, monkeypatch):
        monkeypatch.setattr("pathlib.Path.rename", _deny_for("summary.md", "rename"))

        r = client.put("/courses/Algo/lectures/L1/summary", content="edited".encode())
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.md")
        assert (summarized / "summary.md").read_text(encoding="utf-8") == "pipeline"
        assert not (summarized / "original_summary.md").exists()

    def test_crt_locked_write_is_423(self, client, summarized, on_windows, monkeypatch):
        (summarized / "original_summary.md").write_text("pipeline", encoding="utf-8")
        monkeypatch.setattr(
            "pathlib.Path.write_text",
            _deny_for("summary.md", "write_text", _crt_denial),
        )

        r = client.put("/courses/Algo/lectures/L1/summary", content="edited".encode())
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.md")

    def test_plain_permission_error_stays_500(self, client, summarized, monkeypatch):
        monkeypatch.setattr("pathlib.Path.write_text", _plain_permission_error)

        r = client.put("/courses/Algo/lectures/L1/summary", content="edited".encode())
        assert r.status_code == 500
        assert r.json()["code"] == "summary_io_failed"
        assert "Permission denied" in r.json()["params"]["detail"]

    def test_fresh_write_with_a_locked_snapshot_is_423(
        self, client, summarized, monkeypatch
    ):
        (summarized / "original_summary.md").write_text("old", encoding="utf-8")
        monkeypatch.setattr(
            "pathlib.Path.open", _deny_for("original_summary.md", "open")
        )

        r = client.put("/courses/Algo/lectures/L1/summary?fresh=true", content=b"new")
        assert r.status_code == 423
        assert r.json() == _locked_body("original_summary.md")
        assert (summarized / "summary.md").read_text(encoding="utf-8") == "pipeline"

    def test_fresh_write_with_a_locked_summary_keeps_the_snapshot(
        self, client, summarized, monkeypatch
    ):
        # The probe refuses before the unlink, so a failed write never costs the snapshot too.
        (summarized / "original_summary.md").write_text("old", encoding="utf-8")
        monkeypatch.setattr("pathlib.Path.open", _deny_for("summary.md", "open"))

        r = client.put("/courses/Algo/lectures/L1/summary?fresh=true", content=b"new")
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.md")
        assert (summarized / "original_summary.md").exists()

    def test_fresh_write_with_a_locked_materials_record_names_the_record(
        self, client, summarized, monkeypatch
    ):
        (summarized / ".summary_materials.json").write_text("{}", encoding="utf-8")
        monkeypatch.setattr(
            "pathlib.Path.open", _deny_for(".summary_materials.json", "open")
        )

        r = client.put("/courses/Algo/lectures/L1/summary?fresh=true", content=b"new")
        assert r.status_code == 423
        assert r.json() == _locked_body(".summary_materials.json")
        assert (summarized / "summary.md").read_text(encoding="utf-8") == "pipeline"


class TestRevertSummary:
    @pytest.fixture
    def edited(self, summarized):
        """An edited lecture: summary.md holds the edit, original_summary.md the pipeline output."""

        (summarized / "original_summary.md").write_text("pipeline", encoding="utf-8")
        (summarized / "summary.md").write_text("edited", encoding="utf-8")
        return summarized

    def test_crt_locked_summary_is_423(self, client, edited, on_windows, monkeypatch):
        monkeypatch.setattr(
            "pathlib.Path.write_bytes",
            _deny_for("summary.md", "write_bytes", _crt_denial),
        )

        r = client.delete("/courses/Algo/lectures/L1/summary")
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.md")
        assert (edited / "original_summary.md").exists()

    def test_locked_original_unlink_is_423(self, client, edited, monkeypatch):
        monkeypatch.setattr(
            "pathlib.Path.unlink", _deny_for("original_summary.md", "unlink")
        )

        r = client.delete("/courses/Algo/lectures/L1/summary")
        assert r.status_code == 423
        assert r.json() == _locked_body("original_summary.md")

    def test_crt_locked_original_read_is_423(
        self, client, edited, on_windows, monkeypatch
    ):
        monkeypatch.setattr(
            "pathlib.Path.read_bytes",
            _deny_for("original_summary.md", "read_bytes", _crt_denial),
        )

        r = client.delete("/courses/Algo/lectures/L1/summary")
        assert r.status_code == 423
        assert r.json() == _locked_body("original_summary.md")
        assert (edited / "summary.md").read_text(encoding="utf-8") == "edited"

    def test_plain_permission_error_stays_500(self, client, edited, monkeypatch):
        monkeypatch.setattr("pathlib.Path.unlink", _plain_permission_error)

        r = client.delete("/courses/Algo/lectures/L1/summary")
        assert r.status_code == 500
        assert r.json()["code"] == "summary_io_failed"


class TestCheckVideo:
    URL = "/courses/Algo/lectures/{}/video/check"

    def test_existing_unlocked_lecture_is_204(self, client, lecture):
        assert client.get(self.URL.format("L1")).status_code == 204

    def test_new_lecture_is_204_and_nothing_is_created(
        self, client, lecture, data_root
    ):
        before = sorted(p.name for p in data_root.rglob("*"))
        assert client.get(self.URL.format("New")).status_code == 204
        assert sorted(p.name for p in data_root.rglob("*")) == before
        assert not (data_root / "Algo" / "New").exists()

    def test_missing_course_is_refused(self, client, data_root):
        r = client.get("/courses/Nope/lectures/L1/video/check")
        assert r.status_code == 404
        assert r.json()["code"] == "course_not_found"
        assert not (data_root / "Nope").exists()

    def test_locked_wipe_file_is_423_naming_it(self, client, lecture, monkeypatch):
        monkeypatch.setattr("pathlib.Path.open", _locked_file("summary.pdf"))
        r = client.get(self.URL.format("L1"))
        assert r.status_code == 423
        assert r.json() == _locked_body("summary.pdf")
