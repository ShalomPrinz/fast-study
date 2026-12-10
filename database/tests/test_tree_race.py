"""A predefined file vanishing mid-read must show as absent, never fail the tree."""

from pathlib import Path

from fs.paths import SOURCE_URL_MARKER
from fs.tree import _read_source_url, read_course


def _vanish(monkeypatch, name: str, exc=FileNotFoundError) -> None:
    """Make Path.stat and read_text raise exc for one file name, as if deleted just after listing."""

    real_stat, real_read = Path.stat, Path.read_text

    def stat(self, *a, **k):
        """Raise for the vanished file, else delegate."""
        if self.name == name:
            raise exc(2, "gone")
        return real_stat(self, *a, **k)

    def read_text(self, *a, **k):
        """Raise for the vanished file, else delegate."""
        if self.name == name:
            raise FileNotFoundError(2, "gone")
        return real_read(self, *a, **k)

    monkeypatch.setattr(Path, "stat", stat)
    monkeypatch.setattr(Path, "read_text", read_text)


def test_vanished_file_reads_absent(data_root, monkeypatch):
    lec = data_root / "Algo" / "L1"
    lec.mkdir(parents=True)
    (lec / "audio.mp3").write_bytes(b"x")
    (lec / "transcript.txt").write_text("t")
    _vanish(monkeypatch, "audio.mp3", PermissionError)
    files = read_course("Algo")["lectures"][0]["files"]
    assert files["audio.mp3"] == {"exists": False, "size": None, "mtime": None}
    assert files["transcript.txt"]["exists"] is True


def test_vanished_drive_url_reads_absent(data_root, monkeypatch):
    lec = data_root / "Algo" / "L1"
    lec.mkdir(parents=True)
    (lec / "drive_url.txt").write_text("http://x")
    real_read = Path.read_text

    def read_text(self, *a, **k):
        """Raise only on drive_url.txt content read, after stat succeeded."""
        if self.name == "drive_url.txt":
            raise FileNotFoundError(2, "gone")
        return real_read(self, *a, **k)

    monkeypatch.setattr(Path, "read_text", read_text)
    entry = read_course("Algo")["lectures"][0]["files"]["drive_url.txt"]
    assert entry == {"exists": False, "size": None, "mtime": None}


def test_vanished_source_url_reads_none(data_root, monkeypatch):
    course = data_root / "Algo"
    course.mkdir()
    (course / SOURCE_URL_MARKER).write_text("http://x")
    assert _read_source_url(course) == "http://x"
    _vanish(monkeypatch, SOURCE_URL_MARKER)
    assert _read_source_url(course) is None
