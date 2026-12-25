import asyncio
from unittest.mock import patch

import pytest
from course import assignment_text as at
from pipeline import runner
from pipeline import status as pipeline_status
from services import settings
from services.db_client import DbClientError
from services.errors import CodedError
from services.job_engine import error_record, now_iso

PDF = {"name": "hw.pdf", "size": 10}
OVERLOADED = CodedError("busy", "gemini_overloaded", model="m")


def _entry(*files):
    return {"name": "A1", "files": list(files or [PDF]), "lectures": [], "docs": {}}


@pytest.fixture(autouse=True)
def clean():
    stores = (at.engine.live, at.engine.errors, at.engine.retries, at.engine.attempts)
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
        await asyncio.wait_for(asyncio.gather(*at.engine.tasks), 5)
        return statuses

    return asyncio.run(run())


class TestCheck:
    def test_a_plain_file_runs(self, env):
        assert at.request("C", "A1", "hw.pdf", force=False) is None

    @pytest.mark.parametrize(
        "file", [{"name": "hw.pdf", "attach": False}, {"name": "a.zip"}]
    )
    def test_a_detached_or_unsupported_file_is_skipped(self, env, file):
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(file)
        assert at.request("C", "A1", file["name"], force=False) == "skipped"

    def test_an_already_transcribed_file_needs_force(self, env):
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            {**PDF, "text_mtime": 5.0}
        )
        assert at.request("C", "A1", "hw.pdf", force=False) == "skipped"
        assert at.request("C", "A1", "hw.pdf", force=True) is None

    def test_a_file_not_in_the_assignment_is_file_not_found(self, env):
        with pytest.raises(DbClientError) as e:
            at.request("C", "A1", "nope.pdf", force=False)
        assert e.value.code == "file_not_found"


class TestSwitchedOff:
    def test_a_run_for_a_switched_off_file_calls_nothing_and_leaves_no_error(self, env):
        puts, gem = env
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            {**PDF, "attach": False}
        )
        assert _go() == ["started"]
        gem.assert_not_called()
        assert puts == [] and at.engine.errors == {}


class TestReplacedMidRun:
    @pytest.mark.parametrize("old_text", ["text of old", ""])
    def test_the_new_files_text_is_stored_not_the_old_ones(self, env, old_text):
        puts, gem = env
        disk = {"data": b"old"}
        at.db_client.get_assignment_file_bytes.side_effect = lambda *a: disk["data"]

        def transcribe(path, mime):
            replaced = path.read_bytes() == b"new"
            disk["data"] = b"new"
            return "text of new" if replaced else old_text

        gem.side_effect = transcribe
        assert _go() == ["started"]
        assert puts == [("C", "A1", "hw.pdf", "text of new")]
        assert at.engine.errors == {}


class TestRereadFails:
    def _reread(self, code):
        at.db_client.get_assignment_file_bytes.side_effect = [
            b"data",
            DbClientError("x", code),
        ]

    def test_the_text_is_still_stored(self, env):
        puts, _ = env
        self._reread("storage_error")
        _go()
        assert puts == [("C", "A1", "hw.pdf", "# Q1")]
        assert at.engine.errors == {}

    def test_the_runs_own_failure_is_recorded_and_retried(self, env):
        _, gem = env
        gem.side_effect = OVERLOADED
        self._reread("storage_error")
        key = at.skey("C", "A1", "hw.pdf")

        async def run():
            at.try_start("C", "A1", "hw.pdf")
            await asyncio.gather(*at.engine.tasks)
            assert at.engine.errors[key]["code"] == "gemini_overloaded"
            assert key in at.engine.retries
            at.engine.cancel_all_retries()

        with (
            patch.object(settings, "auto_retry", return_value=True),
            patch.object(settings, "auto_retry_count", return_value=3),
            patch.object(settings, "auto_retry_minutes", return_value=1),
        ):
            asyncio.run(run())

    def test_a_gone_file_ends_quietly(self, env):
        puts, gem = env
        gem.side_effect = OVERLOADED
        self._reread("file_not_found")
        _go()
        assert puts == []
        assert at.engine.errors == {} and at.engine.retries == {}


class TestConvert:
    def _file(self, name, data, env):
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            {"name": name, "size": 1}
        )
        at.db_client.get_assignment_file_bytes.return_value = data

    def test_text_is_stored_as_is_without_gemini(self, env):
        puts, gem = env
        self._file("a.txt", "שלום".encode(), env)
        assert at.request("C", "A1", "a.txt", force=False) == "done"
        assert puts == [("C", "A1", "a.txt", "שלום")]
        gem.assert_not_called()

    def test_invalid_utf8_is_replaced(self, env):
        puts, _ = env
        self._file("a.csv", b"a,\xff", env)
        assert at.request("C", "A1", "a.csv", force=False) == "done"
        assert puts[0][3] == "a,\ufffd"

    @pytest.mark.parametrize(
        "data",
        [
            "שלום עולם".encode("cp1255"),
            "שלום עולם".encode("utf-16"),
            b"\xef\xbb\xbf" + "שלום עולם".encode(),
        ],
        ids=["cp1255", "utf16_bom", "utf8_bom"],
    )
    def test_other_encodings_are_decoded(self, env, data):
        puts, _ = env
        self._file("a.txt", data, env)
        assert at.request("C", "A1", "a.txt", force=False) == "done"
        assert puts[0][3] == "שלום עולם"

    def test_a_corrupt_office_file_is_unreadable(self, env):
        puts, _ = env
        self._file("a.docx", b"not a zip", env)
        assert at.request("C", "A1", "a.docx", force=False) == "done"
        assert puts == []
        err = at.engine.errors[at.skey("C", "A1", "a.docx")]
        assert err["code"] == "file_text_unreadable" and err["params"] == {
            "file": "a.docx"
        }

    def test_a_later_success_clears_the_error(self, env):
        self._file("a.txt", b"", env)
        at.request("C", "A1", "a.txt", force=False)
        assert at.engine.errors
        at.db_client.get_assignment_file_bytes.return_value = b"x"
        at.request("C", "A1", "a.txt", force=True)
        assert at.engine.errors == {}

    def test_an_image_is_skipped_even_forced(self, env):
        puts, _ = env
        self._file("a.png", b"x", env)
        assert at.request("C", "A1", "a.png", force=True) == "skipped"
        assert puts == []

    def test_force_reconverts_stored_text(self, env):
        puts, _ = env
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            {"name": "a.md", "size": 1, "text_mtime": 3.0}
        )
        at.db_client.get_assignment_file_bytes.return_value = b"# t"
        assert at.request("C", "A1", "a.md", force=False) == "skipped"
        assert at.request("C", "A1", "a.md", force=True) == "done"
        assert len(puts) == 1


class TestForcedPdf:
    def test_force_starts_fresh_after_a_failed_retry(self, env):
        key = at.skey("C", "A1", "hw.pdf")
        at.engine.errors[key] = {"code": "gemini_overloaded"}
        at.engine.attempts[key] = 3
        assert _go() == ["started"]
        assert at.engine.errors == {} and key not in at.engine.attempts


class TestRun:
    def test_stores_the_text_and_clears_the_state(self, env):
        puts, gem = env
        assert _go() == ["started"]
        assert puts == [("C", "A1", "hw.pdf", "# Q1")]
        assert at.engine.in_flight() == [] and at.engine.errors == {}
        assert gem.call_args.args[1] == "application/pdf"

    def test_in_flight_names_the_file(self, env):
        seen = []
        at.transcribe_assignment_file.side_effect = lambda p, m: (
            seen.append(dict(at.engine.live[at.skey("C", "A1", "hw.pdf")])) or "# Q"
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
            await asyncio.gather(*at.engine.tasks)
            return first, again, other

        assert asyncio.run(run()) == ("started", "busy", "started")
        assert sorted(p[2] for p in puts) == ["b.pdf", "hw.pdf"]

    def test_empty_text_is_empty_file(self, env):
        puts, gem = env
        gem.return_value = "  "
        _go()
        assert puts == []
        rec = at.engine.errors[at.skey("C", "A1", "hw.pdf")]
        assert (rec["code"], rec["params"], rec["file"]) == (
            "empty_file",
            {"file": "hw.pdf"},
            "hw.pdf",
        )

    def test_an_empty_upload_is_unreadable(self, env):
        at.db_client.get_assignment_file_bytes.return_value = b""
        _go()
        rec = at.engine.errors[at.skey("C", "A1", "hw.pdf")]
        assert rec["code"] == "file_text_unreadable"

    def test_a_file_over_the_cap_is_material_too_large(self, env):
        at.db_client.get_assignment.side_effect = lambda c, a: _entry(
            {"name": "big.pdf", "size": 11 * 1024 * 1024}
        )
        _go("big.pdf")
        rec = at.engine.errors[at.skey("C", "A1", "big.pdf")]
        assert rec["code"] == "material_too_large"

    @pytest.mark.parametrize("code", ["file_not_found", "lecture_not_found"])
    def test_a_gone_file_ends_quietly_on_the_put(self, env, code):
        at.db_client.put_assignment_file_text.side_effect = DbClientError("x", code)
        _go()
        assert at.engine.errors == {} and at.engine.in_flight() == []

    def test_a_locked_file_is_an_error(self, env):
        at.db_client.put_assignment_file_text.side_effect = DbClientError(
            "locked", "file_locked"
        )
        _go()
        assert at.engine.errors[at.skey("C", "A1", "hw.pdf")]["code"] == "file_locked"

    def test_a_new_run_clears_the_old_error(self, env):
        at.engine.errors[at.skey("C", "A1", "hw.pdf")] = {"code": "x"}
        _go()
        assert at.engine.errors == {}


class TestRetry:
    def _fail_transient(self, env):
        _, gem = env
        gem.side_effect = OVERLOADED

    def test_a_transient_failure_arms_a_retry(self, env):
        self._fail_transient(env)

        async def run():
            at.try_start("C", "A1", "hw.pdf")
            await asyncio.gather(*at.engine.tasks)
            key = at.skey("C", "A1", "hw.pdf")
            rec = dict(at.engine.errors[key])
            assert key in at.engine.retries
            at.engine.cancel_all_retries()
            return rec

        with (
            patch.object(settings, "auto_retry", return_value=True),
            patch.object(settings, "auto_retry_count", return_value=3),
            patch.object(settings, "auto_retry_minutes", return_value=1),
        ):
            rec = asyncio.run(run())
        assert rec["code"] == "gemini_overloaded"
        assert rec["retry"]["attempt"] == 1 and rec["retry"]["of"] == 3

    def test_a_non_transient_failure_arms_nothing(self, env):
        _, gem = env
        gem.side_effect = RuntimeError("boom")
        _go()
        assert at.engine.retries == {}

    def test_firing_reruns_and_success_clears(self, env):
        puts, gem = env
        gem.side_effect = [OVERLOADED, "# ok"]

        async def run():
            at.try_start("C", "A1", "hw.pdf")
            await asyncio.gather(*at.engine.tasks)
            assert at.engine.run_retry_now(at.skey("C", "A1", "hw.pdf"))
            await asyncio.gather(*at.engine.tasks)

        with (
            patch.object(settings, "auto_retry", return_value=True),
            patch.object(settings, "auto_retry_count", return_value=3),
            patch.object(settings, "auto_retry_minutes", return_value=1),
        ):
            asyncio.run(run())
        assert puts and at.engine.errors == {} and at.engine.attempts == {}


class TestPrune:
    def test_errors_live_while_the_file_exists(self):
        key = at.skey("C", "A1", "hw.pdf")
        at.engine.errors[key] = {"course": "C", "lecture": "A1", "file": "hw.pdf"}

        def prune(file):
            tree = [{"name": "C", "assignments": [_entry({"name": file})]}]
            with (
                patch.object(runner.db_client, "get_tree", return_value=tree),
                patch.object(runner.db_client, "notify") as notify,
            ):
                asyncio.run(pipeline_status.prune_stale_errors())
            return notify.called

        assert prune("hw.pdf") is False and key in at.engine.errors
        assert prune("other.pdf") is True
        assert at.engine.errors == {}


def test_status_carries_the_transcription_state():
    key = at.skey("C", "A1", "hw.pdf")
    error = error_record("transcribe", "x", kind="assignment_file", file="hw.pdf")
    live = {
        "course": "C",
        "lecture": "A1",
        "kind": "assignment_file",
        "step": "transcribe",
        "started_at": now_iso(),
    }
    at.engine.errors[key] = error
    at.engine.live["k2"] = live
    status = pipeline_status.get_status()
    assert status["errors"][key] == error
    assert live in status["in_flight"]
