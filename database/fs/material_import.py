"""POST …/materials/import: validate off the loop, reserve a slot on it, move or copy the source straight into that slot, then record its filename on the loop."""

import logging
import os
import threading
from pathlib import Path
from typing import NamedTuple

from materials import MATERIAL_EXTS

from . import materials
from .crud import check_not_reserved, drop_if_fresh, make_lecture_dir
from .paths import CodedError, CodedValueError, CourseNotFound, course_dir, lecture_dir
from .video_import import _copy, _rename_into, check_path

log = logging.getLogger("db")


class Prepared(NamedTuple):
    """A validated import request: the lecture dir, display filename, resolved source and whether it is a move."""

    d: Path
    filename: str
    src: Path
    move: bool


def prepare(course: str, lecture: str, kind: str, raw, mode) -> Prepared:
    """Validate the request and make the lecture dir; run off the loop, touching no file."""

    # A moved link would take the user's real file from wherever it points and leave the link dangling.
    if mode == "move" and isinstance(raw, str) and os.path.islink(raw):
        name = os.path.basename(raw)
        raise CodedValueError(
            f"{name} is a link and can only be copied",
            "import_source_is_link",
            file=name,
        )
    src = check_path(raw, mode)
    filename = os.path.basename(raw)
    materials.check_material_type(filename)
    # The resolved source's own type counts too, so a symlink cannot smuggle an unsupported file in.
    if src.suffix.lower().lstrip(".") not in MATERIAL_EXTS:
        raise CodedValueError(
            f"{filename} is not a supported material type",
            "material_type_unsupported",
            file=filename,
            ext=src.suffix.lower().lstrip("."),
        )
    check_not_reserved(lecture)
    # The course is never created here, as in write_material: an import landing after a rename must not make a ghost course.
    if not course_dir(course).is_dir():
        raise CourseNotFound(f"course not found: {course}", course=course)
    d = lecture_dir(course, lecture, kind)
    make_lecture_dir(d, True)
    return Prepared(d, filename, src, mode == "move")


def transfer(p: Prepared, name: str) -> bool:
    """Put the source at the reserved name (run off the loop); return True when it was renamed there, so a move never parks the user's only copy under a hidden name."""

    final = p.d / name
    try:
        if p.move and _rename_into(p.src, final):
            return True
        # A partial copy is disposable, so it may sit hidden until it is whole.
        tmp = p.d / f".material.{os.urandom(6).hex()}.tmp"
        try:
            _copy(p.src, tmp, lambda *_: None, threading.Event())
            os.replace(tmp, final)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        return False
    except BaseException:
        drop_if_fresh(p.d)
        raise


def record(p: Prepared, name: str, renamed: bool) -> None:
    """Record the filename of the placed material (call on the loop); a failure undoes the placement, putting a renamed source back."""

    try:
        materials.record_material(p.d, name, p.filename)
        # Releases the fresh-dir claim: the dir now holds a material.
        drop_if_fresh(p.d)
    except BaseException:
        final = p.d / name
        if renamed:
            try:
                os.replace(final, p.src)
            except OSError as e2:
                # The user's only copy stays in its visible slot rather than being deleted.
                log.error("material import: could not put the moved source back")
                raise CodedError(
                    "the moved source could not be put back and was kept in the lecture folder",
                    "import_source_stranded",
                    kept=name,
                ) from e2
        else:
            final.unlink(missing_ok=True)
        drop_if_fresh(p.d)
        raise


def delete_source(p: Prepared, renamed: bool) -> bool:
    """Delete a copied move's source (run off the loop: touching the user's file can hang); return originalKept, True when it stayed."""

    if not (p.move and not renamed):
        return False
    try:
        p.src.unlink()
    except OSError:
        # The material is already placed; a source that cannot be deleted just stays.
        return True
    return False
