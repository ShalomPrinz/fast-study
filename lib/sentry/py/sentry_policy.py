import os
import re
import sys
import time
from datetime import datetime

SERVICES = frozenset({"backend", "database", "server", "auto", "electron", "frontend"})

# The longest an exit waits to flush queued events; pinned, not left to the SDK default, because the
# Sentry host may be down and nothing may wait on it. The launcher's kill grace assumes it.
SHUTDOWN_TIMEOUT_S = 2

_HE = "֐-׿יִ-ﭏ"
# A Hebrew run, joined across the spaces and punctuation inside a name, in literal form and in the
# percent-, \u- and \x-escaped forms a URL, a JSON dump or a bytes repr carries it in.
_HEBREW = re.compile(
    rf"[{_HE}]+(?:[\s\-_'\"]+[{_HE}]+)*"
    r"|(?:%(?:D[67]|EF%A[CD])%[89AB][0-9A-F])+(?:(?:%20|\+|[-_])+(?:%(?:D[67]|EF%A[CD])%[89AB][0-9A-F])+)*"
    r"|(?:\\u(?:05[89a-f]|fb[1-4])[0-9a-f])+"
    r"|(?:\\x[d][67]\\x[89ab][0-9a-f])+",
    re.IGNORECASE,
)
# A profile folder under a Windows, Linux or macOS home root: the prefix stays, the name goes. A
# name with spaces counts only when a separator closes it, so trailing prose is not swallowed.
# No match starts right after a slash: a long slash run would otherwise rescan in quadratic time.
_HOME_GENERIC = re.compile(
    r"((?:[A-Za-z]:)?(?<![\\/])[\\/]+(?:Users|home)[\\/]+)"
    r"(?:[^\\/\r\n\t'\"<>|:]+?(?=[\\/])|[^\\/\s'\"<>|:]+)",
    re.IGNORECASE,
)
_API_KEYS = re.compile(r"gsk_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_\-]{35}")
_SECRET_PARAM = re.compile(r"([?&](?:secret|(?:ws)?token)=)[^&#\s'\"]+", re.IGNORECASE)
# The rest of a path after a matched root: segments run to a quote, a colon or a line break.
_PATH_TAIL = r"(?:[\\/]+[^\\/\r\n\t'\"<>|:]*)*"
_KEY_ENVS = ("GROQ_API_KEY", "GEMINI_API_KEY", "FASTSTUDY_SECRET")
# An absolute path's folders, in free text: a file:// URL, or a drive, UNC or POSIX root followed by
# at least one folder. Other scheme://… URLs match first and stay, so their hosts and routes survive.
# A root needs `/` or `\\`: a lone `\` after a quote or space is an escape like `'ק`, not a path.
_ABS_PATH = re.compile(
    r"(?P<file>file://[^\s'\"<>]*/)"
    r"|(?P<url>(?<![\w+.-])[A-Za-z][\w+.-]+://[^\s'\"<>]*)"
    r"|(?P<dirs>(?:(?<!\w)[A-Za-z]:|(?<![\w.\\/-])(?=/|\\\\))"
    r"(?:[\\/]+[^\\/\r\n\t'\"<>|:]+)+[\\/]+)"
)
# Frame fields that name our own code files: their folders are what makes a stack trace readable.
_FRAME_PATHS = frozenset({"filename", "abs_path", "module"})


# The user's error-reports switch, process-wide: FASTSTUDY_ERROR_REPORTS=1 at launch, then
# set_reporting(). Unset is off, so nothing leaves before the first-run answer.
_reporting = os.environ.get("FASTSTUDY_ERROR_REPORTS") == "1"
# When reports last went on, in epoch seconds: an event stamped no later was captured while off.
_on_since = 0.0
# Release health: the SDK aggregates request counts into these across the off period.
_SESSION_ITEMS = frozenset({"session", "sessions"})
# A peer hanging up, as asyncio's own logger reports it (Windows Proactor's _call_connection_lost):
# benign and unactionable. The same types raised anywhere else may be real, so they stay.
_PEER_GONE = frozenset(
    {"ConnectionResetError", "ConnectionAbortedError", "BrokenPipeError"}
)


def set_reporting(on):
    global _reporting, _on_since
    if on and not _reporting:
        _on_since = time.time()
    _reporting = bool(on)


def reporting():
    return _reporting


def _captured_while_off(event):
    stamp = event.get("timestamp")
    if isinstance(stamp, datetime):
        stamp = stamp.timestamp()
    return isinstance(stamp, (int, float)) and stamp <= _on_since


def gated(transport_cls):
    """A subclass of an SDK sync HTTP transport that sends nothing while reports are off, and no sessions."""

    # Events and sessions all enter by capture_envelope; _send_envelope runs on the worker, so it also
    # drops what was queued before the switch.
    class Gated(transport_cls):
        def capture_envelope(self, envelope):
            envelope = _without_sessions(envelope)
            if _reporting and envelope:
                super().capture_envelope(envelope)

        def _send_envelope(self, envelope):
            envelope = _without_sessions(envelope)
            if _reporting and envelope:
                super()._send_envelope(envelope)

    Gated.__name__ = Gated.__qualname__ = f"Gated{transport_cls.__name__}"
    return Gated


def _without_sessions(envelope):
    """The envelope minus its session items, or None when nothing else is left."""

    items = [i for i in envelope.items if i.type not in _SESSION_ITEMS]
    if len(items) == len(envelope.items):
        return envelope
    return type(envelope)(headers=envelope.headers, items=items) if items else None


def _root_pattern(root):
    """A regex for a filesystem root that matches either separator, doubled or not, any case."""

    parts = [re.escape(p) for p in re.split(r"[\\/]+", root) if p]
    if not parts:
        return None
    lead = r"(?<![\\/])[\\/]+" if root[:1] in "\\/" else ""
    return lead + r"[\\/]+".join(parts) + r"(?![\w.-])"


def _redact_dirs(m):
    if m.group("url"):
        return m.group(0)
    return "file://<path>/" if m.group("file") else "<path>/"


def _scrub_str(s, dirs=True):
    """Redact keys, the secret, DATA_ROOT, path folders (unless `dirs` is false), home and Hebrew."""

    for name in _KEY_ENVS:
        value = os.environ.get(name)
        if value and len(value) >= 8:
            s = s.replace(value, "<key>")
    s = _API_KEYS.sub("<key>", s)
    s = _SECRET_PARAM.sub(r"\1<key>", s)
    data_root = _root_pattern(os.environ.get("DATA_ROOT") or "")
    if data_root:
        s = re.sub(data_root + _PATH_TAIL, "<data>", s, flags=re.IGNORECASE)
    if dirs:
        s = _ABS_PATH.sub(_redact_dirs, s)
    home_dir = os.path.expanduser("~")
    home = _root_pattern(home_dir) if home_dir != "~" else None
    if home:
        s = re.sub(home, "<home>", s, flags=re.IGNORECASE)
    s = _HOME_GENERIC.sub(r"\1<user>", s)
    return _HEBREW.sub("<hebrew>", s)


def _walk(value, frames=False):
    """Scrub every string; `frames` marks the items of a `frames` list, whose path fields keep folders."""

    if isinstance(value, str):
        return _scrub_str(value)
    if isinstance(value, dict):
        return {
            (_scrub_str(k) if isinstance(k, str) else k): (
                _scrub_str(v, dirs=False)
                if frames and k in _FRAME_PATHS and isinstance(v, str)
                else _walk(v, k == "frames")
            )
            for k, v in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_walk(v, frames) for v in value]
    return value


def _peer_disconnect(event):
    """Whether this is asyncio logging a peer disconnect rather than an app failure."""

    if event.get("logger") != "asyncio":
        return False
    values = (event.get("exception") or {}).get("values") or []
    return bool(values) and values[-1].get("type") in _PEER_GONE


def scrub(event, _hint=None):
    """`before_send`: None while off, for an event captured while off or asyncio's peer-disconnect noise; else redacted."""

    if not _reporting or _captured_while_off(event):
        return None
    # Drop on failure: an unscrubbed event is the leak this exists to prevent, a lost one is not.
    try:
        if _peer_disconnect(event):
            return None
        event = _walk(event)
        event.pop("server_name", None)
        event.pop("user", None)
        return event
    except Exception:
        return None


def scrub_breadcrumb(crumb, _hint=None):
    """`before_breadcrumb`: the same redaction on one crumb, dropped while off or on failure."""

    if not _reporting:
        return None
    try:
        return _walk(crumb)
    except Exception:
        return None


def _platform():
    if sys.platform.startswith(("win", "cygwin")):
        return "win32"
    if sys.platform.startswith("linux"):
        return "linux"
    return sys.platform


def tags(service):
    """The tags every event carries; an unknown service is a wiring bug, so it raises."""

    if service not in SERVICES:
        raise ValueError(
            f"unknown service {service!r}; expected one of {sorted(SERVICES)}"
        )
    return {"service": service, "platform": _platform()}


def enabled(dsn=None):
    """Whether to init at all: no DSN means no SDK, and there is no fallback DSN."""

    return bool(dsn or os.environ.get("FASTSTUDY_SENTRY_DSN"))


def options(service, *, dsn=None, version=None, environment=None):
    """kwargs for `sentry_sdk.init`; tags go through `sentry_sdk.set_tags(tags(service))` after it."""

    tags(service)
    version = version or os.environ.get("FASTSTUDY_VERSION") or "unknown"
    # The launcher sets SENTRY_ENVIRONMENT from app.isPackaged; the secret is set on dev launches too.
    environment = environment or os.environ.get("SENTRY_ENVIRONMENT") or "development"
    return {
        "dsn": dsn or os.environ.get("FASTSTUDY_SENTRY_DSN") or None,
        "release": f"faststudy@{version}",
        "environment": environment,
        # No traces_sample_rate: even 0.0 turns tracing on and propagates trace headers.
        "sample_rate": 1.0,
        "send_default_pii": False,
        # Client reports count what was dropped, so they would tell Sentry about the off period later.
        "send_client_reports": False,
        "shutdown_timeout": SHUTDOWN_TIMEOUT_S,
        "before_send": scrub,
        "before_breadcrumb": scrub_breadcrumb,
    }
