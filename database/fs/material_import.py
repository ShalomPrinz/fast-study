"""POST …/materials/import: stage a local file into the lecture dir off the loop, then claim a material slot on the loop."""

import logging
import os
import threading
from pathlib import Path
from typing import NamedTuple

from . import materials
from .crud import check_not_reserved, drop_if_fresh, make_lecture_dir
from .paths import CodedError, CodedValueError, CourseNotFound, course_dir, lecture_dir
from .video_import import _copy, _rename_into, check_path

log = logging.getLogger("db")

# Copy of backend/pipeline/material_types.py _MIME (database may not import backend), downloader/extension/background.js
# FILE_TYPES and downloader/server/src/routes/pdf.js FILE_TYPES; change all four together.
ALLOWED_EXTS = frozenset(
    "pdf png jpg jpeg webp heic heif txt md csv docx pptx xlsx".split()
)


class Staged(NamedTuple):
    """A source placed as a hidden temp in the lecture dir, waiting for commit to claim its slot."""

    d: Path
    tmp: Path
    filename: str
    src: Path
    renamed: bool
    move: bool


def stage(course: str, lecture: str, kind: str, raw, mode) -> Staged:
    """Validate the request and stage the source as a hidden temp in the lecture dir (rename for a same-volume move, else copy); run off the loop."""

    src = check_path(raw, mode)
    filename = os.path.basename(raw)
    ext = Path(raw).suffix.lower().lstrip(".")
    if ext not in ALLOWED_EXTS or src.suffix.lower().lstrip(".") not in ALLOWED_EXTS:
        raise CodedValueError(
            f"{filename} is not a supported material type",
            "material_type_unsupported",
            file=filename,
            ext=ext,
        )
    check_not_reserved(lecture)
    # The course is never created here, as in write_material: an import landing after a rename must not make a ghost course.
    if not course_dir(course).is_dir():
        raise CourseNotFound(f"course not found: {course}", course=course)
    d = lecture_dir(course, lecture, kind)
    make_lecture_dir(d, True)
    tmp = d / f".material.{os.urandom(6).hex()}.tmp"
    try:
        renamed = mode == "move" and _rename_into(src, tmp)
        if not renamed:
            _copy(src, tmp, lambda *_: None, threading.Event())
    except BaseException:
        tmp.unlink(missing_ok=True)
        drop_if_fresh(d)
        raise
    return Staged(d, tmp, filename, src, renamed, mode == "move")


def commit(course: str, lecture: str, kind: str, st: Staged) -> str:
    """Claim the next slot for a staged file (call on the loop, no await) and return its name (the source is not touched); a failure restores a renamed source."""

    try:
        name = materials.place_material(course, lecture, kind, st.tmp, st.filename)
    except BaseException:
        if st.renamed:
            try:
                os.replace(st.tmp, st.src)
            except OSError as e2:
                # The user's only copy stays as the hidden temp rather than being deleted.
                log.error("material import: could not put the moved source back")
                drop_if_fresh(st.d)
                raise CodedError(
                    "the moved source could not be put back and was kept in the lecture folder",
                    "import_source_stranded",
                    kept=st.tmp.name,
                ) from e2
        else:
            st.tmp.unlink(missing_ok=True)
        drop_if_fresh(st.d)
        raise
    drop_if_fresh(st.d)
    return name


def delete_source(st: Staged) -> bool:
    """Delete a copied move's source (run off the loop: touching the user's file can hang); return originalKept, True when it stayed."""

    if not (st.move and not st.renamed):
        return False
    try:
        st.src.unlink()
    except OSError:
        # The material is already placed; a source that cannot be deleted just stays.
        return True
    return False
