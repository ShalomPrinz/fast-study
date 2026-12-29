import asyncio
import sys
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

from pipeline import (
    assignment_docs,
    auto_remove,
    executors,
    lecture_run,
    run_state,
    runner,
    step_rules,
)
from pipeline import status as pipeline_status
from services.job_engine import error_record


def _files(**existing) -> dict:
    """Build a {filename: {exists: bool}} mapping. Pass kwargs like video=True."""
    name_map = {
        "video": "video.mp4",
        "audio": "audio.mp3",
        "transcript": "transcript.txt",
        "summary": "summary.md",
        "pdf": "summary.pdf",
        "drive": "drive_url.txt",
    }
    return {
        fname: {"exists": existing.get(short, False)}
        for short, fname in name_map.items()
    }


# Every case below describes the full five-step order; TestDriveDisabled owns the other one.
@pytest.fixture(autouse=True)
def _drive_on(monkeypatch):
    monkeypatch.setenv("DRIVE_ENABLED", "true")


class TestDriveDisabled:
    """With DRIVE_ENABLED off a lecture is complete at summary.pdf — otherwise it stays
    pending forever and the runner loops on it."""

    @pytest.fixture(autouse=True)
    def _drive_off(self, monkeypatch):
        monkeypatch.setenv("DRIVE_ENABLED", "false")

    def test_enabled_steps_drops_drive(self):
        assert step_rules.enabled_steps() == ["audio", "transcribe", "summarize", "pdf"]
        assert step_rules.final_output() == "summary.pdf"

    def test_next_step_pdf_present_returns_none(self):
        files = _files(video=True, audio=True, transcript=True, summary=True, pdf=True)
        assert step_rules.next_step(files) is None

    def test_next_step_still_advances_to_pdf(self):
        files = _files(video=True, audio=True, transcript=True, summary=True)
        assert step_rules.next_step(files) == "pdf"

    def test_lecture_with_pdf_is_not_pending(self):
        files = _files(video=True, audio=True, transcript=True, summary=True, pdf=True)
        assert step_rules.lecture_pending(files) is False
        assert step_rules.lecture_pending(_files(video=True, summary=True)) is True


def test_enabled_steps_includes_drive_when_on():
    assert step_rules.enabled_steps() == step_rules.STEP_ORDER
    assert step_rules.final_output() == "drive_url.txt"


# ---- next_step ----


def test_next_step_drive_present_returns_none():
    assert (
        step_rules.next_step(
            _files(
                video=True,
                audio=True,
                transcript=True,
                summary=True,
                pdf=True,
                drive=True,
            )
        )
        is None
    )


def test_next_step_audio_present_transcript_missing_returns_transcribe():
    assert step_rules.next_step(_files(video=True, audio=True)) == "transcribe"


def test_next_step_only_video_returns_audio():
    assert step_rules.next_step(_files(video=True)) == "audio"


def test_next_step_summary_present_pdf_missing_returns_pdf():
    assert (
        step_rules.next_step(
            _files(video=True, audio=True, transcript=True, summary=True)
        )
        == "pdf"
    )


def test_next_step_pdf_present_drive_missing_returns_drive():
    assert (
        step_rules.next_step(
            _files(video=True, audio=True, transcript=True, summary=True, pdf=True)
        )
        == "drive"
    )


def test_next_step_materials_only_skips_audio_and_transcribe():
    assert step_rules.next_step(_files(), materials_only=True) == "summarize"
    assert step_rules.next_step(_files(summary=True), materials_only=True) == "pdf"
    assert step_rules.next_step(_files(summary=True, pdf=True), True) == "drive"
    assert (
        step_rules.next_step(_files(summary=True, pdf=True, drive=True), True) is None
    )


def test_next_step_without_the_flag_still_starts_at_audio():
    assert step_rules.next_step(_files()) == "audio"
    assert step_rules.next_step(_files(summary=True)) == "audio"


def test_is_materials_only():
    pdf = [{"name": "material.pdf", "size": 3}]
    assert step_rules.is_materials_only(_files(), pdf) is True
    assert step_rules.is_materials_only(_files(video=True), pdf) is False
    assert step_rules.is_materials_only(_files(), []) is False
    # Audio with no video is still transcribed, never summarized from the PDFs alone.
    assert step_rules.is_materials_only(_files(audio=True), pdf) is False


def test_next_step_on_audio_only_lecture_with_materials_is_transcribe():
    files = _files(audio=True)
    pdf = [{"name": "material.pdf", "size": 3}]
    assert (
        step_rules.next_step(files, step_rules.is_materials_only(files, pdf))
        == "transcribe"
    )


# ---- scan_pending ----


def test_scan_pending_filters_no_video_and_finished():
    tree = [
        {
            "name": "C1",
            "lectures": [
                {"name": "L_done", "files": _files(video=True, drive=True)},
                {"name": "L_pending", "files": _files(video=True, audio=True)},
                {"name": "L_no_video", "files": _files()},
            ],
            "recitations": [
                {"name": "R_pending", "files": _files(video=True)},
                {"name": "R_done", "files": _files(video=True, drive=True)},
            ],
        }
    ]
    with patch.object(runner.db_client, "get_tree", return_value=tree):
        result = asyncio.run(step_rules.scan_pending())
    assert ("C1", "L_pending", "lecture") in result
    assert ("C1", "R_pending", "recitation") in result
    assert ("C1", "L_done", "lecture") not in result
    assert ("C1", "L_no_video", "lecture") not in result
    assert ("C1", "R_done", "recitation") not in result
    assert len(result) == 2


def test_scan_pending_ignores_materials_only_lectures():
    """Materials-only summarize is manual: no automatic trigger ever picks one up."""
    tree = [
        {
            "name": "C1",
            "lectures": [
                {
                    "name": "L_slides",
                    "files": _files(),
                    "materials": [{"name": "material.pdf", "size": 3}],
                }
            ],
            "recitations": [],
        }
    ]
    with (
        patch.object(runner.db_client, "get_tree", return_value=tree),
        patch.object(runner.db_client, "list_materials") as list_materials,
    ):
        assert asyncio.run(step_rules.scan_pending()) == []
    list_materials.assert_not_called()


# ---- empty-file guard ----


def test_require_nonempty_raises_on_empty():
    with pytest.raises(RuntimeError, match="is empty"):
        executors.require_nonempty("summary.md", b"")


def test_require_nonempty_allows_content():
    executors.require_nonempty("summary.md", b"x")  # no raise


def test_require_nonempty_appends_known_cause():
    """For a known file, the message borrows EMPTY_FILE_ISSUES for the 'why'
    (no exception was raised by the failing tool to derive it from)."""
    with pytest.raises(
        RuntimeError, match="summary.md is empty — Gemini returned no text"
    ):
        executors.require_nonempty("summary.md", b"")


def test_require_nonempty_unknown_file_is_generic():
    """An unmapped filename gets the bare 'is empty' with no trailing hint."""
    with pytest.raises(RuntimeError) as exc:
        executors.require_nonempty("mystery.bin", b"")
    assert str(exc.value) == "mystery.bin is empty"


def test_require_nonempty_carries_only_the_filename():
    """One code for all six files: the hint is a sentence fragment and stays in the prose,
    so a renderer keys its own clause off `file` instead."""

    with pytest.raises(executors.CodedError) as exc:
        executors.require_nonempty("summary.md", b"")
    assert exc.value.code == "empty_file"
    assert exc.value.params == {"file": "summary.md"}


def test_every_step_guard_names_the_file_and_its_producing_step():
    """The five guards collapse into one code; `step` is the machine id the producing step
    goes by, never the label the English sentence carries."""

    guards = {
        "audio": ("video.mp4", "download"),
        "transcribe": ("audio.mp3", "audio"),
        "summarize": ("transcript.txt", "transcribe"),
        "pdf": ("summary.md", "summarize"),
        "drive": ("summary.pdf", "pdf"),
    }
    with (
        patch.object(runner.db_client, "file_exists", return_value=False),
        patch.object(runner.db_client, "list_materials", return_value=[]),
    ):
        for step, (file, producer) in guards.items():
            result = executors.execute_step("C1", "L1", "lecture", step)
            assert result["status"] == "error"
            assert result["code"] == "missing_prerequisite"
            assert result["params"] == {"file": file, "step": producer}


def test_db_workspace_rejects_empty_upload():
    """Output side: the shared upload path (audio/pdf/drive) must refuse a 0-byte
    output and never write it to the database service."""
    with patch.object(runner.db_client, "put_file_bytes") as put:
        with pytest.raises(RuntimeError, match="is empty"):
            with executors._db_workspace(
                "C1", "L1", "lecture", upload=["audio.mp3"]
            ) as ws:
                ws["audio.mp3"].write_bytes(b"")
    put.assert_not_called()


def test_audio_reads_the_video_in_place_and_never_downloads_it(tmp_path):
    video = tmp_path / "video.mp4"
    video.write_bytes(b"v")

    def fake_strip(src, dst):
        assert src == str(video)
        Path(dst).write_bytes(b"mp3")

    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "get_video_path", return_value=video),
        patch.object(runner.db_client, "get_file_bytes") as get_bytes,
        patch.object(runner.db_client, "put_file_bytes") as put,
        patch.object(executors, "strip_audio", side_effect=fake_strip),
    ):
        result = executors._exec_audio("C1", "L1", "lecture")
    assert result == {"status": "done"}
    get_bytes.assert_not_called()
    assert put.call_args.args[3:] == ("audio.mp3", b"mp3")


def test_audio_video_vanishing_after_the_check_is_a_clean_step_error():
    gone = runner.db_client.DbClientError(
        "gone", "file_not_found", file="video.mp4", course="C1", lecture="L1"
    )
    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "get_video_path", side_effect=gone),
        patch.object(runner.db_client, "put_file_bytes") as put,
    ):
        result = executors._exec_audio("C1", "L1", "lecture")
    assert (result["status"], result["code"]) == ("error", "file_not_found")
    put.assert_not_called()


def test_audio_rejects_an_empty_video(tmp_path):
    video = tmp_path / "video.mp4"
    video.write_bytes(b"")
    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "get_video_path", return_value=video),
        patch.object(executors, "strip_audio") as strip,
    ):
        result = executors._exec_audio("C1", "L1", "lecture")
    assert result["code"] == "empty_file"
    strip.assert_not_called()


def test_db_workspace_allows_nonempty_upload():
    with patch.object(runner.db_client, "put_file_bytes") as put:
        with executors._db_workspace("C1", "L1", "lecture", upload=["audio.mp3"]) as ws:
            ws["audio.mp3"].write_bytes(b"data")
    put.assert_called_once()


def test_db_workspace_streams_both_ways_without_bytes_helpers(tmp_path):
    def download(c, lec, k, name, dest):
        dest.write_bytes(b"in")
        return 2

    with (
        patch.object(runner.db_client, "download_file", side_effect=download) as dl,
        patch.object(runner.db_client, "upload_file") as up,
        patch.object(runner.db_client, "get_file_bytes") as get_bytes,
        patch.object(runner.db_client, "put_file_bytes") as put_bytes,
    ):
        with executors._db_workspace(
            "C1", "L1", "lecture", download=["audio.mp3"], upload=["out.bin"]
        ) as ws:
            assert ws["audio.mp3"].read_bytes() == b"in"
            ws["out.bin"].write_bytes(b"out")
    assert dl.call_args.args[3] == "audio.mp3"
    assert up.call_args.args[3:] == ("out.bin", ws["out.bin"])
    get_bytes.assert_not_called()
    put_bytes.assert_not_called()


def test_transcribe_streams_audio_and_restores_its_mtime():
    seen = {}

    def download(c, lec, k, name, dest):
        dest.write_bytes(b"audio")
        return 5

    def transcribe(path):
        seen["mtime"] = int(Path(path).stat().st_mtime)
        return "text"

    meta = b'{"audio_mtime": 1000000000}'
    with (
        patch.object(
            runner.db_client,
            "file_exists",
            side_effect=lambda c, lec, k, n: (
                n != "partial.txt" and n != executors.PARTIAL_TXT
            ),
        ),
        patch.object(runner.db_client, "download_file", side_effect=download),
        patch.object(runner.db_client, "get_file_bytes", return_value=meta),
        patch.object(executors, "transcribe_audio", side_effect=transcribe),
        patch.object(runner.db_client, "put_file_bytes"),
        patch.object(runner.db_client, "delete_file"),
    ):
        result = executors._exec_transcribe("C1", "L1", "lecture")
    assert result == {"status": "done"}
    assert seen["mtime"] == 1000000000


def test_db_workspace_rejects_empty_download():
    """Input side: a 0-byte prerequisite halts the step before it runs, so the
    body of the `with` never executes."""
    entered = {"yes": False}
    with patch.object(runner.db_client, "get_file_bytes", return_value=b""):
        with pytest.raises(RuntimeError, match="transcript.txt is empty"):
            with executors._db_workspace(
                "C1", "L1", "lecture", download=["transcript.txt"]
            ):
                entered["yes"] = True
    assert entered["yes"] is False


def test_exec_transcribe_rejects_empty_transcript():
    """An empty Whisper result must halt the step, not write a 0-byte transcript."""
    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"audio"),
        patch.object(executors, "transcribe_audio", return_value=""),
        patch.object(runner.db_client, "put_file_bytes") as put,
    ):
        result = executors._exec_transcribe("C1", "L1", "lecture")
    assert result["status"] == "error"
    assert "transcript.txt is empty" in result["message"]
    # transcript.txt must never be written; only partial files may be touched.
    assert all(c.args[3] != "transcript.txt" for c in put.call_args_list)


def test_exec_summarize_rejects_empty_summary():
    """Output guard: an empty Gemini response is rejected with its known cause,
    and no 0-byte summary.md is written."""

    def _exists(course, lecture, kind, name):
        return name == "transcript.txt"  # transcript present, material absent

    with (
        patch.object(runner.db_client, "file_exists", side_effect=_exists),
        patch.object(runner.db_client, "list_materials", return_value=[]),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"transcript"),
        patch.object(executors, "summarize", return_value=""),
        patch.object(runner.db_client, "put_summary") as put_summary,
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    assert result["status"] == "error"
    assert "summary.md is empty — Gemini returned no text" in result["message"]
    put_summary.assert_not_called()


# ---- summarize: material PDFs ----


def _run_exec_summarize_with_materials(contents: dict[str, bytes]) -> tuple[dict, dict]:
    """Run _exec_summarize against a fake material listing ({name: bytes}, listing order),
    capturing what reached summarize()."""
    seen: dict = {}

    def _fake_summarize(transcript_path, material_paths, *_a, **_k):
        seen["names"] = [p.name for p in material_paths]
        seen["bytes"] = [p.read_bytes() for p in material_paths]
        seen["dir"] = transcript_path.parent
        return "# summary"

    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(
            runner.db_client,
            "list_materials",
            return_value=[{"name": n, "size": len(b)} for n, b in contents.items()],
        ),
        patch.object(
            runner.db_client,
            "get_file_bytes",
            side_effect=lambda c, l, k, name: contents.get(name, b"transcript"),
        ),
        patch.object(executors, "summarize", side_effect=_fake_summarize),
        patch.object(runner.db_client, "put_summary"),
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    return result, seen


def test_exec_summarize_writes_its_output_as_a_fresh_summary():
    """New AI output must drop the old revert snapshot, or Restore original brings back a
    previous summary (even a different video's) instead of this one."""

    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "list_materials", return_value=[]),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"transcript"),
        patch.object(executors, "summarize", return_value="# new"),
        patch.object(runner.db_client, "put_summary") as put_summary,
    ):
        executors._exec_summarize("C1", "L1", "lecture")
    put_summary.assert_called_once_with("C1", "L1", "lecture", "# new", fresh=True)


def test_exec_summarize_no_materials():
    result, seen = _run_exec_summarize_with_materials({})
    assert result == {"status": "done", "usedMaterial": False}
    assert seen["names"] == []


def test_exec_summarize_single_material():
    result, seen = _run_exec_summarize_with_materials({"material.pdf": b"%PDF-a"})
    assert result == {"status": "done", "usedMaterial": True}
    assert seen["names"] == ["material.pdf"]
    assert seen["bytes"] == [b"%PDF-a"]


def test_exec_summarize_several_materials():
    """Every listed material is downloaded and handed to Gemini, in listing order."""
    result, seen = _run_exec_summarize_with_materials(
        {
            "material.pdf": b"%PDF-a",
            "material.2.pdf": b"%PDF-b",
            "material.3.pdf": b"%PDF-c",
        }
    )
    assert result == {"status": "done", "usedMaterial": True}
    assert seen["names"] == ["material.pdf", "material.2.pdf", "material.3.pdf"]
    assert seen["bytes"] == [b"%PDF-a", b"%PDF-b", b"%PDF-c"]


def test_exec_summarize_skips_empty_material():
    """An empty material is dropped, not fatal — the rest still reach Gemini."""
    result, seen = _run_exec_summarize_with_materials(
        {"material.pdf": b"", "material.2.pdf": b"%PDF-b"}
    )
    assert result == {"status": "done", "usedMaterial": True}
    assert seen["names"] == ["material.2.pdf"]


def test_exec_summarize_all_materials_empty_runs_transcript_only():
    result, seen = _run_exec_summarize_with_materials(
        {"material.pdf": b"", "material.2.pdf": b""}
    )
    assert result == {"status": "done", "usedMaterial": False}
    assert seen["names"] == []


def test_exec_summarize_records_attached_names_including_skipped(put_materials):
    """The record is the attached selection: an empty or text-less one still counts, an
    unattached or unsupported one does not."""
    contents = {
        "a.pdf": b"%PDF-a",
        "empty.pdf": b"",
        "off.pdf": b"%PDF-off",
        "notes.zip": b"zip",
    }
    listing = [
        {"name": n, "size": len(b), **({"attach": False} if n == "off.pdf" else {})}
        for n, b in contents.items()
    ]
    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "list_materials", return_value=listing),
        patch.object(
            runner.db_client,
            "get_file_bytes",
            side_effect=lambda c, l, k, name: contents.get(name, b"transcript"),
        ),
        patch.object(executors, "summarize", return_value="# s"),
        patch.object(runner.db_client, "put_summary"),
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    assert result == {"status": "done", "usedMaterial": True}
    put_materials.assert_called_once_with(
        "C1", "L1", "lecture", ["a.pdf", "empty.pdf"], []
    )


def test_exec_summarize_records_textless_office_file(put_materials):
    contents = {"a.pdf": b"%PDF-a", "blank.docx": b"not a zip"}
    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(
            runner.db_client,
            "list_materials",
            return_value=[{"name": n, "size": len(b)} for n, b in contents.items()],
        ),
        patch.object(
            runner.db_client,
            "get_file_bytes",
            side_effect=lambda c, l, k, name: contents.get(name, b"transcript"),
        ),
        patch.object(executors, "summarize", return_value="# s"),
        patch.object(runner.db_client, "put_summary"),
    ):
        executors._exec_summarize("C1", "L1", "lecture")
    put_materials.assert_called_once_with(
        "C1", "L1", "lecture", ["a.pdf", "blank.docx"], []
    )


# ---- summarize: materials-only (no video) ----


def _run_exec_summarize_no_transcript(
    *, video: bool, contents: dict[str, bytes]
) -> tuple[dict, Mock, Mock, Mock]:
    """Run _exec_summarize with no transcript.txt, `video` deciding video.mp4, and a material
    listing ({name: bytes}); returns the result and the summarize/summarize_materials/put mocks."""

    seen: dict = {}

    def _fake_materials(paths, *_a, **_k):
        seen["names"] = [p.name for p in paths]
        seen["bytes"] = [p.read_bytes() for p in paths]
        return "# from slides"

    with (
        patch.object(
            runner.db_client,
            "file_exists",
            side_effect=lambda c, l, k, name: video and name == "video.mp4",
        ),
        patch.object(
            runner.db_client,
            "list_materials",
            return_value=[{"name": n, "size": len(b)} for n, b in contents.items()],
        ),
        patch.object(
            runner.db_client,
            "get_file_bytes",
            side_effect=lambda c, l, k, name: contents[name],
        ),
        patch.object(executors, "summarize") as transcript_summarize,
        patch.object(
            executors, "summarize_materials", side_effect=_fake_materials
        ) as materials_summarize,
        patch.object(runner.db_client, "put_summary") as put_summary,
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    materials_summarize.seen = seen
    return result, transcript_summarize, materials_summarize, put_summary


def test_exec_summarize_materials_only_summarizes_the_pdfs():
    result, transcript_summarize, materials_summarize, put_summary = (
        _run_exec_summarize_no_transcript(
            video=False, contents={"material.pdf": b"%PDF-a", "material.2.pdf": b""}
        )
    )
    assert result == {"status": "done", "usedMaterial": True}
    assert materials_summarize.seen == {"names": ["material.pdf"], "bytes": [b"%PDF-a"]}
    transcript_summarize.assert_not_called()
    put_summary.assert_called_once_with(
        "C1", "L1", "lecture", "# from slides", fresh=True
    )


def test_exec_summarize_with_a_video_still_needs_the_transcript():
    result, _, materials_summarize, put_summary = _run_exec_summarize_no_transcript(
        video=True, contents={"material.pdf": b"%PDF-a"}
    )
    assert result["code"] == "missing_prerequisite"
    assert result["params"] == {"file": "transcript.txt", "step": "transcribe"}
    materials_summarize.assert_not_called()
    put_summary.assert_not_called()


def test_exec_summarize_with_no_video_and_no_materials_needs_the_transcript():
    result, _, materials_summarize, _ = _run_exec_summarize_no_transcript(
        video=False, contents={}
    )
    assert result["code"] == "missing_prerequisite"
    materials_summarize.assert_not_called()


def test_exec_summarize_materials_all_empty_is_materials_empty():
    result, _, materials_summarize, put_summary = _run_exec_summarize_no_transcript(
        video=False, contents={"material.pdf": b"", "material.2.pdf": b""}
    )
    assert result["status"] == "error"
    assert (result["code"], result["params"]) == ("materials_empty", {})
    materials_summarize.assert_not_called()
    put_summary.assert_not_called()


def test_exec_summarize_with_audio_but_no_transcript_never_lists_materials():
    with (
        patch.object(
            runner.db_client,
            "file_exists",
            side_effect=lambda c, l, k, name: name == "audio.mp3",
        ),
        patch.object(runner.db_client, "list_materials") as list_materials,
        patch.object(runner.db_client, "put_summary") as put_summary,
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    assert result["code"] == "missing_prerequisite"
    assert result["params"] == {"file": "transcript.txt", "step": "transcribe"}
    list_materials.assert_not_called()
    put_summary.assert_not_called()


def test_a_video_arriving_mid_materials_summarize_discards_the_summary():
    """The upload wiped derived files mid-call; writing now would leave a PDF-only summary.md
    that next_step treats as the video's, so the transcript would never be summarized."""
    video_checks = iter(
        [False, True]
    )  # absent at the start, present after Gemini returns

    def _exists(course, lecture, kind, name):
        return name == "video.mp4" and next(video_checks)

    with (
        patch.object(runner.db_client, "file_exists", side_effect=_exists),
        patch.object(
            runner.db_client, "list_materials", return_value=[{"name": "m.pdf"}]
        ),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"%PDF"),
        patch.object(executors, "summarize_materials", return_value="# stale"),
        patch.object(runner.db_client, "put_summary") as put_summary,
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    assert result["status"] == "error"
    assert result["code"] == "missing_prerequisite"
    assert result["params"] == {"file": "transcript.txt", "step": "transcribe"}
    put_summary.assert_not_called()


def test_exec_summarize_materials_only_rejects_an_empty_summary():
    with (
        patch.object(runner.db_client, "file_exists", return_value=False),
        patch.object(
            runner.db_client, "list_materials", return_value=[{"name": "m.pdf"}]
        ),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"%PDF"),
        patch.object(executors, "summarize_materials", return_value=""),
        patch.object(runner.db_client, "put_summary") as put_summary,
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    assert (result["code"], result["params"]) == ("empty_file", {"file": "summary.md"})
    put_summary.assert_not_called()


def test_a_materials_only_pipeline_runs_summarize_pdf_drive():
    """No video plus materials: /pipeline skips audio and transcribe and ends at drive."""
    states = [
        _files(),
        _files(summary=True),
        _files(summary=True, pdf=True),
        _files(summary=True, pdf=True, drive=True),
    ]
    steps: list[str] = []

    async def fake_fetch(course, lecture, kind):
        return states[len(steps)]

    async def fake_call(course, lecture, kind, step, **_opts):
        steps.append(step)
        return {"status": "done"}

    with (
        patch.object(step_rules, "fetch_files", fake_fetch),
        patch.object(lecture_run, "_call_step", fake_call),
        patch.object(
            runner.db_client, "list_materials", return_value=[{"name": "m.pdf"}]
        ),
        patch.object(runner.db_client, "notify"),
    ):
        asyncio.run(lecture_run.run_pipeline_for("C1", "L1", "lecture"))
    assert steps == ["summarize", "pdf", "drive"]


def test_a_pipeline_with_a_video_never_lists_materials():
    with (
        patch.object(step_rules, "fetch_files", AsyncMock(return_value=_STATES[-1])),
        patch.object(runner.db_client, "list_materials") as list_materials,
        patch.object(runner.db_client, "notify"),
    ):
        asyncio.run(lecture_run.run_pipeline_for("C1", "L1", "lecture"))
    list_materials.assert_not_called()


# ---- transcribe partial persistence ----


def _fake_transcribe_writing_partial(exc):
    """Return a transcribe_audio stand-in that writes partial files into the workspace
    (mimicking chunks completed this run) and then raises `exc`."""

    def _fake(audio_path):
        d = Path(audio_path).parent
        (d / executors.PARTIAL_TXT).write_text("chunk 1 text\n\n")
        (d / executors.PARTIAL_META).write_text(
            '{"completed_chunks": 1, "total_chunks": 9}'
        )
        raise exc

    return _fake


def test_exec_transcribe_persists_partial_on_generic_error():
    """A non-rate-limit failure (e.g. Groq HTTP 500 after the SDK's own retries) must
    still upload the partial so the next attempt resumes instead of restarting at 0."""
    puts: list[str] = []

    def _exists(course, lecture, kind, name):
        return name == "audio.mp3"  # only audio present; no prior partial to restore

    with (
        patch.object(runner.db_client, "file_exists", side_effect=_exists),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"audio-bytes"),
        patch.object(
            runner.db_client,
            "put_file_bytes",
            side_effect=lambda c, l, k, n, d: puts.append(n),
        ),
        patch.object(
            executors,
            "transcribe_audio",
            side_effect=_fake_transcribe_writing_partial(
                RuntimeError("Internal Server Error")
            ),
        ),
    ):
        result = executors._exec_transcribe("C1", "L1", "lecture")

    assert result["status"] == "error"
    assert "Internal Server Error" in result["message"]
    assert executors.PARTIAL_TXT in puts and executors.PARTIAL_META in puts
    assert (
        "transcript.txt" not in puts
    )  # a failed run must never write the final transcript


def test_exec_transcribe_rate_limit_is_a_flagged_error_keeping_the_partial():
    """A Groq 429 is a coded error flagged groq_limit; the partial still round-trips."""
    puts: list[str] = []
    err = executors.TranscribeRateLimitError(
        {"message": "slow down", "retry_after_seconds": 750.0}
    )

    def _exists(course, lecture, kind, name):
        return name == "audio.mp3"

    with (
        patch.object(runner.db_client, "file_exists", side_effect=_exists),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"audio-bytes"),
        patch.object(
            runner.db_client,
            "put_file_bytes",
            side_effect=lambda c, l, k, n, d: puts.append(n),
        ),
        patch.object(
            executors,
            "transcribe_audio",
            side_effect=_fake_transcribe_writing_partial(err),
        ),
    ):
        result = executors._exec_transcribe("C1", "L1", "lecture")

    assert result["status"] == "error"
    assert result["groq_limit"] is True
    assert result["code"] == "groq_rate_limited"
    assert result["params"] == {"retry_after_seconds": 750.0}
    assert executors.PARTIAL_TXT in puts and executors.PARTIAL_META in puts


# ---- error is logged, not just stored ----


def test_run_step_logs_error(caplog):
    """An error outcome is logged (not only stored in _errors), so the terminal shows
    the failure instead of a silent jump to the next lecture."""

    async def fake_call(course, lecture, kind, step, **_opts):
        return {"status": "error", "message": "boom"}

    async def go():
        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await lecture_run._run_step_unlocked("C1", "L1", "lecture", "transcribe")

    with caplog.at_level("ERROR", logger="runner"):
        asyncio.run(go())

    skey = run_state.skey("C1", "L1", "lecture")
    stored = run_state.engine.errors.pop(
        skey, None
    )  # capture + clean up module-global state
    assert stored == {
        "step": "transcribe",
        "message": "boom",
        # An executor that named no code folds into the developer-facing catch-all.
        "code": "unknown_error",
        "params": {},
        "provider": None,
        "blocked": False,
    }
    assert any("step transcribe failed" in r.getMessage() for r in caplog.records)


@pytest.mark.parametrize(
    "code, level",
    [
        ("gemini_overloaded", "WARNING"),
        ("gemini_timeout", "WARNING"),
        ("gemini_unreachable", "WARNING"),
        ("drive_unreachable", "WARNING"),
        ("groq_rate_limited", "WARNING"),
        ("groq_unreachable", "WARNING"),
        ("material_too_large", "WARNING"),
        ("drive_upload_failed", "ERROR"),
        ("summarization_failed", "ERROR"),
    ],
)
def test_run_step_keeps_provider_conditions_below_error(caplog, code, level):
    """ERROR logs become Sentry events; a provider's availability logs WARNING instead."""

    async def fake_call(course, lecture, kind, step, **_opts):
        return {"status": "error", "message": "boom", "code": code}

    async def go():
        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await lecture_run._run_step_unlocked("C1", "L1", "lecture", "summarize")

    with caplog.at_level("WARNING", logger="runner"):
        asyncio.run(go())
    run_state.engine.errors.pop(run_state.skey("C1", "L1", "lecture"), None)

    [record] = [r for r in caplog.records if "step summarize failed" in r.getMessage()]
    assert record.levelname == level


@pytest.mark.parametrize(
    "step, file, level",
    [
        ("summarize", "summary.md", "WARNING"),
        ("intuition", "intuition.md", "WARNING"),
        ("solution", "solution.md", "WARNING"),
        ("figures", "summary.md", "ERROR"),
        ("pdf", "summary.md", "ERROR"),
        ("intuition_pdf", "intuition.md", "ERROR"),
        ("audio", "audio.mp3", "ERROR"),
        ("transcript", "transcript.txt", "ERROR"),
        ("summarize", "transcript.txt", "ERROR"),
    ],
)
def test_run_step_empty_file_warns_only_for_the_gemini_write(caplog, step, file, level):
    async def fake_call(course, lecture, kind, step, **_opts):
        return {
            "status": "error",
            "message": "empty",
            "code": "empty_file",
            "params": {"file": file},
        }

    async def go():
        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await lecture_run._run_step_unlocked("C1", "L1", "lecture", step)

    with caplog.at_level("WARNING", logger="runner"):
        asyncio.run(go())
    run_state.engine.errors.pop(run_state.skey("C1", "L1", "lecture"), None)

    [record] = [r for r in caplog.records if f"step {step} failed" in r.getMessage()]
    assert record.levelname == level


# ---- lecture deleted mid-run ----


def test_a_lecture_deleted_mid_step_stops_its_run_with_lecture_not_found():
    """The step's output write is refused because the lecture dir is gone: the run stops
    there with that code rather than re-listing the vanished lecture and running `audio`."""

    fetches: list[int] = []

    async def fake_fetch(course, lecture, kind):
        fetches.append(1)
        return _files(video=True, audio=True, transcript=True, summary=True)

    def fake_render(md_path):
        pdf = Path(md_path).with_suffix(".pdf")
        pdf.write_bytes(b"%PDF")
        return str(pdf), None

    gone = runner.db_client.DbClientError(
        "lecture not found",
        "lecture_not_found",
        course="C1",
        lecture="L1",
    )
    with (
        patch.object(step_rules, "fetch_files", fake_fetch),
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(runner.db_client, "get_summary", return_value="# s"),
        patch.object(executors, "convert_to_pdf", side_effect=fake_render),
        patch.object(runner.db_client, "put_file_bytes", side_effect=gone),
        patch.object(runner.db_client, "delete_file") as delete_file,
        patch.object(executors, "strip_audio") as strip_audio,
        patch.object(runner.db_client, "notify"),
    ):
        asyncio.run(lecture_run.run_pipeline_for("C1", "L1", "lecture"))

    stored = run_state.engine.errors.pop(run_state.skey("C1", "L1", "lecture"))
    assert (stored["step"], stored["code"], stored["params"]) == (
        "pdf",
        "lecture_not_found",
        {"course": "C1", "lecture": "L1"},
    )
    assert fetches == [1]
    strip_audio.assert_not_called()
    delete_file.assert_not_called()


# ---- in-flight across a pipeline's steps ----

_SKEY = run_state.skey("C1", "L1", "lecture")
_STATES = [
    _files(video=True),
    _files(video=True, audio=True),
    _files(video=True, audio=True, transcript=True),
    _files(video=True, audio=True, transcript=True, summary=True, pdf=True, drive=True),
]


def _run_pipeline_observed(results, *, honor_block=False):
    """Run a pipeline over _STATES; return the in-flight step each fetch saw, and notifies."""

    seen: list[str | None] = []

    async def fake_fetch(course, lecture, kind):
        entry = run_state.engine.live.get(_SKEY)
        seen.append(entry and entry["step"])
        return _STATES[len(seen) - 1]

    async def fake_call(course, lecture, kind, step, **_opts):
        result = results.pop(0)
        if isinstance(result, BaseException):
            raise result
        return result

    with (
        patch.object(step_rules, "fetch_files", fake_fetch),
        patch.object(lecture_run, "_call_step", fake_call),
        patch.object(runner.db_client, "notify") as notify,
    ):
        try:
            asyncio.run(
                lecture_run.run_pipeline_for(
                    "C1", "L1", "lecture", honor_block=honor_block
                )
            )
        except RuntimeError:
            pass
        # The last call clears the entry: nothing notifies with it still present after.
        assert _SKEY not in run_state.engine.live
    return seen, notify.call_count


def test_a_pipeline_stays_in_flight_between_steps_and_clears_on_success():
    """The step-end gap where /status read empty is gone: the entry spans every step."""
    done = {"status": "done"}
    seen, _ = _run_pipeline_observed([done, done, done])
    # First fetch precedes any step; every later one sees the previous step still in flight.
    assert seen == [None, "audio", "transcribe", "summarize"]


def test_a_failed_step_clears_in_flight_and_keeps_its_error():
    try:
        seen, _ = _run_pipeline_observed(
            [{"status": "done"}, {"status": "error", "message": "boom"}]
        )
        assert seen == [None, "audio"]
        assert run_state.engine.errors[_SKEY]["message"] == "boom"
    finally:
        run_state.engine.errors.pop(_SKEY, None)


def test_an_exception_mid_step_still_clears_in_flight():
    seen, _ = _run_pipeline_observed([{"status": "done"}, RuntimeError("db down")])
    assert seen == [None, "audio"]


def test_an_early_stop_on_the_quota_block_clears_in_flight():
    run_state.summarize_block = {"message": "q", "params": {}}
    try:
        seen, _ = _run_pipeline_observed(
            [{"status": "done"}, {"status": "done"}], honor_block=True
        )
        assert seen == [None, "audio", "transcribe"]
        assert run_state.engine.errors[_SKEY]["code"] == "gemini_quota_blocked"
    finally:
        run_state.summarize_block = None
        run_state.engine.errors.pop(_SKEY, None)


def test_a_pipeline_with_nothing_to_do_does_not_notify():
    """run_all's per-lecture end stays silent when no step ran (no notify burst)."""
    with (
        patch.object(step_rules, "fetch_files", AsyncMock(return_value=_STATES[-1])),
        patch.object(runner.db_client, "notify") as notify,
    ):
        asyncio.run(lecture_run.run_pipeline_for("C1", "L1", "lecture"))
    notify.assert_not_called()


def test_a_lone_step_clears_in_flight_when_it_ends():
    async def fake_call(course, lecture, kind, step, **_opts):
        assert run_state.engine.live[_SKEY]["step"] == "audio"
        return {"status": "done"}

    with (
        patch.object(lecture_run, "_call_step", fake_call),
        patch.object(runner.db_client, "notify") as notify,
    ):
        asyncio.run(runner.run_step("C1", "L1", "lecture", "audio"))
    assert _SKEY not in run_state.engine.live
    assert notify.call_count == 2  # start, then the clear


# ---- run_all hands in_flight from one lecture to the next ----


def _run_all_observed(plans: dict, *, fetch_error: str | None = None):
    """Run run_all over `plans` (lecture → step results; [] = nothing to do); return the
    lectures in_flight held at each notify."""

    snapshots: list[list[str]] = []
    totals = {lecture: len(results) for lecture, results in plans.items()}

    async def fake_fetch(course, lecture, kind):
        if lecture == fetch_error:
            raise RuntimeError("db down")
        if not plans[lecture]:
            return _STATES[
                -1
            ]  # every planned step ran, or a step error cleared the plan
        return _STATES[totals[lecture] - len(plans[lecture])]

    async def fake_call(course, lecture, kind, step, **_opts):
        result = plans[lecture].pop(0)
        if result["status"] == "error":
            plans[lecture].clear()
        return result

    def record(*_topics):
        snapshots.append(sorted(e["lecture"] for e in run_state.engine.live.values()))

    async def go():
        run_state.queue[:] = [_entry(lecture) for lecture in plans]
        with (
            patch.object(step_rules, "fetch_files", fake_fetch),
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify", record),
        ):
            await runner.run_all()

    asyncio.run(go())
    assert run_state.engine.live == {} and run_state.handover is None
    return snapshots


class TestRunAllHandover:
    """Between two lectures /status shows the finished one until the next one's first step
    start replaces it in one notify, so in_flight never reads empty mid-run."""

    @pytest.fixture(autouse=True)
    def _clean(self, clean_queue):
        yield
        run_state.engine.errors.clear()
        run_state.handover = None

    def test_in_flight_is_never_empty_between_lectures(self):
        done = {"status": "done"}
        snaps = _run_all_observed(
            {"L1": [done, done], "L2": [done], "L3": [done, done]}
        )
        # Every notify but the run's last carries a lecture; each handover swaps in one update.
        assert snaps == [["L1"], ["L1"], ["L2"], ["L3"], ["L3"], []]

    def test_a_no_op_entry_clears_the_held_lecture_once(self):
        done = {"status": "done"}
        snaps = _run_all_observed({"L1": [done], "L2": [], "L3": [], "L4": [done]})
        assert snaps == [["L1"], [], [], ["L4"], []]  # each no-op exit notifies once

    def test_a_step_error_clears_the_lecture_and_notifies(self):
        done, err = {"status": "done"}, {"status": "error", "message": "boom"}
        snaps = _run_all_observed({"L1": [done], "L2": [err], "L3": [done]})
        assert snaps == [["L1"], ["L2"], [], ["L3"], []]
        assert (
            run_state.engine.errors[run_state.skey("C1", "L2", "lecture")]["message"]
            == "boom"
        )

    def test_an_exception_clears_the_held_lecture(self):
        done = {"status": "done"}
        snaps = _run_all_observed({"L1": [done], "L2": [done]}, fetch_error="L2")
        assert snaps == [["L1"], [], []]
        assert run_state.runner_status["last_error"]["code"] == "run_crashed"
        run_state.runner_status["last_error"] = None

    def test_a_lock_held_skip_drops_the_held_lecture_with_tree(self):
        topics, ran = [], []

        async def fake_fetch(course, lecture, kind):
            return _STATES[-1 if ran else 2]  # one summarize step left, then done

        async def fake_call(course, lecture, kind, step, **_opts):
            runner.db_client.put_summary(
                course, lecture, kind, "x"
            )  # writes, no notify
            ran.append(step)
            return {"status": "done"}

        async def go():
            run_state.queue[:] = [_entry("L1"), _entry("L2")]
            with (
                patch.object(step_rules, "fetch_files", fake_fetch),
                patch.object(lecture_run, "_call_step", fake_call),
                patch.object(runner.db_client, "put_summary", lambda *a, **k: None),
                patch.object(run_state, "claim", lambda key: key[1] != "L2"),
                patch.object(runner.db_client, "notify", lambda *t: topics.append(t)),
            ):
                await runner.run_all()

        asyncio.run(go())
        assert topics[-3:-1] == [("runner", "tree")] * 2  # L2's skip carries tree
        assert ("runner",) not in topics

    @pytest.mark.parametrize("next_runs", [True, False])
    def test_a_source_landing_on_the_held_lecture_runs_it_again(
        self, monkeypatch, next_runs
    ):
        monkeypatch.setenv("AUTO_RUN", "full")
        # One summarize step each; L2 may instead have nothing left to do.
        left = {"L1": 1, "L2": int(next_runs)}
        ran, answers, snaps = [], [], []

        async def fake_fetch(course, lecture, kind):
            # L2's first read: L1 is finished, unlocked and still held.
            if lecture == "L2" and not answers:
                assert run_state.handover == run_state.skey("C1", "L1", "lecture")
                left["L1"] = 1  # the new source wiped what L1 had made
                answers.append(runner.enqueue_arrival("C1", "L1", "lecture"))
            return _STATES[2 if left[lecture] else -1]

        async def fake_call(course, lecture, kind, step, **_opts):
            left[lecture] -= 1
            ran.append(lecture)
            return {"status": "done"}

        def record(*_topics):
            status = runner.status.get_status()
            snaps.append(
                (
                    [e["lecture"] for e in status["in_flight"]],
                    [e["lecture"] for e in status["queue"]],
                    status["runner"]["done"],
                    status["runner"]["total"],
                )
            )

        async def go():
            run_state.queue[:] = [_entry("L1"), _entry("L2")]
            with (
                patch.object(step_rules, "fetch_files", fake_fetch),
                patch.object(lecture_run, "_call_step", fake_call),
                patch.object(runner.db_client, "notify", record),
            ):
                await runner.run_all()

        asyncio.run(go())
        assert answers == ["queued"]
        assert ran == (["L1", "L2", "L1"] if next_runs else ["L1", "L1"])
        # The arrival's own ping: L1 both held and queued, and counted again in the total.
        assert snaps[1] == (["L1"], ["L2", "L1"], 1, 3)
        # The next ping drops the held entry: L2's step start, or its no-op exit.
        assert snaps[2] == ((["L2"], ["L1"], 1, 3) if next_runs else ([], ["L1"], 2, 3))
        assert snaps[-1] == ([], [], 3, 3)
        assert run_state.engine.live == {} and run_state.handover is None

    def test_the_last_lecture_is_cleared_at_run_end(self):
        snaps = _run_all_observed({"L1": [{"status": "done"}]})
        assert snaps == [["L1"], []]


# ---- Gemini 429 → step result ----


def _run_exec_summarize(info: dict) -> dict:
    """Run _exec_summarize with the transcript present and Gemini raising a 429."""
    err = executors.GeminiRateLimitError({**info, "message": "quota message"})

    def _exists(course, lecture, kind, name):
        return name == "transcript.txt"  # transcript present, material absent

    with (
        patch.object(runner.db_client, "file_exists", side_effect=_exists),
        patch.object(runner.db_client, "list_materials", return_value=[]),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"transcript"),
        patch.object(runner.db_client, "put_summary") as put_summary,
        patch.object(executors, "summarize", side_effect=err),
    ):
        result = executors._exec_summarize("C1", "L1", "lecture")
    put_summary.assert_not_called()
    return result


def test_exec_summarize_per_minute_quota_is_an_unflagged_error():
    """A per-minute quota stops its lecture like any error but blocks no run."""
    result = _run_exec_summarize({"is_daily": False})
    assert result["status"] == "error"
    assert result["daily_quota"] is False
    assert result["code"] == "gemini_quota_exhausted"
    assert result["params"]["scope"] == "per_minute"


def test_exec_summarize_daily_quota_is_error_not_retried():
    """A daily quota is a plain flagged error — its retryDelay lies, so no retry."""
    result = _run_exec_summarize({"is_daily": True})
    assert result["status"] == "error"
    assert result["daily_quota"] is True
    assert result["message"] == "quota message"
    assert result["code"] == "gemini_quota_exhausted"
    assert result["params"] == {
        "scope": "daily",
        "model": None,
        "limit": None,
        "tier": None,
    }


def test_a_crashed_run_records_a_coded_last_error():
    """A crash is the one failure with no lecture record to hang on, so it rides `last_error`
    — carrying the same {message, code, params} shape as every other channel."""

    async def boom(entry):
        raise RuntimeError("database service is down")

    async def go():
        with (
            patch.object(runner, "_run_entry", boom),
            patch.object(runner.db_client, "notify"),
        ):
            run_state.queue[:] = [run_state.QueueEntry("C1", "L1", "lecture", "full")]
            await runner.run_all()

    try:
        asyncio.run(go())
        assert run_state.runner_status["last_error"] == {
            "message": "C1/L1: database service is down",
            "code": "run_crashed",
            "params": {
                "course": "C1",
                "lecture": "L1",
                "detail": "database service is down",
            },
        }
    finally:
        run_state.runner_status["last_error"] = None
        run_state.queue.clear()


# ---- Groq rate-limit block ----


GROQ_PARAMS = {"retry_after_seconds": 209.5}


def _groq_error_result():
    return {
        "status": "error",
        "message": "rate limit",
        "groq_limit": True,
        "code": "groq_rate_limited",
        "params": GROQ_PARAMS,
    }


def test_groq_limit_blocks_transcribe_for_later_lectures():
    """The first lecture hits Groq; the rest stop before transcribing, marked blocked."""
    steps_run: list[tuple[str, str]] = []

    async def fake_fetch(course, lecture, kind):
        return _files(video=True, audio=True)

    async def fake_call(course, lecture, kind, step, **_opts):
        steps_run.append((lecture, step))
        return _groq_error_result()

    async def go():
        with (
            patch.object(step_rules, "fetch_files", fake_fetch),
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            run_state.queue[:] = [
                run_state.QueueEntry("C1", lecture, "lecture", "full")
                for lecture in ("L1", "L2")
            ]
            await runner.run_all()

    try:
        asyncio.run(go())
        assert steps_run == [("L1", "transcribe")]
        first = run_state.engine.errors[run_state.skey("C1", "L1", "lecture")]
        second = run_state.engine.errors[run_state.skey("C1", "L2", "lecture")]
        assert (first["code"], first["blocked"], first["provider"]) == (
            "groq_rate_limited",
            False,
            "groq",
        )
        assert (second["code"], second["blocked"], second["provider"]) == (
            "groq_rate_limit_blocked",
            True,
            "groq",
        )
        assert second["params"] == GROQ_PARAMS and second["step"] == "transcribe"
        assert run_state.transcribe_block is None  # cleared by run_all's finally
        assert not run_state.engine.locks[
            run_state.lkey("C1", "L1", "lecture")
        ].locked()
    finally:
        run_state.engine.errors.clear()
        run_state.queue.clear()
        run_state.transcribe_block = None


def test_groq_blocked_error_carries_stated_retry_after():
    """The delay Groq stated reaches the blocked lecture's error params unchanged."""
    params = {**GROQ_PARAMS, "retry_after_seconds": 61.25}

    async def fake_fetch(course, lecture, kind):
        return _files(video=True, audio=True)

    async def fake_call(course, lecture, kind, step, **_opts):
        return {**_groq_error_result(), "params": params}

    async def go():
        with (
            patch.object(step_rules, "fetch_files", fake_fetch),
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            run_state.queue[:] = [
                run_state.QueueEntry("C1", lecture, "lecture", "full")
                for lecture in ("L1", "L2")
            ]
            await runner.run_all()

    try:
        asyncio.run(go())
        blocked = run_state.engine.errors[run_state.skey("C1", "L2", "lecture")]
        assert blocked["code"] == "groq_rate_limit_blocked"
        assert blocked["params"]["retry_after_seconds"] == 61.25
    finally:
        run_state.engine.errors.clear()
        run_state.queue.clear()
        run_state.transcribe_block = None


def test_transcribe_start_clears_groq_records_and_lifts_block():
    """Any transcribe attempt drops every Groq record and the run's stop; others stay."""
    run_state.engine.errors.update(
        {
            "hit": error_record(
                "transcribe", "r", code="groq_rate_limited", params=GROQ_PARAMS
            ),
            "stopped": error_record(
                "transcribe",
                "r",
                code="groq_rate_limit_blocked",
                params=GROQ_PARAMS,
                blocked=True,
            ),
            "other": error_record("pdf", "boom", code="pdf_pandoc_failed"),
        }
    )
    run_state.transcribe_block = {"message": "r", "params": GROQ_PARAMS}

    async def fake_call(course, lecture, kind, step, **_opts):
        return {"status": "done"}

    async def go():
        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await runner.run_step("C1", "L9", "lecture", "transcribe")

    try:
        asyncio.run(go())
        assert list(run_state.engine.errors) == ["other"]
        assert run_state.transcribe_block is None
    finally:
        run_state.engine.errors.clear()
        run_state.transcribe_block = None


# ---- Gemini daily-quota block ----


QUOTA_PARAMS = {
    "scope": "daily",
    "model": "gemini-2.5-flash",
    "limit": 20,
    "tier": "free",
}


def _quota_error_result(
    message="Gemini free-tier daily quota reached (20 requests/day) — resets at midnight Pacific",
):
    return {
        "status": "error",
        "message": message,
        "daily_quota": True,
        "code": "gemini_quota_exhausted",
        "params": QUOTA_PARAMS,
    }


def test_daily_quota_error_record():
    """A daily-quota failure is tagged quota/gemini so the UI can say so."""

    async def fake_call(course, lecture, kind, step, **_opts):
        return _quota_error_result("quota msg")

    async def go():
        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await lecture_run._run_step_unlocked("C1", "L1", "lecture", "summarize")

    try:
        asyncio.run(go())
        assert pipeline_status.get_status()["errors"] == {
            run_state.skey("C1", "L1", "lecture"): {
                "step": "summarize",
                "message": "quota msg",
                "code": "gemini_quota_exhausted",
                "params": QUOTA_PARAMS,
                "provider": "gemini",
                "blocked": False,
            }
        }
        assert run_state.summarize_block == {
            "message": "quota msg",
            "params": QUOTA_PARAMS,
        }
    finally:
        run_state.engine.errors.clear()
        run_state.summarize_block = None


def test_daily_quota_blocks_summarize_for_later_lectures(caplog):
    """First lecture calls Gemini and hits the quota; every later lecture stops at
    transcript.txt without calling it, carrying the same quota record, and still
    counts as blocked rather than halted."""
    steps_run: list[tuple[str, str]] = []
    queue = [
        run_state.QueueEntry("C1", lecture, "lecture", "full")
        for lecture in ("L1", "L2", "L3")
    ]

    async def fake_fetch(course, lecture, kind):
        # Everything is transcribed already, so next_step is always summarize
        # until summary.md exists (it never does here).
        return _files(video=True, audio=True, transcript=True)

    async def fake_call(course, lecture, kind, step, **_opts):
        steps_run.append((lecture, step))
        return _quota_error_result()

    async def go():
        with (
            patch.object(step_rules, "fetch_files", fake_fetch),
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
            caplog.at_level("INFO", logger="runner"),
        ):
            run_state.queue[:] = queue
            return await runner.run_all()

    try:
        asyncio.run(go())
        assert steps_run == [("L1", "summarize")], (
            "only the first lecture may call Gemini"
        )
        record = {
            "step": "summarize",
            "message": _quota_error_result()["message"],
            "params": QUOTA_PARAMS,
            "provider": "gemini",
        }
        assert run_state.engine.errors == {
            run_state.skey("C1", lecture, "lecture"): {
                **record,
                # L1 hit the quota; the rest were stopped on it, and say so in the code.
                "code": "gemini_quota_exhausted"
                if lecture == "L1"
                else "gemini_quota_blocked",
                "blocked": lecture != "L1",
            }
            for lecture in ("L1", "L2", "L3")
        }
        assert any(
            "2 stopped on a Gemini daily quota or Groq rate limit" in r.getMessage()
            for r in caplog.records
        )
    finally:
        run_state.engine.errors.clear()
        run_state.queue.clear()
        run_state.summarize_block = None


def test_daily_quota_block_is_cleared_and_bypassed_by_manual_runs():
    """run_all clears the flag in its finally; a manual /pipeline trigger never
    consults it (the user may have swapped keys since)."""
    calls: list[str] = []

    async def fake_fetch(course, lecture, kind):
        return _files(video=True, audio=True, transcript=True)

    async def fake_call(course, lecture, kind, step, **_opts):
        calls.append(step)
        return _quota_error_result()

    async def go():
        with (
            patch.object(step_rules, "fetch_files", fake_fetch),
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            run_state.queue[:] = [run_state.QueueEntry("C1", "L1", "lecture", "full")]
            await runner.run_all()
            assert run_state.summarize_block is None  # cleared by run_all's finally
            # As if a run were still blocked.
            run_state.summarize_block = {"message": "quota", "params": QUOTA_PARAMS}
            await lecture_run.run_pipeline_for("C1", "L2", "lecture")

    try:
        asyncio.run(go())
        assert calls == ["summarize", "summarize"]
    finally:
        run_state.engine.errors.clear()
        run_state.queue.clear()
        run_state.summarize_block = None


def test_summarize_start_clears_quota_records_and_lifts_block():
    """Any summarize attempt drops every lecture's quota record and the run's stop;
    other errors stay."""
    run_state.engine.errors.update(
        {
            "hit": error_record(
                "summarize", "q", code="gemini_quota_exhausted", params=QUOTA_PARAMS
            ),
            "stopped": error_record(
                "summarize",
                "q",
                code="gemini_quota_blocked",
                params=QUOTA_PARAMS,
                blocked=True,
            ),
            "other": error_record("pdf", "boom", code="pdf_pandoc_failed"),
        }
    )
    run_state.summarize_block = {"message": "q", "params": QUOTA_PARAMS}

    async def fake_call(course, lecture, kind, step, **_opts):
        return {"status": "done"}

    async def go():
        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await runner.run_step("C1", "L9", "lecture", "summarize")

    try:
        asyncio.run(go())
        # The sweep tests membership of BOTH quota codes: missing one strands every lecture
        # the run stopped, whose record no later attempt would ever clear.
        assert list(run_state.engine.errors) == ["other"]
        assert run_state.summarize_block is None
    finally:
        run_state.engine.errors.clear()
        run_state.summarize_block = None


def test_manual_summarize_mid_run_lets_queued_lectures_summarize():
    """L1 hits the quota; a manual summarize elsewhere lifts the stop before L2 is
    taken, so L2 and L3 call Gemini instead of being stopped."""
    summarized: set[str] = set()
    calls: list[str] = []
    manual_done = False

    async def fake_fetch(course, lecture, kind):
        nonlocal manual_done
        if lecture == "L2" and not manual_done:
            manual_done = True
            await runner.run_step("C1", "M", "lecture", "summarize")
        done = lecture in summarized
        return _files(
            video=True,
            audio=True,
            transcript=True,
            summary=done,
            pdf=done,
            drive=done,
        )

    async def fake_call(course, lecture, kind, step, **_opts):
        calls.append(lecture)
        if lecture == "L1":
            return _quota_error_result()
        summarized.add(lecture)
        return {"status": "done"}

    async def go():
        with (
            patch.object(step_rules, "fetch_files", fake_fetch),
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            run_state.queue[:] = [
                run_state.QueueEntry("C1", lecture, "lecture", "full")
                for lecture in ("L1", "L2", "L3")
            ]
            await runner.run_all()

    try:
        asyncio.run(go())
        assert calls == ["L1", "M", "L2", "L3"]
        assert (
            run_state.engine.errors == {}
        )  # L1's hit record was cleared by M's attempt
    finally:
        run_state.engine.errors.clear()
        run_state.queue.clear()
        run_state.summarize_block = None


@pytest.fixture
def clean_queue():
    """The queue, the locks and the run flag are module state; every test here mutates them."""

    yield
    run_state.queue.clear()
    run_state.engine.locks.clear()
    run_state.engine.live.clear()
    run_state.runner_status["running"] = False


def _entry(lecture: str, depth: str = "full") -> run_state.QueueEntry:
    return run_state.QueueEntry("C1", lecture, "lecture", depth)


class TestEnqueue:
    """enqueue is the single point of entry: it de-duplicates against everything the runner
    already has in hand, so a repeat trigger can never double-run a lecture."""

    def test_appends_once_and_refuses_a_duplicate(self, clean_queue):
        async def go():
            # Already running, so nothing starts a drain that would empty the queue under us.
            run_state.runner_status["running"] = True
            assert runner.enqueue(_entry("L1")) is True
            assert runner.enqueue(_entry("L1")) is False
            assert runner.enqueue(_entry("L2")) is True

        asyncio.run(go())
        assert run_state.queue == [_entry("L1"), _entry("L2")]

    def test_an_idle_enqueue_resets_the_previous_runs_counters(self, clean_queue):
        run_state.runner_status.update(done=19, total=19, last_error={"code": "x"})

        async def go():
            with patch.object(runner, "run_all", new=AsyncMock()):
                runner.enqueue(_entry("L1"))
                runner.enqueue(_entry("L2"))
                return dict(run_state.runner_status)

        status = asyncio.run(go())
        assert (status["running"], status["done"], status["total"]) == (True, 0, 2)
        assert status["last_error"] is None

    def test_a_full_trigger_deepens_a_queued_audio_entry_in_place(self, clean_queue):
        async def go():
            run_state.runner_status["running"] = True
            assert runner.enqueue(_entry("L1", "audio")) is True
            assert runner.enqueue(_entry("L2", "audio")) is True
            total = run_state.runner_status["total"]
            # Still one entry in its own place, now as deep as the user's Run all asked.
            assert runner.enqueue(_entry("L1", "full")) is True
            assert run_state.runner_status["total"] == total

        asyncio.run(go())
        assert run_state.queue == [_entry("L1", "full"), _entry("L2", "audio")]

    def test_an_audio_trigger_never_cuts_a_queued_full_entry_short(self, clean_queue):
        async def go():
            run_state.runner_status["running"] = True
            runner.enqueue(_entry("L1", "full"))
            assert runner.enqueue(_entry("L1", "audio")) is False

        asyncio.run(go())
        assert run_state.queue == [_entry("L1", "full")]

    def test_refuses_a_lecture_in_flight(self, clean_queue):
        async def go():
            run_state.runner_status["running"] = True
            run_state.engine.live[run_state.skey("C1", "L1", "lecture")] = {
                "step": "audio"
            }
            assert runner.enqueue(_entry("L1")) is False

        asyncio.run(go())
        assert run_state.queue == []

    def test_refuses_a_lecture_a_concurrent_trigger_owns(self, clean_queue):
        async def go():
            run_state.runner_status["running"] = True
            held = run_state.engine.locks.setdefault(
                run_state.lkey("C1", "L1", "lecture"), asyncio.Lock()
            )
            async with held:
                assert runner.enqueue(_entry("L1")) is False
            assert runner.enqueue(_entry("L1")) is True  # released → it queues

        asyncio.run(go())

    def test_starts_the_drain_once_for_a_burst(self, clean_queue):
        """A batch of arrivals in one callback must produce one run_all, not one each."""

        runs: list = []

        async def go():
            with patch.object(runner, "run_all", side_effect=lambda: runs.append(1)):
                for name in ("L1", "L2", "L3"):
                    runner.enqueue(_entry(name))
                await asyncio.sleep(0)  # let any created task start

        asyncio.run(go())
        assert len(runs) == 1
        assert run_state.runner_status["running"] is True


@pytest.mark.parametrize(
    "start",
    [
        lambda: runner.try_run_step("C1", "L2", "lecture", "audio"),
        lambda: runner.try_run_pipeline("C1", "L2", "lecture"),
    ],
    ids=["step", "pipeline"],
)
def test_a_manual_run_pulls_its_lecture_out_of_the_queue(clean_queue, start):
    """A queued lecture the user runs by hand runs now; the queue must not list or re-run it."""

    async def go():
        run_state.queue[:] = [_entry("L1"), _entry("L2"), _entry("L3")]
        with (
            patch.object(runner, "run_step", AsyncMock()),
            patch.object(lecture_run, "run_pipeline_for", AsyncMock()),
        ):
            assert start() == "started"
            await asyncio.sleep(0)

    asyncio.run(go())
    assert run_state.queue == [_entry("L1"), _entry("L3")]


@pytest.mark.parametrize(
    "start",
    [
        lambda: runner.try_run_step("C1", "L1", "lecture", "audio"),
        lambda: runner.try_run_pipeline("C1", "L1", "lecture"),
    ],
    ids=["step", "pipeline"],
)
def test_an_accepted_manual_run_clears_the_old_error_before_it_answers(
    clean_queue, start
):
    """A `/status` served right after the answer must not carry the last run's failure."""

    skey = run_state.skey("C1", "L1", "lecture")

    async def go():
        run_state.engine.errors[skey] = {"step": "audio", "code": "x"}
        with (
            patch.object(runner, "run_step", AsyncMock()),
            patch.object(lecture_run, "run_pipeline_for", AsyncMock()),
        ):
            with patch.object(runner.db_client, "notify") as notify:
                assert start() == "started"
            assert skey not in run_state.engine.errors
            notify.assert_called_once_with("runner")
            await asyncio.sleep(0)

    asyncio.run(go())


class TestMoveToFront:
    """Reordering only: the entry keeps its depth, the queue its length, and only a real move
    pushes a notify."""

    def test_moves_a_queued_lecture_to_index_zero(self, clean_queue):
        run_state.queue[:] = [_entry("L1"), _entry("L2"), _entry("L3", "audio")]
        with patch.object(runner.db_client, "notify") as notify:
            assert runner.move_to_front("C1", "L3", "lecture") == "moved"
        assert run_state.queue == [_entry("L3", "audio"), _entry("L1"), _entry("L2")]
        notify.assert_called_once()

    def test_the_first_entry_is_a_silent_no_op(self, clean_queue):
        run_state.queue[:] = [_entry("L1"), _entry("L2")]
        with patch.object(runner.db_client, "notify") as notify:
            assert runner.move_to_front("C1", "L1", "lecture") == "moved"
        assert run_state.queue == [_entry("L1"), _entry("L2")]
        notify.assert_not_called()

    def test_a_lecture_not_in_the_queue_is_not_queued(self, clean_queue):
        run_state.queue[:] = [_entry("L1")]
        run_state.engine.live[run_state.skey("C1", "L2", "lecture")] = {"step": "audio"}
        with patch.object(runner.db_client, "notify") as notify:
            assert runner.move_to_front("C1", "L2", "lecture") == "not_queued"
            # Same lecture name, other kind: a different queue entry.
            assert runner.move_to_front("C1", "L1", "recitation") == "not_queued"
        assert run_state.queue == [_entry("L1")]
        notify.assert_not_called()


class TestQueueDrain:
    """run_all owns the queue rather than a caller's list, so the run absorbs whatever
    arrives while it is going."""

    def test_a_lecture_enqueued_mid_run_joins_the_same_run(self, clean_queue):
        ran: list[str] = []

        totals: list[int] = []

        async def fake_entry(entry):
            ran.append(entry.lecture)
            if entry.lecture == "L1":
                runner.enqueue(_entry("L3"))
                # Counted on arrival, not only once the running lecture finishes.
                totals.append(run_state.runner_status["total"])
            return False

        async def go():
            run_state.queue[:] = [_entry("L1"), _entry("L2")]
            with (
                patch.object(runner, "_run_entry", fake_entry),
                patch.object(runner.db_client, "notify"),
            ):
                await runner.run_all()

        asyncio.run(go())
        assert ran == ["L1", "L2", "L3"]
        assert totals == [3]
        assert run_state.runner_status["total"] == 3
        assert run_state.runner_status["done"] == 3

    def test_audio_depth_stops_at_audio_mp3(self, clean_queue):
        steps: list[str] = []

        async def go():
            with (
                patch.object(runner.db_client, "file_exists", _disk("video.mp4")),
                patch.object(
                    runner,
                    "run_step",
                    side_effect=lambda c, l, k, step: steps.append(step),
                ),
                patch.object(runner.db_client, "notify"),
            ):
                head = _entry("L1", "audio")
                run_state.queue[:] = [head]
                await runner._run_entry(head)

        asyncio.run(go())
        assert steps == ["audio"]

    def test_a_full_trigger_mid_audio_run_carries_that_lecture_on(self, clean_queue):
        pipeline = AsyncMock(return_value=False)

        async def step(course, lecture, kind, step):
            if lecture == "L3":
                return
            # The step starting takes the entry out of the queue; Run all then finds it in flight.
            skey = run_state.skey(course, lecture, kind)
            run_state.unqueue((course, lecture, kind))
            run_state.engine.live[skey] = {"step": step}
            assert runner.enqueue(_entry(lecture, "full")) is False
            del run_state.engine.live[skey]
            if lecture == "L2":
                run_state.engine.errors[skey] = error_record(step, "boom")

        async def go():
            with (
                patch.object(runner.db_client, "file_exists", _disk("video.mp4")),
                patch.object(runner, "run_step", side_effect=step),
                patch.object(lecture_run, "run_pipeline_for", new=pipeline),
                patch.object(runner.db_client, "notify"),
            ):
                run_state.queue[:] = [_entry(n, "audio") for n in ("L1", "L2", "L3")]
                await runner.run_all()

        try:
            asyncio.run(go())
        finally:
            run_state.engine.errors.clear()
        # L2's audio step failed and nobody asked for L3 in full, so only L1 goes on.
        assert [c.args[1] for c in pipeline.await_args_list] == ["L1"]

    def test_audio_depth_does_nothing_once_audio_exists(self, clean_queue):
        steps: list[str] = []

        async def go():
            with (
                patch.object(runner.db_client, "file_exists", return_value=True),
                patch.object(
                    runner,
                    "run_step",
                    side_effect=lambda c, l, k, step: steps.append(step),
                ),
            ):
                head = _entry("L1", "audio")
                run_state.queue[:] = [head]
                await runner._run_entry(head)

        asyncio.run(go())
        assert steps == []


class TestRunAllSkipsNoLongerPending:
    """A queued lecture with nothing left to run at its turn is skipped quietly; removed and materials count."""

    @pytest.fixture(autouse=True)
    def _clean(self, clean_queue):
        yield
        run_state.engine.errors.clear()
        run_state.handover = None

    def _drain(self, states, removed, caplog, materials=(), depth="full"):
        steps: list[tuple[str, str]] = []

        async def fake_fetch(course, lecture, kind):
            ran = any(done == lecture for done, _ in steps)
            return _STATES[-1] if ran else states[lecture]

        async def fake_call(course, lecture, kind, step, **_opts):
            steps.append((lecture, step))
            return {"status": "done"}

        async def go():
            run_state.queue[:] = [_entry(lecture, depth) for lecture in states]
            with (
                patch.object(step_rules, "fetch_files", fake_fetch),
                patch.object(lecture_run, "_call_step", fake_call),
                patch.object(
                    step_rules,
                    "_apply_tree_node",
                    lambda files, *_a: step_rules._mark_removed(files, removed),
                ),
                patch.object(
                    runner.db_client, "list_materials", return_value=list(materials)
                ),
                patch.object(runner.db_client, "notify"),
            ):
                await runner.run_all()

        with caplog.at_level("INFO"):
            asyncio.run(go())
        return steps

    def test_vanished_video_runs_no_step_and_next_lecture_runs(self, caplog):
        states = {"L1": _files(), "L2": _files(video=True)}
        steps = self._drain(states, [], caplog)
        assert [lecture for lecture, _ in steps if lecture == "L1"] == []
        assert steps and steps[0][0] == "L2"
        assert run_state.engine.errors == {}
        assert not [r for r in caplog.records if r.levelname == "ERROR"]
        assert any(
            "L1" in r.getMessage() and "nothing to run" in r.getMessage()
            for r in caplog.records
            if r.levelname == "INFO"
        )
        assert run_state.runner_status["done"] == 2

    def test_removed_video_still_runs(self, caplog):
        states = {"L1": _files(audio=True)}
        steps = self._drain(states, ["video.mp4"], caplog)
        assert steps and steps[0] == ("L1", "transcribe")
        assert run_state.engine.errors == {}

    def test_materials_only_retry_still_runs_summarize(self, caplog):
        mats = [{"name": "notes.pdf"}]
        with patch.object(step_rules, "attached_materials", lambda m: m):
            steps = self._drain({"L1": _files()}, [], caplog, materials=mats)
        assert steps and steps[0] == ("L1", "summarize")
        assert run_state.engine.errors == {}

    def _run_all_with_check(self, check):
        notify = Mock()

        async def go():
            run_state.queue[:] = [_entry("L1")]
            with (
                patch.object(runner, "_nothing_to_run", check),
                patch.object(
                    lecture_run, "run_pipeline_for", return_value=False
                ) as run,
                patch.object(runner.db_client, "notify", notify),
            ):
                await runner.run_all()
            return run

        return asyncio.run(go()), notify

    def test_arrival_refused_during_the_skip_check_runs_the_entry(self):
        async def check(entry):
            assert (
                runner.enqueue(_entry("L1")) is False
            )  # video landed, refused as queued
            return True, _files()

        run, _ = self._run_all_with_check(check)
        run.assert_called_once()
        assert run_state.queue == []

    def test_skip_unqueues_and_notifies_runner(self):
        async def check(entry):
            return True, _files()

        run, notify = self._run_all_with_check(check)
        run.assert_not_called()
        assert run_state.queue == []
        assert any(c.args[:1] == ("runner",) for c in notify.call_args_list)

    def test_entry_taken_by_a_manual_run_during_the_check_runs_no_step(self):
        async def check(entry):
            run_state.drop_entry(entry)  # try_run_pipeline pulled it out of the queue
            return False, _files(video=True)

        run, _ = self._run_all_with_check(check)
        run.assert_not_called()
        assert run_state.queue == []
        assert run_state.runner_status["done"] == 1

    def test_finished_head_leaves_a_later_same_key_entry(self):
        later = _entry("L1")

        async def go():
            head = _entry("L1")
            run_state.queue[:] = [head, later]
            run_state.drop_entry(head)

        asyncio.run(go())
        assert len(run_state.queue) == 1 and run_state.queue[0] is later


class TestAutoRun:
    """AUTO_RUN is a ceiling on automatic work: it caps a video's arrival,
    and never a run the user asked for."""

    @pytest.fixture(autouse=True)
    def _no_drain(self, clean_queue):
        # Stub the drain so the queue stays inspectable; what is queued is the subject here.
        with patch.object(runner, "run_all"):
            yield

    @pytest.mark.parametrize(
        "mode,expected_status,expected_depth",
        [
            ("full", "queued", "full"),
            ("audio", "queued", "audio"),
            ("", "queued", "full"),  # unset → today's behaviour
            ("nonsense", "queued", "full"),  # unrecognised → the same
        ],
    )
    def test_arrival_queues_at_the_settings_depth(
        self, monkeypatch, mode, expected_status, expected_depth
    ):
        monkeypatch.setenv("AUTO_RUN", mode)

        async def go():
            # enqueue schedules the drain, so it needs a running loop the way its caller has one.
            with patch.object(runner.db_client, "notify"):
                assert runner.enqueue_arrival("C1", "L1", "lecture") == expected_status
            await asyncio.sleep(0)

        asyncio.run(go())
        assert run_state.queue == [_entry("L1", expected_depth)]

    def test_arrival_is_dropped_when_off(self, monkeypatch):
        monkeypatch.setenv("AUTO_RUN", "off")

        async def go():
            assert runner.enqueue_arrival("C1", "L1", "lecture") == "off"

        asyncio.run(go())
        assert run_state.queue == []

    @pytest.mark.parametrize("step", ["summarize", "figures"])
    def test_arrival_when_off_drops_the_old_sources_retry(self, monkeypatch, step):
        monkeypatch.setenv("AUTO_RUN", "off")
        skey = run_state.skey("C1", "L1", "lecture")
        engine = run_state.engine

        async def go():
            engine.errors[skey] = error_record(step, "busy", code="gemini_overloaded")
            engine.schedule_retry(skey)
            handle = engine.retries[skey]["handle"]
            with patch.object(runner.db_client, "notify") as notify:
                assert runner.enqueue_arrival("C1", "L1", "lecture") == "off"
                assert handle.cancelled()
                assert skey not in engine.retries
                assert "retry" not in engine.errors[skey]
                notify.assert_called_once_with("runner")
                # Nothing waits any more, so a second arrival pings nothing.
                runner.enqueue_arrival("C1", "L1", "lecture")
                notify.assert_called_once()

        try:
            asyncio.run(go())
        finally:
            engine.drop_retry(skey)
            engine.errors.pop(skey, None)


# ---- _exec_pdf: the .pdf_warning / .pdf_build.tex dotfiles ----


class _PdfDb:
    """Records the db_client calls _exec_pdf makes around a render."""

    def __init__(self):
        self.puts: list[str] = []
        self.deletes: list[str] = []
        self.notifies = 0
        self.stored: dict[str, bytes] = {}
        self.delete_raises = False

    def install(self, stack, convert):
        stack.enter_context(
            patch.object(runner.db_client, "file_exists", lambda *a: True)
        )
        stack.enter_context(
            patch.object(runner.db_client, "get_summary", lambda *a: "# summary\n")
        )
        stack.enter_context(patch.object(runner.db_client, "put_file_bytes", self._put))
        stack.enter_context(patch.object(runner.db_client, "delete_file", self._delete))
        stack.enter_context(patch.object(runner.db_client, "notify", self._notify))
        stack.enter_context(patch.object(executors, "convert_to_pdf", convert))

    def _put(self, course, lecture, kind, name, data):
        self.puts.append(name)
        self.stored[name] = data

    def _delete(self, course, lecture, kind, name):
        self.deletes.append(name)
        if self.delete_raises:
            raise RuntimeError("database service is down")

    def _notify(self, *_topics):
        self.notifies += 1


def _run_exec_pdf(convert, delete_raises=False) -> tuple[dict, _PdfDb]:
    db = _PdfDb()
    db.delete_raises = delete_raises
    with ExitStack() as stack:
        db.install(stack, convert)
        result = executors._exec_pdf("C1", "L1", "lecture")
    return result, db


def _fake_render(warning=None):
    def convert(md_path):
        out = Path(md_path).with_suffix(".pdf")
        out.write_bytes(b"%PDF-1.4 stub")
        return str(out), warning

    return convert


def test_exec_pdf_writes_warning_and_still_reports_done():
    """A recovered render must not stop the pipeline — drive still has to run."""

    result, db = _run_exec_pdf(_fake_render("LaTeX error: Missing $ inserted (line 7)"))
    assert result == {"status": "done"}
    assert (
        db.stored[executors.PDF_WARNING_FILE]
        == b"LaTeX error: Missing $ inserted (line 7)"
    )
    assert db.notifies == 1


def test_exec_pdf_warning_is_written_after_the_pdf_upload():
    """A warning may never exist without the PDF it describes."""

    _, db = _run_exec_pdf(_fake_render("LaTeX error: boom"))
    assert db.puts == ["summary.pdf", executors.PDF_WARNING_FILE]


def test_exec_pdf_clean_render_clears_both_stale_markers():
    """Neither marker may outlive the build it describes: a .pdf_build.tex kept by an
    EARLIER hard failure would send a later `l.<N>` to the wrong line."""

    result, db = _run_exec_pdf(_fake_render(None))
    assert result == {"status": "done"}
    assert db.deletes == [executors.PDF_WARNING_FILE, executors.PDF_BUILD_TEX_FILE]
    assert executors.PDF_WARNING_FILE not in db.stored
    assert db.notifies == 1


def test_exec_pdf_recovered_render_still_clears_a_stale_build_tex():
    """The warning is kept, but its `l.<N>` indexes THIS build — not the failed one."""

    _, db = _run_exec_pdf(_fake_render("LaTeX error: boom"))
    assert db.deletes == [executors.PDF_BUILD_TEX_FILE]


def test_exec_pdf_hard_failure_stores_the_generated_tex():
    """The `l.<N>` in the message indexes .pdf_build.tex, so it has to be persisted."""

    def convert(md_path):
        raise executors.PdfRenderError(
            "LaTeX error: Undefined control sequence (line 417)",
            "latex_error",
            {
                "message": "Undefined control sequence",
                "line": 417,
                "at": None,
                "more_count": 0,
            },
            tex_source="\\documentclass{article}",
        )

    result, db = _run_exec_pdf(convert)
    assert result["status"] == "error"
    assert db.stored[executors.PDF_BUILD_TEX_FILE] == b"\\documentclass{article}"
    # No PDF was produced, so no warning may be written either.
    assert executors.PDF_WARNING_FILE not in db.stored


def test_exec_pdf_hard_failure_clears_a_stale_warning():
    """Nothing uploads on failure, so an EARLIER recovered render's summary.pdf and its
    warning survive — but the .pdf_build.tex that warning's `l.<N>` indexes is now this
    build's, so the marker has to go."""

    def convert(md_path):
        raise executors.PdfRenderError(
            "LaTeX error: boom (line 9)", "latex_error", tex_source="\\x"
        )

    _, db = _run_exec_pdf(convert)
    assert db.deletes == [executors.PDF_WARNING_FILE]


def test_exec_pdf_failure_with_no_tex_keeps_the_existing_warning():
    """Only overwriting .pdf_build.tex invalidates the old warning. A pandoc failure or a
    timeout carries no .tex, so the surviving summary.pdf keeps its badge."""

    def convert(md_path):
        raise executors.PdfRenderError("pandoc timed out after 60s", "pdf_tool_timeout")

    _, db = _run_exec_pdf(convert)
    assert db.deletes == []


def test_exec_pdf_failed_tex_upload_keeps_the_existing_warning():
    """The old .pdf_build.tex is untouched when the store failed, so the pair still agrees."""

    def convert(md_path):
        raise executors.PdfRenderError(
            "LaTeX error: boom (line 9)", "latex_error", tex_source="\\x"
        )

    db = _PdfDb()
    with ExitStack() as stack:
        db.install(stack, convert)
        stack.enter_context(
            patch.object(
                runner.db_client,
                "put_file_bytes",
                Mock(side_effect=RuntimeError("database service is down")),
            )
        )
        result = executors._exec_pdf("C1", "L1", "lecture")
    assert result["status"] == "error"
    assert db.deletes == []


def test_exec_pdf_marker_cleanup_failure_does_not_sink_a_good_render():
    """The PDF is already uploaded when the markers are cleared, so a database blip on
    that call must not report a successful render as an error (and skip the notify)."""

    result, db = _run_exec_pdf(_fake_render(None), delete_raises=True)
    assert result == {"status": "done"}
    assert db.deletes == [executors.PDF_WARNING_FILE, executors.PDF_BUILD_TEX_FILE]
    assert db.notifies == 1


def test_exec_pdf_plain_failure_writes_no_dotfiles():
    def convert(md_path):
        raise RuntimeError("pandoc missing")

    result, db = _run_exec_pdf(convert)
    assert result == {"status": "error", "message": "pandoc missing"}
    assert db.stored == {}


# ---- prune_stale_errors ----


def test_prune_stale_errors_drops_renamed_and_deleted_lectures():
    """A rename or delete never reaches the runner; the old name's error must not survive it,
    so a lecture later recreated under that name starts clean."""
    old = run_state.skey("C1", "L1", "lecture")
    keep = run_state.skey("C1", "L2", "lecture")
    renamed = [
        {
            "name": "C1",
            "lectures": [
                {"name": "L1_renamed", "files": _files(video=True)},
                {"name": "L2", "files": _files(video=True)},
            ],
        }
    ]
    deleted = [
        {"name": "C1", "lectures": [{"name": "L2", "files": _files(video=True)}]}
    ]
    recreated = [
        {
            "name": "C1",
            "lectures": [
                {"name": "L1", "files": _files()},
                {"name": "L2", "files": _files(video=True)},
            ],
        }
    ]
    try:
        for tree in (renamed, deleted):
            run_state.engine.errors[keep] = error_record("transcribe", "boom", code="x")
            run_state.engine.errors[old] = error_record("transcribe", "boom", code="x")
            with patch.object(runner.db_client, "get_tree", return_value=tree):
                asyncio.run(pipeline_status.prune_stale_errors())
            assert list(run_state.engine.errors) == [keep]
        # The delete's poll already dropped it, so the recreated name has nothing to inherit.
        with patch.object(runner.db_client, "get_tree", return_value=recreated):
            asyncio.run(pipeline_status.prune_stale_errors())
        assert list(run_state.engine.errors) == [keep]
    finally:
        run_state.engine.errors.clear()


def test_prune_stale_errors_keeps_an_existing_lecture_without_a_video():
    """Summarize runs off transcript.txt alone, so a video-less lecture's failure must survive."""
    skey = run_state.skey("C1", "L1", "lecture")
    rkey = run_state.skey("C1", "R1", "recitation")
    tree = [
        {
            "name": "C1",
            "lectures": [{"name": "L1", "files": _files(transcript=True)}],
            "recitations": [{"name": "R1", "files": _files()}],
        }
    ]
    try:
        run_state.engine.errors[skey] = error_record("summarize", "boom", code="x")
        run_state.engine.errors[rkey] = error_record("summarize", "boom", code="x")
        with patch.object(runner.db_client, "get_tree", return_value=tree):
            asyncio.run(pipeline_status.prune_stale_errors())
        assert set(run_state.engine.errors) == {skey, rkey}
    finally:
        run_state.engine.errors.clear()


def test_prune_stale_errors_keeps_an_error_written_during_the_tree_fetch():
    """The tree predates a record the loop writes mid-fetch, so that record must survive."""
    stale = run_state.skey("C1", "Old", "lecture")
    fresh = run_state.skey("C1", "New", "lecture")

    def get_tree():
        run_state.engine.errors[fresh] = error_record("transcribe", "boom", code="x")
        return [{"name": "C1", "lectures": []}]

    try:
        run_state.engine.errors[stale] = error_record("transcribe", "boom", code="x")
        with patch.object(runner.db_client, "get_tree", side_effect=get_tree):
            asyncio.run(pipeline_status.prune_stale_errors())
        assert list(run_state.engine.errors) == [fresh]
    finally:
        run_state.engine.errors.clear()


# ---- fresh pdf run: the old summary.pdf goes under the lock, before the render ----


def test_exec_pdf_fresh_deletes_the_old_pdf_before_rendering():
    order: list[str] = []
    render = _fake_render(None)

    def convert(md_path):
        order.append("render")
        return render(md_path)

    db = _PdfDb()
    with ExitStack() as stack:
        db.install(stack, convert)
        stack.enter_context(
            patch.object(
                runner.db_client,
                "delete_file",
                lambda c, l, k, name: order.append(f"delete {name}"),
            )
        )
        result = executors._exec_pdf("C1", "L1", "lecture", fresh=True)
    assert result == {"status": "done"}
    assert order[:2] == ["delete summary.pdf", "render"]


def test_exec_pdf_without_fresh_never_deletes_the_pdf():
    _, db = _run_exec_pdf(_fake_render(None))
    assert "summary.pdf" not in db.deletes


def test_exec_pdf_fresh_delete_failure_is_the_step_error_and_skips_the_render():
    """A PDF a viewer holds open cannot be overwritten either, so no render is wasted on it."""

    convert = Mock()
    db = _PdfDb()
    with ExitStack() as stack:
        db.install(stack, convert)
        stack.enter_context(
            patch.object(
                runner.db_client,
                "delete_file",
                Mock(
                    side_effect=runner.db_client.DbClientError(
                        "summary.pdf is open in another program",
                        "file_locked",
                        file="summary.pdf",
                    )
                ),
            )
        )
        result = executors._exec_pdf("C1", "L1", "lecture", fresh=True)
    convert.assert_not_called()
    assert result == {
        "status": "error",
        "message": "summary.pdf is open in another program",
        "code": "file_locked",
        "params": {"file": "summary.pdf"},
    }


def test_fresh_run_step_records_the_delete_failure(clean_queue):
    skey = run_state.skey("C1", "L1", "lecture")
    with (
        patch.object(runner.db_client, "notify", lambda *_t: None),
        patch.object(runner.db_client, "file_exists", lambda *a: True),
        patch.object(
            runner.db_client,
            "delete_file",
            Mock(
                side_effect=runner.db_client.DbClientError(
                    "locked", "file_locked", file="summary.pdf"
                )
            ),
        ),
        patch.object(executors, "convert_to_pdf") as convert,
    ):
        asyncio.run(runner.run_step("C1", "L1", "lecture", "pdf", fresh=True))
    stored = run_state.engine.errors.pop(skey)
    convert.assert_not_called()
    assert (stored["step"], stored["code"], stored["params"]) == (
        "pdf",
        "file_locked",
        {"file": "summary.pdf"},
    )


def test_a_busy_fresh_pdf_run_leaves_the_old_pdf(clean_queue):
    """The lecture's lock is held by another run: the answer is busy and nothing is deleted."""

    async def go():
        lock = run_state.engine.locks.setdefault(
            run_state.lkey("C1", "L1", "lecture"), asyncio.Lock()
        )
        await lock.acquire()
        with patch.object(runner.db_client, "delete_file") as delete:
            assert (
                runner.try_run_step("C1", "L1", "lecture", "pdf", fresh=True) == "busy"
            )
            await asyncio.sleep(0)
        delete.assert_not_called()

    asyncio.run(go())


# ---- auto-remove ----


def _rule(monkeypatch, mode: str, after: str) -> None:
    monkeypatch.setenv("AUTO_REMOVE", mode)
    monkeypatch.setenv("AUTO_REMOVE_AFTER", after)


def _disk(*present: str):
    """A file_exists fake answering from a fixed set of names."""

    return lambda _c, _l, _k, name: name in present


class TestRemovalTargets:
    def test_off_or_no_point_removes_nothing(self, monkeypatch):
        files = _files(video=True, audio=True, pdf=True, drive=True)
        _rule(monkeypatch, "off", "pdf")
        assert auto_remove.removal_targets(files) == []
        _rule(monkeypatch, "audio", "")
        assert auto_remove.removal_targets(files) == []

    def test_video_after_pdf(self, monkeypatch):
        _rule(monkeypatch, "video", "pdf")
        assert auto_remove.removal_targets(
            _files(video=True, audio=True, pdf=True)
        ) == ["video.mp4"]
        assert auto_remove.removal_targets(_files(video=True, summary=True)) == []

    def test_audio_removed_source_is_not_a_target(self, monkeypatch):
        _rule(monkeypatch, "audio", "pdf")
        files = step_rules.with_source_audio(
            _files(audio=True, pdf=True), {"sourceAudio": None, "sourceIsAudio": True}
        )
        assert auto_remove.removal_targets(files) == ["audio.mp3"]
        files = step_rules.with_source_audio(
            _files(pdf=True), {"sourceAudio": None, "sourceIsAudio": True}
        )
        assert auto_remove.removal_targets(files) == []

    def test_audio_is_cumulative_and_lists_only_present_files(self, monkeypatch):
        _rule(monkeypatch, "audio", "pdf")
        assert auto_remove.removal_targets(
            _files(video=True, audio=True, pdf=True)
        ) == [
            "video.mp4",
            "audio.mp3",
        ]
        assert auto_remove.removal_targets(_files(audio=True, pdf=True)) == [
            "audio.mp3"
        ]

    def test_after_drive_needs_the_share_url(self, monkeypatch):
        _rule(monkeypatch, "video", "drive")
        assert auto_remove.removal_targets(_files(video=True, pdf=True)) == []
        assert auto_remove.removal_targets(
            _files(video=True, pdf=True, drive=True)
        ) == ["video.mp4"]

    def test_after_drive_with_drive_off_removes_nothing(self, monkeypatch):
        _rule(monkeypatch, "video", "drive")
        monkeypatch.setenv("DRIVE_ENABLED", "false")
        assert (
            auto_remove.removal_targets(_files(video=True, pdf=True, drive=True)) == []
        )


class TestRemovedCountsAsPresent:
    """An auto-removed intermediate stands for its step being done, never for a missing input."""

    def _stripped(self, **existing):
        return step_rules._mark_removed(_files(**existing), ["video.mp4", "audio.mp3"])

    def test_next_step_resumes_at_drive_not_audio(self):
        files = self._stripped(transcript=True, summary=True, pdf=True)
        assert step_rules.next_step(files) == "drive"

    def test_not_materials_only(self):
        files = self._stripped(transcript=True, summary=True, pdf=True)
        assert step_rules.is_materials_only(files, [{"name": "m.pdf"}]) is False

    def test_still_pending_until_its_final_output_exists(self):
        assert step_rules.lecture_pending(self._stripped(pdf=True)) is True
        assert step_rules.lecture_pending(self._stripped(pdf=True, drive=True)) is False

    def test_scan_pending_reads_the_trees_removed(self):
        tree = [
            {
                "name": "C1",
                "lectures": [
                    {"name": "L1", "files": _files(pdf=True), "removed": ["video.mp4"]},
                    {"name": "L2", "files": _files(pdf=True), "removed": []},
                ],
                "recitations": [],
            }
        ]
        with patch.object(runner.db_client, "get_tree", return_value=tree):
            assert asyncio.run(step_rules.scan_pending()) == [("C1", "L1", "lecture")]

    def test_scan_pending_keeps_an_audio_sourced_lecture_with_its_audio_removed(self):
        tree = [
            {
                "name": "C1",
                "lectures": [
                    {
                        "name": "L1",
                        "files": _files(transcript=True, summary=True),
                        "removed": ["audio.mp3"],
                        "sourceAudio": None,
                        "sourceIsAudio": True,
                    },
                    {
                        "name": "L2",
                        "files": _files(transcript=True, summary=True),
                        "removed": [],
                        "sourceAudio": None,
                        "sourceIsAudio": False,
                    },
                ],
                "recitations": [],
            }
        ]
        with patch.object(runner.db_client, "get_tree", return_value=tree):
            assert asyncio.run(step_rules.scan_pending()) == [("C1", "L1", "lecture")]

    def test_removed_audio_source_is_a_source_but_not_a_file_to_prepare(self):
        files = step_rules.with_source_audio(
            _files(transcript=True), {"sourceAudio": None, "sourceIsAudio": True}
        )
        assert step_rules.has_source(files) is True
        assert step_rules.is_materials_only(files, [{"name": "m.pdf"}]) is False
        assert step_rules.has(files, "source_audio") is False

    def test_fetch_files_marks_removed_off_the_tree(self):
        tree = [
            {
                "name": "C1",
                "lectures": [],
                "recitations": [{"name": "R1", "files": {}, "removed": ["audio.mp3"]}],
            }
        ]
        with (
            patch.object(runner.db_client, "file_exists", _disk("transcript.txt")),
            patch.object(runner.db_client, "get_tree", return_value=tree),
        ):
            files = asyncio.run(step_rules.fetch_files("C1", "R1", "recitation"))
        assert step_rules.present(files, "audio.mp3")
        assert not step_rules.present(files, "video.mp4")

    def test_audio_deleted_after_transcribe_resumes_at_summarize(self):
        """Video and transcript on disk, audio gone: the tree calls audio removed, not to redo."""

        tree = [
            {
                "name": "C1",
                "lectures": [{"name": "L1", "files": {}, "removed": ["audio.mp3"]}],
                "recitations": [],
            }
        ]
        with (
            patch.object(
                runner.db_client, "file_exists", _disk("video.mp4", "transcript.txt")
            ),
            patch.object(runner.db_client, "get_tree", return_value=tree),
        ):
            files = asyncio.run(step_rules.fetch_files("C1", "L1", "lecture"))
        assert step_rules.next_step(files) == "summarize"

    @pytest.mark.parametrize(
        "on_disk", [("video.mp4",), ("video.mp4", "audio.mp3", "transcript.txt")]
    )
    def test_fetch_files_reads_the_tree_only_when_audio_is_gone_but_transcript_kept(
        self, on_disk
    ):
        """A fresh video and a full set skip the tree walk; nothing on disk reads it (sourceIsAudio)."""

        tree = Mock(side_effect=AssertionError("tree read"))
        with (
            patch.object(runner.db_client, "file_exists", _disk(*on_disk)),
            patch.object(runner.db_client, "get_tree", tree),
        ):
            asyncio.run(step_rules.fetch_files("C1", "L1", "lecture"))

    def test_fetch_files_skips_the_tree_for_a_kept_audio_without_a_video(self):
        tree = Mock(side_effect=AssertionError("tree read"))
        with (
            patch.object(runner.db_client, "file_exists", _disk("audio.mp3")),
            patch.object(runner.db_client, "get_source_audio", return_value=None),
            patch.object(runner.db_client, "get_tree", tree),
        ):
            asyncio.run(step_rules.fetch_files("C1", "L1", "lecture"))

    def test_fetch_files_sees_a_removed_audio_source_off_the_tree(self):
        tree = [
            {
                "name": "C1",
                "lectures": [
                    {"name": "L1", "removed": [], "sourceIsAudio": True, "files": {}}
                ],
                "recitations": [],
            }
        ]
        with (
            patch.object(runner.db_client, "file_exists", _disk("transcript.txt")),
            patch.object(runner.db_client, "get_source_audio", return_value=None),
            patch.object(runner.db_client, "get_tree", return_value=tree),
        ):
            files = asyncio.run(step_rules.fetch_files("C1", "L1", "lecture"))
        assert step_rules.has_source(files) and not step_rules.has(
            files, "source_audio"
        )


class TestAutoRemoveHook:
    """Every locked operation ends by applying the live rule, and never fails on it."""

    def test_a_pdf_step_removes_the_video(self, monkeypatch, clean_queue):
        _rule(monkeypatch, "video", "pdf")
        remove = Mock()
        with (
            patch.dict(
                executors.EXECUTORS, {"pdf": lambda *a, **k: {"status": "done"}}
            ),
            patch.object(runner.db_client, "notify"),
            patch.object(
                runner.db_client, "file_exists", _disk("video.mp4", "summary.pdf")
            ),
            patch.object(runner.db_client, "remove_files", remove),
        ):
            asyncio.run(runner.run_step("C1", "L1", "lecture", "pdf"))
        remove.assert_called_once_with("C1", "L1", "lecture", ["video.mp4"])

    def test_nothing_is_removed_before_the_point(self, monkeypatch, clean_queue):
        _rule(monkeypatch, "audio", "drive")
        remove = Mock()
        with (
            patch.dict(
                executors.EXECUTORS, {"pdf": lambda *a, **k: {"status": "done"}}
            ),
            patch.object(runner.db_client, "notify"),
            patch.object(
                runner.db_client,
                "file_exists",
                _disk("video.mp4", "audio.mp3", "summary.pdf"),
            ),
            patch.object(runner.db_client, "remove_files", remove),
        ):
            asyncio.run(runner.run_step("C1", "L1", "lecture", "pdf"))
        remove.assert_not_called()

    def test_a_locked_file_is_a_warning_not_a_failure(self, monkeypatch, clean_queue):
        _rule(monkeypatch, "video", "pdf")
        locked = runner.db_client.DbClientError("open", "file_locked", file="video.mp4")
        with (
            patch.dict(
                executors.EXECUTORS, {"pdf": lambda *a, **k: {"status": "done"}}
            ),
            patch.object(runner.db_client, "notify"),
            patch.object(
                runner.db_client, "file_exists", _disk("video.mp4", "summary.pdf")
            ),
            patch.object(runner.db_client, "remove_files", side_effect=locked),
        ):
            asyncio.run(runner.run_step("C1", "L1", "lecture", "pdf"))
            assert auto_remove.auto_remove("C1", "L1", "lecture") == "locked"
        assert run_state.skey("C1", "L1", "lecture") not in run_state.engine.errors

    def test_a_pipeline_applies_the_rule_once_at_its_end(
        self, monkeypatch, clean_queue
    ):
        _rule(monkeypatch, "audio", "pdf")
        remove = Mock()
        with (
            patch.object(
                lecture_run, "_run_pipeline_unlocked", AsyncMock(return_value=False)
            ),
            patch.object(
                runner.db_client,
                "file_exists",
                _disk("video.mp4", "audio.mp3", "summary.pdf"),
            ),
            patch.object(runner.db_client, "remove_files", remove),
        ):
            assert (
                asyncio.run(lecture_run.run_pipeline_for("C1", "L1", "lecture"))
                is False
            )
        remove.assert_called_once_with(
            "C1", "L1", "lecture", ["video.mp4", "audio.mp3"]
        )


def _sweep_tree(*lectures: str) -> list:
    return [
        {
            "name": "C1",
            "lectures": [
                {"name": name, "files": _files(video=True, pdf=True), "removed": []}
                for name in lectures
            ],
            "recitations": [{"name": "R1", "files": _files(video=True), "removed": []}],
        }
    ]


class TestApplyAutoRemove:
    def test_counts_each_outcome(self, monkeypatch, clean_queue):
        _rule(monkeypatch, "video", "pdf")
        outcomes = {"L1": "removed", "L2": "locked", "L3": "failed"}

        async def go():
            held = run_state.engine.locks.setdefault(
                run_state.lkey("C1", "L4", "lecture"), asyncio.Lock()
            )
            async with held:  # L4 is mid-run: its own hook covers it
                return await auto_remove.apply_auto_remove()

        with (
            patch.object(
                runner.db_client,
                "get_tree",
                return_value=_sweep_tree("L1", "L2", "L3", "L4"),
            ),
            patch.object(auto_remove, "auto_remove", lambda _c, lec, _k: outcomes[lec]),
        ):
            counts = asyncio.run(go())
        # R1 has no pdf yet, so it is not counted anywhere.
        assert counts == {"removed": 1, "locked": 1, "deferred": 1, "failed": 1}

    def test_rule_off_reads_nothing(self, monkeypatch, clean_queue):
        _rule(monkeypatch, "off", "pdf")
        with patch.object(runner.db_client, "get_tree", side_effect=AssertionError):
            counts = asyncio.run(auto_remove.apply_auto_remove())
        assert counts == {"removed": 0, "locked": 0, "deferred": 0, "failed": 0}

    def test_triggers_during_a_removal_wait_instead_of_skipping(
        self, monkeypatch, clean_queue
    ):
        """A sweep's removal holds the lecture's lock, yet nothing that arrives meanwhile is
        refused or skipped — and only the first of two manual runs is accepted."""

        _rule(monkeypatch, "video", "pdf")
        seen: dict = {}
        ran: list = []

        def removal(course, lecture, kind):
            key = run_state.lkey(course, lecture, kind)
            seen["held"] = run_state.engine.locks[key].locked()
            return "removed"

        async def fake_run_step(course, lecture, kind, step, **_):
            async with run_state.engine.locks.setdefault(
                run_state.lkey(course, lecture, kind), asyncio.Lock()
            ):
                ran.append(step)

        async def go():
            release = asyncio.Event()
            reached = asyncio.Event()

            async def slow_removal(fn, *args):
                if fn is auto_remove.auto_remove:
                    result = fn(*args)
                    # Every trigger arrives while the removal still holds the lock.
                    seen["enqueue"] = runner.enqueue(_entry("L1"))
                    seen["first"] = runner.try_run_step("C1", "L1", "lecture", "drive")
                    seen["second"] = runner.try_run_step("C1", "L1", "lecture", "drive")
                    reached.set()
                    await release.wait()
                    return result
                return fn(*args)

            with patch.object(runner.asyncio, "to_thread", slow_removal):
                sweep = asyncio.create_task(auto_remove.apply_auto_remove())
                await asyncio.wait_for(reached.wait(), 5)
                release.set()
                await asyncio.wait_for(sweep, 5)
            # The started run_step task takes the lock the sweep just released.
            await asyncio.wait_for(asyncio.gather(*run_state.engine.tasks), 5)

        with (
            patch.object(runner.db_client, "get_tree", return_value=_sweep_tree("L1")),
            patch.object(auto_remove, "auto_remove", removal),
            patch.object(runner, "run_step", fake_run_step),
            patch.object(runner, "run_all", AsyncMock()),
            patch.object(runner.db_client, "notify"),
        ):
            asyncio.run(go())
        assert seen == {
            "held": True,
            "enqueue": True,
            "first": "started",
            "second": "busy",
        }
        assert ran == ["drive"]

    def test_run_all_waits_for_a_removal_instead_of_skipping(
        self, monkeypatch, clean_queue
    ):
        ran: list = []

        reached = asyncio.Event()

        async def fake_entry(entry):
            # Set just before parking on the lock (no await in between), so the test's wake-up
            # finds run_all already waiting.
            reached.set()
            async with run_state.engine.locks[
                run_state.lkey(entry.course, entry.lecture, entry.kind)
            ]:
                ran.append(entry.lecture)
            return False

        async def go():
            key = run_state.lkey("C1", "L1", "lecture")
            lock = run_state.engine.locks.setdefault(key, asyncio.Lock())
            async with lock:
                run_state.removing.add(key)
                run_state.queue.append(_entry("L1"))
                drain = asyncio.create_task(runner.run_all())
                await asyncio.wait_for(reached.wait(), 5)
                assert ran == []  # waiting on the removal, not skipped
                run_state.removing.discard(key)
            await asyncio.wait_for(drain, 5)

        with (
            patch.object(runner, "_run_entry", fake_entry),
            patch.object(runner.db_client, "notify"),
        ):
            asyncio.run(go())
        assert ran == ["L1"]


def test_an_audio_entry_whose_audio_was_auto_removed_has_nothing_left(clean_queue):
    """Otherwise AUTO_RUN=audio re-runs audio on a stripped lecture and fails on video.mp4."""

    tree = [
        {
            "name": "C1",
            "lectures": [
                {"name": "L1", "files": {}, "removed": ["video.mp4", "audio.mp3"]}
            ],
            "recitations": [],
        }
    ]
    step = AsyncMock()
    with (
        patch.object(
            runner.db_client, "file_exists", _disk("transcript.txt", "summary.pdf")
        ),
        patch.object(runner.db_client, "get_tree", return_value=tree),
        patch.object(runner, "run_step", step),
    ):
        assert asyncio.run(runner._run_entry(_entry("L1", "audio"))) is False
    step.assert_not_called()


def test_an_audio_entry_whose_audio_was_deleted_after_transcribe_has_nothing_left(
    clean_queue,
):
    tree = [
        {
            "name": "C1",
            "lectures": [{"name": "L1", "files": {}, "removed": ["audio.mp3"]}],
            "recitations": [],
        }
    ]
    step = AsyncMock()
    with (
        patch.object(
            runner.db_client, "file_exists", _disk("video.mp4", "transcript.txt")
        ),
        patch.object(runner.db_client, "get_tree", return_value=tree),
        patch.object(runner, "run_step", step),
    ):
        assert asyncio.run(runner._run_entry(_entry("L1", "audio"))) is False
    step.assert_not_called()


def test_a_model_fallback_in_a_step_is_noticed_on_the_pipeline_status(monkeypatch):
    import services.llm_client as llm_mod
    from services import notices

    monkeypatch.setattr(notices.db_client, "notify", lambda *_t: None)

    def step(course, lecture, kind, **_opts):
        llm_mod.fallback_hook.get()("m1", "m2")
        return {"status": "done"}

    monkeypatch.setitem(executors.EXECUTORS, "summarize", step)

    asyncio.run(lecture_run._call_step("c-notice", "l1", "lecture", "summarize"))

    mine = [
        n for n in pipeline_status.get_status()["notices"] if n["course"] == "c-notice"
    ]
    assert len(mine) == 1
    assert mine[0]["code"] == "model_fallback"
    assert mine[0]["params"] == {"from": "m1", "to": "m2"}
    assert (mine[0]["lecture"], mine[0]["kind"]) == ("l1", "lecture")


# ---- clear_drive_not_connected queues the upload ----


def _drive_sweep(monkeypatch, *, enabled=True, has_pdf=True, lectures=("l1",)):
    from services import settings as _settings

    errors = {f"c||{n}||lecture": {"code": "drive_not_connected"} for n in lectures}
    errors["c||other||lecture"] = {"code": "gemini_overloaded"}
    monkeypatch.setattr(run_state.engine, "errors", errors)
    monkeypatch.setattr(run_state, "queue", [])
    monkeypatch.setattr(run_state.engine, "live", {})
    monkeypatch.setattr(run_state, "busy", lambda _k: False)
    monkeypatch.setattr(_settings, "drive_enabled", lambda: enabled)

    async def files(_c, lecture, _k):
        if lecture == "boom":
            raise RuntimeError("db down")
        return {"summary.pdf": {"exists": has_pdf}}

    monkeypatch.setattr(step_rules, "fetch_files", files)
    ran = []

    async def run_step(course, lecture, kind, step, **_kw):
        ran.append((course, lecture, kind, step))

    monkeypatch.setattr(runner, "run_step", run_step)
    return ran


def _sweep():
    async def go():
        runner.clear_drive_not_connected()
        for _ in range(5):
            await asyncio.sleep(0)

    asyncio.run(go())


def test_cleared_drive_lecture_runs_only_the_drive_step(monkeypatch):
    ran = _drive_sweep(monkeypatch)
    _sweep()
    assert ran == [("c", "l1", "lecture", "drive")]
    assert list(run_state.engine.errors) == ["c||other||lecture"]


def test_one_failing_lecture_does_not_drop_the_rest(monkeypatch):
    ran = _drive_sweep(monkeypatch, lectures=("boom", "l2"))
    _sweep()
    assert ran == [("c", "l2", "lecture", "drive")]


def test_drive_disabled_runs_nothing(monkeypatch):
    ran = _drive_sweep(monkeypatch, enabled=False)
    _sweep()
    assert ran == []


def test_lecture_without_summary_pdf_is_skipped(monkeypatch):
    ran = _drive_sweep(monkeypatch, has_pdf=False)
    _sweep()
    assert ran == []


def test_queued_in_flight_or_busy_lecture_is_skipped(monkeypatch):
    ran = _drive_sweep(monkeypatch, lectures=("q", "f", "b", "ok"))
    run_state.queue.append(run_state.QueueEntry("c", "q", "lecture", "full"))
    run_state.engine.live["c||f||lecture"] = {}
    monkeypatch.setattr(run_state, "busy", lambda k: k[1] == "b")
    _sweep()
    assert ran == [("c", "ok", "lecture", "drive")]


def test_audio_depth_queued_lecture_still_gets_its_drive_upload(monkeypatch):
    ran = _drive_sweep(monkeypatch)
    run_state.queue.append(run_state.QueueEntry("c", "l1", "lecture", "audio"))
    _sweep()
    assert ran == [("c", "l1", "lecture", "drive")]


def test_no_record_runs_nothing(monkeypatch):
    ran = _drive_sweep(monkeypatch)
    run_state.engine.errors.pop("c||l1||lecture")
    _sweep()
    assert ran == []


# ---- summary figures ----


def _run_summarize_figures(
    monkeypatch,
    *,
    on: bool,
    kind="lecture",
    summary="# s\n\n![c](figures/fig1.pdf)\n",
    contents=None,
    boom=None,
    summary_boom=None,
    figure_boom=None,
    delete_boom=None,
):
    """Run the transcript path of _exec_summarize with the figure setting `on`; the fake summarize
    fills `figures.files` the way the real call does. Returns the result, the ordered db calls and
    the summarize call args."""

    if on:
        monkeypatch.setenv("SUMMARY_FIGURES", "true")
    else:
        monkeypatch.delenv("SUMMARY_FIGURES", raising=False)
    contents = contents if contents is not None else {"material.pdf": b"%PDF-a"}
    calls: list = []
    seen: dict = {}

    def record(name, boom):
        def fake(*a, **k):
            if boom:
                raise boom
            calls.append((name, a))

        return fake

    def fake_summarize(transcript, paths, *figures, **_k):
        seen["args"] = (transcript, paths, *figures)
        if boom:
            raise boom
        if figures and figures[0] and figures[0].pdfs:
            figures[0].files["fig1.pdf"] = b"%PDF-crop"
        return summary

    with (
        patch.object(runner.db_client, "file_exists", return_value=True),
        patch.object(
            runner.db_client,
            "list_materials",
            return_value=[
                {"name": n, "size": len(b), "filename": f"orig-{n}"}
                for n, b in contents.items()
            ],
        ),
        patch.object(
            runner.db_client,
            "get_file_bytes",
            side_effect=lambda c, l, k, name: contents.get(name, b"transcript"),
        ),
        patch.object(executors, "summarize", side_effect=fake_summarize),
        patch.object(
            runner.db_client,
            "delete_figures",
            side_effect=record("delete", delete_boom),
        ),
        patch.object(
            runner.db_client,
            "put_figure",
            side_effect=record("put", figure_boom),
        ),
        patch.object(
            runner.db_client,
            "put_summary",
            side_effect=record("summary", summary_boom),
        ),
    ):
        result = executors._exec_summarize("C1", "L1", kind)
    return result, calls, seen


def test_figures_off_makes_no_figures_call_even_if_a_clear_would_fail(monkeypatch):
    result, calls, seen = _run_summarize_figures(
        monkeypatch, on=False, delete_boom=OSError("locked"), figure_boom=OSError("x")
    )
    assert result["status"] == "done"
    assert seen["args"][2] is None  # no figure sources
    assert [c[0] for c in calls] == ["summary"]


def test_figures_never_touched_for_an_assignment(monkeypatch):
    _, calls, _ = _run_summarize_figures(
        monkeypatch, on=True, kind=assignment_docs.ASSIGNMENT_KIND
    )
    assert [c[0] for c in calls] == ["summary"]


def test_a_failed_summary_write_leaves_the_old_figures(monkeypatch):
    result, calls, _ = _run_summarize_figures(
        monkeypatch, on=True, summary_boom=RuntimeError("db down")
    )
    assert result["status"] == "error"
    assert [c[0] for c in calls] == ["delete"]


def test_a_failed_figure_write_is_skipped_and_the_step_still_succeeds(monkeypatch):
    result, calls, _ = _run_summarize_figures(
        monkeypatch, on=True, figure_boom=RuntimeError("locked")
    )
    assert result["status"] == "done"
    assert [c[0] for c in calls] == ["delete", "summary"]


def test_figures_on_clears_then_writes_the_summary_then_writes_figures(monkeypatch):
    result, calls, seen = _run_summarize_figures(monkeypatch, on=True)
    assert result["status"] == "done"
    assert calls == [
        ("delete", ("C1", "L1", "lecture")),
        ("summary", ("C1", "L1", "lecture", "# s\n\n![c](figures/fig1.pdf)\n")),
        ("put", ("C1", "L1", "lecture", "fig1.pdf", b"%PDF-crop")),
    ]
    figures = seen["args"][2]
    assert list(figures.pdfs) == ["material.pdf"]
    assert (
        figures.labels["material.pdf"]
        == "FILE material.pdf (original file name: orig-material.pdf)"
    )


def test_figures_on_with_no_materials_still_clears_the_old_ones(monkeypatch):
    _, calls, _ = _run_summarize_figures(monkeypatch, on=True, contents={})
    assert [c[0] for c in calls] == ["delete", "summary"]


def test_a_failed_summary_leaves_the_existing_figures(monkeypatch):
    result, calls, _ = _run_summarize_figures(
        monkeypatch, on=True, boom=RuntimeError("x")
    )
    assert result["status"] == "error"
    assert calls == []


def test_a_recitation_gets_figures_and_an_assignment_never_does(monkeypatch):
    monkeypatch.setenv("SUMMARY_FIGURES", "true")
    assert executors._figure_sources("recitation") is not None
    assert executors._figure_sources(assignment_docs.ASSIGNMENT_KIND) is None
    monkeypatch.setenv("SUMMARY_FIGURES", "false")
    assert executors._figure_sources("lecture") is None


def test_materials_only_summary_passes_the_figure_sources_too(monkeypatch):
    monkeypatch.setenv("SUMMARY_FIGURES", "true")
    seen = {}

    def fake(paths, *figures, **_k):
        seen["figures"] = figures
        return "# s"

    with (
        patch.object(
            runner.db_client,
            "file_exists",
            side_effect=lambda c, l, k, name: False,
        ),
        patch.object(
            runner.db_client,
            "list_materials",
            return_value=[{"name": "material.pdf", "size": 6}],
        ),
        patch.object(runner.db_client, "get_file_bytes", return_value=b"%PDF-a"),
        patch.object(executors, "summarize_materials", side_effect=fake),
        patch.object(runner.db_client, "delete_figures") as delete,
        patch.object(runner.db_client, "put_summary", lambda *a, **k: None),
    ):
        assert executors._exec_summarize("C1", "L1", "lecture")["status"] == "done"
    assert len(seen["figures"]) == 1 and "material.pdf" in seen["figures"][0].pdfs
    delete.assert_called_once_with("C1", "L1", "lecture")


def test_exec_pdf_downloads_the_figures_beside_the_markdown(no_figures):
    no_figures.return_value = ["fig1.pdf", "fig2.png"]
    staged = {}

    def convert(md_path):
        folder = Path(md_path).parent / "figures"
        staged.update({p.name: p.read_bytes() for p in folder.iterdir()})
        out = Path(md_path).with_suffix(".pdf")
        out.write_bytes(b"%PDF-1.4 stub")
        return str(out), None

    with patch.object(
        runner.db_client, "get_figure", side_effect=lambda c, l, k, name: name.encode()
    ):
        result, _ = _run_exec_pdf(convert)
    assert result == {"status": "done"}
    assert staged == {"fig1.pdf": b"fig1.pdf", "fig2.png": b"fig2.png"}


def test_exec_pdf_with_no_figures_creates_no_folder(no_figures):
    seen = {}

    def convert(md_path):
        seen["folder"] = (Path(md_path).parent / "figures").exists()
        out = Path(md_path).with_suffix(".pdf")
        out.write_bytes(b"%PDF-1.4 stub")
        return str(out), None

    _run_exec_pdf(convert)
    assert seen == {"folder": False}


def test_pipeline_refusal_covers_no_input_but_not_materials_or_removed_video(
    clean_queue,
):
    def refusal(removed, materials, disk=()):
        tree = [
            {
                "name": "C1",
                "lectures": [{"name": "L1", "files": {}, "removed": removed}],
                "recitations": [],
            }
        ]
        with (
            patch.object(runner.db_client, "file_exists", _disk(*disk)),
            patch.object(runner.db_client, "get_tree", return_value=tree),
            patch.object(runner.db_client, "list_materials", return_value=materials),
        ):
            return asyncio.run(runner.pipeline_refusal("C1", "L1", "lecture"))

    body = refusal([], [])
    assert body["code"] == "missing_prerequisite"
    assert body["params"] == {"file": "video.mp4", "step": "download"}
    assert refusal([], [{"name": "notes.pdf"}]) is None
    assert refusal(["video.mp4"], []) is None
    assert refusal([], [], disk=("video.mp4",)) is None
