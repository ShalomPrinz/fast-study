"""The summary-prompt settings behind the API: reads both scopes through the database, checks a change
and stores only what differs from what the scope follows. See docs/PIPELINE.md#summary-prompt."""

import secrets
import threading
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    model_validator,
)
from services import db_client
from services.errors import CodedError

from pipeline import summary_prompt as sp
from pipeline.summary_prompt import COURSE_PREFIX, GENERAL_PREFIX, PromptSettings

MAX_TITLE_LEN = 80
# What an own section is until the scope that made it says otherwise.
_NEW_SECTION = {"text": "", "on": True}

# One change at a time: each reads the stored object, edits it and writes it back.
_lock = threading.Lock()


class SummarySectionPatch(BaseModel):
    """A change to one section; a field sent as null goes back to what the scope follows."""

    model_config = ConfigDict(extra="forbid")

    title: str | None = None
    text: str | None = None
    on: StrictBool | None = None


_Pages = Annotated[StrictInt, Field(ge=1, le=sp.MAX_PAGES)]


class NewSummaryPages(BaseModel):
    """The user's own length: from `min` to `max` pages, or exactly that many when they are equal."""

    model_config = ConfigDict(extra="forbid")

    min: _Pages
    max: _Pages

    @model_validator(mode="after")
    def _ordered(self):
        if self.min > self.max:
            raise ValueError("min is past max")
        return self


class SummaryPromptPatch(BaseModel):
    """A partial change; an omitted field stays, null goes back to what the scope follows."""

    model_config = ConfigDict(extra="forbid")

    sections: dict[str, SummarySectionPatch] = {}
    order: list[str] | None = None
    length: Literal[tuple(sp.LENGTHS)] | NewSummaryPages | None = None
    instructions: str | None = None


class NewSummarySection(BaseModel):
    title: str
    text: str = ""


def _prefix(course: str | None) -> str:
    return GENERAL_PREFIX if course is None else COURSE_PREFIX


def _base(course: str | None) -> PromptSettings:
    """What a scope follows: the app's defaults for the general one, the general one for a course."""

    if course is None:
        return sp.DEFAULTS
    return sp.resolve(sp.DEFAULTS, db_client.get_summary_prompt(None), GENERAL_PREFIX)


def load(course: str | None) -> PromptSettings:
    """The settings that apply to a course, or to every course when None."""

    return sp.resolve(
        _base(course), db_client.get_summary_prompt(course), _prefix(course)
    )


def view(settings: PromptSettings, course: str | None) -> dict:
    """The API's shape of `settings`: the resulting values, each with what this scope itself changed."""

    return {
        "sections": [
            {
                "id": s.id,
                "kind": "own"
                if s.own
                else "topics"
                if s.id == sp.TOPICS
                else "builtin",
                "title": s.title,
                "text": s.text,
                "on": s.on,
                "changed": list(s.changed),
                "deletable": s.own and s.id.startswith(_prefix(course)),
            }
            for s in settings.sections
        ],
        "length": settings.length,
        "instructions": settings.instructions,
        "changed": list(settings.changed),
    }


def _bad_request(detail: str) -> CodedError:
    return CodedError(detail, "bad_request_body", detail=detail)


def _clean_title(title: str, id: str | None, settings: PromptSettings) -> str:
    """The title as stored, refused unless it is one short line no other section of the scope carries:
    the overview tells an own section from a topic by it."""

    title = title.strip().lstrip("#").strip()
    if not title or len(title.splitlines()) > 1 or len(title) > MAX_TITLE_LEN:
        raise CodedError(
            f"a section title is one line of 1-{MAX_TITLE_LEN} characters",
            "summary_section_title_invalid",
            max=MAX_TITLE_LEN,
        )
    _check_title_free(title, id, settings)
    return title


def _check_title_free(title: str, id: str | None, settings: PromptSettings):
    taken = {s.title for s in settings.sections if s.id != id}
    if title in taken | set(sp.BUILTIN_TITLES.values()):
        raise CodedError(
            f"a section titled {title} exists",
            "summary_section_title_taken",
            title=title,
        )


def _not_found(id: str) -> CodedError:
    return CodedError(f"no summary section {id}", "summary_section_not_found", id=id)


def _change_section(
    fields: dict,
    patch: SummarySectionPatch,
    id: str,
    base: PromptSettings,
    now: PromptSettings,
) -> dict:
    """One section's stored fields after `patch`, without those that equal what the scope follows."""

    followed = next((s for s in base.sections if s.id == id), None)
    own = id != sp.TOPICS and id not in sp.BUILTIN_TITLES
    fields = dict(fields)
    for name in patch.model_fields_set:
        value = getattr(patch, name)
        if name == "title" and value is not None:
            if not own:
                raise _bad_request("a built-in section's title is fixed")
            value = _clean_title(value, id, now)
        if name == "title" and value is None and followed is not None:
            # Going back to a followed title is a rename too, unless the title stays.
            if followed.title != next(s.title for s in now.sections if s.id == id):
                _check_title_free(followed.title, id, now)
        if name == "on" and value is False and id == sp.TOPICS:
            raise _bad_request("the topics are always in the summary")
        if name == "text" and not own and not (value or "").strip():
            value = None  # an emptied built-in goes back to the wording it follows
        if value is None and name == "title" and followed is None:
            raise _bad_request("a section needs a title")
        unchanged = getattr(followed, name) if followed else _NEW_SECTION.get(name)
        if value is None or value == unchanged:
            fields.pop(name, None)
        else:
            fields[name] = value
    return fields


def _changed(course: str | None, stored: dict, patch: SummaryPromptPatch) -> dict:
    """The scope's stored object after `patch`: only what differs from what it follows."""

    base = _base(course)
    prefix = _prefix(course)
    now = sp.resolve(base, stored, prefix)
    known = {s.id for s in now.sections}
    # Leftovers of sections deleted since are dropped here.
    sections = {k: v for k, v in (stored.get("sections") or {}).items() if k in known}
    for id, change in patch.sections.items():
        if id not in known:
            raise _not_found(id)
        fields = _change_section(sections.get(id, {}), change, id, base, now)
        # Resolved again so two titles changed at once are checked against each other.
        sections[id] = fields
        now = sp.resolve(base, {**stored, "sections": sections}, prefix)
    new = {k: v for k, v in stored.items() if k != "sections"}
    if sections := {k: v for k, v in sections.items() if v}:
        new["sections"] = sections
    for name in ("length", "instructions", "order"):
        if name in patch.model_fields_set:
            value = getattr(patch, name)
            if isinstance(value, NewSummaryPages):
                value = value.model_dump()
            if value is None:
                new.pop(name, None)
            else:
                new[name] = value
    for name in ("length", "instructions"):
        if name in new and new[name] == getattr(base, name):
            del new[name]
    if "order" in new:
        ids = [s.id for s in now.sections]
        followed = sp.resolve(base, {"sections": sections}, prefix).sections
        new["order"] = sp.in_order(ids, new["order"])
        if new["order"] == [s.id for s in followed]:
            del new["order"]
    return new


def _store(course: str | None, new: dict) -> PromptSettings:
    db_client.put_summary_prompt(course, new)
    return load(course)


def change(course: str | None, patch: SummaryPromptPatch) -> PromptSettings:
    """Apply a partial change to a scope and return what now applies there."""

    with _lock:
        stored = db_client.get_summary_prompt(course)
        return _store(course, _changed(course, stored, patch))


def reset(course: str) -> PromptSettings:
    """Drop all a course changed, sections it made included, so it follows the general settings again."""

    with _lock:
        return _store(course, {})


def add_section(
    course: str | None, section: NewSummarySection
) -> tuple[str, PromptSettings]:
    """Add the user's own section at the end of a scope; returns its id and what now applies there."""

    with _lock:
        stored = db_client.get_summary_prompt(course)
        now = sp.resolve(_base(course), stored, _prefix(course))
        id = f"{_prefix(course)}{secrets.token_hex(4)}"
        fields = {"title": _clean_title(section.title, id, now)}
        if section.text:
            fields["text"] = section.text
        sections = {**(stored.get("sections") or {}), id: fields}
        return id, _store(course, {**stored, "sections": sections})


def delete_section(course: str | None, id: str) -> PromptSettings:
    """Delete a section this scope made; one a course follows can only be switched off there."""

    with _lock:
        stored = db_client.get_summary_prompt(course)
        sections = dict(stored.get("sections") or {})
        if not id.startswith(_prefix(course)) or sections.pop(id, None) is None:
            raise _not_found(id)
        return _store(
            course,
            _changed(course, {**stored, "sections": sections}, SummaryPromptPatch()),
        )
