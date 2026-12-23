import asyncio
import importlib
import json
import sys
from concurrent.futures import wait
from unittest.mock import patch

import backend_main
import pytest
import sentry_policy
import sentry_sdk
from fastapi.testclient import TestClient
from pipeline import executors, lecture_run, run_state, runner
from sentry_sdk.transport import HttpTransport, Transport
from services import google_auth

FAKE_DSN = "https://public@o0.ingest.de.sentry.io/0"


class _Capture(Transport):
    """An in-memory transport: keeps every envelope instead of sending it."""

    def __init__(self, options=None):
        """Start with no envelopes captured."""

        super().__init__(options)
        self.envelopes = []

    def capture_envelope(self, envelope):
        """Record the envelope the client would have sent."""

        self.envelopes.append(envelope)

    def events(self):
        """The error events captured so far."""

        return [e.get_event() for e in self.envelopes if e.get_event()]


@pytest.fixture
def reload_main(monkeypatch):
    """Re-run backend_main's import-time init under the test's env, then disarm Sentry again.
    Reporting starts off, as with no FASTSTUDY_ERROR_REPORTS; a test that expects events turns it on."""

    calls = []
    real_init = sentry_sdk.init

    def init(**kwargs):
        """Record the init and point it at the test's transport, gated like the real one."""

        calls.append(kwargs)
        return real_init(**{**kwargs, "transport": reload.transport})

    def reload():
        """Reload the module so its module-level init runs again; boot-time events are dropped."""

        importlib.reload(backend_main)
        # The tool probe logs an ERROR per missing tool off-thread; let it finish so those drop too.
        wait([backend_main._tool_probe])
        reload.transport.envelopes.clear()
        return calls

    reload.transport = sentry_policy.gated(_Capture)()
    monkeypatch.setattr(sentry_sdk, "init", init)
    was_reporting = sentry_policy.reporting()
    sentry_policy.set_reporting(False)
    yield reload
    sentry_policy.set_reporting(was_reporting)
    sentry_sdk.get_client().close()
    sentry_sdk.get_global_scope().set_client(None)
    sentry_sdk.get_isolation_scope().clear()
    monkeypatch.delenv("FASTSTUDY_SENTRY_DSN", raising=False)
    monkeypatch.undo()
    importlib.reload(backend_main)
    wait([backend_main._tool_probe])


def test_no_dsn_skips_init(reload_main, monkeypatch):
    """With no DSN the SDK is never initialised."""

    monkeypatch.delenv("FASTSTUDY_SENTRY_DSN", raising=False)
    assert reload_main() == []
    assert not sentry_sdk.get_client().is_active()


def test_google_genai_integration_is_disabled(reload_main, monkeypatch):
    """Gemini calls are not instrumented: retried 429s and step failures must not become events."""

    monkeypatch.setenv("FASTSTUDY_SENTRY_DSN", FAKE_DSN)
    reload_main()
    client = sentry_sdk.get_client()
    assert client.is_active()
    assert client.get_integration("google_genai") is None


def test_transport_is_the_gated_http_transport(reload_main, monkeypatch):
    """Init hands the SDK the policy's gated HttpTransport, so the switch governs real sends."""

    monkeypatch.setenv("FASTSTUDY_SENTRY_DSN", FAKE_DSN)
    (kwargs,) = reload_main()
    assert issubclass(kwargs["transport"], HttpTransport)
    assert kwargs["transport"] is not HttpTransport


def _boom_client():
    """A test client on the app with a /boom route that raises."""

    @backend_main.app.get("/boom")
    def boom():
        """Fail on purpose."""

        raise RuntimeError("boom")

    return TestClient(backend_main.app, raise_server_exceptions=False)


@pytest.mark.parametrize("on", [False, True])
def test_config_error_reports_switches_sending_live(reload_main, monkeypatch, on):
    """POST /config {error_reports} flips the gate on the running process: off sends nothing."""

    monkeypatch.setenv("FASTSTUDY_SENTRY_DSN", FAKE_DSN)
    sentry_policy.set_reporting(not on)
    reload_main()
    client = _boom_client()

    response = client.post("/config", json={"error_reports": on})
    assert response.status_code == 200
    assert response.json()["applied"] == ["error_reports"]
    assert sentry_policy.reporting() is on

    assert client.get("/boom").status_code == 500
    assert len(reload_main.transport.events()) == (1 if on else 0)


def test_unhandled_route_error_reports_scrubbed_event(reload_main, monkeypatch):
    """An exception escaping a route becomes one event tagged backend, its Hebrew path redacted."""

    monkeypatch.setenv("FASTSTUDY_SENTRY_DSN", FAKE_DSN)
    sentry_policy.set_reporting(True)
    assert len(reload_main()) == 1

    @backend_main.app.get("/boom")
    def boom():
        """Fail with a Hebrew lecture path in the message."""

        raise RuntimeError("cannot open /lectures/מבני נתונים/הרצאה 1/video.mp4")

    client = TestClient(backend_main.app, raise_server_exceptions=False)
    response = client.get("/boom")
    assert response.status_code == 500
    assert response.json()["code"] == "internal_error"  # the answer itself is unchanged

    events = reload_main.transport.events()
    assert len(events) == 1
    event = events[0]
    assert event["tags"]["service"] == "backend"
    value = event["exception"]["values"][-1]["value"]
    assert value == "cannot open <path>/video.mp4"
    dumped = json.dumps(event, ensure_ascii=False, default=str)
    assert "מבני" not in dumped and "הרצאה" not in dumped


def test_pipeline_step_failure_reports_a_log_event(reload_main, monkeypatch):
    """A failed step is caught and stored, and its ERROR log line is what reaches Sentry."""

    monkeypatch.setenv("FASTSTUDY_SENTRY_DSN", FAKE_DSN)
    sentry_policy.set_reporting(True)
    reload_main()

    async def fake_call(course, lecture, kind, step, **_opts):
        return {"status": "error", "message": "boom"}

    async def go():
        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await lecture_run._run_step_unlocked(
                "קורס", "הרצאה", "lecture", "transcribe"
            )

    asyncio.run(go())
    run_state.engine.errors.pop(run_state.skey("קורס", "הרצאה", "lecture"), None)

    events = reload_main.transport.events()
    assert len(events) == 1
    event = events[0]
    assert event["tags"]["service"] == "backend"
    assert event["level"] == "error"
    assert "<hebrew>/<hebrew>" in event["logentry"]["formatted"]
    assert "קורס" not in json.dumps(event, ensure_ascii=False, default=str)


def test_pipeline_step_failures_group_by_step_and_code(reload_main, monkeypatch):
    """Each step failure is fingerprinted by (step, code), so a new failure kind opens its own issue."""

    monkeypatch.setenv("FASTSTUDY_SENTRY_DSN", FAKE_DSN)
    sentry_policy.set_reporting(True)
    reload_main()

    async def fail(step, code):
        async def fake_call(course, lecture, kind, step, **_opts):
            return {"status": "error", "message": f"{code} happened", "code": code}

        with (
            patch.object(lecture_run, "_call_step", fake_call),
            patch.object(runner.db_client, "notify"),
        ):
            await lecture_run._run_step_unlocked("c", "l", "lecture", step)
        run_state.engine.errors.pop(run_state.skey("c", "l", "lecture"), None)

    for step, code in [
        ("pdf", "pdf_missing_font"),
        ("pdf", "pdf_render_failed"),
        ("pdf", "pdf_missing_font"),
        ("transcribe", None),
    ]:
        asyncio.run(fail(step, code))

    prints = [e["fingerprint"] for e in reload_main.transport.events()]
    assert prints == [
        ["pipeline-step-failed", "pdf", "pdf_missing_font"],
        ["pipeline-step-failed", "pdf", "pdf_render_failed"],
        ["pipeline-step-failed", "pdf", "pdf_missing_font"],
        ["pipeline-step-failed", "transcribe", "unknown_error"],
    ]


@pytest.mark.parametrize(
    "raised, reported",
    [
        (google_auth.DriveNotConnected(google_auth.NOT_CONNECTED_MESSAGE), False),
        (RuntimeError("drive exploded"), True),
    ],
)
def test_drive_not_connected_is_not_reported(
    reload_main, monkeypatch, raised, reported
):
    """An unconnected Drive is the user's setup, not a bug: it logs at WARNING and sends nothing."""

    monkeypatch.setenv("FASTSTUDY_SENTRY_DSN", FAKE_DSN)
    sentry_policy.set_reporting(True)
    reload_main()

    def get_credentials(_scope):
        raise raised

    async def go():
        with (
            patch.object(runner.db_client, "file_exists", return_value=True),
            patch.object(executors.google_auth, "get_credentials", get_credentials),
            patch.object(runner.db_client, "notify"),
        ):
            await lecture_run._run_step_unlocked("c", "l", "lecture", "drive")

    asyncio.run(go())
    error = run_state.engine.errors.pop(run_state.skey("c", "l", "lecture"))
    assert error["step"] == "drive"
    assert (error["code"] == "drive_not_connected") is not reported
    assert len(reload_main.transport.events()) == int(reported)


def test_route_error_naming_blocked_executable_answers_app_files_blocked(
    reload_main, monkeypatch
):
    """A frozen OSError naming sys.executable escaping a route answers app_files_blocked."""

    monkeypatch.setattr(sys, "frozen", True, raising=False)

    @backend_main.app.get("/blocked")
    def blocked():
        """Fail as a quarantined faststudy-services.exe does."""

        raise OSError(22, "Invalid argument", sys.executable)

    client = TestClient(backend_main.app, raise_server_exceptions=False)
    response = client.get("/blocked")
    assert response.status_code == 500
    assert response.json()["code"] == "app_files_blocked"
    assert response.json()["params"] == {}
