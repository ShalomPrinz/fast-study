"""The rules read off a lecture's files: which steps are enabled, which outputs count as present, what is
pending and which step comes next. See docs/PIPELINE.md#execution-model."""

import asyncio
from typing import Optional

from services import db_client, settings

from pipeline.material_types import attached_materials

# `audio` is the first slot for a lecture's video; for an uploaded original audio `next_step`
# puts `prepare` (same output, its own timing key) in that slot, so it is in STEP_OUTPUT only.
STEP_ORDER = ["audio", "transcribe", "summarize", "pdf", "drive"]
STEP_OUTPUT = {
    "audio": "audio.mp3",
    "prepare": "audio.mp3",
    "transcribe": "transcript.txt",
    "summarize": "summary.md",
    "pdf": "summary.pdf",
    "drive": "drive_url.txt",
}
# The file each step reads; `summarize` also runs off a materials-only lecture's materials.
STEP_INPUT = {
    "audio": "video.mp4",
    "prepare": "source_audio",
    "transcribe": "audio.mp3",
    "summarize": "transcript.txt",
    "pdf": "summary.md",
    "drive": "summary.pdf",
}
# The steps a materials-only lecture goes without.
MATERIALS_ONLY_SKIPS = ("audio", "transcribe")


def enabled_steps() -> list[str]:
    """STEP_ORDER minus the steps their setting switches off. Read at call time, so
    POST /config flips a step for the running process."""

    if settings.drive_enabled():
        return list(STEP_ORDER)
    return [step for step in STEP_ORDER if step != "drive"]


def final_output() -> str:
    """The file that marks a lecture complete — drive_url.txt, or summary.pdf with Drive
    off. Completion stays pure file existence, so there is no marker file to keep in sync."""

    return STEP_OUTPUT[enabled_steps()[-1]]


# The files-map key for the uploaded original audio; its entry's `name` is `source_audio.<ext>`.
SOURCE_AUDIO = "source_audio"


def has(files: dict, name: str) -> bool:
    entry = files.get(name)
    return bool(entry and entry.get("exists"))


def present(files: dict, name: str) -> bool:
    """On disk, or reported removed by the tree: either way the step that produces it is done."""

    entry = files.get(name)
    return bool(entry and (entry.get("exists") or entry.get("removed")))


def _mark_removed(files: dict, removed: list[str]) -> dict:
    """Flag the names the tree's `removed` reports (absent, later artifact on disk) on a files map."""

    marked = dict(files)
    for name in removed:
        marked[name] = {**(marked.get(name) or {"exists": False}), "removed": True}
    return marked


def has_source(files: dict) -> bool:
    """A video or an original audio (on disk, or reported removed) to start from."""

    return present(files, "video.mp4") or present(files, SOURCE_AUDIO)


def with_source_audio(files: dict, node: dict) -> dict:
    """A tree node's files map plus its `sourceAudio` under SOURCE_AUDIO, which the tree keeps apart;
    an audio-sourced lecture whose original is gone (`sourceIsAudio`) gets it flagged removed."""

    source = node.get("sourceAudio")
    if source:
        return {**files, SOURCE_AUDIO: {"exists": True, "name": source["name"]}}
    if node.get("sourceIsAudio"):
        return {**files, SOURCE_AUDIO: {"exists": False, "removed": True}}
    return files


def tree_files(node: dict) -> dict:
    """The files map every rule here reads, off one lecture's tree node: its files, its original audio
    and the names the tree reports removed."""

    files = with_source_audio(node.get("files") or {}, node)
    return _mark_removed(files, node.get("removed") or [])


def is_materials_only(files: dict, materials: list) -> bool:
    """A lecture with attached materials and no video.mp4, original audio or audio.mp3, none
    removed — summarized from the materials alone."""

    return (
        not has_source(files)
        and not present(files, "audio.mp3")
        and bool(attached_materials(materials))
    )


def next_step(files: dict, materials_only: bool = False) -> Optional[str]:
    """The first enabled step whose output file is missing, or None once the final output
    exists; a materials-only lecture skips audio and transcribe. A removed output counts. The
    audio slot is `prepare` for an original audio, `audio` for a video (which wins if both)."""

    if has(files, final_output()):
        return None
    for step in enabled_steps():
        if materials_only and step in MATERIALS_ONLY_SKIPS:
            continue
        if not present(files, STEP_OUTPUT[step]):
            if (
                step == "audio"
                and not has(files, "video.mp4")
                and has(files, SOURCE_AUDIO)
            ):
                return "prepare"
            return step
    return None


def lecture_pending(files: dict) -> bool:
    """A lecture is pending iff it has a video or original audio (or removed it) but not the
    final output."""

    return has_source(files) and not has(files, final_output())


async def scan_pending() -> list[tuple[str, str, str]]:
    """Walk the full tree for every pending lecture/recitation as (course, lecture, kind)."""

    tree = await asyncio.to_thread(db_client.get_tree)
    pending: list[tuple[str, str, str]] = []
    for course in tree:
        course_name = course["name"]
        for kind, key in (("lecture", "lectures"), ("recitation", "recitations")):
            for lec in course.get(key) or []:
                if lecture_pending(tree_files(lec)):
                    pending.append((course_name, lec["name"], kind))
    return pending


async def fetch_files(course: str, lecture: str, kind: str) -> dict:
    """Build a {filename: {exists}} mapping for one lecture via parallel HEAD calls."""

    names = [
        "video.mp4",
        "audio.mp3",
        "transcript.txt",
        "summary.md",
        "summary.pdf",
        "drive_url.txt",
    ]
    results = await asyncio.gather(
        *[
            asyncio.to_thread(db_client.file_exists, course, lecture, kind, name)
            for name in names
        ]
    )
    files = {
        name: {"exists": exists} for name, exists in zip(names, results, strict=True)
    }
    if not results[0]:
        source = await asyncio.to_thread(
            db_client.get_source_audio, course, lecture, kind
        )
        if source is not None:
            files[SOURCE_AUDIO] = {
                "exists": True,
                "name": f"source_audio.{source['ext']}",
            }
    no_source = not results[0] and not has(files, SOURCE_AUDIO)
    if not results[1] and (no_source or results[2]):
        # audio.mp3 gone and either no source on disk (the tree says whether an audio source was
        # removed) or the transcript kept (the tree's `removed` names the gone files).
        files = await asyncio.to_thread(_apply_tree_node, files, course, lecture, kind)
    return files


def _apply_tree_node(files: dict, course: str, lecture: str, kind: str) -> dict:
    """A files map with the tree's `removed` names and audio-source flag for one lecture applied."""

    key = "recitations" if kind == "recitation" else "lectures"
    for node in db_client.get_tree():
        if node.get("name") == course:
            for lec in node.get(key) or []:
                if lec.get("name") == lecture:
                    if not has(files, SOURCE_AUDIO):
                        files = with_source_audio(files, lec)
                    return _mark_removed(files, lec.get("removed") or [])
    return files
