"""The bookkeeping every fire-and-forget run shares: live entries, last errors, locks, tasks and the
Gemini auto-retry timers. What a run does, and when it is busy, stays with the module that owns it."""

import asyncio
from collections.abc import Callable, Coroutine, Hashable
from datetime import datetime, timezone

from services import auto_retry, db_client
from services.errors import GEMINI_QUOTA_CODES, GROQ_LIMIT_CODES


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def error_record(
    step: str,
    message: str,
    *,
    code: str | None = None,
    params: dict | None = None,
    blocked: bool = False,
    **where,
) -> dict:
    """One /status error: `where` it happened, the failed step, its machine code and named params
    beside the developer-facing message, `provider` for a Gemini quota or Groq rate limit, and
    `blocked` when run_all stopped this lecture on another's limit rather than it hitting one."""

    code = code or "unknown_error"
    return {
        **where,
        "step": step,
        "message": message,
        "code": code,
        "params": params or {},
        "provider": "gemini"
        if code in GEMINI_QUOTA_CODES
        else "groq"
        if code in GROQ_LIMIT_CODES
        else None,
        "blocked": blocked,
    }


class JobEngine:
    """The state of one family of runs, under whatever keys its owner picks. Mutated on the event loop; a
    worker thread only ever stores, replaces or drops a single entry or error."""

    def __init__(
        self,
        replay: Callable[[dict], bool | None] | None = None,
        *,
        errors_stay_live: bool = False,
    ):
        """`replay(entry)` starts a waiting retry's run again: whether it started, or None when that is
        decided later and the replay settles it. `errors_stay_live`: an entry outlives its run and
        carries the run's error itself, so there is no separate error store."""

        self.replay = replay
        self.live: dict[Hashable, dict] = {}
        self.errors: dict[Hashable, dict] = self.live if errors_stay_live else {}
        self.locks: dict[Hashable, asyncio.Lock] = {}
        # key → the waiting retry: what `schedule_retry` was given to replay, `attempt` and the timer `handle`.
        self.retries: dict[Hashable, dict] = {}
        # key → retries already fired for the failure being retried; kept while one runs, so the next
        # failure knows which attempt it is. Cleared by success, a non-transient failure or a manual run.
        self.attempts: dict[Hashable, int] = {}
        # Strong refs: the loop holds tasks weakly, so an unreferenced one can be collected mid-run.
        self.tasks: set[asyncio.Task] = set()

    def spawn(self, coro: Coroutine) -> None:
        task = asyncio.create_task(coro)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def lock(self, key: Hashable) -> asyncio.Lock:
        return self.locks.setdefault(key, asyncio.Lock())

    def in_flight(self) -> list[dict]:
        """A snapshot of the live entries, safe from a worker thread still updating its own."""

        return [dict(entry) for entry in self.live.values()]

    def begin(self, key: Hashable, entry: dict, *, retry: bool = False) -> bool:
        """Put a run in flight, dropping its last error; False, changing nothing, when it already is.
        Anything but its own auto `retry` also supersedes the one waiting."""

        if key in self.live:
            return False
        if not retry:
            self.drop_retry(key)
        self.errors.pop(key, None)  # a re-run's failure must not look like the old one
        self.live[key] = entry
        db_client.notify("runner")
        return True

    def finish(self, key: Hashable) -> None:
        """Take a run out of flight; `tree` too, since its last step wrote without a notify."""

        self.live.pop(key, None)
        db_client.notify("runner", "tree")

    def prune_errors(
        self,
        before: dict[Hashable, dict],
        gone: Callable[[Hashable, dict], bool],
    ) -> list[Hashable]:
        """Drop the errors whose subject is `gone` and return their keys. `before` is the store as it was
        when the tree was read: a record written since postdates that tree, so it stays."""

        dropped = [
            key
            for key, record in before.items()
            if gone(key, record)
            and key not in self.live
            and self.errors.get(key) is record
        ]
        for key in dropped:
            self.drop_retry(key)
            del self.errors[key]
        return dropped

    # ---- Gemini auto retry (docs/PIPELINE.md#auto-retry) ----

    def schedule_retry(
        self, key: Hashable, *, retryable: bool = True, **request
    ) -> None:
        """After a failure just recorded in `errors`: arm the next retry, which replays `request`, if the
        step is `retryable`, the failure transient and the count not spent, else forget the attempts."""

        record = self.errors[key]
        nxt = (
            auto_retry.next_retry(self.attempts.get(key, 0))
            if retryable
            and auto_retry.is_transient(record.get("code"), record.get("params") or {})
            else None
        )
        if nxt is None:
            self.attempts.pop(key, None)
            return
        field, delay = nxt
        self.retries[key] = {
            **request,
            "attempt": field["attempt"],
            "handle": asyncio.get_running_loop().call_later(
                delay, self._fire_retry, key
            ),
        }
        record["retry"] = field

    def drop_retry(self, key: Hashable) -> bool:
        """Forget a waiting retry and its attempt count, leaving the error; True iff one waited.
        Pings nothing: callers either notify or are about to."""

        self.attempts.pop(key, None)
        entry = self.retries.pop(key, None)
        if entry is None:
            return False
        entry["handle"].cancel()
        self.errors.get(key, {}).pop("retry", None)
        return True

    def cancel_retry(self, key: Hashable) -> bool:
        """Cancel the waiting retry; the error stays. False when none waits."""

        dropped = self.drop_retry(key)
        if dropped:
            db_client.notify("runner")
        return dropped

    def cancel_all_retries(self) -> None:
        """Drop every waiting retry, e.g. when the auto-retry switch goes off."""

        if any([self.drop_retry(key) for key in list(self.retries)]):
            db_client.notify("runner")

    def run_retry_now(self, key: Hashable) -> bool:
        """Fire the waiting retry now, as if its timer elapsed. False when none waits."""

        entry = self.retries.get(key)
        if entry is None:
            return False
        entry["handle"].cancel()
        self._fire_retry(key)
        return True

    # The harness holds these timers by this name (.claude/harness/shim/held_retries.py).
    def _fire_retry(self, key: Hashable) -> None:
        """Timer callback: replay the original request. A run that cannot start keeps its plain error."""

        entry = self.retries.pop(key, None)
        if entry is None:
            return
        record = self.errors.get(key)
        if record is None:  # the error was dropped (rename/delete): nothing to retry
            started = False
        else:
            self.attempts[key] = entry["attempt"]
            record.pop("retry", None)
            started = self.replay(entry)
            if started is None:
                return
        if not started:
            self.attempts.pop(key, None)
        db_client.notify("runner")
