"""Temporary migration code for audio/video once stored as materials; removal tracked in docs/MIGRATIONS.md."""

import filecmp
import logging
from pathlib import Path

from materials import SOURCE_AUDIO_EXTS, SOURCE_VIDEO_EXTS

from .crud import _video_wipe_set, check_video_wipe_unlocked, place_source
from .material_meta import forget_meta
from .materials import material_names
from .paths import (
    AssignmentFileNotFound,
    CodedValueError,
    LectureNotFound,
    SourceExists,
    check_none_locked,
    find_source_audio,
    lecture_dir,
    material_index,
    source_audio_name,
)

log = logging.getLogger("db")


def find_duplicate_materials(d: Path, target: Path) -> list[str]:
    """List the materials byte-identical to the just-placed source (off the loop; reads only)."""

    # Source-as-material adoption, see docs/MIGRATIONS.md ("Source-type materials").
    try:
        size = target.stat().st_size
    except OSError:
        return []
    found = []
    for name in material_names(d):
        try:
            if (d / name).stat().st_size == size and filecmp.cmp(
                d / name, target, shallow=False
            ):
                found.append(name)
        except OSError:
            continue
    return found


def drop_materials(d: Path, names: list[str]) -> bool:
    """Delete the named materials and their meta entries (on the loop: it rewrites .materials.json); best-effort, True when any went."""

    gone = False
    for name in names:
        try:
            (d / name).unlink(missing_ok=True)
        except OSError as e:
            log.warning("could not remove duplicate material %s: %s", name, e)
            continue
        forget_meta(d, name)
        gone = True
    return gone


def source_name_for(name: str) -> str:
    """Name the source slot a material's ext maps to (video.mp4 or source_audio.<ext>); CodedValueError for any other type."""

    ext = Path(name).suffix.lower().lstrip(".")
    if ext in SOURCE_VIDEO_EXTS:
        return "video.mp4"
    if ext in SOURCE_AUDIO_EXTS:
        return source_audio_name(ext)
    raise CodedValueError(
        f"{name} is not an audio or video file",
        "material_not_a_source",
        file=name,
        ext=ext,
    )


def _held_name(d: Path) -> str | None:
    """Name what a fresh source would erase or replace (the source, else the first visible derived file or figure); None when nothing user-visible would be lost."""

    # Hidden dotfiles (source markers, .pdf_warning ...) are skipped: erasing them loses nothing the user sees.
    existing = (d / "video.mp4") if (d / "video.mp4").exists() else find_source_audio(d)
    if existing is not None:
        return existing.name
    wipe, figures = _video_wipe_set(d)
    for p in [*wipe, *figures]:
        if not p.name.startswith(".") and p.exists():
            return p.name
    return None


def move_material_to_source(
    course: str, lecture: str, kind: str, name: str, replace: bool
) -> str:
    """Move an audio/video material into the source slot with a fresh source's full wipe; return the slot's file name. Event loop only: it rewrites .materials.json."""

    # Migration of audio/video saved as materials before they had a source slot, see docs/MIGRATIONS.md ("Source-type materials").
    d = lecture_dir(course, lecture, kind)
    if not d.is_dir():
        raise LectureNotFound(
            f"{course}/{lecture} does not exist", course=course, lecture=lecture
        )
    if material_index(name) is None or not (d / name).is_file():
        raise AssignmentFileNotFound(f"{name} is not a material", file=name)
    target = source_name_for(name)
    if not replace:
        held = _held_name(d)
        if held is not None:
            raise SourceExists(
                f"the lecture already has a source or derived files ({held})",
                file=held,
            )
    # Probed before the first unlink, so a held file refuses with nothing touched.
    check_none_locked([d / name])
    check_video_wipe_unlocked(d)
    place_source(d, d / name, target)
    forget_meta(d, name)
    return target
