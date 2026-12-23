import functools
import logging
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import runtime
from services.errors import CodedError

DB_PATH = runtime.state_path("timing.db")

log = logging.getLogger("timing")

# Mirrors the downloader server's tool→operation map
DOWNLOAD_OPERATIONS = frozenset(
    {"download:curl", "download:ytdlp", "download:material"}
)

ASSIGNMENT_OPERATIONS = frozenset(
    {"assignment_intuition", "assignment_solution", "assignment_file_text"}
)

# The merged PDF run (sized by its summed input bytes) and a merge's Gemini summary (sized by its Markdown bytes).
MERGE_OPERATIONS = frozenset({"merge_pdf", "merged_summarize"})


def _allowed_operations() -> frozenset:
    """Valid buckets: the pipeline's own steps, the assignment and merge runs, and the downloader's operations."""

    # Importing here to avoid import cycle
    from pipeline.runner import STEP_OUTPUT

    return (
        frozenset(STEP_OUTPUT)
        | ASSIGNMENT_OPERATIONS
        | MERGE_OPERATIONS
        | DOWNLOAD_OPERATIONS
    )


def init_db():
    """Create the state directory and the timing table if they don't exist; a corrupt db is
    moved aside to `timing.db.corrupt` and replaced with a fresh one."""

    # The only place the state dir is created — `state_path` is a pure join, and every other
    # entry point runs after this one.
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    try:
        _create_schema()
    except sqlite3.DatabaseError as e:
        corrupt = DB_PATH.with_name(DB_PATH.name + ".corrupt")
        log.warning(
            "timing db %s is unreadable (%s); moving it to %s", DB_PATH, e, corrupt
        )
        DB_PATH.replace(corrupt)
        _create_schema()


def _create_schema():
    # Closed explicitly: `with connect()` only commits, and Windows can't rename an open file.
    with closing(sqlite3.connect(DB_PATH)) as conn, conn:
        # Initial table creation
        conn.execute("""
            CREATE TABLE IF NOT EXISTS timing (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                operation TEXT NOT NULL,
                file_size_bytes INTEGER NOT NULL,
                duration_seconds REAL NOT NULL,
                recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)

        # Migration #1: Index on operation for faster queries
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_timing_operation ON timing(operation)"
        )


def _record(operation: str, file_size_bytes: int, duration_seconds: float):
    # Best-effort: runs after the timed step already succeeded, so a db failure must not fail it.
    try:
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute(
                "INSERT INTO timing (operation, file_size_bytes, duration_seconds) VALUES (?, ?, ?)",
                (operation, file_size_bytes, duration_seconds),
            )
    except sqlite3.Error as e:
        log.warning("could not record %s timing sample: %s", operation, e)


def record(operation: str, file_size_bytes: int, duration_seconds: float) -> dict:
    """Public entry point for recording a sample (used by external services over HTTP).
    Raises CodedError on a blank/unknown operation or a non-positive size or duration."""

    operation = (operation or "").strip()
    if not operation:
        raise CodedError("operation is required", "timing_operation_required")
    if operation not in _allowed_operations():
        log.warning("rejected unknown timing operation: %r", operation)
        raise CodedError(
            f"unknown operation: {operation}",
            "unknown_timing_operation",
            operation=operation,
        )
    if file_size_bytes <= 0:
        raise CodedError(
            f"file_size_bytes must be positive, got {file_size_bytes}",
            "invalid_timing_sample",
            field="file_size_bytes",
            value=file_size_bytes,
        )
    if duration_seconds <= 0:
        raise CodedError(
            f"duration_seconds must be positive, got {duration_seconds}",
            "invalid_timing_sample",
            field="duration_seconds",
            value=duration_seconds,
        )

    _record(operation, file_size_bytes, duration_seconds)
    return {"status": "ok"}


def get_stats(operation: str, file_size_bytes: int) -> dict:
    """Duration stats for one operation, with a linear-regression estimate for this file size.
    All durations are in seconds; falls back to the average below two data points."""

    try:
        with sqlite3.connect(DB_PATH) as conn:
            rows = conn.execute(
                "SELECT file_size_bytes, duration_seconds FROM timing WHERE operation = ?",
                (operation,),
            ).fetchall()
    except sqlite3.Error as e:
        log.warning("could not read %s timing stats: %s", operation, e)
        rows = []

    if not rows:
        return {
            "message": "not-enough-data",
        }

    xs = [r[0] for r in rows]
    ys = [r[1] for r in rows]
    n = len(rows)

    shortest = min(ys)
    longest = max(ys)
    average = sum(ys) / n

    if n >= 2:
        sum_x = sum(xs)
        sum_y = sum(ys)
        sum_xy = sum(x * y for x, y in zip(xs, ys, strict=True))
        sum_xx = sum(x * x for x in xs)
        denom = n * sum_xx - sum_x**2
        if denom != 0:
            slope = (n * sum_xy - sum_x * sum_y) / denom
            intercept = (sum_y - slope * sum_x) / n
            line = slope * file_size_bytes + intercept
            # A small file can fall below the line's zero, where no duration means anything.
            estimated = line if line > 0 else shortest
        else:
            estimated = average
    else:
        estimated = average

    return {
        "shortest": shortest,
        "longest": longest,
        "average": average,
        "estimated": estimated,
    }


def _input_size(value) -> int:
    """Byte size of a timed call's first argument: an int as is, a path's file size (or its text's length
    when no such file exists), the summed sizes for a list or tuple of paths, else 0."""

    if isinstance(value, int):
        return value
    if isinstance(value, (list, tuple)):
        return sum(Path(p).stat().st_size for p in value if Path(p).exists())
    if value and isinstance(value, (str, Path)):
        p = Path(value)
        return p.stat().st_size if p.exists() else len(str(value).encode())
    return 0


def timed_pipeline(operation: str):
    """Decorator recording a pipeline call's duration against its first argument's file size."""

    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            file_size = _input_size(args[0] if args else None)

            start = time.perf_counter()
            result = func(*args, **kwargs)
            duration = time.perf_counter() - start

            _record(operation, file_size, duration)
            return result

        return wrapper

    return decorator
