"""The assignment step executors: Gemini writes the Intuition Guide or the Full Solution from the
assignment's inputs, then each renders to PDF. See docs/PIPELINE.md#assignments."""

import logging
import tempfile
from functools import partial
from pathlib import Path

from services import db_client
from services.errors import CodedError

from pipeline import executors, material_files
from pipeline.material_types import gemini_mime
from pipeline.summarize import generate_assignment_doc
from pipeline.to_pdf import PdfRenderError, convert_to_pdf

log = logging.getLogger("runner")

ASSIGNMENT_KIND = "assignment"
_NOT_THERE = ("file_not_found", "lecture_not_found")


def _assignment_inputs(
    course: str, entry: dict, dest: Path
) -> tuple[list[tuple[Path, str]], list[tuple[str, str, str]]]:
    """What Gemini gets for one assignment: supported attached files as (path, mime) and each chosen
    lecture's summary as (kind, name, text); gone or summary-less lectures are skipped, none left is `assignment_inputs_empty`."""

    name = entry["name"]
    chosen = [
        f
        for f in entry.get("files") or []
        if f.get("attach", True) and gemini_mime(f["name"])
    ]
    material_files.check_sizes(chosen)
    files: list[tuple[Path, str]] = []
    for f in chosen:
        data = db_client.get_assignment_file_bytes(course, name, f["name"])
        path = material_files.prepare_material(
            dest,
            f["name"],
            data,
            f"{course}/{name} (assignment)",
            material_files.display_name(f),
        )
        if path is not None:
            files.append((path, gemini_mime(path.name)))
    summaries: list[tuple[str, str, str]] = []
    for lec in entry.get("lectures") or []:
        try:
            text = db_client.get_summary(course, lec["name"], lec["kind"])
        except db_client.DbClientError as e:
            if e.code not in _NOT_THERE:
                raise
            text = ""
        if not text.strip():
            log.info(
                "%s/%s (assignment): skipping %s %s, it has no summary",
                course,
                name,
                lec["kind"],
                lec["name"],
            )
            continue
        summaries.append((lec["kind"], lec["name"], text))
    if not files and not summaries:
        raise CodedError(
            "no attached file and no lecture summary to send", "assignment_inputs_empty"
        )
    return files, summaries


def _exec_assignment_doc(course: str, assignment: str, *, doc: str, **_opts) -> dict:
    """Generate `{doc}.md` from the assignment's inputs with Gemini, then render its PDF. `fresh`
    (in `_opts`) is ignored: the markdown is always new AI output. A quota hit is a plain error, never a block."""

    try:
        entry = db_client.get_assignment(course, assignment)
        with tempfile.TemporaryDirectory() as tmp:
            files, summaries = _assignment_inputs(course, entry, Path(tmp))
            text = generate_assignment_doc(doc, files, summaries)
        # Gemini can return HTTP 200 with no text.
        executors.require_nonempty(f"{doc}.md", text.encode("utf-8"))
        db_client.put_assignment_doc(course, assignment, doc, text, fresh=True)
    except Exception as e:
        return executors.error_result(e)
    return _exec_assignment_pdf(course, assignment, doc=doc)


def _drop_generated(course: str, assignment: str, name: str) -> None:
    """`_drop_marker` for a `.generated/` file."""

    try:
        db_client.delete_generated(course, assignment, name)
    except Exception:
        log.exception("failed to delete %s", name)


def _exec_assignment_pdf(
    course: str, assignment: str, *, doc: str, fresh: bool = False
) -> dict:
    """Render `{doc}.md` → `{doc}.pdf` like `_exec_pdf`, keeping its warning and build-tex markers
    in `.generated/`."""

    pdf, warning_name, tex_name = (
        f"{doc}.pdf",
        f"{doc}.pdf_warning",
        f"{doc}.pdf_build.tex",
    )
    try:
        try:
            md = db_client.get_assignment_doc(course, assignment, doc)
        except db_client.DbClientError as e:
            if e.code != "file_not_found":
                raise
            return executors.missing_prerequisite(
                f"{doc}.md is required — generate it first", f"{doc}.md", doc
            )
        executors.require_nonempty(f"{doc}.md", md.encode("utf-8"))
        if fresh:
            db_client.delete_generated(course, assignment, pdf)
        with tempfile.TemporaryDirectory() as tmp:
            md_path = Path(tmp) / f"{doc}.md"
            md_path.write_text(md, encoding="utf-8")
            pdf_path, warning = convert_to_pdf(str(md_path))
            data = Path(pdf_path).read_bytes()
        executors.require_nonempty(pdf, data)
        db_client.put_generated(course, assignment, pdf, data)
        if warning:
            db_client.put_generated(
                course, assignment, warning_name, warning.encode("utf-8")
            )
        else:
            _drop_generated(course, assignment, warning_name)
        _drop_generated(course, assignment, tex_name)
        db_client.notify("tree")
        return {"status": "done"}
    except PdfRenderError as e:
        stored_tex = False
        if e.tex_source:
            try:
                db_client.put_generated(
                    course, assignment, tex_name, e.tex_source.encode("utf-8")
                )
                stored_tex = True
            except Exception:
                log.exception("failed to store %s", tex_name)
        if stored_tex:
            _drop_generated(course, assignment, warning_name)
        return executors.error_result(e)
    except Exception as e:
        return executors.error_result(e)


EXECUTORS = {
    "intuition": partial(_exec_assignment_doc, doc="intuition"),
    "solution": partial(_exec_assignment_doc, doc="solution"),
    "intuition_pdf": partial(_exec_assignment_pdf, doc="intuition"),
    "solution_pdf": partial(_exec_assignment_pdf, doc="solution"),
}
