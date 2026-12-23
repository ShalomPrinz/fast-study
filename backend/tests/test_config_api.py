import json
import os
from unittest.mock import patch

import backend_main
import pytest
from fastapi.testclient import TestClient
from services import google_auth, providers, settings
from services.errors import CodedError

client = TestClient(backend_main.app)


class TestConfigOptions:
    def test_lists_providers_without_their_base_url_or_probe(self):
        body = client.get("/config/options").json()
        assert body["gemini_models"] == [
            {"id": "gemini-helium", "name": "Gemini Helium"},
            {"id": "gemini-4-hydrogen", "name": "Gemini Hydrogen"},
            {"id": "gemini-3.8-flash", "name": "Gemini 3.8 Flash"},
            {"id": "gemini-3.6-flash", "name": "Gemini 3.6 Flash"},
        ]
        assert [m["id"] for m in body["gemini_models"]] == settings.GEMINI_MODELS
        assert {p["id"] for p in body["providers"]} == set(providers.PROVIDERS)
        for p in body["providers"]:
            assert not {"base_url", "probe_path"} & set(p)

    def test_console_url_comes_from_the_provider_table(self):
        body = client.get("/config/options").json()
        groq = next(p for p in body["providers"] if p["id"] == "groq")
        assert groq["console_url"] == providers.PROVIDERS["groq"]["console_url"]
        assert groq["key_prefix"] == "gsk_"


class TestPostConfig:
    # setenv first so monkeypatch restores what the endpoint writes into os.environ.
    @pytest.fixture(autouse=True)
    def _isolate_env(self, monkeypatch):
        for var in ("GEMINI_API_KEY", "GROQ_API_KEY", "GEMINI_MODEL", "DRIVE_ENABLED"):
            monkeypatch.setenv(var, "before")

    def test_applies_only_the_fields_sent(self):
        body = client.post(
            "/config", json={"gemini_model": settings.GEMINI_MODELS[-1]}
        ).json()
        assert body == {"status": "ok", "applied": ["gemini_model"]}
        assert settings.gemini_model() == settings.GEMINI_MODELS[-1]
        assert os.environ["GEMINI_API_KEY"] == "before"

    def test_a_key_is_never_echoed_back(self):
        response = client.post("/config", json={"groq_api_key": "gsk_secret"})
        assert "gsk_secret" not in response.text
        assert os.environ["GROQ_API_KEY"] == "gsk_secret"

    def test_drive_toggle_reaches_the_runner_with_no_restart(self):
        client.post("/config", json={"drive_enabled": False})
        assert backend_main.step_rules.enabled_steps()[-1] == "pdf"
        client.post("/config", json={"drive_enabled": True})
        assert backend_main.step_rules.enabled_steps()[-1] == "drive"

    def test_only_a_drive_flip_notifies_the_tree_it_changed(self, monkeypatch):
        monkeypatch.setenv("DRIVE_ENABLED", "false")
        with patch.object(backend_main.db_client, "notify") as notify:
            client.post("/config", json={"drive_enabled": False, "groq_api_key": "k"})
            notify.assert_not_called()
            client.post("/config", json={"drive_enabled": True})
            notify.assert_called_once_with("tree")

    def test_the_auto_remove_rule_applies_with_no_restart(self):
        body = client.post(
            "/config", json={"auto_remove": "audio", "auto_remove_after": "pdf"}
        ).json()
        assert body["applied"] == ["auto_remove", "auto_remove_after"]
        assert (settings.auto_remove(), settings.auto_remove_after()) == (
            "audio",
            "pdf",
        )


class TestProbeKey:
    def test_returns_the_probe_verdict(self):
        with patch.object(providers, "probe_key", return_value="rejected") as probe:
            body = client.post(
                "/config/probe-key", json={"provider": "gemini", "key": "AIza-bad"}
            ).json()
        assert body == {"result": "rejected"}
        assert probe.call_args.args == ("gemini", "AIza-bad")

    def test_unknown_provider_is_a_400(self):
        response = client.post(
            "/config/probe-key", json={"provider": "openai", "key": "x"}
        )
        assert response.status_code == 400
        assert response.json() == {
            "error": "unknown provider: openai",
            "code": "unknown_provider",
            "params": {"provider": "openai"},
        }


class TestDisabledStep:
    def test_run_drive_is_refused_while_drive_is_off(self, monkeypatch):
        monkeypatch.setenv("DRIVE_ENABLED", "false")
        with patch.object(backend_main.runner, "try_run_step") as run:
            response = client.post("/courses/C/lectures/L/run/drive")
        assert response.status_code == 409
        assert response.json() == {
            "error": "drive is disabled in settings",
            "code": "step_disabled",
            "params": {"step": "drive"},
        }
        run.assert_not_called()

    def test_run_pdf_is_unaffected(self, monkeypatch):
        monkeypatch.setenv("DRIVE_ENABLED", "false")
        with (
            patch.object(
                backend_main.runner.db_client, "file_exists", return_value=True
            ),
            patch.object(
                backend_main.runner, "try_run_step", return_value="started"
            ) as run,
        ):
            body = client.post("/courses/C/lectures/L/run/pdf").json()
        assert body == {"status": "started"}
        run.assert_called_once()


class TestDriveRoutes:
    @pytest.fixture(autouse=True)
    def _isolate(self, tmp_path, monkeypatch):
        monkeypatch.setenv("FASTSTUDY_STATE_DIR", str(tmp_path / "state"))
        monkeypatch.setattr(google_auth, "_consent_needed", False)
        monkeypatch.setattr(google_auth, "_pending_url", None)
        monkeypatch.setattr(google_auth.db_client, "notify", lambda *_t: None)

    def test_status_of_a_fresh_install(self):
        body = client.get("/config/drive/status").json()
        assert body == {"connected": False, "pending": False, "consent_needed": False}

    def test_status_reports_a_stored_token(self):
        token = google_auth._token_path("drive")
        token.parent.mkdir(parents=True, exist_ok=True)
        token.write_text(
            json.dumps(
                {
                    "client_id": "cid",
                    "client_secret": "secret",
                    "refresh_token": "refresh",
                    "token": "access",
                    "scopes": google_auth.SCOPES_MAP["drive"],
                }
            )
        )
        assert client.get("/config/drive/status").json()["connected"] is True

        assert client.post("/config/drive/disconnect").json() == {"status": "ok"}
        assert not token.exists()
        assert client.get("/config/drive/status").json()["connected"] is False

    def test_disconnect_with_no_token_is_success(self):
        assert client.post("/config/drive/disconnect").json() == {"status": "ok"}

    def test_connect_answers_with_the_consent_url(self, monkeypatch):
        monkeypatch.setattr(google_auth, "start_consent", lambda: "https://consent/url")
        assert client.post("/config/drive/connect").json() == {
            "auth_url": "https://consent/url"
        }

    def test_connect_without_client_secrets_is_a_500(self, monkeypatch):
        def boom():
            raise CodedError(
                "Google credentials file not found",
                "google_credentials_missing",
                path="/app/credentials.json",
            )

        monkeypatch.setattr(google_auth, "start_consent", boom)
        response = client.post("/config/drive/connect")
        assert response.status_code == 500
        assert response.json() == {
            "error": "Google credentials file not found",
            "code": "google_credentials_missing",
            "params": {"path": "/app/credentials.json"},
        }

    def test_a_malformed_credentials_file_is_a_readable_500(self, monkeypatch):
        """Anything start_consent did not name itself still answers {error, code, params} —
        a bare 500 body is the one thing the frontend cannot parse."""

        def boom():
            raise ValueError("No section: 'installed'")

        monkeypatch.setattr(google_auth, "start_consent", boom)
        response = client.post("/config/drive/connect")
        assert response.status_code == 500
        assert response.json() == {
            "error": "No section: 'installed'",
            "code": "internal_error",
            "params": {"detail": "No section: 'installed'"},
        }

    def test_a_drive_step_with_no_token_leaves_one_state_for_the_ui(self, monkeypatch):
        monkeypatch.setattr(google_auth.db_client, "file_exists", lambda *a: True)
        # The step gives up before the workspace download, so nothing else has to be faked.
        result = backend_main.executors._exec_drive("Course", "Lec", "lecture")
        assert result["status"] == "error"
        assert result["message"] == google_auth.NOT_CONNECTED_MESSAGE
        assert client.get("/config/drive/status").json()["consent_needed"] is True


class TestAutoRetryConfig:
    def test_the_three_fields_apply_and_switch_off_drops_pending_retries(
        self, monkeypatch
    ):
        for var in ("AUTO_RETRY", "AUTO_RETRY_COUNT", "AUTO_RETRY_MINUTES"):
            monkeypatch.setenv(var, "x")
        body = client.post(
            "/config",
            json={"auto_retry": True, "auto_retry_count": 5, "auto_retry_minutes": 2},
        ).json()
        assert body["applied"] == [
            "auto_retry",
            "auto_retry_count",
            "auto_retry_minutes",
        ]
        assert (settings.auto_retry_count(), settings.auto_retry_minutes()) == (5, 2)
        with (
            patch.object(
                backend_main.run_state.engine, "cancel_all_retries"
            ) as lecture,
            patch.object(
                backend_main.course_runner.engine, "cancel_all_retries"
            ) as overview,
        ):
            client.post("/config", json={"auto_retry": True})
            lecture.assert_not_called()
            client.post("/config", json={"auto_retry": False})
        lecture.assert_called_once()
        overview.assert_called_once()
        assert settings.auto_retry() is False


class TestCancelRetryRoutes:
    def test_lecture_route(self):
        with patch.object(
            backend_main.run_state.engine, "cancel_retry", return_value=True
        ) as f:
            r = client.delete("/retry", params={"course": "C", "lecture": "L"})
        assert r.json() == {"cancelled": True}
        f.assert_called_once_with("C||L||lecture")

    def test_assignment_kind_and_nothing_waiting(self):
        with patch.object(
            backend_main.run_state.engine, "cancel_retry", return_value=False
        ) as f:
            r = client.delete(
                "/retry", params={"course": "C", "lecture": "A", "kind": "assignment"}
            )
        assert r.json() == {"cancelled": False}
        f.assert_called_once_with("C||A||assignment")

    def test_overview_route(self):
        with patch.object(
            backend_main.course_runner.engine, "cancel_retry", return_value=True
        ) as f:
            r = client.delete(
                "/courses/C/overview/retry", params={"extractor": "pitfalls"}
            )
        assert r.json() == {"cancelled": True}
        f.assert_called_once_with(("C", "pitfalls"))


class TestRetryNowRoutes:
    def test_lecture_route(self):
        with patch.object(
            backend_main.run_state.engine, "run_retry_now", return_value=True
        ) as f:
            r = client.post("/retry/now", params={"course": "C", "lecture": "L"})
        assert r.json() == {"fired": True}
        f.assert_called_once_with("C||L||lecture")

    def test_overview_route(self):
        with patch.object(
            backend_main.course_runner.engine, "run_retry_now", return_value=False
        ) as f:
            r = client.post(
                "/courses/C/overview/retry/now", params={"extractor": "pitfalls"}
            )
        assert r.json() == {"fired": False}
        f.assert_called_once_with(("C", "pitfalls"))


class TestFallbackModelsConfig:
    def test_list_empty_and_null_round_trip(self, monkeypatch):
        monkeypatch.delenv("GEMINI_FALLBACK_MODELS", raising=False)
        ids = settings.GEMINI_MODELS
        body = client.post(
            "/config", json={"gemini_fallback_models": [ids[2], ids[1]]}
        ).json()
        assert body["applied"] == ["gemini_fallback_models"]
        assert os.environ["GEMINI_FALLBACK_MODELS"] == f"{ids[2]},{ids[1]}"
        client.post("/config", json={"gemini_fallback_models": []})
        assert os.environ["GEMINI_FALLBACK_MODELS"] == "none"
        client.post("/config", json={"gemini_fallback_models": None})
        assert "GEMINI_FALLBACK_MODELS" not in os.environ
