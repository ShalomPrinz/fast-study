import asyncio
from unittest.mock import patch

import pytest
from course import assignment_text as at
from pipeline import runner
from services.db_client import DbClientError
from services.errors import CodedError

PDF = {"name": "hw.pdf", "size": 10}
OVERLOADED = CodedError("busy", "gemini_overloaded", model="m")


def _entry(*files):
    return {"name": "A1", "files": list(files or [PDF]), "lectures": [], "docs": {}}


@pytest.fixture(autouse=True)
def clean():
    stores = (at._in_flight, at._errors, at._retries, at._attempts)
    for d in stores:
        d.clear()
    yield
    for d in stores:
        d.clear()


@pytest.fixture
def env():
    """The database and Gemini faked; `puts` records the stored texts."""

    puts = []
    db = at.db_client
    with (
        patch.object(db, "get_assignment", side_effect=lambda c, a: _entry()),
        patch.object(db, "get_assignment_file_bytes", return_value=b"data"),
        patch.object(
            db, "put_assignment_file_text", side_effect=lambda *a: puts.append(a)
        ),
        patch.object(db, "notify"),
        patch.object(at, "transcribe_assignment_file", return_value="# Q1") as gem,
    ):
        yield puts, gem


def _go(*files):
    async def run():
        statuses = [at.try_start("C", "A1", f) for f in files or ("hw.pdf",)]
        await asyncio.wait_for(asyncio.gather(*at._tasks), 5)
        return statuses

    return asyncio.run(run())


class TestCheck:
    def test_a_plain_file_runs(self, env):
        assert at.check("C", "A1", "hw.pdf", force=False) is None

    @pytest.mark.parametrize(
        "file", [{"name": "hw.pdf", "attach": False}, {"name": "a.zip"}]
    )
    def test_a_detached_or_unsupported_file_is_skipped(self, env, file):
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(file)
        assert at.check("C", "A1", file["name"], force=False) == "skipped"

    def test_an_already_transcribed_file_needs_force(self, env):
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            {**PDF, "text_mtime": 5.0}
        )
        assert at.check("C", "A1", "hw.pdf", force=False) == "skipped"
        assert at.check("C", "A1", "hw.pdf", force=True) is None

    def test_a_file_not_in_the_assignment_is_file_not_found(self, env):
        with pytest.raises(DbClientError) as e:
            at.check("C", "A1", "nope.pdf", force=False)
        assert e.value.code == "file_not_found"


class TestRun:
    def test_stores_the_text_and_clears_the_state(self, env):
        puts, gem = env
        assert _go() == ["started"]
        assert puts == [("C", "A1", "hw.pdf", "# Q1")]
        assert at.in_flight() == [] and at.errors() == {}
        assert gem.call_args.args[1] == "application/pdf"

    def test_in_flight_names_the_file(self, env):
        seen = []
        at.transcribe_assignment_file.side_effect = lambda p, m: (
            seen.append(dict(at._in_flight[at.skey("C", "A1", "hw.pdf")])) or "# Q"
        )
        _go()
        item = seen[0]
        assert (item["kind"], item["lecture"], item["file"], item["step"]) == (
            "assignment_file",
            "A1",
            "hw.pdf",
            "transcribe",
        )
        assert item["operation"] == "assignment_file_text" and item["size"] == 4

    def test_a_running_file_is_busy_and_two_files_both_run(self, env):
        puts, _ = env
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            PDF, {"name": "b.pdf", "size": 1}
        )

        async def run():
            first = at.try_start("C", "A1", "hw.pdf")
            again = at.try_start("C", "A1", "hw.pdf")
            other = at.try_start("C", "A1", "b.pdf")
            await asyncio.gather(*at._tasks)
            return first, again, other

        assert asyncio.run(run()) == ("started", "busy", "started")
        assert sorted(p[2] for p in puts) == ["b.pdf", "hw.pdf"]

    def test_empty_text_is_empty_file(self, env):
        puts, gem = env
        gem.return_value = "  "
        _go()
        assert puts == []
        rec = at.errors()[at.skey("C", "A1", "hw.pdf")]
        assert (rec["code"], rec["params"], rec["file"]) == (
            "empty_file",
            {"file": "hw.pdf"},
            "hw.pdf",
        )

    def test_an_empty_upload_is_unreadable(self, env):
        at.db_client.get_assignment_file_bytes.return_value = b""
        _go()
        rec = at.errors()[at.skey("C", "A1", "hw.pdf")]
        assert rec["code"] == "file_text_unreadable"

    def test_a_file_over_the_cap_is_material_too_large(self, env):
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            {"name": "big.pdf", "size": 11 * 1024 * 1024}
        )
        _go("big.pdf")
        rec = at.errors()[at.skey("C", "A1", "big.pdf")]
        assert rec["code"] == "material_too_large"

    @pytest.mark.parametrize("code", ["file_not_found", "lecture_not_found"])
    def test_a_gone_file_ends_quietly_on_the_put(self, env, code):
        at.db_client.put_assignment_file_text.side_effect = DbClientError("x", code)
        _go()
        assert at.errors() == {} and at.in_flight() == []

    def test_a_locked_file_is_an_error(self, env):
        at.db_client.put_assignment_file_text.side_effect = DbClientError(
            "locked", "file_locked"
        )
        _go()
        assert at.errors()[at.skey("C", "A1", "hw.pdf")]["code"] == "file_locked"

    def test_a_new_run_clears_the_old_error(self, env):
        at._errors[at.skey("C", "A1", "hw.pdf")] = {"code": "x"}
        _go()
        assert at.errors() == {}


class TestRetry:
    def _fail_transient(self, env):
        _, gem = env
        gem.side_effect = OVERLOADED

    def test_a_transient_failure_arms_a_retry(self, env):
        self._fail_transient(env)

        async def run():
            at.try_start("C", "A1", "hw.pdf")
            await asyncio.gather(*at._tasks)
            key = at.skey("C", "A1", "hw.pdf")
            rec = dict(at._errors[key])
            assert key in at._retries
            at.cancel_all_retries()
            return rec

        with (
            patch.object(at.auto_retry.settings, "auto_retry", return_value=True),
            patch.object(at.auto_retry.settings, "auto_retry_count", return_value=3),
            patch.object(at.auto_retry.settings, "auto_retry_minutes", return_value=1),
        ):
            rec = asyncio.run(run())
        assert rec["code"] == "gemini_overloaded"
        assert rec["retry"]["attempt"] == 1 and rec["retry"]["of"] == 3

    def test_a_non_transient_failure_arms_nothing(self, env):
        _, gem = env
        gem.side_effect = RuntimeError("boom")
        _go()
        assert at._retries == {}

    def test_firing_reruns_and_success_clears(self, env):
        puts, gem = env
        gem.side_effect = [OVERLOADED, "# ok"]

        async def run():
            at.try_start("C", "A1", "hw.pdf")
            await asyncio.gather(*at._tasks)
            assert at.run_retry_now("C", "A1", "hw.pdf")
            await asyncio.gather(*at._tasks)

        with (
            patch.object(at.auto_retry.settings, "auto_retry", return_value=True),
            patch.object(at.auto_retry.settings, "auto_retry_count", return_value=3),
            patch.object(at.auto_retry.settings, "auto_retry_minutes", return_value=1),
        ):
            asyncio.run(run())
        assert puts and at.errors() == {} and at._attempts == {}


class TestPrune:
    def test_errors_live_while_the_file_exists(self):
        key = at.skey("C", "A1", "hw.pdf")
        at._errors[key] = {"course": "C", "lecture": "A1", "file": "hw.pdf"}
        before = at.errors()
        assert at.prune_errors(before, {("C", "A1", "hw.pdf")}) is False
        assert at.prune_errors(before, {("C", "A1", "other.pdf")}) is True
        assert at.errors() == {}


def test_status_carries_the_transcription_state():
    key = at.skey("C", "A1", "hw.pdf")
    at._errors[key] = {"kind": "assignment_file"}
    at._in_flight["k2"] = {"kind": "assignment_file"}
    status = runner.get_status()
    assert status["errors"][key] == {"kind": "assignment_file"}
    assert {"kind": "assignment_file"} in status["in_flight"]
