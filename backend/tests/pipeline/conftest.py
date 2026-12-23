import pytest


# A fresh summarize clears the summary's figures through the database; a no-op unless a test patches it.
@pytest.fixture(autouse=True)
def no_figure_clear(monkeypatch):
    from unittest.mock import MagicMock

    from services import db_client

    monkeypatch.setattr(db_client, "delete_figures", MagicMock())


@pytest.fixture
def real_marker():
    """Opt a test out of `no_figures_marker` so it exercises the real marker write/drop."""


# The summarize marker write/drop is a database call; offline tests must not reach port 8001.
@pytest.fixture(autouse=True)
def no_figures_marker(request, monkeypatch):
    if "real_marker" in request.fixturenames:
        return
    from unittest.mock import MagicMock

    from pipeline import executors

    monkeypatch.setattr(
        executors, "_set_figures_pending", MagicMock(return_value=False)
    )


# Runner tests fake the bytes helpers; the streaming pair delegates to them so those fakes still
# see every file (tests that patch download_file/upload_file themselves override this).
@pytest.fixture(autouse=True)
def streaming_via_bytes(monkeypatch):
    from services import db_client

    def download(course, lecture, kind, name, dest):
        data = db_client.get_file_bytes(course, lecture, kind, name)
        dest.write_bytes(data)
        return len(data)

    def upload(course, lecture, kind, name, src):
        db_client.put_file_bytes(course, lecture, kind, name, src.read_bytes())

    monkeypatch.setattr(db_client, "download_file", download)
    monkeypatch.setattr(db_client, "upload_file", upload)
