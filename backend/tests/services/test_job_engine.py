"""The shared run bookkeeping on its own: flight, pruning, tasks and the auto-retry timers. The timers
are armed for real (delay 10 min) and fired through `run_retry_now` or `_fire_retry`."""

import asyncio

import pytest
from services import db_client
from services.job_engine import JobEngine, error_record

OVERLOADED = {"code": "gemini_overloaded", "params": {}}


@pytest.fixture(autouse=True)
def pings(monkeypatch):
    for var in ("AUTO_RETRY", "AUTO_RETRY_COUNT", "AUTO_RETRY_MINUTES"):
        monkeypatch.delenv(var, raising=False)
    sent = []
    monkeypatch.setattr(db_client, "notify", lambda *topics: sent.append(topics))
    return sent


def _on_loop(fn):
    async def go():
        return fn()

    return asyncio.run(go())


def _failed(engine, key="k", record=OVERLOADED, **request):
    engine.errors[key] = dict(record)
    engine.schedule_retry(key, **request)
    return engine.errors[key]


class TestErrorRecord:
    def test_an_unnamed_failure_is_unknown_and_names_no_provider(self):
        assert error_record("pdf", "boom") == {
            "step": "pdf",
            "message": "boom",
            "code": "unknown_error",
            "params": {},
            "provider": None,
            "blocked": False,
        }

    @pytest.mark.parametrize(
        "code,provider",
        [
            ("gemini_quota_exhausted", "gemini"),
            ("gemini_quota_blocked", "gemini"),
            ("groq_rate_limited", "groq"),
            ("groq_rate_limit_blocked", "groq"),
            ("gemini_overloaded", None),
        ],
    )
    def test_a_limit_names_its_provider(self, code, provider):
        assert error_record("s", "m", code=code)["provider"] == provider

    def test_the_place_rides_beside_the_failure(self):
        record = error_record("s", "m", course="C", file="hw.pdf", blocked=True)
        assert (record["course"], record["file"]) == ("C", "hw.pdf")
        assert record["blocked"] is True


class TestFlight:
    def test_begin_drops_the_old_error_and_pings_once(self, pings):
        engine = JobEngine()
        engine.errors["k"] = {}
        assert engine.begin("k", {"step": "a"}) is True
        assert engine.live == {"k": {"step": "a"}} and engine.errors == {}
        assert pings == [("runner",)]

    def test_a_key_in_flight_is_refused_untouched(self, pings):
        engine = JobEngine()
        engine.begin("k", {"step": "a"})
        assert engine.begin("k", {"step": "b"}) is False
        assert engine.live["k"] == {"step": "a"} and pings == [("runner",)]

    def test_finish_clears_the_entry_and_pings_the_tree_too(self, pings):
        engine = JobEngine()
        engine.live["k"] = {}
        engine.finish("k")
        assert engine.live == {} and pings == [("runner", "tree")]

    def test_a_snapshot_does_not_follow_later_changes(self):
        engine = JobEngine()
        engine.live["k"] = {"size": None}
        snapshot = engine.in_flight()
        engine.live["k"]["size"] = 5
        assert snapshot == [{"size": None}]

    def test_one_lock_per_key(self):
        engine = JobEngine()
        assert engine.lock("a") is engine.lock("a")
        assert engine.lock("a") is not engine.lock("b")

    def test_engines_share_no_state(self):
        one, other = JobEngine(), JobEngine()
        one.live["k"] = one.errors["k"] = {}
        assert other.live == {} and other.errors == {}

    def test_a_spawned_task_is_held_until_it_ends(self):
        engine = JobEngine()

        async def go():
            engine.spawn(asyncio.sleep(0))
            held = len(engine.tasks)
            await asyncio.gather(*engine.tasks)
            await asyncio.sleep(0)  # let the done callback run
            return held, len(engine.tasks)

        assert asyncio.run(go()) == (1, 0)


class TestPrune:
    def test_drops_only_what_is_gone(self):
        engine = JobEngine()
        engine.errors.update(here={}, gone={})
        dropped = engine.prune_errors(dict(engine.errors), lambda k, _r: k == "gone")
        assert dropped == ["gone"] and list(engine.errors) == ["here"]

    def test_keeps_a_running_key_and_a_record_written_since_the_snapshot(self):
        engine = JobEngine()
        engine.errors.update(running={}, rewritten={"code": "old"})
        before = dict(engine.errors)
        engine.live["running"] = {}
        engine.errors["rewritten"] = {"code": "new"}
        assert engine.prune_errors(before, lambda _k, _r: True) == []
        assert set(engine.errors) == {"running", "rewritten"}

    def test_a_dropped_error_takes_its_waiting_retry_along(self):
        engine = JobEngine()

        def go():
            _failed(engine)
            handle = engine.retries["k"]["handle"]
            engine.prune_errors(dict(engine.errors), lambda _k, _r: True)
            return handle.cancelled()

        assert _on_loop(go) is True
        assert engine.retries == {} and engine.attempts == {}


class TestRetry:
    def test_a_transient_failure_arms_the_request_and_shows_it_on_the_error(self):
        engine = JobEngine()
        record = _on_loop(lambda: _failed(engine, course="C"))
        assert engine.retries["k"]["course"] == "C"
        assert (record["retry"]["attempt"], record["retry"]["of"]) == (1, 3)

    @pytest.mark.parametrize(
        "record,retryable",
        [({"code": "missing_api_key", "params": {}}, True), (OVERLOADED, False)],
    )
    def test_anything_else_forgets_the_attempts(self, record, retryable):
        engine = JobEngine()
        engine.attempts["k"] = 1
        failed = _on_loop(lambda: _failed(engine, record=record, retryable=retryable))
        assert "retry" not in failed
        assert engine.retries == {} and engine.attempts == {}

    def test_firing_replays_the_request_and_keeps_the_count(self, pings):
        replayed = []
        engine = JobEngine(lambda entry: replayed.append(entry["course"]) or True)

        def go():
            _failed(engine, course="C")
            assert engine.run_retry_now("k") is True
            assert engine.run_retry_now("k") is False

        _on_loop(go)
        assert replayed == ["C"] and engine.attempts == {"k": 1}
        assert "retry" not in engine.errors["k"] and pings == [("runner",)]

    def test_the_retrys_own_run_keeps_the_count_a_manual_one_drops_it(self):
        engine = JobEngine()
        engine.attempts["k"] = 2
        engine.begin("k", {}, retry=True)
        assert engine.attempts == {"k": 2}
        engine.live.clear()
        engine.begin("k", {})
        assert engine.attempts == {}

    def test_a_run_that_cannot_start_keeps_its_plain_error(self, pings):
        engine = JobEngine(lambda _entry: False)

        def go():
            _failed(engine)
            engine._fire_retry("k")

        _on_loop(go)
        assert engine.errors == {"k": OVERLOADED} and engine.attempts == {}
        assert pings == [("runner",)]

    def test_a_replay_that_settles_later_is_left_to_ping(self, pings):
        engine = JobEngine(lambda _entry: None)

        def go():
            _failed(engine)
            engine._fire_retry("k")

        _on_loop(go)
        assert engine.attempts == {"k": 1} and pings == []

    def test_a_dropped_error_replays_nothing(self, pings):
        engine = JobEngine(lambda _entry: pytest.fail("replayed"))

        def go():
            _failed(engine)
            del engine.errors["k"]
            engine._fire_retry("k")

        _on_loop(go)
        assert engine.attempts == {} and pings == [("runner",)]

    def test_cancelling_leaves_the_error_and_pings_only_when_one_waited(self, pings):
        engine = JobEngine()

        def go():
            _failed(engine)
            handle = engine.retries["k"]["handle"]
            answers = engine.cancel_retry("k"), engine.cancel_retry("k")
            return handle.cancelled(), answers

        assert _on_loop(go) == (True, (True, False))
        assert engine.errors == {"k": OVERLOADED} and pings == [("runner",)]

    def test_cancelling_all_pings_once(self, pings):
        engine = JobEngine()

        def go():
            _failed(engine, "a")
            _failed(engine, "b")
            engine.cancel_all_retries()
            engine.cancel_all_retries()

        _on_loop(go)
        assert engine.retries == {} and pings == [("runner",)]

    def test_errors_that_stay_live_carry_the_retry_on_the_entry(self):
        engine = JobEngine(errors_stay_live=True)
        engine.live["k"] = {"status": "error", **OVERLOADED}
        _on_loop(lambda: engine.schedule_retry("k"))
        assert engine.live["k"]["retry"]["attempt"] == 1
