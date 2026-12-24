"""User-facing backend settings and the writer POST /config uses. Every value is read at call
time, never at import, so an update applies with no restart."""

import os

from services.settings_schema import SETTINGS

# Curated, in fallback order: a model id the free tier does not serve fails minutes into a
# run, so the frontend picks from this table. API id -> the name the user sees.
GEMINI_MODEL_NAMES = {
    "gemini-helium": "Gemini Helium",
    "gemini-4-hydrogen": "Gemini Hydrogen",
    "gemini-3.8-flash": "Gemini 3.8 Flash",
    "gemini-3.6-flash": "Gemini 3.6 Flash",
}
GEMINI_MODELS = list(GEMINI_MODEL_NAMES)

_TRUTHY = {"1", "true", "yes", "on"}
_FALSY = {"0", "false", "no", "off"}
# GEMINI_FALLBACK_MODELS value for an empty list; a blank would read as never saved.
_NO_FALLBACK = "none"

# This service's settings → the environment variable their getters below read.
_ENV_KEYS = {
    field: rule["env"] for field, rule in SETTINGS.items() if rule["owner"] == "backend"
}


def _raw(field: str) -> str:
    return os.environ.get(_ENV_KEYS[field], "").strip()


def _choice(field: str) -> str | None:
    """A closed-list setting, or its default (None when it has none) when unset or unrecognised."""

    value, rule = _raw(field).lower(), SETTINGS[field]
    return value if value in rule["choices"] else rule.get("default")


def _flag(field: str) -> bool:
    """A switch: one that defaults on is off only when set false, one that defaults off is on only when set true."""

    value = _raw(field).lower()
    return value not in _FALSY if SETTINGS[field]["default"] else value in _TRUTHY


def _clamped_int(field: str) -> int:
    rule = SETTINGS[field]
    try:
        value = int(_raw(field))
    except ValueError:
        return rule["default"]
    return max(rule["min"], min(rule["max"], value))


def gemini_model() -> str:
    """The model every Gemini call uses: GEMINI_MODEL when it is a curated entry, else the first
    one, so a model Google retired that an older install still has saved never reaches the API."""

    model = _raw("gemini_model")
    return model if model in GEMINI_MODELS else GEMINI_MODELS[0]


def gemini_auto_fallback() -> bool:
    """The legacy fallback switch, on unless set false; now only seeds the derived fallback list."""

    return _flag("gemini_auto_fallback")


def gemini_fallback_models(main: str | None = None) -> list[str]:
    """The ordered models a 503 from `main` (default: the selected model) falls back to.
    Read from GEMINI_FALLBACK_MODELS (`,`-joined, `none` = empty); uncurated ids, `main` and duplicates drop."""

    main = main or gemini_model()
    raw = _raw("gemini_fallback_models")
    if raw:
        ids = [] if raw == _NO_FALLBACK else [i.strip() for i in raw.split(",")]
    elif not gemini_auto_fallback():
        # Migration: derive the list for installs that never saved one; see docs/MIGRATIONS.md.
        ids = []
    else:
        at = GEMINI_MODELS.index(main) if main in GEMINI_MODELS else -1
        ids = GEMINI_MODELS[at + 1 :] + GEMINI_MODELS[: at + 1]
    out: list[str] = []
    for i in ids:
        if i in GEMINI_MODELS and i != main and i not in out:
            out.append(i)
    return out


def auto_run() -> str:
    """The automatic-work ceiling: AUTO_RUN, else `full`. An unrecognised value means `full` too,
    so a typo can never silently stop every unattended run."""

    return _choice("auto_run")


def auto_remove() -> str:
    """Which intermediates auto-remove deletes: AUTO_REMOVE, else `off`. Unlike auto_run(), an
    unrecognised value means `off`, since a typo must never delete files."""

    return _choice("auto_remove")


def auto_remove_after() -> str | None:
    """The point a lecture's intermediates become removable: AUTO_REMOVE_AFTER, else None,
    which removes nothing."""

    return _choice("auto_remove_after")


def drive_enabled() -> bool:
    """Whether the Drive upload step runs. Opt-in: unset means off, so an install that
    never configured Drive completes each lecture at its PDF."""

    return _flag("drive_enabled")


def summary_figures() -> bool:
    """Whether a lecture or recitation summary carries the slides' graphs. Opt-in: unset means off."""

    return _flag("summary_figures")


def auto_retry() -> bool:
    """Whether a step that failed transiently on Gemini re-runs itself. On unless set false."""

    return _flag("auto_retry")


def auto_retry_count() -> int:
    """How many re-runs follow the original failure, clamped into its range."""

    return _clamped_int("auto_retry_count")


def auto_retry_minutes() -> int:
    """Minutes between re-runs, clamped into their range."""

    return _clamped_int("auto_retry_minutes")


def apply_config(values: dict) -> list[str]:
    """Write the given settings into the process environment; returns the field names
    applied. Values are never logged — one of them is an API key."""

    applied = []
    for field, value in values.items():
        env_key = _ENV_KEYS.get(field)
        if env_key is None:
            continue
        if field == "gemini_fallback_models":
            # null is "never saved": drop the var so the derived default applies again.
            if value is None:
                os.environ.pop(env_key, None)
            else:
                os.environ[env_key] = ",".join(value) or _NO_FALLBACK
            applied.append(field)
            continue
        if value is None:
            continue
        os.environ[env_key] = (
            str(value).lower() if isinstance(value, bool) else str(value)
        )
        applied.append(field)
    return applied
