import json
import sys
from functools import cache
from pathlib import Path
from urllib.parse import unquote

_BACKEND = Path(__file__).parent.parent
sys.path.insert(0, str(_BACKEND / "pipeline"))
sys.path.insert(0, str(_BACKEND))

import pytest
import timing
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import TypeAdapter


# @timed_pipeline writes to the real timing.db — point it at a temp file for isolation.
@pytest.fixture(autouse=True)
def isolate_timing_db(tmp_path, monkeypatch):
    monkeypatch.setattr(timing, "DB_PATH", tmp_path / "timing.db")
    timing.init_db()


# The hook at the end of every locked run reads AUTO_REMOVE live; a developer's own .env value
# would otherwise make every runner test issue removal calls.
@pytest.fixture(autouse=True)
def no_auto_remove(monkeypatch):
    monkeypatch.delenv("AUTO_REMOVE", raising=False)
    monkeypatch.delenv("AUTO_REMOVE_AFTER", raising=False)


# A summary run records its materials through the database; tests read the call off this mock.
@pytest.fixture(autouse=True)
def put_materials(monkeypatch):
    from unittest.mock import MagicMock

    from services import db_client

    mock = MagicMock()
    monkeypatch.setattr(db_client, "put_summary_materials", mock)
    return mock


# Every summarize reads the summary-prompt settings; nothing is customized unless a test says so.
@pytest.fixture(autouse=True)
def stored_prompt(monkeypatch):
    """The stored changes by scope (None = every course); a test edits the dict."""

    from services import db_client

    stored = {}
    monkeypatch.setattr(
        db_client, "get_summary_prompt", lambda course: stored.get(course, {})
    )
    return stored


# The pdf step lists the summary's figures through the database; none unless a test says otherwise.
@pytest.fixture(autouse=True)
def no_figures(monkeypatch):
    from unittest.mock import MagicMock

    from services import db_client

    mock = MagicMock(return_value=[])
    monkeypatch.setattr(db_client, "list_figures", mock)
    return mock


# No PDF left over from an earlier summary; test_new_summary_new_pdf.py puts the real function back.
@pytest.fixture(autouse=True)
def no_old_pdf(monkeypatch):
    from pipeline import executors

    monkeypatch.setattr(executors, "_delete_old_pdf", lambda *_key: None)


# No original audio unless a test says so; the pipeline probes for one wherever it reads a source.
@pytest.fixture(autouse=True)
def no_source_audio(monkeypatch):
    from unittest.mock import MagicMock

    from services import db_client

    mock = MagicMock(return_value=None)
    monkeypatch.setattr(db_client, "get_source_audio", mock)
    return mock


# An unpatched db_client call would otherwise block on a real connect (minutes where the port is dropped).
@pytest.fixture(autouse=True)
def no_real_db_calls(monkeypatch):
    from services import db_client

    def _blocked(method, url, **kwargs):
        raise db_client.DbClientError(
            f"{method} {url}: the test left a db_client call unpatched"
        )

    monkeypatch.setattr(db_client._session, "request", _blocked)


_NOTIFY_TOPICS = {"runner", "tree", "settings", "drive"}


class _Recorded:
    """A call that records itself and forwards attribute reads and writes (`.side_effect`,
    `.assert_called_once`) to the callable it wraps, so a patched mock stays usable through it."""

    def __init__(self, target, record):
        object.__setattr__(self, "_target", target)
        object.__setattr__(self, "_record", record)

    def __call__(self, *args, **kwargs):
        return self._record(self._target, args, kwargs)

    def __getattr__(self, name):
        return getattr(self._target, name)

    def __setattr__(self, name, value):
        setattr(self._target, name, value)


class _TrackedDb:
    """Stands in for `db_client` and records, in call order, the file writes and notify topics.
    Attributes resolve at call time, so a test's own patch of a write or of `notify` still runs."""

    _WRITE_PREFIXES = (
        "put_",
        "delete_",
        "patch_",
    )  # remove_: that database route broadcasts tree itself

    def __init__(self, real, ledger):
        object.__setattr__(self, "_real", real)
        object.__setattr__(self, "_ledger", ledger)

    def __getattribute__(self, name):
        if name.startswith("__") or name in ("_real", "_ledger"):
            return object.__getattribute__(self, name)
        own = object.__getattribute__(self, "__dict__")
        real = object.__getattribute__(self, "_real")
        ledger = object.__getattribute__(self, "_ledger")
        target = own[name] if name in own else getattr(real, name)
        if name == "notify":
            return _Recorded(target, lambda fn, a, kw: ledger.notified(a, fn))
        if name.startswith(_TrackedDb._WRITE_PREFIXES) and callable(target):
            return _Recorded(target, lambda fn, a, kw: ledger.wrote(name, fn, a, kw))
        return target


class _Ledger:
    def __init__(self):
        self.events = []  # ("write", name) / ("notify", topics)
        self.violations = []
        self._dirty = None  # the first write since the last notify carrying `tree`

    def wrote(self, name, fn, args, kwargs):
        result = fn(*args, **kwargs)
        self.events.append(("write", name))
        if self._dirty is None:
            self._dirty = name
        return result

    def notified(self, topics, fn):
        if not topics:
            self.violations.append("notify() called with no topics")
        elif not set(topics) <= _NOTIFY_TOPICS:
            self.violations.append(
                f"notify{topics} names a topic outside the vocabulary"
            )
        self.events.append(("notify", topics))
        if self._dirty is not None:
            if "tree" in topics:
                self._dirty = None
            else:
                self.violations.append(
                    f"{self._dirty} wrote, then notify{topics} fired without 'tree'"
                )
                self._dirty = None
        return fn(*topics)


@pytest.fixture(autouse=True)
def notify_ledger(monkeypatch):
    """Runs every test over a recording `db_client`; fails on a write not followed by a notify
    carrying `tree`; a test that never notified (a bare executor call) has no flow to check."""

    import sys

    from services import db_client

    ledger = _Ledger()
    tracked = _TrackedDb(db_client, ledger)
    for mod in list(sys.modules.values()):
        try:
            if getattr(mod, "db_client", None) is db_client:
                monkeypatch.setattr(mod, "db_client", tracked)
        except Exception:  # an exotic module in sys.modules is not ours
            pass
    yield ledger
    flow_ran = any(kind == "notify" for kind, _ in ledger.events)
    if ledger._dirty is not None and flow_ran:
        ledger.violations.append(
            f"{ledger._dirty} wrote and no notify with 'tree' followed"
        )
    assert not ledger.violations, "\n".join(ledger.violations)


@cache
def _adapter(shape) -> TypeAdapter:
    return TypeAdapter(shape)


def check_reply(app, response) -> None:
    """Fail on a JSON reply that is not exactly the shape its route declares: a missing, extra or retyped field, or no shape."""

    is_json = response.headers.get("content-type") == "application/json"
    # FastAPI words its own 422 for a bad query or body; the spec already declares that one.
    if not is_json or not response.content or response.status_code == 422:
        return
    path, method = unquote(response.request.url.path), response.request.method
    route = next(
        (
            r
            for r in app.routes
            if isinstance(r, APIRoute)
            and method in r.methods
            and r.path_regex.match(path)
        ),
        None,
    )
    if route is None:  # the framework's own 404 or 405
        return
    key = 200 if response.status_code == 200 else "default"
    assert key in route.responses, f"{method} {route.path} declares no reply shape"
    # `/tree` passes the database's fields through undeclared; its own are pinned in test_replies.py.
    extra = "ignore" if route.path == "/tree" else "forbid"
    _adapter(route.responses[key]["model"]).validate_json(
        response.content, strict=True, extra=extra
    )


@pytest.fixture(autouse=True)
def replies_match_their_shapes(monkeypatch):
    """Check every reply any test gets, so a route and its declared shape cannot drift apart."""

    real = TestClient.request

    def request(self, method, url, **kwargs):
        """Send as usual, then check the reply."""

        response = real(self, method, url, **kwargs)
        check_reply(self.app, response)
        return response

    monkeypatch.setattr(TestClient, "request", request)


@pytest.fixture(autouse=True)
def producers_match_their_shapes(monkeypatch):
    """The same check on the snapshots most tests read without going through a route."""

    from backend_replies import LectureProgress, OverviewStatus, StatusReply
    from course import runner as course_runner
    from pipeline import progress, status

    for module, name, shape in (
        (status, "get_status", StatusReply),
        (course_runner, "get_status", OverviewStatus),
        (progress, "lecture_progress", LectureProgress),
    ):
        real = getattr(module, name)

        def checked(*args, _real=real, _shape=shape):
            reply = _real(*args)
            _adapter(_shape).validate_json(
                json.dumps(reply), strict=True, extra="forbid"
            )
            return reply

        monkeypatch.setattr(module, name, checked)
