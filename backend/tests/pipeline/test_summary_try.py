"""The test summary: written beside the lecture's own, then taken through the summarize step or dropped."""

import asyncio
import threading
from unittest.mock import patch

import backend_main
import pytest
from fastapi.testclient import TestClient
from pipeline import executors, run_state, runner, summary_try
from pipeline import status as pipeline_status
from pipeline.executors import SummaryDraft
from services import db_client
from services.errors import CodedError

KEY = ("C", "L", "lecture")
SKEY = run_state.skey(*KEY)
URL = "/courses/C/lectures/L/summary-try"
DRAFT = SummaryDraft("# ניסיון", None, True, ["m.pdf"], ["שאלות"], False)

client = TestClient(backend_main.app)


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setattr(db_client, "notify", lambda *_t: None)
    monkeypatch.setenv("DRIVE_ENABLED", "true")
    stores = (
        summary_try.engine.live,
        summary_try.engine.errors,
        summary_try.tries,
        run_state.engine.live,
        run_state.engine.errors,
        run_state.superseded,
    )
    yield
    for store in stores:
        store.clear()


@pytest.fixture
def written(monkeypatch):
    """What reached the lecture's folder, in order; its PDF and Drive link exist unless a test drops them."""

    calls, on_disk = (
        [],
        {"transcript.txt", "summary.md", "summary.pdf", "drive_url.txt"},
    )
    monkeypatch.setattr(db_client, "file_exists", lambda c, l, k, name: name in on_disk)
    monkeypatch.setattr(
        db_client, "put_summary", lambda *a, **k: calls.append(("summary", a[3], k))
    )

    def step(name):
        def run(*_a, **opts):
            calls.append((name, opts))
            return {"status": "done"}

        return run

    for name in ("pdf", "drive"):
        monkeypatch.setitem(executors.EXECUTORS, name, step(name))
    return calls, on_disk


async def _settle():
    for engine in (summary_try.engine, run_state.engine):
        while engine.tasks:
            await asyncio.gather(*engine.tasks)


def _try(draft=DRAFT, pdf=b"%PDF"):
    async def go():
        assert summary_try.try_start(*KEY) == "started"
        await _settle()

    writes = {"side_effect" if isinstance(draft, Exception) else "return_value": draft}
    renders = {"side_effect" if isinstance(pdf, Exception) else "return_value": pdf}
    with (
        patch.object(executors, "write_draft", **writes),
        patch.object(executors, "render_draft", **renders),
    ):
        asyncio.run(go())


def test_a_try_writes_nothing_and_is_read_back(written):
    _try()
    assert client.get(URL).json() == {
        "status": "done",
        "started_at": None,
        "content": "# ניסיון",
        "has_pdf": True,
        "error": None,
    }
    assert client.get(f"{URL}/pdf").content == b"%PDF"
    assert client.get(URL, params={"kind": "recitation"}).json()["status"] == "none"
    assert written[0] == []
    assert SKEY not in client.get("/status").json()["errors"]


def test_a_failed_render_keeps_the_text():
    _try(pdf=RuntimeError("latex"))
    state = client.get(URL).json()
    assert (state["status"], state["content"], state["has_pdf"]) == (
        "done",
        "# ניסיון",
        False,
    )
    assert client.get(f"{URL}/pdf").json()["code"] == "summary_try_missing"


def test_a_failure_is_the_trys_own_and_arms_no_retry():
    _try(CodedError("busy", "gemini_overloaded", model="m"))
    state = client.get(URL).json()
    assert (state["status"], state["error"]["code"]) == ("error", "gemini_overloaded")
    assert "retry" not in state["error"]
    assert SKEY not in run_state.engine.errors


def test_a_try_dropped_while_it_runs_leaves_nothing():
    async def go():
        gate = threading.Event()

        def slow(*_a):
            gate.wait(5)
            return DRAFT

        with (
            patch.object(executors, "write_draft", slow),
            patch.object(executors, "render_draft", return_value=b""),
        ):
            summary_try.try_start(*KEY)
            assert summary_try.try_start(*KEY) == "busy"
            assert summary_try.state(*KEY)["status"] == "running"
            summary_try.drop(*KEY)
            gate.set()
            await _settle()
        assert summary_try.state(*KEY)["status"] == "none"

    asyncio.run(go())


def test_a_lecture_with_nothing_to_summarize_is_refused():
    with patch.object(executors, "summarize_ready", return_value=False):
        r = client.post(URL)
    assert (r.status_code, r.json()["code"]) == (409, "missing_prerequisite")


def _replace():
    async def go():
        draft = summary_try.tries[SKEY].draft
        assert runner.try_run_step(*KEY, "summarize", draft=draft) == "started"
        await _settle()

    asyncio.run(go())


def test_replacing_stores_the_draft_and_refreshes_what_was_made_from_the_old_one(
    written, put_materials
):
    _try()
    with patch.object(executors, "write_draft") as gemini:
        _replace()
    gemini.assert_not_called()
    assert written[0] == [
        ("summary", "# ניסיון", {"fresh": True}),
        ("pdf", {"fresh": True}),
        ("drive", {}),
    ]
    put_materials.assert_called_once_with(*KEY, ["m.pdf"], ["שאלות"])
    assert client.get(URL).json()["status"] == "none"
    assert run_state.engine.live == {} and run_state.engine.errors == {}


def test_replacing_makes_no_pdf_that_was_not_there(written):
    written[1].discard("summary.pdf")
    _try()
    _replace()
    assert [c[0] for c in written[0]] == ["summary"]


def test_a_draft_that_could_not_be_stored_is_kept(written, monkeypatch):
    def locked(*_a, **_k):
        raise db_client.DbClientError("open", "file_locked", file="summary.md")

    monkeypatch.setattr(db_client, "put_summary", locked)
    _try()
    _replace()
    assert run_state.engine.errors[SKEY]["code"] == "file_locked"
    assert client.get(URL).json()["status"] == "done"
    assert written[0] == []


def test_replacing_does_not_lift_the_gemini_quota_stop(written):
    block = {"message": "quota", "params": {}}
    with patch.object(run_state, "summarize_block", block):
        _try()
        _replace()
        assert run_state.summarize_block is block


def test_nothing_to_replace_with_is_404():
    r = client.post(f"{URL}/replace")
    assert (r.status_code, r.json()["code"]) == (404, "summary_try_missing")


def test_a_new_source_and_the_user_both_drop_it(monkeypatch):
    monkeypatch.setenv("AUTO_RUN", "off")
    _try()
    client.post("/courses/C/lectures/L/video-arrived")
    assert client.get(URL).json()["status"] == "none"
    _try()
    assert client.delete(URL).json() == {"status": "ok"}
    assert client.get(URL).json()["status"] == "none"


def test_a_renamed_lecture_leaves_no_try_under_its_old_name():
    """Or a lecture given that name later would show it, and could be replaced with it."""

    _try()
    for name, status in (("L", "done"), ("L2", "none")):
        node = {"name": "C", "lectures": [{"name": name}]}
        with patch.object(db_client, "get_tree", return_value=[node]):
            asyncio.run(pipeline_status.prune_stale_errors())
        assert client.get(URL).json()["status"] == status


def test_render_draft_puts_the_crops_beside_the_text():
    figures = executors.FigureSources()
    figures.files["fig1.png"] = b"png"
    seen = {}

    def convert(md):
        folder = executors.Path(md).parent
        seen["figure"] = (folder / "figures" / "fig1.png").read_bytes()
        out = folder / "summary.pdf"
        out.write_bytes(b"%PDF")
        return str(out), None

    draft = SummaryDraft("# T", figures, True, [], [], False)
    with patch.object(executors, "convert_to_pdf", convert):
        assert executors.render_draft(draft) == b"%PDF"
    assert seen["figure"] == b"png"
