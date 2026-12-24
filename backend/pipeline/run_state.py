"""The lecture runner's live state, shared by the queue (runner.py), the runs (lecture_run.py), the sweep
(auto_remove.py) and /status (status.py). In memory only, mutated on the event loop. See docs/PIPELINE.md."""

from typing import NamedTuple

from services.job_engine import JobEngine

# Entries and errors by skey, locks by lkey, one per lecture or assignment. An entry leaves at a pipeline's
# end (run_all: at the handover) or a lone step's; an error is dropped when a manual run is accepted or a step starts.
engine = JobEngine()

# run_all's finished lecture, left in engine.live so /status never reads empty between lectures;
# the next step start replaces it in the same update, and run_all clears it when nothing does.
handover: str | None = None
runner_status: dict = {"running": False, "total": 0, "done": 0, "last_error": None}
# Run-scoped; the {message, params} of Gemini's DAILY quota error that blocked summarize, reset
# by run_all. Every lecture it then stops carries the same facts as the one that hit the limit.
summarize_block: dict | None = None
# Same shape for Groq's rate limit, which stops run_all before it transcribes further lectures.
transcribe_block: dict | None = None


class QueueEntry(NamedTuple):
    """One lecture waiting for the runner, and how far this trigger may take it."""

    course: str
    lecture: str
    kind: str
    depth: str  # "full" — every remaining step; "audio" — audio.mp3 and no further


# Drained in order by run_all.
queue: list[QueueEntry] = []

# The key of the head entry run_all has begun but whose first step has not yet started: it stays
# in `queue` until its step start puts it in engine.live, so /status never shows it in neither.
started: tuple[str, str, str] | None = None
# True when enqueue refused an arrival because its key is `started`: that arrival's video is on
# disk, so a skip decided on a read taken before it would lose it. Reset per started entry.
head_arrival_refused = False
# True when a `full` trigger was refused for the entry run_all is on: an `audio` run then goes on through
# the whole pipeline instead of stopping at audio.mp3. Reset per started entry.
head_wants_full = False

# Lectures whose lock only an auto-remove sweep holds, for one removal call: a trigger finding the
# lock held so waits for it instead of being refused or skipped (docs/PIPELINE.md, Auto-remove).
removing: set[tuple[str, str, str]] = set()

# Lectures whose run a new source replaced, until what that run made is deleted: no run builds on it before.
superseded: set[str] = set()


def unqueue(key: tuple[str, str, str]) -> None:
    """Drop every queue entry for this lecture; the run's own entry leaves with no await between
    this and the engine.live write that follows."""

    queue[:] = [q for q in queue if q[:3] != key]


def drop_entry(entry: QueueEntry) -> None:
    """Drop this queue entry only, never a later entry that arrived for the same lecture."""

    queue[:] = [q for q in queue if q is not entry]


def lkey(course: str, lecture: str, kind: str) -> tuple[str, str, str]:
    """Tuple key into engine.locks — the dict holds Lock objects, not serialisable data."""

    return (course, lecture, kind)


def skey(course: str, lecture: str, kind: str) -> str:
    """String key into engine.live and engine.errors; appears verbatim in /status output."""

    return f"{course}||{lecture}||{kind}"


def busy(key: tuple[str, str, str]) -> bool:
    """True when a run owns this lecture's lock; a sweep's removal holding it does not count."""

    return engine.lock(key).locked() and key not in removing


def claim(key: tuple[str, str, str]) -> bool:
    """Take a lecture for a run about to wait on its lock: False when busy, else True, and from
    here on a second trigger finds it busy even while a sweep's removal still holds the lock."""

    if busy(key):
        return False
    removing.discard(key)
    return True


def drop_handover() -> bool:
    """Clear run_all's held finished lecture out of engine.live; True iff an entry was removed."""

    global handover
    key, handover = handover, None
    return key is not None and engine.live.pop(key, None) is not None
