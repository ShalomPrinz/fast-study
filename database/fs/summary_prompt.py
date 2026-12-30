import json
import os
from pathlib import Path

from .paths import (
    SUMMARY_PROMPT_MARKER,
    CodedValueError,
    CourseNotFound,
    course_dir,
    data_root,
    reject_if_locked,
)


def _scope_dir(course: str | None) -> Path:
    """Return the directory holding the general settings (no course) or one course's; CourseNotFound if it is gone."""

    if course is None:
        return data_root()
    d = course_dir(course)
    if not d.is_dir():
        raise CourseNotFound(f"course not found: {course}", course=course)
    return d


def read_summary_prompt(course: str | None) -> dict:
    """Return the stored summary-prompt changes of one scope, {} when there are none or the file is corrupt."""

    # An unreadable file raises instead of degrading: the backend writes back what it read, so {} would erase the user's text.
    p = _scope_dir(course) / SUMMARY_PROMPT_MARKER
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except PermissionError as e:
        reject_if_locked(e, SUMMARY_PROMPT_MARKER)
        raise
    except ValueError:
        return {}
    return raw if isinstance(raw, dict) else {}


def write_summary_prompt(course: str | None, settings: object) -> None:
    """Replace one scope's stored changes atomically; an empty object removes the file."""

    if not isinstance(settings, dict):
        raise CodedValueError(
            "settings must be an object",
            "bad_request_body",
            detail="settings must be an object",
        )
    p = _scope_dir(course) / SUMMARY_PROMPT_MARKER
    try:
        if not settings:
            p.unlink(missing_ok=True)
            return
        tmp = p.with_name(SUMMARY_PROMPT_MARKER + ".tmp")
        tmp.write_text(json.dumps(settings, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, p)
    except PermissionError as e:
        reject_if_locked(e, SUMMARY_PROMPT_MARKER, p)
        raise
