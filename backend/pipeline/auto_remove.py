"""Auto-remove: which intermediates the live rule deletes from a lecture, applied at the end of a run and
by the sweep over the whole tree. See docs/PIPELINE.md#auto-remove."""

import asyncio
import logging

from services import db_client, settings

from pipeline import run_state, step_rules
from pipeline.run_state import engine

log = logging.getLogger("runner")

# `audio` is the user's "the audio" whether the lecture came from a video or an original audio,
# so it takes the original audio too (SOURCE_AUDIO resolves to its `source_audio.<ext>` name).
_REMOVE_TARGETS = {
    "video": ["video.mp4"],
    "audio": ["video.mp4", step_rules.SOURCE_AUDIO, "audio.mp3"],
}
_REMOVE_CONDITION = {"pdf": "summary.pdf", "drive": "drive_url.txt"}


def _remove_rule() -> tuple[list[str], str] | None:
    """The live rule as (files it deletes, output that must exist), or None when it removes nothing.
    `drive` with Drive switched off removes nothing: drive_url.txt can never arrive to justify it."""

    mode, after = settings.auto_remove(), settings.auto_remove_after()
    if mode == "off" or after is None:
        return None
    if after == "drive" and not settings.drive_enabled():
        return None
    return _REMOVE_TARGETS[mode], _REMOVE_CONDITION[after]


def removal_targets(files: dict) -> list[str]:
    """The files the live rule deletes from a lecture with this files map: those on disk, once
    the rule's output exists."""

    rule = _remove_rule()
    if rule is None:
        return []
    targets, condition = rule
    if not step_rules.has(files, condition):
        return []
    return [
        files[name].get("name", name) for name in targets if step_rules.has(files, name)
    ]


def auto_remove(course: str, lecture: str, kind: str) -> str:
    """Apply the live rule to one lecture; the caller holds its lock. Returns removed, none, locked
    or failed and never raises: a failed removal is a warning, never the run's outcome."""

    rule = _remove_rule()
    if rule is None:
        return "none"
    targets, condition = rule
    try:
        files = {
            name: {"exists": db_client.file_exists(course, lecture, kind, name)}
            for name in [condition, *targets]
            if name != step_rules.SOURCE_AUDIO
        }
        if step_rules.SOURCE_AUDIO in targets:
            source = db_client.get_source_audio(course, lecture, kind)
            if source is not None:
                files[step_rules.SOURCE_AUDIO] = {
                    "exists": True,
                    "name": f"source_audio.{source['ext']}",
                }
        names = removal_targets(files)
        if not names:
            return "none"
        db_client.remove_files(course, lecture, kind, names)
    except Exception as e:
        locked = isinstance(e, db_client.DbClientError) and e.code == "file_locked"
        log.warning(
            "%s/%s (%s): auto-remove %s: %s",
            course,
            lecture,
            kind,
            "skipped, a file is open elsewhere" if locked else "failed",
            e,
        )
        return "locked" if locked else "failed"
    log.info("%s/%s (%s): auto-removed %s", course, lecture, kind, ", ".join(names))
    return "removed"


async def apply_auto_remove() -> dict:
    """Apply the live rule to every lecture and recitation in the tree.
    A lecture mid-run is deferred: the hook at the end of its run applies the rule then."""

    counts = {"removed": 0, "locked": 0, "deferred": 0, "failed": 0}
    if _remove_rule() is None:
        return counts
    tree = await asyncio.to_thread(db_client.get_tree)
    for node in tree:
        for kind, key in (("lecture", "lectures"), ("recitation", "recitations")):
            for lec in node.get(key) or []:
                if not removal_targets(
                    step_rules.with_source_audio(lec.get("files") or {}, lec)
                ):
                    continue
                lkey = run_state.lkey(node["name"], lec["name"], kind)
                lock = engine.lock(lkey)
                if (
                    lock.locked()
                    or run_state.skey(node["name"], lec["name"], kind)
                    in run_state.superseded
                ):
                    counts["deferred"] += 1
                    continue
                # A free lock is taken without yielding, so nothing starts in between; run_state.removing
                # makes every trigger that arrives meanwhile wait behind it rather than skip it.
                async with lock:
                    run_state.removing.add(lkey)
                    try:
                        outcome = await asyncio.to_thread(
                            auto_remove, node["name"], lec["name"], kind
                        )
                    finally:
                        run_state.removing.discard(lkey)
                if outcome in counts:
                    counts[outcome] += 1
    return counts
