import logging
from datetime import datetime, timezone
from pathlib import Path

from .overview import OVERVIEW_META, read_meta_map, set_meta_entry
from .paths import (
    PDF_WARNING_MARKER,
    CodedValueError,
    CourseNotFound,
    check_safe_segment,
    course_dir,
    lecture_dir,
    merged_dir,
    reject_if_locked,
    safe_name,
)

log = logging.getLogger("db")


def merged_name(title: str, for_write: bool = False) -> str:
    """Resolve a user title to its sanitized key; a write refuses a reserved name, reads still open one saved earlier."""

    name = safe_name(title.strip())
    # `X.summary` would put its own pdf at the path of merge `X`'s summary files.
    # `new` would collide with the frontend's static create route `/course/:course/merged/new`.
    if for_write and (name.lower().endswith(".summary") or name.lower() == "new"):
        raise CodedValueError(
            f"merged title is reserved: {name!r}", "merged_title_reserved", title=name
        )
    return name


def _require_course(course: str) -> None:
    """Raise CourseNotFound unless the course dir exists, so a typo'd course never mints a tree."""

    check_safe_segment(course)
    if not course_dir(course).is_dir():
        raise CourseNotFound(f"course not found: {course}", course=course)


# Files stored beside a merge, by route key; none is a merge itself (listing walks meta.json only).
MERGED_SUFFIXES = {
    "pdf": ".pdf",
    "markdown": ".md",
    "summary_markdown": ".summary.md",
    "summary_pdf": ".summary.pdf",
    "summary_warning": f".summary{PDF_WARNING_MARKER}",
}


def merged_file_path(
    course: str, title: str, key: str, for_write: bool = False
) -> tuple[str, Path]:
    """Resolve (sanitized name, absolute path) of one of a merge's files (a MERGED_SUFFIXES key)."""

    check_safe_segment(course)
    name = merged_name(title, for_write)
    return name, merged_dir(course) / f"{name}{MERGED_SUFFIXES[key]}"


def write_merged_pdf(course: str, title: str, data: bytes, key: str = "pdf") -> str:
    """Write one of a merge's files (default the pdf; creates merged/ on demand); return the sanitized name."""

    _require_course(course)
    name, p = merged_file_path(course, title, key, for_write=True)
    p.parent.mkdir(parents=True, exist_ok=True)
    try:
        p.write_bytes(data)
    except PermissionError as e:
        reject_if_locked(e, p.name)
        raise
    return name


def merge_merged_meta(course: str, title: str, entry: dict) -> str:
    """Set the entry under the sanitized title in merged/meta.json, replacing it wholly; return the name."""

    # Never add an `await` in this path: see docs/OVERVIEW.md (same single-writer rule as overview meta).
    _require_course(course)
    if not isinstance(entry, dict):
        raise CodedValueError(
            "entry must be an object",
            "bad_request_body",
            detail="entry must be an object",
        )
    name = merged_name(title, for_write=True)
    d = merged_dir(course)
    d.mkdir(parents=True, exist_ok=True)
    set_meta_entry(d / OVERVIEW_META, name, entry)
    return name


def follow_lecture_rename(course: str, old: str, new: str, kind: str) -> None:
    """Point every merge's parts at a renamed lecture; best-effort, since the rename already happened."""

    meta_path = merged_dir(course) / OVERVIEW_META
    for name, entry in read_meta_map(meta_path).items():
        parts = entry.get("parts") if isinstance(entry, dict) else None
        if not isinstance(parts, list):
            continue
        renamed = [
            {**p, "name": new}
            if isinstance(p, dict)
            and (p.get("name"), p.get("kind", "lecture")) == (old, kind)
            else p
            for p in parts
        ]
        if renamed == parts:
            continue
        try:
            set_meta_entry(meta_path, name, {**entry, "parts": renamed})
        except OSError as e:
            log.warning("%s: merged parts not updated: %s", name, e)


def _utc(ts: float) -> datetime:
    """Convert an epoch mtime to an aware UTC datetime, the form the backend records."""

    return datetime.fromtimestamp(ts, timezone.utc)


def _parse(value) -> datetime | None:
    """Parse an ISO timestamp (naive reads as UTC), or None when it is not one."""

    try:
        dt = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _enrich_part(course: str, part) -> tuple[dict, bool]:
    """Add exists/current_pdf_mtime to one part and say whether its pdf is newer than recorded."""

    out = dict(part) if isinstance(part, dict) else {}
    exists = False
    current = None
    try:
        d = lecture_dir(course, str(out.get("name", "")), out.get("kind", "lecture"))
        exists = d.is_dir()
        pdf = d / "summary.pdf"
        if exists and pdf.is_file():
            current = _utc(pdf.stat().st_mtime)
    except Exception:
        exists = False
    out["exists"] = exists
    if current is not None:
        out["current_pdf_mtime"] = current.isoformat()
    recorded = _parse(out.get("pdf_mtime"))
    return out, current is not None and recorded is not None and current > recorded


def _enrich(course: str, name: str, entry: dict) -> dict:
    """Build the listing item: the meta entry plus name, enriched parts and the stale flag."""

    raw = entry.get("parts")
    parts, stale = [], False
    for part in raw if isinstance(raw, list) else []:
        enriched, newer = _enrich_part(course, part)
        parts.append(enriched)
        stale = stale or newer
    d = merged_dir(course)
    summary = d / f"{name}{MERGED_SUFFIXES['summary_pdf']}"
    smtime = summary.stat().st_mtime if summary.is_file() else None
    created = _parse(entry.get("created_at"))
    return {
        **entry,
        "name": name,
        "parts": parts,
        "stale": stale,
        "has_markdown": (d / f"{name}{MERGED_SUFFIXES['markdown']}").is_file(),
        "summary_pdf": smtime is not None,
        "summary_mtime": smtime,
        # A summary older than the current merge describes a previous version of it.
        "summary_stale": smtime is not None
        and created is not None
        and _utc(smtime) < created,
    }


def _listed(course: str, only: str | None = None) -> dict[str, dict]:
    """Return {name: enriched item} for every meta entry (or just `only`) whose {name}.pdf is on disk."""

    d = merged_dir(course)
    items = {}
    for name, entry in read_meta_map(d / OVERVIEW_META).items():
        if not isinstance(entry, dict) or (only is not None and name != only):
            continue
        try:
            check_safe_segment(name)
        except ValueError:
            continue
        if (d / f"{name}.pdf").is_file():
            items[name] = _enrich(course, name, entry)
    return items


def list_merged(course: str) -> list[dict]:
    """List a course's merged PDFs newest first by created_at; entries without a pdf are hidden."""

    _require_course(course)
    floor = datetime.min.replace(tzinfo=timezone.utc)
    return sorted(
        _listed(course).values(),
        key=lambda i: _parse(i.get("created_at")) or floor,
        reverse=True,
    )


def get_merged(course: str, title: str) -> tuple[str, dict | None]:
    """Return (sanitized name, enriched entry or None when there is no entry or no pdf)."""

    _require_course(course)
    name = merged_name(title)
    return name, _listed(course, name).get(name)
