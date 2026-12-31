"""A new summary never travels with the PDF of the one before it: a redo whose old PDF was open elsewhere
when it was deleted leaves summary.pdf on disk, and `next_step` goes by the file existing."""

import asyncio
from pathlib import Path
from unittest.mock import Mock, patch

import pytest
from pipeline import executors, lecture_run, run_state, runner
from services.db_client import DbClientError

KEY = ("C1", "L1", "lecture")
SKEY = run_state.skey(*KEY)
# Read at import, before conftest's no_old_pdf replaces it.
_delete_old_pdf = executors._delete_old_pdf


class Disk:
    """One lecture's files behind `db_client`, one of which another program may hold open."""

    def __init__(self, files, locked=None):
        self.files = dict(files)
        self.locked = locked
        self.uploads = []
        self.events = []

    def _check(self, name):
        if name == self.locked and name in self.files:
            raise DbClientError(f"{name} is open", code="file_locked", file=name)

    def delete(self, _c, _l, _k, name):
        self._check(name)
        self.files.pop(name, None)
        self.events.append(f"delete {name}")

    def put(self, _c, _l, _k, name, data):
        self._check(name)
        self.files[name] = data

    def upload(self, c, l, k, name, src):
        self.put(c, l, k, name, src.read_bytes())

    def download(self, _c, _l, _k, name, dest):
        dest.write_bytes(self.files[name])
        return len(self.files[name])

    def to_drive(self, pdf, *_a, **_k):
        self.uploads.append(Path(pdf).read_bytes())
        return "https://drive/x"


def _render(md_path):
    out = Path(md_path).with_suffix(".pdf")
    out.write_bytes(b"pdf of " + Path(md_path).read_bytes())
    return str(out), None


@pytest.fixture(autouse=True)
def clean(monkeypatch, no_old_pdf):
    monkeypatch.setattr(executors, "_delete_old_pdf", _delete_old_pdf)
    monkeypatch.setenv("DRIVE_ENABLED", "true")
    monkeypatch.setenv("SUMMARY_FIGURES", "false")
    yield
    for state in (run_state.engine.locks, run_state.engine.errors):
        state.clear()


def _run(disk, *runs) -> Mock:
    """Await each run over `disk`; returns the summarize mock."""

    db = runner.db_client
    summarize = Mock(
        side_effect=lambda *_a, **_k: disk.events.append("gemini") or "new"
    )

    async def go():
        for run in runs:
            await run()

    with (
        patch.object(db, "file_exists", lambda c, l, k, name: name in disk.files),
        patch.object(db, "delete_file", disk.delete),
        patch.object(db, "put_file_bytes", disk.put),
        patch.object(db, "upload_file", disk.upload),
        patch.object(db, "download_file", disk.download),
        patch.object(db, "get_summary", lambda *_a: disk.files["summary.md"].decode()),
        patch.object(
            db,
            "put_summary",
            lambda c, l, k, text, **_o: disk.put(c, l, k, "summary.md", text.encode()),
        ),
        patch.object(db, "list_materials", return_value=[]),
        patch.object(db, "get_tree", return_value=[]),
        patch.object(db, "notify", lambda *topics: disk.events.append(topics)),
        patch.object(executors, "summarize", summarize),
        patch.object(executors, "convert_to_pdf", _render),
        patch.object(executors.google_auth, "get_credentials"),
        patch.object(executors, "upload_to_drive", disk.to_drive),
    ):
        asyncio.run(go())
    return summarize


def _pipeline():
    return lecture_run.run_pipeline_for(*KEY)


def _summarize_alone():
    return lecture_run.run_lone_step(*KEY, "summarize")


# What a refused redo leaves: the summary and the share link gone, the PDF still there.
LEFT_BY_REDO = {"audio.mp3": b"a", "transcript.txt": b"t", "summary.pdf": b"old"}


@pytest.mark.parametrize("runs", [(_pipeline,), (_summarize_alone, _pipeline)])
def test_a_new_summary_gets_a_new_pdf_before_drive(runs):
    disk = Disk(LEFT_BY_REDO)
    _run(disk, *runs)
    assert disk.uploads == [b"pdf of new"]
    assert run_state.engine.errors == {}
    # The page hears the PDF went before the minutes Gemini takes.
    start = disk.events.index("delete summary.pdf")
    assert disk.events[start : start + 3] == [
        "delete summary.pdf",
        ("tree",),
        "gemini",
    ]


def test_a_pdf_still_open_stops_the_run_before_gemini_and_drive():
    disk = Disk(LEFT_BY_REDO, locked="summary.pdf")
    summarize = _run(disk, _pipeline)
    error = run_state.engine.errors[SKEY]
    assert (error["step"], error["code"]) == ("summarize", "file_locked")
    assert error["params"] == {"file": "summary.pdf"}
    summarize.assert_not_called()
    assert disk.uploads == [] and disk.files == LEFT_BY_REDO
