"""A new source landing on a lecture mid-run: the old run's output is dropped and the lecture starts over."""

import asyncio
from unittest.mock import patch

import pytest
from pipeline import auto_remove, lecture_run, run_state, runner, step_rules
from services.db_client import DbClientError

KEY = ("C1", "L1", "lecture")
SKEY = run_state.skey(*KEY)


class Lecture:
    """One lecture's files as {name: the source they were made from}, and a scripted step runner."""

    def __init__(self, files, arrive_during, error=False):
        self.files = {name: "old" for name in files}
        self.arrive_during = arrive_during
        self.error = error
        self.source = "old"
        self.steps = []
        self.locked = None
        self.statuses = []

    async def call_step(self, course, lecture, kind, step, **_opts):
        self.steps.append(step)
        made_from = self.source
        if step == self.arrive_during and self.source == "old":
            # The database's PUT wipes, then the uploader reports; the step writes only after both.
            self.files = {"video.mp4": "new"}
            self.source = "new"
            self.statuses.append(runner.enqueue_arrival(*KEY))
            await asyncio.sleep(0)
            if self.error:
                return {"status": "error", "message": "boom", "code": "x"}
        self.files[step_rules.STEP_OUTPUT[step]] = made_from
        return {"status": "done"}

    def delete(self, course, lecture, kind, name):
        if name == self.locked:
            raise DbClientError(f"{name} is open", code="file_locked")
        self.files.pop(name, None)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.setenv("AUTO_RUN", "full")
    monkeypatch.setenv("DRIVE_ENABLED", "false")
    yield
    for state in (
        run_state.queue,
        run_state.engine.locks,
        run_state.engine.live,
        run_state.engine.errors,
        run_state.engine.retries,
        run_state.engine.attempts,
    ):
        state.clear()
    run_state.superseded.clear()
    run_state.runner_status["running"] = False


def _run(lecture, coro):
    async def go():
        with (
            patch.object(lecture_run, "_call_step", lecture.call_step),
            patch.object(
                runner.db_client, "file_exists", lambda c, l, k, n: n in lecture.files
            ),
            patch.object(runner.db_client, "delete_file", lecture.delete),
            patch.object(runner.db_client, "delete_figures"),
            patch.object(runner.db_client, "list_materials", return_value=[]),
            patch.object(runner.db_client, "get_tree", return_value=[]),
            patch.object(runner.db_client, "notify"),
        ):
            await coro()
            while run_state.engine.tasks:
                await asyncio.gather(*run_state.engine.tasks)

    asyncio.run(go())


@pytest.mark.parametrize("error", [False, True])
def test_a_pipeline_starts_over_on_the_new_source(error):
    lecture = Lecture(["video.mp4", "audio.mp3"], "transcribe", error)
    _run(lecture, lambda: lecture_run.run_pipeline_for(*KEY))
    assert lecture.steps == ["transcribe", "audio", "transcribe", "summarize", "pdf"]
    assert set(lecture.files.values()) == {"new"}
    assert lecture.statuses == ["queued"]
    assert run_state.engine.errors == {} and run_state.engine.live == {}
    assert run_state.superseded == set()


@pytest.mark.parametrize(
    "auto_run,steps",
    [
        ("full", ["pdf", "audio", "transcribe", "summarize", "pdf"]),
        ("audio", ["pdf", "audio"]),
        ("off", ["pdf"]),
    ],
)
def test_a_lone_step_is_dropped_and_auto_run_decides(monkeypatch, auto_run, steps):
    monkeypatch.setenv("AUTO_RUN", auto_run)
    lecture = Lecture(["video.mp4", "transcript.txt", "summary.md"], "pdf")
    _run(lecture, lambda: runner.run_step(*KEY, "pdf"))
    assert lecture.steps == steps
    assert set(lecture.files.values()) == {"new"}


def test_a_stale_pdf_never_lets_auto_remove_take_the_new_source():
    lecture = Lecture(["video.mp4", "transcript.txt", "summary.md"], "pdf")
    seen = []

    def record(*_key):
        seen.append(dict(lecture.files))

    with patch.object(auto_remove, "auto_remove", record):
        _run(lecture, lambda: runner.run_step(*KEY, "pdf"))
    assert all(files.get("summary.pdf") != "old" for files in seen)


def test_old_output_that_cannot_go_stops_the_run_with_its_error():
    lecture = Lecture(["video.mp4", "audio.mp3"], "transcribe")
    lecture.locked = "transcript.txt"
    with patch.object(auto_remove, "auto_remove") as removal:
        _run(lecture, lambda: lecture_run.run_pipeline_for(*KEY))
    assert lecture.steps == ["transcribe"]
    assert run_state.engine.errors[SKEY]["code"] == "file_locked"
    removal.assert_not_called()


@pytest.mark.parametrize(
    "rerun,steps",
    [
        (
            lambda: lecture_run.run_pipeline_for(*KEY),
            ["audio", "transcribe", "summarize", "pdf"],
        ),
        (
            lambda: runner.run_step(*KEY, "summarize"),
            ["audio", "transcribe", "summarize", "pdf"],
        ),
        (lambda: runner.run_step(*KEY, "audio"), ["audio"]),
    ],
)
def test_the_next_run_drops_what_an_earlier_one_could_not(rerun, steps):
    lecture = Lecture(["video.mp4", "audio.mp3"], "transcribe")
    lecture.locked = "transcript.txt"
    seen = []

    def record(*_key):
        seen.append(dict(lecture.files))

    with patch.object(auto_remove, "auto_remove", record):
        _run(lecture, lambda: lecture_run.run_pipeline_for(*KEY))
        lecture.locked = None
        lecture.steps.clear()
        _run(lecture, rerun)
    assert lecture.steps == steps
    assert set(lecture.files.values()) == {"new"}
    assert all(set(files.values()) == {"new"} for files in seen)
    assert run_state.engine.errors == {} and run_state.superseded == set()


@pytest.mark.parametrize("old_failure", ["step", "figures"])
@pytest.mark.parametrize("new_outcome", ["done", "transient", "cannot_drop"])
def test_starting_over_drops_the_old_runs_waiting_retry(
    monkeypatch, old_failure, new_outcome
):
    monkeypatch.setenv("AUTO_RETRY", "true")
    lecture = Lecture(["video.mp4", "audio.mp3", "transcript.txt"], "never")
    overloaded = {"message": "x", "code": "gemini_overloaded", "params": {}}
    loops, armed = [], []

    async def step(course, name, kind, step, **opts):
        old = lecture.source == "old"
        fails = old and old_failure == "step"
        fails = fails or (not old and new_outcome == "transient")
        if step == "summarize" and fails:
            return {"status": "error", **overloaded}
        result = await Lecture.call_step(lecture, course, name, kind, step)
        if step == "summarize" and old:
            result["figures_failed"] = overloaded
        return result

    async def arrive():
        return runner.enqueue_arrival(*KEY)

    def arrive_in_auto_remove(*_key):
        """The new source lands after the old run armed its retry, the lock still held."""

        if lecture.source == "old":
            armed.append(run_state.engine.retries[SKEY]["handle"])
            lecture.files = {"video.mp4": "new"}
            lecture.source = "new"
            if new_outcome == "cannot_drop":
                lecture.files["transcript.txt"] = "old"
                lecture.locked = "transcript.txt"
            asyncio.run_coroutine_threadsafe(arrive(), loops[0]).result()

    async def go():
        loops.append(asyncio.get_running_loop())
        # As if one retry had already fired for the old source's failure.
        run_state.engine.attempts[SKEY] = 1
        await lecture_run.run_pipeline_for(*KEY)

    lecture.call_step = step
    with patch.object(auto_remove, "auto_remove", arrive_in_auto_remove):
        _run(lecture, go)
    assert armed[0].cancelled()  # or it would fire the new run's retry early
    if new_outcome == "transient":
        assert run_state.engine.retries[SKEY]["attempt"] == 1
    else:
        assert run_state.engine.retries == {} and run_state.engine.attempts == {}


def test_a_queued_lecture_is_still_answered_busy():
    async def go():
        with patch.object(runner, "run_all"), patch.object(runner.db_client, "notify"):
            assert runner.enqueue_arrival(*KEY) == "queued"
            assert runner.enqueue_arrival(*KEY) == "busy"
            await asyncio.sleep(0)

    asyncio.run(go())
    assert run_state.superseded == set()
