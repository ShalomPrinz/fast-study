"""HTTP-level checks for the video upload route: bytes on disk, 204 on success, 400 on failure."""

import errno
import os
import shutil
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def client():
    """TestClient over the app."""

    import database_main

    return TestClient(database_main.app)


def test_put_video_writes_bytes(client, data_root):
    (data_root / "Algo").mkdir()
    r = client.put("/courses/Algo/lectures/Lecture 1/video", content=b"\x00mp4")
    assert r.status_code == 204
    assert (data_root / "Algo" / "Lecture 1" / "video.mp4").read_bytes() == b"\x00mp4"


def test_put_video_reports_a_failed_write(client, data_root):
    # A lecture that is a plain file makes the lecture dir uncreatable, so the write raises.
    (data_root / "Algo").mkdir()
    (data_root / "Algo" / "Lecture 1").write_bytes(b"not a dir")

    r = client.put("/courses/Algo/lectures/Lecture 1/video", content=b"\x00mp4")
    assert r.status_code == 400
    assert r.json()["code"] == "file_write_failed"
    assert r.json()["params"]["file"] == "video.mp4"
    # The OS text is the only string that says what went wrong, so it rides as detail.
    assert r.json()["params"]["detail"]


def test_put_video_wipes_derived_files_and_the_summary_snapshot(client, data_root):
    d = data_root / "Algo" / "Lecture 1"
    d.mkdir(parents=True)
    for name in ("transcript.txt", "summary.md", "original_summary.md", "summary.pdf"):
        (d / name).write_bytes(b"old")
    (d / "material.pdf").write_bytes(b"%PDF")

    r = client.put("/courses/Algo/lectures/Lecture 1/video", content=b"\x00mp4")

    assert r.status_code == 204
    # The snapshot belonged to the old video's summary, so "Restore original" must not bring it back.
    assert sorted(p.name for p in d.iterdir()) == ["material.pdf", "video.mp4"]


def test_put_video_on_a_missing_course_is_404_and_creates_nothing(client, data_root):
    # A download still in flight when its course was renamed must not recreate the old name.
    r = client.put("/courses/Algo/lectures/Lecture 1/video", content=b"\x00mp4")

    assert r.status_code == 404
    assert r.json() == {
        "error": "course not found: Algo",
        "code": "course_not_found",
        "params": {"course": "Algo"},
    }
    assert list(data_root.iterdir()) == []


@pytest.mark.parametrize(
    "kind,rel", [("lecture", "Lecture 1"), ("recitation", "Recitations/Lecture 1")]
)
def test_put_video_creates_a_missing_lecture_in_an_existing_course(
    client, data_root, kind, rel
):
    (data_root / "Algo").mkdir()

    r = client.put(
        "/courses/Algo/lectures/Lecture 1/video",
        params={"kind": kind},
        content=b"\x00mp4",
    )

    assert r.status_code == 204
    assert (data_root / "Algo" / rel / "video.mp4").read_bytes() == b"\x00mp4"


def _chunks(n, size):
    """Yield n chunks of size bytes, the body of a streamed upload."""

    for _ in range(n):
        yield b"x" * size


def test_put_video_streams_the_body_in_bounded_writes(client, data_root, monkeypatch):
    import fs.paths as paths

    sizes = []
    real = paths.new_video_tmp

    class Recorder:
        """File wrapper recording each write's size."""

        def __init__(self, f):
            self.f = f

        def write(self, b):
            sizes.append(len(b))
            return self.f.write(b)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.f.close()

    import builtins

    real_open = builtins.open

    def spy_open(file, mode="r", *a, **k):
        f = real_open(file, mode, *a, **k)
        return Recorder(f) if str(file).endswith(".tmp") and "w" in mode else f

    monkeypatch.setattr("database_main.open", spy_open, raising=False)

    # TestClient hands the app one coalesced body, so feed the route the chunk stream a real server delivers.
    async def stream(self):
        for c in _chunks(256, 64 * 1024):
            yield c

    monkeypatch.setattr("starlette.requests.Request.stream", stream)
    assert real  # new_video_tmp stays the shared helper
    (data_root / "Algo").mkdir()
    r = client.put("/courses/Algo/lectures/L1/video", content=_chunks(256, 64 * 1024))
    assert r.status_code == 204
    assert sum(sizes) == 256 * 64 * 1024
    assert len(sizes) > 1 and max(sizes) < sum(sizes) / 2
    assert (data_root / "Algo" / "L1" / "video.mp4").stat().st_size == 256 * 64 * 1024
    assert not list((data_root / "Algo" / "L1").glob(".video.*.tmp"))


def test_put_video_disconnect_mid_body_leaves_the_lecture_untouched(
    client, data_root, monkeypatch
):
    from starlette.requests import ClientDisconnect, Request

    d = data_root / "Algo" / "L1"
    d.mkdir(parents=True)
    (d / "video.mp4").write_bytes(b"old")
    (d / "summary.md").write_text("keep")

    async def broken(self):
        yield b"partial"
        raise ClientDisconnect()

    monkeypatch.setattr(Request, "stream", broken)
    client.put("/courses/Algo/lectures/L1/video", content=b"new")
    assert (d / "video.mp4").read_bytes() == b"old"
    assert (d / "summary.md").read_text() == "keep"
    assert [p.name for p in d.iterdir()] == ["video.mp4", "summary.md"] or sorted(
        p.name for p in d.iterdir()
    ) == ["summary.md", "video.mp4"]


def test_put_video_disconnect_on_a_new_lecture_leaves_no_dir(
    client, data_root, monkeypatch
):
    from starlette.requests import ClientDisconnect, Request

    (data_root / "Algo").mkdir()

    async def broken(self):
        raise ClientDisconnect()
        yield b""

    monkeypatch.setattr(Request, "stream", broken)
    client.put("/courses/Algo/lectures/New/video", content=b"new")
    assert not (data_root / "Algo" / "New").exists()


def test_put_video_locked_wipe_target_is_423_and_removes_the_temp(
    client, data_root, monkeypatch
):
    from fs import crud
    from fs.paths import FileLocked

    d = data_root / "Algo" / "L1"
    d.mkdir(parents=True)
    (d / "video.mp4").write_bytes(b"old")
    calls = {"n": 0}

    def locked_late(_d):
        calls["n"] += 1
        if calls["n"] > 1:
            raise FileLocked("summary.pdf")

    monkeypatch.setattr(crud, "check_none_locked", lambda *_: None)
    monkeypatch.setattr(
        crud,
        "wipe_for_new_video",
        lambda *_a, **_k: locked_late(None) or locked_late(None),
    )
    r = client.put("/courses/Algo/lectures/L1/video", content=b"new")
    assert r.status_code == 423
    assert (d / "video.mp4").read_bytes() == b"old"
    assert not list(d.glob(".video.*.tmp"))


def test_put_video_success_on_a_new_lecture_logs_no_warning(client, data_root, caplog):
    (data_root / "Algo").mkdir()
    with caplog.at_level("WARNING"):
        r = client.put("/courses/Algo/lectures/New/video", content=b"\x00mp4")
    assert r.status_code == 204
    assert "cleanup failed" not in caplog.text
    assert sorted(p.name for p in (data_root / "Algo").iterdir()) == ["New"]


def test_put_video_disconnect_never_creates_the_lecture_dir(
    client, data_root, monkeypatch
):
    from starlette.requests import ClientDisconnect, Request

    (data_root / "Algo").mkdir()

    async def broken(self):
        yield b"partial"
        raise ClientDisconnect()

    monkeypatch.setattr(Request, "stream", broken)
    r = client.put("/courses/Algo/lectures/New/video", content=b"new")
    # Nothing exists for a concurrent import to race with, and the temp is gone.
    assert list((data_root / "Algo").iterdir()) == []
    assert r.json()["code"] == "file_write_failed"


def test_put_video_refusal_drains_the_body_before_answering(
    client, data_root, monkeypatch
):
    from starlette.requests import Request

    read = []
    real = Request.stream

    async def spy(self):
        async for c in real(self):
            read.append(len(c))
            yield c

    monkeypatch.setattr(Request, "stream", spy)
    r = client.put("/courses/Algo/lectures/L1/video", content=b"x" * 1000)
    assert r.status_code == 404
    assert r.json()["code"] == "course_not_found"
    assert sum(read) == 1000
    assert list(data_root.iterdir()) == []


def test_put_video_leaves_no_temp_when_the_course_is_renamed_mid_stream(
    client, data_root
):
    (data_root / "Algo").mkdir()

    def body():
        yield b"\x00mp4"
        (data_root / "Algo").rename(data_root / "Renamed")
        yield b"more"

    r = client.put("/courses/Algo/lectures/Lecture 1/video", content=body())

    assert r.status_code == 404
    assert sorted(p.name for p in data_root.rglob("*")) == ["Renamed"]


def _force_exdev(monkeypatch, data_root):
    """Make the DATA_ROOT-staged temp look like it is on another volume than the lecture dir."""

    real = os.replace

    def replace(src, dst):
        if Path(src).parent == data_root:
            raise OSError(errno.EXDEV, "cross-device")
        return real(src, dst)

    monkeypatch.setattr(os, "replace", replace)


def test_put_video_across_volumes_copies_then_renames(client, data_root, monkeypatch):
    (data_root / "Algo").mkdir()
    _force_exdev(monkeypatch, data_root)

    r = client.put("/courses/Algo/lectures/L1/video", content=b"\x00mp4")

    assert r.status_code == 204
    assert (data_root / "Algo" / "L1" / "video.mp4").read_bytes() == b"\x00mp4"
    assert not list(data_root.rglob(".video.*.tmp"))


def test_put_video_across_volumes_failed_copy_keeps_old_video(
    client, data_root, monkeypatch
):
    lec = data_root / "Algo" / "L1"
    lec.mkdir(parents=True)
    (lec / "video.mp4").write_bytes(b"old")
    (lec / "transcript.txt").write_text("keep me")
    _force_exdev(monkeypatch, data_root)

    def boom(src, dst):
        Path(dst).write_bytes(b"par")
        raise OSError(errno.ENOSPC, "no space")

    monkeypatch.setattr(shutil, "copyfile", boom)

    r = client.put("/courses/Algo/lectures/L1/video", content=b"\x00mp4")

    assert r.status_code >= 400
    assert (lec / "video.mp4").read_bytes() == b"old"
    assert (lec / "transcript.txt").read_text() == "keep me"
    assert not list(data_root.rglob(".video.*.tmp"))


def test_put_video_survives_a_locked_source_temp_after_placement(
    client, data_root, monkeypatch
):
    (data_root / "Algo").mkdir()
    _force_exdev(monkeypatch, data_root)
    real = Path.unlink
    attempts = []

    def unlink(self, missing_ok=False):
        if self.parent == data_root and self.name.startswith(".video."):
            attempts.append(self)
            # Locked for place_video's try, released by the handler's retry.
            if len(attempts) == 1:
                raise PermissionError(13, "locked")
        return real(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink)

    r = client.put("/courses/Algo/lectures/L1/video", content=b"\x00mp4")

    assert r.status_code == 204
    assert (data_root / "Algo" / "L1" / "video.mp4").read_bytes() == b"\x00mp4"
    assert len(attempts) == 2
    assert not list(data_root.rglob(".video.*.tmp"))


def test_put_video_wipe_failure_across_volumes_keeps_old_video(
    client, data_root, monkeypatch
):
    lec = data_root / "Algo" / "L1"
    lec.mkdir(parents=True)
    (lec / "video.mp4").write_bytes(b"old")
    _force_exdev(monkeypatch, data_root)
    import fs.crud as crud

    def boom(d, on_start=None):
        raise OSError(errno.EIO, "wipe failed")

    monkeypatch.setattr(crud, "wipe_for_new_video", boom)

    r = client.put("/courses/Algo/lectures/L1/video", content=b"\x00mp4")

    assert r.status_code >= 400
    assert (lec / "video.mp4").read_bytes() == b"old"
    assert not list(data_root.rglob(".video.*.tmp"))


def test_purge_stale_temps_scopes(data_root):
    """Stale .video.*.tmp go from the root only; .upload.*.tmp go from every lecture and recitation dir."""

    from fs import crud

    lecture = data_root / "Algo" / "L1"
    rec = data_root / "Algo" / "Recitations" / "R1"
    lecture.mkdir(parents=True)
    rec.mkdir(parents=True)
    (data_root / ".video.abc123.tmp").write_bytes(b"x")
    (lecture / ".video.abc123.tmp").write_bytes(b"mine")
    (lecture / ".upload.abc123.tmp").write_bytes(b"x")
    (rec / ".upload.abc123.tmp").write_bytes(b"x")
    (lecture / "summary.md").write_bytes(b"keep")
    crud.purge_stale_temps(data_root, time.time() + 10)
    assert not (data_root / ".video.abc123.tmp").exists()
    assert (lecture / ".video.abc123.tmp").read_bytes() == b"mine"
    assert not (lecture / ".upload.abc123.tmp").exists()
    assert not (rec / ".upload.abc123.tmp").exists()
    assert (lecture / "summary.md").read_bytes() == b"keep"
    crud.purge_stale_temps(data_root / "missing", time.time())


def test_purge_stale_temps_spares_temps_at_or_after_cutoff(data_root):
    """A temp whose mtime is at or after the cutoff survives; an older one is removed."""

    from fs import crud

    lecture = data_root / "Algo" / "L1"
    lecture.mkdir(parents=True)
    cutoff = 1_000_000.0
    old = data_root / ".video.old.tmp"
    at = data_root / ".video.at.tmp"
    new = lecture / ".upload.new.tmp"
    for f, t in ((old, cutoff - 1), (at, cutoff), (new, cutoff + 1)):
        f.write_bytes(b"x")
        os.utime(f, (t, t))
    crud.purge_stale_temps(data_root, cutoff)
    assert not old.exists()
    assert at.exists()
    assert new.exists()


def test_put_video_lock_cleared_during_body_succeeds(client, data_root, monkeypatch):
    """No up-front lock probe: a lock that is gone by the end of the body does not refuse the upload."""

    from fs import crud

    (data_root / "Algo" / "L1").mkdir(parents=True)

    def boom(_d):
        raise AssertionError("probed up front")

    monkeypatch.setattr(crud, "check_video_wipe_unlocked", boom)
    assert (
        client.put("/courses/Algo/lectures/L1/video", content=b"v").status_code == 204
    )


def test_put_video_write_failure_mid_body_drains_and_answers_coded_400(
    client, data_root, monkeypatch
):
    import builtins
    import errno

    from starlette.requests import Request

    (data_root / "Algo").mkdir()
    consumed = []

    async def body(_self):
        for i in range(5):
            consumed.append(i)
            yield b"chunk"

    class Failing:
        """Temp-file wrapper whose second write fails."""

        def __init__(self, f):
            self.f = f
            self.n = 0

        def write(self, b):
            self.n += 1
            if self.n == 2:
                raise OSError(errno.ENOSPC, "No space left on device")
            return self.f.write(b)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.f.close()

    real_open = builtins.open

    def spy_open(file, mode="r", *a, **k):
        f = real_open(file, mode, *a, **k)
        return Failing(f) if str(file).endswith(".tmp") and "w" in mode else f

    monkeypatch.setattr(Request, "stream", body)
    monkeypatch.setattr("database_main.open", spy_open, raising=False)
    r = client.put("/courses/Algo/lectures/New/video", content=b"x")
    assert (r.status_code, r.json()["code"]) == (400, "file_write_failed")
    assert r.json()["params"]["file"] == "video.mp4"
    assert "space" in r.json()["params"]["detail"].lower()
    assert consumed == [0, 1, 2, 3, 4]
    assert not list(data_root.glob(".video.*.tmp"))
    assert list((data_root / "Algo").iterdir()) == []


@pytest.mark.parametrize("fail", ["new_video_tmp", "open"])
def test_put_video_staging_failure_drains_and_keeps_the_coded_reply(
    client, data_root, monkeypatch, fail
):
    import fs.paths as paths

    (data_root / "Algo").mkdir()
    drained = []

    async def stream(self):
        for c in _chunks(4, 1024):
            yield c
            drained.append(len(c))

    monkeypatch.setattr("starlette.requests.Request.stream", stream)

    def denied(*a, **k):
        raise PermissionError(errno.EACCES, "denied")

    if fail == "new_video_tmp":
        monkeypatch.setattr(paths, "new_video_tmp", denied)
    else:
        monkeypatch.setattr("database_main.open", denied, raising=False)

    r = client.put("/courses/Algo/lectures/L1/video", content=b"x" * 4096)
    assert r.status_code == 400
    assert r.json()["code"] == "file_write_failed"
    assert drained == [1024] * 4
    assert not list(data_root.glob(".video.*.tmp"))
