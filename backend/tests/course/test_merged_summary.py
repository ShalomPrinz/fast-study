import asyncio
from unittest.mock import patch

import pytest
import timing
from course import merged
from course import merged_summary as ms
from services import auto_retry
from services.job_engine import error_record

ENTRY = {
    "title": "My Title",
    "parts": [{"name": "a"}, {"name": "b"}],
    "has_markdown": True,
}


@pytest.fixture(autouse=True)
def clean():
    for d in (
        ms.engine.live,
        ms.engine.errors,
        ms.engine.retries,
        ms.engine.attempts,
        merged.engine.locks,
    ):
        d.clear()
    yield
    for d in (
        ms.engine.live,
        ms.engine.errors,
        ms.engine.retries,
        ms.engine.attempts,
        merged.engine.locks,
    ):
        d.clear()


@pytest.fixture
def env():
    """The database, Gemini, the renderer and Drive faked; `calls` records what happened."""

    calls = []
    db = ms.db_client

    def convert(path):
        pdf = path.rsplit(".", 1)[0] + ".pdf"
        open(pdf, "wb").write(b"%PDF")
        return pdf, None

    with (
        patch.object(
            db, "get_merged", side_effect=lambda c, n: {"name": n, "entry": ENTRY}
        ),
        patch.object(db, "get_merged_markdown", return_value="# a\n\n---\n\n# b\n"),
        patch.object(
            db, "put_merged_summary_markdown", side_effect=lambda *a: calls.append("md")
        ),
        patch.object(
            db, "put_merged_summary_pdf", side_effect=lambda *a: calls.append("pdf")
        ),
        patch.object(
            db,
            "put_merged_summary_warning",
            side_effect=lambda c, n, t: calls.append(("warn", t)),
        ),
        patch.object(db, "notify"),
        patch.object(
            ms,
            "summarize_merged",
            side_effect=lambda md, n, _s: calls.append(("gemini", n)) or "# S",
        ),
        patch.object(ms, "convert_to_pdf", side_effect=convert),
        patch.object(
            ms,
            "upload_to_drive",
            side_effect=lambda *a: calls.append(("drive", a[1:])) or "url",
        ) as drive,
        patch.object(ms.settings, "drive_enabled", return_value=False),
    ):
        yield calls, drive


def _go(course="C", name="N"):
    async def run():
        status = ms.try_start(course, name)
        steps = ms.engine.in_flight()[0]["steps"]
        await asyncio.wait_for(asyncio.gather(*ms.engine.tasks), 5)
        return status, steps

    return asyncio.run(run())


class TestValidate:
    def test_no_merge_is_404(self, env):
        ms.db_client.get_merged.side_effect = lambda c, n: {"name": n, "entry": None}
        with pytest.raises(merged.Refused) as e:
            ms.validate("C", "N")
        assert (e.value.status, e.value.body["code"]) == (404, "merged_not_found")

    def test_no_snapshot_is_409(self, env):
        ms.db_client.get_merged.side_effect = lambda c, n: {
            "name": n,
            "entry": {**ENTRY, "has_markdown": False},
        }
        with pytest.raises(merged.Refused) as e:
            ms.validate("C", "N")
        assert (e.value.status, e.value.body["code"]) == (
            409,
            "merged_snapshot_missing",
        )
        assert e.value.body["params"] == {"title": "My Title"}

    def test_the_stored_name_is_returned(self, env):
        assert ms.validate("C", "N") == "N"


class TestRun:
    def test_happy_path_skips_drive_when_off(self, env):
        calls, drive = env
        status, steps = _go()
        assert status == "started" and steps == ["summarize", "pdf"]
        assert calls == [("gemini", 2), "md", "pdf", ("warn", "")]
        drive.assert_not_called()
        assert ms.engine.errors == {} and ms.engine.in_flight() == []

    def test_drive_uploads_to_the_course_folder_under_the_title(self, env):
        calls, drive = env
        with patch.object(ms.settings, "drive_enabled", return_value=True):
            _, steps = _go()
        assert steps == ["summarize", "pdf", "drive"]
        assert drive.call_args.args[1:] == ("C", "My Title - summary.pdf")
        assert drive.call_args.kwargs == {}

    def test_in_flight_reports_the_active_step_and_its_size(self, env):
        seen = []
        ms.summarize_merged.side_effect = lambda md, n, _s: (
            seen.append(dict(ms.engine.live[ms.skey("C", "N")])) or "# S"
        )
        _go()
        item = seen[0]
        assert (item["kind"], item["step"], item["operation"]) == (
            "merged_summary",
            "summarize",
            "merged_summarize",
        )
        assert item["size"] == len("# a\n\n---\n\n# b\n")
        assert item["waiting"] is False

    def test_a_second_trigger_is_busy(self, env):
        async def run():
            first = ms.try_start("C", "N")
            second = ms.try_start("C", "N")
            await asyncio.gather(*ms.engine.tasks)
            return first, second

        assert asyncio.run(run()) == ("started", "busy")

    def test_a_step_failure_is_recorded_with_its_step(self, env):
        ms.convert_to_pdf.side_effect = CodedErr()
        _go()
        record = ms.engine.errors[ms.skey("C", "N")]
        assert (record["step"], record["code"], record["blocked"]) == (
            "pdf",
            "x",
            False,
        )

    def test_an_empty_summary_is_empty_file(self, env):
        ms.summarize_merged.side_effect = lambda md, n, _s: "  "
        _go()
        record = ms.engine.errors[ms.skey("C", "N")]
        assert (record["step"], record["code"], record["params"]) == (
            "summarize",
            "empty_file",
            {"file": "summary.md"},
        )

    def test_quota_error_names_gemini_and_retries_a_per_minute_one(self, env):
        from services.errors import CodedError

        ms.summarize_merged.side_effect = CodedError(
            "q",
            "gemini_quota_exhausted",
            scope="per_minute",
            model="m",
            limit="l",
            tier="t",
        )
        with patch.object(
            auto_retry,
            "next_retry",
            return_value=({"attempt": 1, "of": 3, "at": "t"}, 3600),
        ):

            async def run():
                ms.try_start("C", "N")
                await asyncio.gather(*ms.engine.tasks)
                record = ms.engine.errors[ms.skey("C", "N")]
                assert ms.engine.cancel_retry(ms.skey("C", "N"))
                return record

            record = asyncio.run(run())
        assert record["provider"] == "gemini"
        assert "retry" not in record

    def test_the_next_run_clears_the_old_error(self, env):
        ms.summarize_merged.side_effect = lambda md, n, _s: ""
        _go()
        assert ms.engine.errors
        ms.summarize_merged.side_effect = lambda md, n, _s: "# S"
        _go()
        assert ms.engine.errors == {}

    def test_the_run_holds_the_courses_merge_lock(self, env):
        held = []
        ms.summarize_merged.side_effect = lambda md, n, _s: (
            held.append(merged.engine.lock("C").locked()) or "# S"
        )
        _go()
        assert held == [True]


def CodedErr():
    from services.errors import CodedError

    return CodedError("boom", "x")


class TestStatusAndTiming:
    def test_merged_summarize_is_an_allowed_timing_operation(self):
        assert timing.record("merged_summarize", 10, 1.0) == {"status": "ok"}

    def test_status_folds_in_the_new_kind(self, env):
        from pipeline import status as pipeline_status

        error = error_record("pdf", "x")
        ms.engine.errors["C||N||merged_summary"] = error
        status = pipeline_status.get_status()
        assert status["errors"]["C||N||merged_summary"] == error
