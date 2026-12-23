"""An original audio is a lecture source like a video: pending, queued, removed, and turned into
audio.mp3 by the `prepare` step (always re-encoded)."""

import asyncio
import subprocess
from pathlib import Path
from unittest.mock import Mock, patch

import pytest
from pipeline import auto_remove, executors, run_state, runner, step_rules
from strip_audio import prepare_audio

_SRC = {"exists": True, "name": "source_audio.m4a"}


def _files(**names) -> dict:
    files = {
        n: {"exists": False}
        for n in (
            "video.mp4",
            "audio.mp3",
            "transcript.txt",
            "summary.md",
            "summary.pdf",
            "drive_url.txt",
        )
    }
    for n, v in names.items():
        files[n.replace("_", ".", 1) if n.endswith("_mp3") else n] = v
    return files


def _with_source(files: dict) -> dict:
    return {**files, "source_audio": dict(_SRC)}


@pytest.fixture
def clean_queue():
    yield
    run_state.queue.clear()
    run_state.engine.locks.clear()
    run_state.engine.live.clear()
    run_state.runner_status["running"] = False


@pytest.fixture(autouse=True)
def _drive_on(monkeypatch):
    monkeypatch.setenv("DRIVE_ENABLED", "true")


def test_audio_only_lecture_starts_at_prepare():
    assert step_rules.next_step(_with_source(_files())) == "prepare"


def test_video_wins_when_both_exist():
    files = _with_source(_files())
    files["video.mp4"] = {"exists": True}
    assert step_rules.next_step(files) == "audio"


def test_prepare_output_present_moves_on():
    files = _with_source(_files())
    files["audio.mp3"] = {"exists": True}
    assert step_rules.next_step(files) == "transcribe"


def test_audio_only_lecture_is_pending_and_not_materials_only():
    files = _with_source(_files())
    assert step_rules._lecture_pending(files) is True
    assert step_rules.is_materials_only(files, [{"name": "a.pdf"}]) is False


def test_scan_pending_picks_up_audio_only_lecture_and_recitation():
    node = {"files": _files(), "sourceAudio": {"name": "source_audio.m4a"}}
    tree = [
        {
            "name": "C1",
            "lectures": [{"name": "L1", **node}, {"name": "L0", "files": _files()}],
            "recitations": [{"name": "R1", **node}],
        }
    ]
    with patch.object(runner.db_client, "get_tree", return_value=tree):
        result = asyncio.run(step_rules.scan_pending())
    assert sorted(result) == [("C1", "L1", "lecture"), ("C1", "R1", "recitation")]


def test_fetch_files_reports_the_original_audio_only_without_a_video():
    probe = Mock(return_value={"path": Path("/x/source_audio.m4a"), "ext": "m4a"})
    with (
        patch.object(runner.db_client, "file_exists", return_value=False),
        patch.object(runner.db_client, "get_source_audio", probe),
        patch.object(step_rules, "_apply_tree_node", lambda files, *_a: files),
    ):
        files = asyncio.run(step_rules.fetch_files("C1", "L1", "lecture"))
    assert files["source_audio"] == _SRC
    probe.reset_mock()
    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "get_source_audio", probe),
    ):
        files = asyncio.run(step_rules.fetch_files("C1", "L1", "lecture"))
    assert "source_audio" not in files
    probe.assert_not_called()


def test_nothing_to_run_is_false_for_an_audio_only_lecture():
    entry = run_state.QueueEntry("C1", "L1", "lecture", "full")
    files = _with_source(_files())
    with patch.object(step_rules, "fetch_files", return_value=files):
        empty, _ = asyncio.run(runner._nothing_to_run(entry))
    assert empty is False


class TestRemoval:
    @pytest.fixture(autouse=True)
    def _rule(self, monkeypatch):
        monkeypatch.setenv("AUTO_REMOVE", "audio")
        monkeypatch.setenv("AUTO_REMOVE_AFTER", "pdf")

    def test_audio_mode_removes_the_original_by_its_real_name(self):
        files = _with_source(_files())
        files["summary.pdf"] = {"exists": True}
        files["audio.mp3"] = {"exists": True}
        assert auto_remove.removal_targets(files) == ["source_audio.m4a", "audio.mp3"]

    def test_video_mode_leaves_the_original(self, monkeypatch):
        monkeypatch.setenv("AUTO_REMOVE", "video")
        files = _with_source(_files())
        files["summary.pdf"] = {"exists": True}
        assert auto_remove.removal_targets(files) == []

    def test_auto_remove_looks_the_original_up_and_removes_it(self):
        remove = Mock()
        source = {"path": Path("/x/source_audio.m4a"), "ext": "m4a"}
        on_disk = {"summary.pdf", "audio.mp3"}
        with (
            patch.object(
                runner.db_client, "file_exists", lambda _c, _l, _k, n: n in on_disk
            ),
            patch.object(runner.db_client, "get_source_audio", return_value=source),
            patch.object(runner.db_client, "remove_files", remove),
        ):
            assert auto_remove.auto_remove("C1", "L1", "lecture") == "removed"
        remove.assert_called_once_with(
            "C1", "L1", "lecture", ["source_audio.m4a", "audio.mp3"]
        )


class TestArrival:
    @pytest.mark.parametrize(("mode", "depth"), [("audio", "audio"), ("full", "full")])
    def test_arrival_applies_auto_run(self, monkeypatch, clean_queue, mode, depth):
        monkeypatch.setenv("AUTO_RUN", mode)

        async def go():
            with (
                patch.object(runner, "run_all"),
                patch.object(runner.db_client, "notify"),
            ):
                assert runner.enqueue_arrival("C1", "L1", "recitation") == "queued"
            await asyncio.sleep(0)

        asyncio.run(go())
        assert run_state.queue == [
            run_state.QueueEntry("C1", "L1", "recitation", depth)
        ]

    def test_audio_depth_runs_prepare_only(self, clean_queue):
        entry = run_state.QueueEntry("C1", "L1", "lecture", "audio")
        run_state.queue.append(entry)
        run = Mock()

        async def fake_run_step(*a, **k):
            run(*a)

        files = _with_source(_files())
        with (
            patch.object(step_rules, "fetch_files", return_value=files),
            patch.object(runner, "run_step", fake_run_step),
        ):
            asyncio.run(runner._run_entry(entry))
        run.assert_called_once_with("C1", "L1", "lecture", "prepare")


class TestExecPrepare:
    def test_missing_original_is_a_missing_prerequisite(self):
        r = executors._exec_prepare("C1", "L1", "lecture")
        assert r["code"] == "missing_prerequisite"
        assert r["params"] == {"file": "source_audio", "step": "prepare"}

    def test_encodes_the_original_in_place_and_uploads_audio_mp3(self, tmp_path):
        src = tmp_path / "source_audio.mp3"
        src.write_bytes(b"orig")
        uploaded = {}
        seen = {}

        def fake_prepare(source, out):
            seen["source"] = source
            Path(out).write_bytes(b"mp3")

        with (
            patch.object(
                runner.db_client,
                "get_source_audio",
                return_value={"path": src, "ext": "mp3"},
            ),
            patch.object(executors, "prepare_audio", fake_prepare),
            patch.object(
                runner.db_client,
                "upload_file",
                lambda c, lc, k, n, p: uploaded.update({n: p.read_bytes()}),
            ),
        ):
            assert executors._exec_prepare("C1", "L1", "lecture") == {"status": "done"}
        assert seen["source"] == str(src)  # an mp3 original is re-encoded too
        assert uploaded == {"audio.mp3": b"mp3"}

    def test_empty_original_is_refused(self, tmp_path):
        src = tmp_path / "source_audio.wav"
        src.write_bytes(b"")
        with patch.object(
            runner.db_client,
            "get_source_audio",
            return_value={"path": src, "ext": "wav"},
        ):
            r = executors._exec_prepare("C1", "L1", "lecture")
        assert r["code"] == "empty_file"
        assert r["params"] == {"file": "source_audio"}


class TestPrepareAudioCodes:
    @pytest.mark.parametrize(
        ("stderr", "code"),
        [
            (b"Output file does not contain any stream\n", "source_has_no_audio"),
            (
                b"x.m4a: Invalid data found when processing input\n",
                "prepare_audio_failed",
            ),
        ],
    )
    def test_ffmpeg_failures_are_coded(self, tmp_path, stderr, code):
        src = tmp_path / "source_audio.m4a"
        src.write_bytes(b"x")
        result = subprocess.CompletedProcess([], 1, stderr=stderr)
        with patch("subprocess.run", return_value=result):
            with pytest.raises(RuntimeError) as e:
                prepare_audio(str(src), str(tmp_path / "audio.mp3"))
        assert e.value.code == code
        assert e.value.params == {"detail": stderr.decode().strip()}

    def test_timing_is_recorded_under_its_own_key(self, tmp_path):
        import sqlite3

        import timing

        src = tmp_path / "source_audio.m4a"
        src.write_bytes(b"x")
        ok = subprocess.CompletedProcess([], 0, stderr=b"")
        with patch("subprocess.run", return_value=ok) as run:
            prepare_audio(str(src), str(tmp_path / "audio.mp3"))
        args = run.call_args.args[0]
        assert ["-ar", "16000", "-ac", "1", "-b:a", "32k"] == args[
            args.index("-ar") : args.index("-ar") + 6
        ]
        rows = (
            sqlite3.connect(timing.DB_PATH)
            .execute("SELECT operation FROM timing")
            .fetchall()
        )
        assert rows == [("prepare",)]
