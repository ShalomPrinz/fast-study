"""Thin HTTP client for the database service. Every backend filesystem read/write
goes through here so the layout under DATA_ROOT is owned by `database/` alone."""

import os
from pathlib import Path
from urllib.parse import quote

import requests
import runtime

from services.errors import CodedError

DATABASE_URL = os.environ.get("DATABASE_URL", "http://localhost:8001")

# One session so the launch secret is set once rather than threaded through every call site.
_session = requests.Session()
if _secret := runtime.secret():
    _session.headers["X-FastStudy-Secret"] = _secret


_CHUNK = 1024 * 1024


class DbClientError(CodedError):
    """Raised when a database service call fails, i.e. answers a non-2xx status. It carries the
    peer's own code, which is all that survives the hop into a pipeline step error: the backend
    folds the body into a `message` and the HTTP status is lost there."""

    def __init__(self, message: str, code: str = "storage_error", **params):
        super().__init__(message, code, **params)


def _request(method: str, url: str, **kwargs) -> requests.Response:
    """One call to the database service. An unreachable peer is a DbClientError like any refusal,
    so a caller never has to know that the storage lives behind HTTP."""

    try:
        return _session.request(method, url, **kwargs)
    except requests.RequestException as e:
        raise DbClientError(str(e), "storage_error", detail=str(e)) from e


def _q(s: str) -> str:
    return quote(s, safe="")


def _file_url(course: str, lecture: str, name: str) -> str:
    return (
        f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/files/{_q(name)}"
    )


def _summary_url(course: str, lecture: str) -> str:
    return f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/summary"


def _peer_code(resp: requests.Response) -> str | None:
    """The `code` a database refusal names itself by, or None for a bare or non-JSON body."""

    try:
        body = resp.json()
    except Exception:
        return None
    return body.get("code") if isinstance(body, dict) else None


def _raise_for_status(resp: requests.Response) -> None:
    """Raise DbClientError carrying the database's {error, code, params} on a non-2xx status, so
    callers see failures as exceptions rather than silently succeeding."""

    if resp.ok:
        return
    try:
        body = resp.json()
    except Exception:
        body = None
    if not isinstance(body, dict):
        body = {}
    message = body.get("error") or f"HTTP {resp.status_code}: {resp.text[:200]}"
    code = body.get("code")
    params = body.get("params")
    if not code:
        # A peer too old (or too broken) to name its failure still gets a uniform wire shape.
        raise DbClientError(message, "storage_error", detail=message)
    raise DbClientError(message, code, **(params if isinstance(params, dict) else {}))


def get_file_bytes(course: str, lecture: str, kind: str, filename: str) -> bytes:
    """Fetch one file from the lecture dir as raw bytes. Raises if missing."""

    r = _request("GET", _file_url(course, lecture, filename), params={"kind": kind})
    # Only a plain missing file is re-coded with the lecture named; a 404 the peer coded as
    # something else (`lecture_not_found`) is forwarded as its own failure.
    if r.status_code == 404 and _peer_code(r) in (None, "file_not_found"):
        raise DbClientError(
            f"{filename} not found for {course}/{lecture}",
            "file_not_found",
            file=filename,
            course=course,
            lecture=lecture,
        )
    _raise_for_status(r)
    return r.content


def download_file(
    course: str, lecture: str, kind: str, filename: str, dest: Path
) -> int:
    """Stream one file into `dest` in chunks, never holding it whole in memory; returns its size.
    Raises like get_file_bytes when absent, and leaves no partial `dest` on any failure."""

    r = _request(
        "GET",
        _file_url(course, lecture, filename),
        params={"kind": kind},
        stream=True,
    )
    try:
        if r.status_code == 404 and _peer_code(r) in (None, "file_not_found"):
            raise DbClientError(
                f"{filename} not found for {course}/{lecture}",
                "file_not_found",
                file=filename,
                course=course,
                lecture=lecture,
            )
        _raise_for_status(r)
        try:
            with open(dest, "wb") as f:
                for chunk in r.iter_content(_CHUNK):
                    f.write(chunk)
        except requests.RequestException as e:
            dest.unlink(missing_ok=True)
            raise DbClientError(str(e), "storage_error", detail=str(e)) from e
        except BaseException:
            dest.unlink(missing_ok=True)
            raise
        return dest.stat().st_size
    finally:
        r.close()


def upload_file(course: str, lecture: str, kind: str, filename: str, src: Path) -> None:
    """Stream `src` to the lecture dir as the request body (chunked from disk, never read whole).
    Neutral write like put_file_bytes."""

    with open(src, "rb") as f:
        r = _request(
            "PUT", _file_url(course, lecture, filename), params={"kind": kind}, data=f
        )
    _raise_for_status(r)


def get_video_path(course: str, lecture: str, kind: str) -> Path:
    """Absolute path of the stored video.mp4, for a reader that opens it in place (ffmpeg) rather
    than copying it. Raises like get_file_bytes when it is absent."""

    r = _request(
        "GET",
        f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/video/path",
        params={"kind": kind},
    )
    if r.status_code == 404 and _peer_code(r) in (None, "file_not_found"):
        raise DbClientError(
            f"video.mp4 not found for {course}/{lecture}",
            "file_not_found",
            file="video.mp4",
            course=course,
            lecture=lecture,
        )
    _raise_for_status(r)
    return Path(r.json()["path"])


def get_source_audio(course: str, lecture: str, kind: str) -> dict | None:
    """The stored original audio as {path, ext} (absolute path for an in-place ffmpeg read), or
    None when the lecture has none."""

    r = _request(
        "GET",
        f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/audio/path",
        params={"kind": kind},
    )
    if r.status_code == 404 and _peer_code(r) in (None, "file_not_found"):
        return None
    _raise_for_status(r)
    body = r.json()
    return {"path": Path(body["path"]), "ext": body["ext"]}


def put_file_bytes(
    course: str, lecture: str, kind: str, filename: str, data: bytes
) -> None:
    """Upload raw bytes for one file in the lecture dir. Neutral write — no artifact wipe."""

    r = _request(
        "PUT", _file_url(course, lecture, filename), params={"kind": kind}, data=data
    )
    _raise_for_status(r)


def file_exists(course: str, lecture: str, kind: str, filename: str) -> bool:
    """Cheap existence check via HEAD — avoids streaming the body."""

    r = _request("HEAD", _file_url(course, lecture, filename), params={"kind": kind})
    return r.status_code == 200


def delete_file(course: str, lecture: str, kind: str, filename: str) -> None:
    """Delete one file in a lecture dir (no-op server-side if missing)."""

    r = _request("DELETE", _file_url(course, lecture, filename), params={"kind": kind})
    _raise_for_status(r)


def remove_files(course: str, lecture: str, kind: str, names: list[str]) -> None:
    """Delete removable intermediates, all or nothing; an absent name is a no-op. Raises
    DbClientError (`file_locked` when one is open elsewhere)."""

    r = _request(
        "POST",
        f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/removed",
        params={"kind": kind},
        json={"files": names},
    )
    _raise_for_status(r)


def list_materials(course: str, lecture: str, kind: str) -> list[dict]:
    """List a lecture's materials as [{name, size, mtime[, source][, filename][, attach]}] — empty when it has none.
    The database service owns their naming, so never construct a material filename here."""

    r = _request(
        "GET",
        f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/materials",
        params={"kind": kind},
    )
    _raise_for_status(r)
    return r.json().get("materials", [])


def put_summary_materials(
    course: str, lecture: str, kind: str, names: list[str], sections: list[str]
) -> None:
    """Record what the summary was built with: its materials ([] for a transcript-only run) and the
    titles of the user's own sections."""

    r = _request(
        "PUT",
        f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/summary-materials",
        params={"kind": kind},
        json={"materials": names, "sections": sections},
    )
    _raise_for_status(r)


def _summary_prompt_url(course: str | None) -> str:
    scope = "" if course is None else f"/courses/{_q(course)}"
    return f"{DATABASE_URL}{scope}/summary-prompt"


def get_summary_prompt(course: str | None) -> dict:
    """What the user changed in the summary prompt, for one course or (None) for all; {} when nothing."""

    r = _request("GET", _summary_prompt_url(course))
    _raise_for_status(r)
    return r.json()["settings"]


def put_summary_prompt(course: str | None, settings: dict) -> None:
    """Replace one scope's changes whole; the database tells open windows itself."""

    r = _request("PUT", _summary_prompt_url(course), json={"settings": settings})
    _raise_for_status(r)


def _figures_url(course: str, lecture: str) -> str:
    return f"{DATABASE_URL}/courses/{_q(course)}/lectures/{_q(lecture)}/figures"


def put_figure(course: str, lecture: str, kind: str, name: str, data: bytes) -> None:
    """Write one summary figure (`fig<N>.<ext>`); the database refuses any other name."""

    r = _request(
        "PUT",
        f"{_figures_url(course, lecture)}/{_q(name)}",
        params={"kind": kind},
        data=data,
    )
    _raise_for_status(r)


def list_figures(course: str, lecture: str, kind: str) -> list[str]:
    """The figure names in natural order, [] when there are none."""

    r = _request("GET", _figures_url(course, lecture), params={"kind": kind})
    _raise_for_status(r)
    return r.json().get("figures", [])


def get_figure(course: str, lecture: str, kind: str, name: str) -> bytes:
    """Fetch one figure's bytes. Raises if missing."""

    r = _request(
        "GET", f"{_figures_url(course, lecture)}/{_q(name)}", params={"kind": kind}
    )
    _raise_for_status(r)
    return r.content


def delete_figures(course: str, lecture: str, kind: str) -> None:
    """Clear every figure; idempotent. Raises `file_locked` when one is open elsewhere."""

    r = _request("DELETE", _figures_url(course, lecture), params={"kind": kind})
    _raise_for_status(r)


def _overview_url(course: str, name: str) -> str:
    return f"{DATABASE_URL}/courses/{_q(course)}/overview/files/{_q(name)}"


def put_overview_file(course: str, filename: str, data: bytes) -> None:
    """Write one file into the course-level overview dir (created server-side on demand)."""

    r = _request("PUT", _overview_url(course, filename), data=data)
    _raise_for_status(r)


def get_overview_file(course: str, filename: str) -> bytes:
    """Fetch one course-level overview file as raw bytes. Raises if missing."""

    r = _request("GET", _overview_url(course, filename))
    if r.status_code == 404:
        raise DbClientError(
            f"{filename} not found in {course}/overview",
            "overview_file_not_found",
            file=filename,
            course=course,
        )
    _raise_for_status(r)
    return r.content


def list_overview_files(course: str) -> list[dict]:
    """List a course's overview files as [{name, size, mtime}]."""

    r = _request("GET", f"{DATABASE_URL}/courses/{_q(course)}/overview/files")
    _raise_for_status(r)
    return r.json().get("files", [])


def _overview_meta_url(course: str) -> str:
    return f"{DATABASE_URL}/courses/{_q(course)}/overview/meta"


def get_overview_meta(course: str) -> dict:
    """Fetch the course's overview meta map (slug -> entry), unwrapping the {meta} envelope.
    Returns {} when the course has no meta.json yet."""

    r = _request("GET", _overview_meta_url(course))
    _raise_for_status(r)
    return r.json().get("meta", {})


def patch_overview_meta(course: str, slug: str, entry: dict) -> None:
    """Merge one slug's entry into the course's overview meta.json. The merge is server-side
    (atomic across concurrent per-slug PATCHes from parallel overview runs of the same course)."""

    r = _request(
        "PATCH", _overview_meta_url(course), json={"slug": slug, "entry": entry}
    )
    _raise_for_status(r)


def get_tree() -> list[dict]:
    """Fetch the full course tree (courses → lectures + recitations)."""

    r = _request("GET", f"{DATABASE_URL}/tree")
    _raise_for_status(r)
    return r.json()


def get_summary(course: str, lecture: str, kind: str) -> str:
    """Fetch summary.md content, unwrapping the {content, hasOriginal} envelope."""

    r = _request("GET", _summary_url(course, lecture), params={"kind": kind})
    _raise_for_status(r)
    return r.json()["content"]


def put_summary(
    course: str, lecture: str, kind: str, content: str, *, fresh: bool = False
) -> None:
    """Write summary.md. `fresh` marks new AI output: the database drops the old revert snapshot
    and takes none, so Restore original returns this text rather than a previous summary's."""

    params = {"kind": kind}
    if fresh:
        params["fresh"] = "true"
    r = _request(
        "PUT",
        _summary_url(course, lecture),
        params=params,
        data=content.encode("utf-8"),
    )
    _raise_for_status(r)


def _assignment_url(course: str, name: str) -> str:
    return f"{DATABASE_URL}/courses/{_q(course)}/assignments/{_q(name)}"


def get_assignment(course: str, name: str) -> dict:
    """One assignment's tree entry ({name, files, lectures, docs, ...}). Raises `lecture_not_found`
    when the course or assignment is gone — the tree is the only place its inputs are listed."""

    for node in get_tree():
        if node.get("name") == course:
            for entry in node.get("assignments") or []:
                if entry.get("name") == name:
                    return entry
            break
    raise DbClientError(
        f"assignment {course}/{name} not found",
        "lecture_not_found",
        course=course,
        lecture=name,
    )


def get_assignment_file_bytes(course: str, name: str, filename: str) -> bytes:
    """Fetch one assignment file as raw bytes. Raises if missing."""

    r = _request("GET", f"{_assignment_url(course, name)}/files/{_q(filename)}")
    _raise_for_status(r)
    return r.content


def get_assignment_doc(course: str, name: str, doc: str) -> str:
    """Fetch `{doc}.md`, unwrapping the {content, hasOriginal} envelope."""

    r = _request("GET", f"{_assignment_url(course, name)}/docs/{_q(doc)}")
    _raise_for_status(r)
    return r.json()["content"]


def put_assignment_doc(
    course: str, name: str, doc: str, content: str, *, fresh: bool = False
) -> None:
    """Write `{doc}.md`; `fresh` marks new AI output, as for `put_summary`."""

    r = _request(
        "PUT",
        f"{_assignment_url(course, name)}/docs/{_q(doc)}",
        params={"fresh": "true"} if fresh else None,
        data=content.encode("utf-8"),
    )
    _raise_for_status(r)


def put_assignment_file_text(
    course: str, name: str, filename: str, content: str
) -> None:
    """Store the file's Markdown transcription; the database broadcasts `tree` itself."""

    r = _request(
        "PUT",
        f"{_assignment_url(course, name)}/files/{_q(filename)}/text",
        data=content.encode("utf-8"),
    )
    _raise_for_status(r)


def _generated_url(course: str, name: str, filename: str) -> str:
    return f"{_assignment_url(course, name)}/generated/{_q(filename)}"


def get_generated(course: str, name: str, filename: str) -> bytes:
    """Fetch one `.generated/` file (a doc's pdf, warning or build tex). Raises if missing."""

    r = _request("GET", _generated_url(course, name, filename))
    _raise_for_status(r)
    return r.content


def put_generated(course: str, name: str, filename: str, data: bytes) -> None:
    """Write one `.generated/` file."""

    r = _request("PUT", _generated_url(course, name, filename), data=data)
    _raise_for_status(r)


def delete_generated(course: str, name: str, filename: str) -> None:
    """Delete one `.generated/` file (no-op server-side if missing); a pdf takes its warning along."""

    r = _request("DELETE", _generated_url(course, name, filename))
    _raise_for_status(r)


def _merged_url(course: str, title: str) -> str:
    return f"{DATABASE_URL}/courses/{_q(course)}/merged/{_q(title)}"


def get_merged(course: str, title: str) -> dict:
    """The merged PDF a title sanitizes to: `{name, entry}`, `entry` null when none is on disk.
    Raises `course_not_found` / `name_has_no_legal_characters`."""

    r = _request("GET", _merged_url(course, title))
    _raise_for_status(r)
    return r.json()


def put_merged_pdf(course: str, name: str, data: bytes) -> None:
    """Write `merged/{name}.pdf` (`file_locked` when another program holds it open)."""

    r = _request("PUT", f"{_merged_url(course, name)}/pdf", data=data)
    _raise_for_status(r)


def put_merged_markdown(course: str, name: str, text: str) -> None:
    """Write the merge's joined-Markdown snapshot `merged/{name}.md`."""

    r = _request(
        "PUT", f"{_merged_url(course, name)}/markdown", data=text.encode("utf-8")
    )
    _raise_for_status(r)


def get_merged_markdown(course: str, name: str) -> str:
    """Read the merge's snapshot; `file_not_found` when it has none (a merge from before snapshots)."""

    r = _request("GET", f"{_merged_url(course, name)}/markdown")
    _raise_for_status(r)
    return r.content.decode("utf-8")


def put_merged_summary_markdown(course: str, name: str, text: str) -> None:
    """Write the merge's summary Markdown `merged/{name}.summary.md`."""

    r = _request(
        "PUT",
        f"{_merged_url(course, name)}/summary/markdown",
        data=text.encode("utf-8"),
    )
    _raise_for_status(r)


def put_merged_summary_pdf(course: str, name: str, data: bytes) -> None:
    """Write `merged/{name}.summary.pdf` (`file_locked` when another program holds it open)."""

    r = _request("PUT", f"{_merged_url(course, name)}/summary/pdf", data=data)
    _raise_for_status(r)


def put_merged_summary_warning(course: str, name: str, text: str) -> None:
    """Write the summary pdf's render warning; empty text marks a clean render."""

    r = _request(
        "PUT",
        f"{_merged_url(course, name)}/summary/warning",
        data=text.encode("utf-8"),
    )
    _raise_for_status(r)


def patch_merged_meta(course: str, title: str, entry: dict) -> None:
    """Replace the merged entry a title sanitizes to, wholly."""

    r = _request(
        "PATCH",
        f"{DATABASE_URL}/courses/{_q(course)}/merged/meta",
        json={"title": title, "entry": entry},
    )
    _raise_for_status(r)


def notify(*topics: str) -> None:
    """Fire-and-forget SSE broadcast tagged with at least one topic (database/docs/EVENTS.md);
    failure is swallowed, since the channel is for liveness, not correctness."""

    if not topics:
        raise TypeError("notify() needs at least one topic")
    try:
        _session.post(
            f"{DATABASE_URL}/notify", json={"topics": list(topics)}, timeout=2
        )
    except Exception:
        pass
