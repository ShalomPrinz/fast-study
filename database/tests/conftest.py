import sys
from functools import cache
from pathlib import Path
from urllib.parse import unquote

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import TypeAdapter

_DATABASE = Path(__file__).parent.parent
sys.path.insert(0, str(_DATABASE))


@pytest.fixture(autouse=True)
def data_root(tmp_path, monkeypatch):
    """Point the data root at a per-test temp dir so fs helpers never touch the real data directory."""

    # database_main seeds the root from the environment at import, so import it first or that seed wins.
    import database_main  # noqa: F401

    root = tmp_path / "data"
    root.mkdir()
    monkeypatch.setattr("fs.paths._data_root", root)
    # The live course-structure mode is module state too, so a test that sets it never leaks.
    monkeypatch.setattr("fs.tree._course_structure", "split")
    return root


@cache
def _adapter(shape) -> TypeAdapter:
    return TypeAdapter(shape)


def check_reply(app, response) -> None:
    """Fail on a JSON reply that is not exactly the shape its route declares: a missing, extra or retyped field, or no shape."""

    is_json = response.headers.get("content-type") == "application/json"
    if not is_json or not response.content:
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
    _adapter(route.responses[key]["model"]).validate_json(
        response.content, strict=True, extra="forbid"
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
