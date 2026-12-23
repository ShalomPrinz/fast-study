"""A user's material turned into the file Gemini gets: the size cap, and an Office file's extracted text."""

import logging
from pathlib import Path

from services.errors import CodedError

from pipeline.extract_text import extract_text
from pipeline.material_types import MAX_GEMINI_FILE_BYTES, needs_extraction

log = logging.getLogger("runner")


def display_name(entry: dict) -> str:
    return entry.get("filename") or entry["name"]


def _too_large(files: str, size: int) -> CodedError:
    limit_mb = MAX_GEMINI_FILE_BYTES // (1024 * 1024)
    return CodedError(
        f"attached materials over {limit_mb} MB: {files} — turn them off",
        "material_too_large",
        files=files,
        limit_mb=limit_mb,
        size_mb=round(size / (1024 * 1024), 1),
    )


def check_sizes(entries: list[dict]) -> None:
    """Refuse a selection holding a file over Gemini's cap, before anything is downloaded.
    Office files are exempt: only their extracted text is sent, and `prepare_material` caps that."""

    big = [
        e
        for e in entries
        if e.get("size", 0) > MAX_GEMINI_FILE_BYTES and not needs_extraction(e["name"])
    ]
    if big:
        raise _too_large(
            ", ".join(display_name(e) for e in big), max(e["size"] for e in big)
        )


def prepare_material(
    dest: Path, name: str, data: bytes, label: str, display: str | None = None
) -> Path | None:
    """Write one material into `dest` as the file to send: an Office file as its extracted text,
    refused `material_too_large` past the cap. None, with a log line naming `label`, for an empty or unreadable one."""

    if not data:
        log.warning("%s: skipping empty material %s", label, name)
        return None
    path = dest / name
    path.write_bytes(data)
    if needs_extraction(name):
        try:
            text = extract_text(path, name.rsplit(".", 1)[-1].lower())
        except Exception as e:
            log.warning("%s: skipping unreadable material %s: %s", label, name, e)
            return None
        if not text.strip():
            log.warning("%s: skipping material %s with no text", label, name)
            return None
        encoded = text.encode("utf-8")
        if len(encoded) > MAX_GEMINI_FILE_BYTES:
            raise _too_large(display or name, len(encoded))
        path = dest / f"{name}.txt"
        path.write_bytes(encoded)
    return path
