import json
from pathlib import Path
from typing import Optional

from settings_schema import SETTINGS

from .assignments import list_assignments
from .materials import list_materials
from .mp4 import read_duration
from .paths import (
    ASSIGNMENTS_DIR,
    DONE_MARKER,
    FIGURES_PENDING_MARKER,
    LECTURES_ONLY_MARKER,
    OVERVIEW_DIR,
    PDF_WARNING_MARKER,
    PREDEFINED_FILES,
    RECITATIONS_DIR,
    SOURCE_URL_MARKER,
    data_root,
    find_source_audio,
)
from .sources import audio_is_source, read_audio_source, read_skipped, read_video_source
from .summary import read_summary_record

# The live course-structure mode, written only by set_course_structure(); see docs/SETTINGS.md.
_course_structure = SETTINGS["course_structure"]["default"]


def set_course_structure(mode: str) -> None:
    """Set the course-structure mode every later tree read resolves `lectures_only` against."""

    global _course_structure
    _course_structure = mode


def course_structure() -> str:
    """Return the live course-structure mode, the one /tree resolves against."""

    return _course_structure


def _lectures_only(course_path: Path) -> bool:
    """Resolve whether a course is lectures-only from the live mode and the course's own pick."""

    # The marker counts only under `lectures_some`, so picks survive a mode switch and come back with it.
    if _course_structure == "lectures_all":
        return True
    return (
        _course_structure == "lectures_some"
        and (course_path / LECTURES_ONLY_MARKER).exists()
    )


def _read_transcribe_partial(lecture_path: Path) -> Optional[dict]:
    """Return partial-transcription progress {completed, total}, or None if absent or malformed."""

    meta_path = lecture_path / "transcript.partial.meta.json"
    if not meta_path.exists():
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        completed = meta.get("completed_chunks")
        total = meta.get("total_chunks")
        if isinstance(completed, int) and isinstance(total, int):
            return {"completed": completed, "total": total}
        return None
    except Exception:
        return None


def _read_pdf_warning(lecture_path: Path) -> Optional[str]:
    """Return the non-fatal LaTeX warning for summary.pdf, or None if absent, empty, or unreadable."""

    p = lecture_path / PDF_WARNING_MARKER
    if not p.exists():
        return None
    try:
        return p.read_text(encoding="utf-8").strip() or None
    except Exception:
        return None


def _read_source_audio(lecture_path: Path) -> Optional[dict]:
    """Return {name, ext, size, mtime} of the uploaded original audio, or None when the lecture has none."""

    p = find_source_audio(lecture_path)
    if p is None:
        return None
    try:
        stat = p.stat()
    except OSError:  # deleted since the scan
        return None
    return {
        "name": p.name,
        "ext": p.suffix.lstrip("."),
        "size": stat.st_size,
        "mtime": stat.st_mtime,
    }


def _removed(files: dict, source_is_audio: bool = False) -> list[str]:
    """Name the absent intermediates a later artifact proves existed, in REMOVABLE_FILES order."""

    # transcript.txt is never removed, so it is the evidence that outlives both; who deleted is irrelevant.
    has = {f: files[f]["exists"] for f in ("video.mp4", "audio.mp3", "transcript.txt")}
    removed = []
    # A lecture whose source is an original audio never had a video to remove.
    if (
        not has["video.mp4"]
        and not source_is_audio
        and (has["audio.mp3"] or has["transcript.txt"])
    ):
        removed.append("video.mp4")
    if not has["audio.mp3"] and has["transcript.txt"]:
        removed.append("audio.mp3")
    return removed


def _read_lecture(lecture_path: Path, name: str) -> dict:
    """Build the tree entry for one lecture: existence/size per predefined file (plus video duration),
    the material list, partial-transcript progress, and which intermediates are removed."""

    files = {}
    for f in PREDEFINED_FILES:
        p = lecture_path / f
        # One stat, not exists()+stat(): a file deleted in between must read as absent, not fail the tree.
        try:
            stat = p.stat()
        except OSError:  # Windows raises PermissionError for a delete-pending file
            stat = None
        exists = stat is not None
        size = stat.st_size if stat else None
        mtime = stat.st_mtime if stat else None
        url = None
        if f == "drive_url.txt" and exists:
            try:
                url = p.read_text(encoding="utf-8").strip()
            except OSError:
                exists, size, mtime = False, None, None
        entry = {"exists": exists, "size": size, "mtime": mtime}
        if url is not None:
            entry["url"] = url
        if f == "video.mp4" and exists:
            duration = read_duration(p)
            if duration is not None:
                entry["duration"] = duration
        if f == "summary.pdf":
            warning = _read_pdf_warning(lecture_path)
            if warning is not None:
                entry["warning"] = warning
        files[f] = entry
    source_audio = _read_source_audio(lecture_path)
    source_is_audio = source_audio is not None or audio_is_source(lecture_path)
    summary_materials, summary_sections = read_summary_record(lecture_path)
    entry = {
        "name": name,
        "files": files,
        "sourceAudio": source_audio,
        "sourceIsAudio": source_is_audio,
        "materials": list_materials(lecture_path),
        "summaryMaterials": summary_materials,
        "transcribePartial": _read_transcribe_partial(lecture_path),
        "removed": _removed(files, source_is_audio),
        "done": (lecture_path / DONE_MARKER).exists(),
        "figuresPending": (lecture_path / FIGURES_PENDING_MARKER).exists(),
    }
    if summary_sections:
        entry["summarySections"] = summary_sections
    source = read_video_source(lecture_path)
    if source is not None:
        entry["videoSource"] = source
    audio_source = read_audio_source(lecture_path)
    if audio_source is not None:
        entry["audioSource"] = audio_source
    return entry


def _read_lectures(course_path: Path) -> list[dict]:
    """List lecture entries directly under a course dir, skipping the Recitations, Assignments and overview folders."""

    if not course_path.exists():
        return []
    return [
        _read_lecture(course_path / entry.name, entry.name)
        for entry in course_path.iterdir()
        if entry.is_dir()
        and entry.name not in (RECITATIONS_DIR, OVERVIEW_DIR, ASSIGNMENTS_DIR)
    ]


def _read_recitations(course_path: Path) -> list[dict]:
    """List recitation entries from the course's Recitations subdirectory."""

    rec_dir = course_path / RECITATIONS_DIR
    if not rec_dir.exists():
        return []
    return [
        _read_lecture(rec_dir / entry.name, entry.name)
        for entry in rec_dir.iterdir()
        if entry.is_dir()
    ]


def _read_source_url(course_path: Path) -> Optional[str]:
    """Return the course's source URL, or None when unset (backwards-compatible for pre-existing courses)."""

    p = course_path / SOURCE_URL_MARKER
    try:
        return p.read_text(encoding="utf-8").strip() or None
    except OSError:  # absent, or vanished mid-read
        return None


def _drop_archived_marker(course_path: Path) -> None:
    """Delete a course dir's leftover `.archived` file; a failed delete is ignored so a tree read never fails on it."""

    # Migration, see docs/MIGRATIONS.md ("Leftover .archived marker").
    try:
        (course_path / ".archived").unlink(missing_ok=True)
    except OSError:
        pass


def read_course(name: str) -> Optional[dict]:
    """Return the full tree for a single course (lectures + recitations), or None if it doesn't exist."""

    course_path = data_root() / name
    if not course_path.exists():
        return None
    _drop_archived_marker(course_path)
    return {
        "name": name,
        "lectures_only": _lectures_only(course_path),
        "source_url": _read_source_url(course_path),
        "skipped": read_skipped(course_path),
        "lectures": _read_lectures(course_path),
        "recitations": _read_recitations(course_path),
        "assignments": list_assignments(course_path),
    }


def read_tree() -> list[dict]:
    """Return every course under DATA_ROOT with its lecture and recitation tree."""

    root = data_root()
    if not root.exists():
        return []
    return [
        c
        for c in (read_course(e.name) for e in root.iterdir() if e.is_dir())
        if c is not None
    ]
