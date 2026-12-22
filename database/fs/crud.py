import errno
import logging
import os
import secrets
import shutil
import sys
import threading
from pathlib import Path

from . import assignments, merged
from .figures import figure_files, wipe_figures
from .material_meta import forget_meta
from .paths import (
    ASSIGNMENTS_DIR,
    AUDIO_SOURCE_MARKER,
    DONE_MARKER,
    FIGURES_PENDING_MARKER,
    LECTURES_ONLY_MARKER,
    OVERVIEW_DIR,
    PDF_BUILD_TEX_MARKER,
    PDF_WARNING_MARKER,
    PREDEFINED_FILES,
    RECITATIONS_DIR,
    SOURCE_URL_MARKER,
    SUMMARY_MATERIALS_MARKER,
    VIDEO_SOURCE_MARKER,
    CodedError,
    CodedValueError,
    CourseNotFound,
    FolderInUse,
    LectureNotFound,
    NameReserved,
    NameTaken,
    assignment_dir,
    check_none_locked,
    check_safe_segment,
    course_dir,
    is_removable,
    is_source_audio_name,
    lecture_dir,
    material_index,
    new_video_tmp,
    reject_if_locked,
    safe_name,
    source_audio_files,
)
from .sources import write_audio_source

log = logging.getLogger("db")

# Course-level folders the tree skips as lectures; casefolded because NTFS matches names case-insensitively.
_RESERVED_LECTURE_NAMES = {
    OVERVIEW_DIR.casefold(),
    RECITATIONS_DIR.casefold(),
    ASSIGNMENTS_DIR.casefold(),
}


def _mkdir_new(d: Path) -> None:
    """Create a directory, refusing one that already exists; the mkdir itself is the atomic check."""

    try:
        d.mkdir(parents=True)
    except FileExistsError:
        # The sanitized folder name, not the typed one: that is what the user will find in the tree.
        raise NameTaken(f"'{d.name}' already exists", name=d.name) from None


# Lecture dirs an import made and may still drop; the lock makes "exists?" + mkdir + registry one step.
_fresh_lock = threading.Lock()
_fresh: set[str] = set()


def make_lecture_dir(d: Path, droppable: bool) -> bool:
    """Create the lecture dir and return whether this call made it; only a droppable creation is registered as removable."""

    key = os.path.normcase(str(d))
    with _fresh_lock:
        created = not d.exists()
        d.mkdir(parents=True, exist_ok=True)
        if droppable and created:
            _fresh.add(key)
        else:
            _fresh.discard(key)
    return created


def drop_if_fresh(d: Path) -> None:
    """Rmdir a dir an import made if nobody adopted it since and it is still empty, so a failed import leaves no ghost row."""

    key = os.path.normcase(str(d))
    with _fresh_lock:
        if key in _fresh:
            _fresh.discard(key)
            try:
                d.rmdir()
            except OSError:
                # Not empty (a stranded source or a placed video) or already gone.
                pass


def _rename_dir(old: Path, new: Path, old_name: str) -> None:
    """Rename a directory, refusing an existing target unless it is the same dir under another case."""

    # Path.rename silently replaces an empty target on POSIX; samefile lets a case-only rename through on NTFS.
    if new.exists() and not (old.exists() and os.path.samefile(old, new)):
        raise NameTaken(f"'{new.name}' already exists", name=new.name)
    try:
        old.rename(new)
    except PermissionError as e:
        # Windows answers ERROR_ACCESS_DENIED (5) for an open file at any depth; POSIX has no such lock.
        if sys.platform == "win32" and getattr(e, "winerror", None) == 5:
            raise FolderInUse(
                f"{old_name} has a file open in another program. Close it and try again.",
                name=old_name,
            ) from e
        raise


def create_course(name: str, source_url: str | None = None) -> str:
    """Create a new course directory under DATA_ROOT, optionally seeding its source_url; return the folder name actually created."""

    target = course_dir(name)
    _mkdir_new(target)
    if source_url:
        set_course_source_url(name, source_url)
    return target.name


def set_course_source_url(name: str, source_url: str | None) -> None:
    """Write (or clear when empty/None) the course's source URL in its .source_url dotfile."""

    marker = course_dir(name) / SOURCE_URL_MARKER
    url = (source_url or "").strip()
    if url:
        marker.write_text(url, encoding="utf-8")
    elif marker.exists():
        marker.unlink()


def set_course_lectures_only(name: str, lectures_only: bool) -> None:
    """Create or remove the .lectures_only marker inside a course dir (idempotent); CourseNotFound if the dir is gone."""

    if not course_dir(name).is_dir():
        raise CourseNotFound(f"course not found: {name}", course=name)
    marker = course_dir(name) / LECTURES_ONLY_MARKER
    if lectures_only:
        marker.touch(exist_ok=True)
    elif marker.exists():
        marker.unlink()


def set_lecture_done(course: str, lecture: str, kind: str, done: bool) -> None:
    """Create or remove the .done marker inside a lecture dir (idempotent); LectureNotFound if the dir is gone."""

    d = lecture_dir(course, lecture, kind)
    if not d.is_dir():
        raise LectureNotFound(
            f"{course}/{lecture} does not exist", course=course, lecture=lecture
        )
    marker = d / DONE_MARKER
    if done:
        marker.touch(exist_ok=True)
    else:
        marker.unlink(missing_ok=True)


def rename_course(old: str, new: str) -> str:
    """Rename a course directory in place and return the folder name actually created."""

    target = course_dir(new)
    _rename_dir(course_dir(old), target, old)
    return target.name


def check_not_reserved(name: str) -> None:
    """Refuse a lecture/recitation name that sanitizes onto a reserved course-level folder."""

    # A lecture dir named like one would be hidden from the tree and merged into that folder.
    if safe_name(name).casefold() in _RESERVED_LECTURE_NAMES:
        raise NameReserved(f"'{name}' is a reserved folder name", name=name)


def create_lecture(course: str, name: str, kind: str) -> str:
    """Create a lecture or recitation directory (Recitations parent on demand) and return the folder name actually created."""

    check_not_reserved(name)
    # The course is never made on demand: mkdir(parents=True) below would turn a typo into a ghost course.
    if not course_dir(course).is_dir():
        raise CourseNotFound(f"course not found: {course}", course=course)
    if kind == "recitation":
        (course_dir(course) / RECITATIONS_DIR).mkdir(parents=True, exist_ok=True)
    target = lecture_dir(course, name, kind)
    # Under the lock and un-registered first, so an in-flight import's failure cannot remove this lecture.
    with _fresh_lock:
        _fresh.discard(os.path.normcase(str(target)))
        _mkdir_new(target)
    return target.name


def rename_lecture(course: str, old: str, new: str, kind: str) -> str:
    """Rename a lecture or recitation directory in place and return the folder name actually created."""

    check_not_reserved(new)
    source = lecture_dir(course, old, kind)
    target = lecture_dir(course, new, kind)
    _rename_dir(source, target, old)
    assignments.follow_lecture_rename(course, source.name, target.name, kind)
    merged.follow_lecture_rename(course, source.name, target.name, kind)
    return target.name


def rename_assignment(course: str, old: str, new: str) -> str:
    """Rename an assignment directory in place (files, sidecars and .done travel with it); return the folder name actually created."""

    check_not_reserved(new)
    source = assignment_dir(course, old)
    if not source.is_dir():
        raise LectureNotFound(
            f"{course}/{old} does not exist", course=course, lecture=old
        )
    target = assignment_dir(course, new)
    _rename_dir(source, target, old)
    return target.name


def check_video_target(course: str, lecture: str, kind: str) -> Path:
    """Validate the target of a fresh video and return its lecture dir path, creating nothing."""

    # The downloader uploads here for brand-new lectures, so the create path's name check applies.
    check_not_reserved(lecture)
    # An upload still in flight when its course was renamed would otherwise recreate the old name as a ghost course.
    if not course_dir(course).is_dir():
        raise CourseNotFound(f"course not found: {course}", course=course)
    return lecture_dir(course, lecture, kind)


def prepare_video_dir(course: str, lecture: str, kind: str) -> Path:
    """Validate the target of a fresh video and return its lecture dir, made on demand (the course never)."""

    d = check_video_target(course, lecture, kind)
    make_lecture_dir(d, False)
    return d


def _video_wipe_set(d: Path) -> tuple[list[Path], list[Path]]:
    """List the old source, derived files and figures a fresh source (video or original audio) erases; materials and .done stay."""

    # Materials stay: they are attached by hand or by the downloader, not derived from the video.
    # The summary snapshot goes, or "Restore original" would bring back the old video's summary.
    wipe = [
        d / f
        for f in (
            *PREDEFINED_FILES,
            "original_summary.md",
            "transcript.partial.meta.json",
            PDF_WARNING_MARKER,
            PDF_BUILD_TEX_MARKER,
            FIGURES_PENDING_MARKER,
            SUMMARY_MATERIALS_MARKER,
            # The old ref names the video being replaced; dropped strictly so a failed new write leaves none, never a stale one.
            VIDEO_SOURCE_MARKER,
            AUDIO_SOURCE_MARKER,
        )
    ]
    # Video and audio are equal sources: a fresh one of either kind replaces the other, whatever the audio's ext.
    wipe += source_audio_files(d)
    return wipe, figure_files(d)


def check_video_wipe_unlocked(d: Path) -> None:
    """Raise FileLocked if any file a fresh video would wipe is held open; touches nothing."""

    wipe, figures = _video_wipe_set(d)
    check_none_locked([*wipe, *figures])


def wipe_for_new_video(d: Path, on_start=None) -> None:
    """Erase everything derived from the old video, all-or-nothing on locks; on_start fires once the lock probe passed, before the first unlink."""

    # A lock hit mid-loop would leave the lecture half-wiped with the new video never written.
    wipe, figures = _video_wipe_set(d)
    check_none_locked([*wipe, *figures])
    if on_start:
        on_start()
    for p in wipe:
        if p.exists():
            try:
                p.unlink()
            except PermissionError as e:
                reject_if_locked(e, p.name)
                raise
    # Figures were cropped from the old video's slides-summary, so they go with it (already probed above).
    wipe_figures(d, probed=True)


def _drop_quietly(p: Path) -> None:
    """Best-effort unlink on a failure path, so a locked leftover never replaces the real error."""

    try:
        p.unlink(missing_ok=True)
    except OSError:
        log.warning("could not remove %s", p.name)


def place_video(d: Path, tmp: Path, on_wipe_start=None) -> None:
    """place_source for video.mp4."""

    place_source(d, tmp, "video.mp4", on_wipe_start)


def place_source(d: Path, tmp: Path, name: str, on_wipe_start=None) -> None:
    """Wipe the old source and its derived files, then rename a finished temp file to `name` (video.mp4 or source_audio.<ext>). on_wipe_start fires when the lecture first changes."""

    target = d / name
    staged = None
    if tmp.parent != d:
        # Staged into the lecture dir before the wipe (rename, else copy on EXDEV), so the final rename cannot fail after the old video is gone.
        staged = new_video_tmp(d)
        try:
            try:
                os.replace(tmp, staged)
            except OSError as e:
                if e.errno != errno.EXDEV:
                    raise
                shutil.copyfile(tmp, staged)
        except BaseException:
            _drop_quietly(staged)
            raise
    try:
        # The source is complete before the wipe, so a failure or a cancel up to here never costs the old video.
        wipe_for_new_video(d, on_wipe_start)
        os.replace(staged or tmp, target)
        if is_source_audio_name(name):
            # After the wipe, which drops the old marker; survives the audio file's later removal so the lecture stays audio-sourced.
            write_audio_source(d, name.partition(".")[2])
    except BaseException:
        if staged:
            _drop_quietly(staged)
        raise
    if staged:
        try:
            tmp.unlink(missing_ok=True)
        except OSError as e:
            # Best-effort: video.mp4 is in place, so a locked source temp must not fail the upload; put_video's finally retries.
            log.warning("could not remove upload temp %s: %s", tmp.name, e)


def delete_file(course: str, lecture: str, file: str, kind: str) -> None:
    """Delete a single file in a lecture dir if present."""

    check_safe_segment(file)
    d = lecture_dir(course, lecture, kind)
    p = d / file
    if p.exists():
        try:
            p.unlink()
        except PermissionError as e:
            reject_if_locked(e, file)
            raise
    if material_index(file) is not None:
        forget_meta(d, file)
    if file == "summary.md":
        (d / SUMMARY_MATERIALS_MARKER).unlink(missing_ok=True)
        (d / FIGURES_PENDING_MARKER).unlink(missing_ok=True)
    if file == "summary.pdf":
        (d / PDF_WARNING_MARKER).unlink(missing_ok=True)
        (d / PDF_BUILD_TEX_MARKER).unlink(missing_ok=True)


def stage_file_for_write(course: str, lecture: str, file: str, kind: str):
    """Open a unique hidden temp beside the target in an existing lecture dir for streaming a body; neutral — does NOT wipe derived artifacts."""

    check_safe_segment(file)
    d = lecture_dir(course, lecture, kind)
    # No mkdir: a pipeline step finishing after its lecture was deleted or renamed must not resurrect it.
    try:
        return open(d / f".upload.{secrets.token_hex(6)}.tmp", "wb")
    except FileNotFoundError:
        # The temp name is a single safe segment, so only a missing lecture dir can raise this.
        raise LectureNotFound(
            f"{course}/{lecture} does not exist", course=course, lecture=lecture
        ) from None


def commit_staged_file(tmp: Path, target: Path) -> None:
    """Replace the target with the finished temp; a denied replace (Windows: a reader holds the target) fails and keeps the old file."""

    # No in-place copy fallback: a copy failing partway would lose the old file, so a held target is refused instead.
    try:
        os.replace(tmp, target)
    except PermissionError as e:
        reject_if_locked(e, target.name, target)
        raise


def remove_files(course: str, lecture: str, kind: str, files) -> None:
    """Delete the named intermediates; all-or-nothing on locks, and an absent file is a no-op."""

    if not isinstance(files, list) or not all(isinstance(f, str) for f in files):
        raise CodedValueError(
            "files must be a list of file names",
            "bad_request_body",
            detail="files must be a list of file names",
        )
    for f in files:
        if not is_removable(f):
            raise CodedValueError(
                f"{f} cannot be removed; only video.mp4, audio.mp3 and source_audio.<ext> can",
                "file_not_removable",
                file=f,
            )
    d = lecture_dir(course, lecture, kind)
    if not d.is_dir():
        raise LectureNotFound(
            f"{course}/{lecture} does not exist", course=course, lecture=lecture
        )
    present = [d / f for f in files if (d / f).exists()]
    check_none_locked(present)
    for p in present:
        try:
            p.unlink(missing_ok=True)
        except PermissionError as e:
            reject_if_locked(e, p.name)
            raise CodedError(
                str(e), "file_delete_failed", file=p.name, detail=str(e)
            ) from e
        except OSError as e:
            raise CodedError(
                str(e), "file_delete_failed", file=p.name, detail=str(e)
            ) from e


def _unlink_stale(p: Path, before: float) -> None:
    """Best-effort delete of one stray temp file last modified before `before`, logging instead of raising."""

    try:
        if p.is_file() and p.stat().st_mtime < before:
            p.unlink()
            log.info("removed stale temp %s", p.name)
    except OSError as e:
        log.warning("could not remove stale temp %s: %s", p.name, e)


def purge_stale_temps(root: Path, before: float) -> None:
    """Delete `.video.*.tmp` in the data root and `.upload.*.tmp` in every lecture and recitation dir, left by a killed or raced upload; spares any temp modified at or after `before` (a `time.time()` taken before the sweep thread starts) so an upload staged during the walk survives; best-effort, never raises."""

    # `.video.*.tmp` only in the root: a lecture dir's copy may be an import's moved source, the user's only one. `.upload.*.tmp` is only ever this service's own staging, so it is safe in lecture dirs.
    try:
        for p in root.glob(".video.*.tmp"):
            _unlink_stale(p, before)
        for course in root.iterdir():
            if not course.is_dir():
                continue
            dirs = [d for d in course.iterdir() if d.is_dir()]
            for rec in [d for d in dirs if d.name == RECITATIONS_DIR]:
                dirs.extend(d for d in rec.iterdir() if d.is_dir())
            for d in dirs:
                for p in d.glob(".upload.*.tmp"):
                    _unlink_stale(p, before)
    except OSError as e:
        log.warning("could not scan %s for stale temps: %s", root, e)
