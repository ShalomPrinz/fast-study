import pytest
from pipeline.progress import lecture_progress, with_progress

NAMES = {
    "video": "video.mp4",
    "audio": "audio.mp3",
    "transcript": "transcript.txt",
    "summary": "summary.md",
    "pdf": "summary.pdf",
    "drive": "drive_url.txt",
}
PDF = {"name": "material.pdf", "size": 100, "mtime": 1}
SOURCE = {"name": "source_audio.m4a", "ext": "m4a", "size": 900, "mtime": 1}


@pytest.fixture(autouse=True)
def drive_on(monkeypatch):
    monkeypatch.setenv("DRIVE_ENABLED", "true")


@pytest.fixture
def drive_off(monkeypatch, drive_on):
    monkeypatch.setenv("DRIVE_ENABLED", "false")


def _node(*existing, materials=(), removed=(), **extra) -> dict:
    """One lecture as the database's tree lists it; every existing file is 7 bytes."""

    files = {
        name: {"exists": key in existing, "size": 7 if key in existing else None}
        for key, name in NAMES.items()
    }
    return {
        "name": "L1",
        "files": files,
        "materials": list(materials),
        "removed": list(removed),
        "sourceAudio": None,
        "sourceIsAudio": False,
        **extra,
    }


def _progress(*existing, **kw) -> dict:
    return lecture_progress(_node(*existing, **kw))


def _steps(progress: dict) -> list:
    return [s["step"] for s in progress["stages"]]


def _stage(progress: dict, step) -> dict:
    return next(s for s in progress["stages"] if s["step"] == step)


ALL = [None, "audio", "transcribe", "summarize", "pdf", "drive"]


class TestStages:
    def test_a_video_lecture_shows_every_stage(self):
        assert _steps(_progress("video")) == ALL
        assert _steps(_progress()) == ALL

    def test_drive_off_drops_its_stage_unless_already_uploaded(self, drive_off):
        assert _steps(_progress("video", "pdf")) == ALL[:-1]
        assert _steps(_progress("video", "pdf", "drive")) == ALL

    def test_an_original_audio_shows_prepare_in_place_of_the_video_and_its_step(self):
        expected = ["prepare", *ALL[2:]]
        here = _progress(sourceAudio=SOURCE, sourceIsAudio=True)
        gone = _progress("audio", sourceIsAudio=True)
        assert _steps(here) == expected
        assert _steps(gone) == expected
        assert _stage(here, "prepare")["file"] == "audio.mp3"

    def test_a_video_wins_over_an_original_audio_as_a_run_reads_it(self):
        both = _progress("video", sourceAudio=SOURCE, sourceIsAudio=True)
        assert _steps(both) == ALL
        assert both["nextStep"] == "audio"

    def test_a_step_is_ready_once_its_input_is_there(self):
        progress = _progress("video", "transcript")
        ready = {s["step"]: s["ready"] for s in progress["stages"]}
        assert ready == {
            None: True,
            "audio": True,
            "transcribe": False,
            "summarize": True,
            "pdf": False,
            "drive": False,
        }

    def test_a_removed_file_reads_as_done_but_does_not_feed_its_step(self):
        progress = _progress(
            "transcript", "summary", "pdf", removed=["video.mp4", "audio.mp3"]
        )
        assert _stage(progress, None)["done"]
        assert _stage(progress, "audio")["done"]
        assert _stage(progress, "transcribe")["done"]
        assert not _stage(progress, "transcribe")["ready"]
        assert not _stage(progress, "audio")["ready"]

    @pytest.mark.parametrize("existing", [(), ("audio",)])
    def test_prepare_is_not_ready_with_the_original_audio_gone(self, existing):
        progress = _progress(*existing, sourceIsAudio=True)
        assert not _stage(progress, "prepare")["ready"]


class TestMaterialsOnly:
    def test_skips_the_stages_a_video_would_need(self):
        progress = _progress(materials=[PDF])
        skipped = [s["step"] for s in progress["stages"] if s["skipped"]]
        assert skipped == [None, "audio", "transcribe"]
        assert _stage(progress, "summarize")["ready"]
        assert not _stage(progress, "pdf")["ready"]
        assert progress["nextStep"] == "summarize"

    @pytest.mark.parametrize(
        "node",
        [
            _node(),
            _node("video", materials=[PDF]),
            _node("audio", materials=[PDF]),
            _node(materials=[PDF], sourceIsAudio=True),
            _node(materials=[{**PDF, "attach": False}]),
            _node(materials=[{**PDF, "name": "material.zip"}]),
            _node("transcript", materials=[PDF], removed=["video.mp4", "audio.mp3"]),
        ],
    )
    def test_nothing_is_skipped_otherwise(self, node):
        assert not any(s["skipped"] for s in lecture_progress(node)["stages"])

    def test_its_summary_is_marked_as_made_from_them(self):
        assert _progress("summary", materials=[PDF])["summaryFromMaterials"]
        assert not _progress(materials=[PDF])["summaryFromMaterials"]
        assert not _progress("video", "summary", materials=[PDF])[
            "summaryFromMaterials"
        ]
        assert not _progress("summary")["summaryFromMaterials"]


class TestNextStep:
    def test_resumes_at_the_first_missing_output(self):
        assert _progress("video")["nextStep"] == "audio"
        assert _progress("video", "transcript")["nextStep"] == "audio"
        assert _progress("audio")["nextStep"] == "transcribe"
        assert _progress(sourceAudio=SOURCE, sourceIsAudio=True)["nextStep"] == (
            "prepare"
        )

    def test_is_none_when_the_step_has_no_input(self):
        assert _progress()["nextStep"] is None
        assert _progress("transcript", "summary")["nextStep"] is None

    def test_is_none_for_an_original_audio_deleted_before_it_was_prepared(self):
        assert _progress(sourceIsAudio=True)["nextStep"] is None

    def test_is_none_once_complete_even_with_an_earlier_output_missing(self):
        assert _progress("video", "summary", "drive")["nextStep"] is None

    def test_resumes_at_drive_after_the_video_and_audio_were_removed(self):
        progress = _progress(
            "transcript", "summary", "pdf", removed=["video.mp4", "audio.mp3"]
        )
        assert progress["nextStep"] == "drive"

    def test_stops_at_the_pdf_with_drive_off(self, drive_off):
        assert _progress("video", "audio", "transcript", "summary")["nextStep"] == "pdf"
        assert _progress("video", "pdf")["nextStep"] is None


class TestCompleteAndPending:
    def test_complete_is_the_last_enabled_output(self, monkeypatch):
        assert not _progress("video", "pdf")["complete"]
        assert _progress("video", "pdf", "drive")["complete"]
        monkeypatch.setenv("DRIVE_ENABLED", "false")
        assert _progress("video", "pdf")["complete"]

    def test_pending_needs_a_source_and_work_left(self):
        assert _progress("video")["pending"]
        assert _progress(sourceIsAudio=True)["pending"]
        assert _progress("transcript", removed=["video.mp4", "audio.mp3"])["pending"]
        assert not _progress("video", "drive")["pending"]
        assert not _progress(materials=[PDF])["pending"]

    def test_a_removed_source_still_counts_as_one(self):
        assert _progress("transcript", removed=["video.mp4"])["hasSource"]
        assert _progress(sourceIsAudio=True)["hasSource"]
        assert not _progress("audio")["hasSource"]


class TestTiming:
    def test_a_step_is_timed_on_its_input(self):
        progress = _progress("video", "summary")
        assert _stage(progress, "pdf")["timing"] == {"operation": "pdf", "bytes": 7}
        assert _stage(progress, "drive")["timing"] == {"operation": "drive", "bytes": 0}
        assert _stage(progress, None)["timing"] is None

    def test_prepare_is_timed_on_the_original_audio(self):
        here = _progress(sourceAudio=SOURCE, sourceIsAudio=True)
        gone = _progress(sourceIsAudio=True)
        assert _stage(here, "prepare")["timing"] == {
            "operation": "prepare",
            "bytes": 900,
        }
        assert _stage(gone, "prepare")["timing"]["bytes"] == 0

    def test_a_materials_only_summary_is_timed_on_the_materials_it_sends(self):
        mats = [
            PDF,
            {**PDF, "name": "material.2.pdf", "size": 50},
            {**PDF, "name": "material.3.pdf", "attach": False},
        ]
        assert _stage(_progress(materials=mats), "summarize")["timing"] == {
            "operation": "summarize_materials",
            "bytes": 150,
        }
        assert _stage(_progress("video", materials=mats), "summarize")["timing"] == {
            "operation": "summarize",
            "bytes": 0,
        }


def test_every_lecture_and_recitation_of_the_tree_gets_its_progress():
    course = {"name": "C", "lectures": [_node("video")], "recitations": [_node()]}
    [out] = with_progress([course])
    assert out["lectures"][0]["progress"]["nextStep"] == "audio"
    assert out["recitations"][0]["progress"]["nextStep"] is None
