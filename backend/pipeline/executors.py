"""The lecture step executors: each downloads its inputs into a tempdir, runs the pure pipeline function,
stores the outputs and answers {status: done|error, …}. Blocking; no run state. See docs/PIPELINE.md."""

import json
import logging
import os
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from services import db_client, google_auth, settings
from services.errors import CodedError, own_fields
from services.llm_client import GeminiRateLimitError

from pipeline import material_files, summary_prompt, summary_settings
from pipeline.material_types import attached_materials
from pipeline.strip_audio import prepare_audio, strip_audio
from pipeline.summarize import summarize, summarize_materials
from pipeline.summary_figures import (
    FigureSources,
    apply_replacements,
    crop_pdf_links,
    next_figure_number,
    raw_pdf_links,
)
from pipeline.to_pdf import PdfRenderError, convert_to_pdf
from pipeline.transcribe import (
    PARTIAL_META,
    PARTIAL_TXT,
    TranscribeRateLimitError,
    transcribe_audio,
)
from pipeline.upload_to_drive import upload_to_drive

log = logging.getLogger("runner")

RECITATIONS_DIR = "Recitations"
# The kinds whose summary may carry the slides' graphs; an assignment's documents never do.
FIGURE_KINDS = ("lecture", "recitation")
# Dotfiles beside summary.pdf: the classified non-fatal warning (rides the tree as the
# summary.pdf entry's `warning`), and the generated LaTeX kept only on a hard failure.
PDF_WARNING_FILE = ".pdf_warning"
PDF_BUILD_TEX_FILE = ".pdf_build.tex"
# Empty marker: summary.md still holds uncropped PDF figure links (a failed box call).
FIGURES_PENDING_FILE = ".figures_pending"
ORIGINAL_SUMMARY_FILE = "original_summary.md"


def missing_prerequisite(message: str, file: str, step: str) -> dict:
    """An executor whose input file is not there yet — one code whichever step asked."""

    return {
        "status": "error",
        "message": message,
        "code": "missing_prerequisite",
        "params": {"file": file, "step": step},
    }


def error_result(exc: Exception) -> dict:
    """An executor's error result, carrying the exception's own code and params when it names
    itself; an untyped one falls back to `unknown_error` in `error_record`."""

    result = {"status": "error", "message": str(exc)}
    fields = own_fields(exc)
    if fields:
        result["code"], result["params"] = fields
    return result


# ---- empty-file guard ----

# A 0-byte pipeline file means the producing tool returned success with no content
# and raised nothing, so map each file to its likely cause for the error message.
EMPTY_FILE_ISSUES: dict[str, str] = {
    "video.mp4": "the source video is empty or was not fully uploaded",
    "source_audio": "the original audio is empty or was not fully uploaded",
    "audio.mp3": "ffmpeg produced no audio — the video may have no audio track or be corrupt",
    "transcript.txt": "Whisper returned no text — the audio may be silent or corrupt",
    "summary.md": "Gemini returned no text",
    "intuition.md": "Gemini returned no text",
    "solution.md": "Gemini returned no text",
    "summary.pdf": "pandoc produced an empty PDF — summary.md may be empty or malformed",
    "drive_url.txt": "the Drive upload returned no share URL",
}


def require_nonempty(filename: str, data: bytes | int) -> None:
    """Reject a 0-byte pipeline file (bytes or a size) at every read and write — advancing on one
    (`next_step` counts it as "exists") surfaces a misleading downstream error."""

    if not (data if isinstance(data, int) else len(data)):
        hint = EMPTY_FILE_ISSUES.get(filename)
        # The hint is prose, so it rides the message only: `file` is what a renderer keys off.
        raise CodedError(
            f"{filename} is empty" + (f" — {hint}" if hint else ""),
            "empty_file",
            file=filename,
        )


# ---- db_workspace ----


@contextmanager
def _db_workspace(course: str, lecture: str, kind: str, *, download=(), upload=()):
    """Tempdir scoped to one pipeline step: downloads named inputs and uploads named
    outputs on clean exit, guarding both ends against 0-byte files."""

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        paths = {name: tmp_path / name for name in set(download) | set(upload)}
        for name in download:
            size = db_client.download_file(course, lecture, kind, name, paths[name])
            require_nonempty(name, size)
        yield paths
        for name in upload:
            require_nonempty(name, paths[name].stat().st_size)
            db_client.upload_file(course, lecture, kind, name, paths[name])


# ---- Step executors ----


def _exec_audio(course: str, lecture: str, kind: str) -> dict:
    """Strip audio from video.mp4 → audio.mp3 via ffmpeg. Returns {status: done|error}."""

    try:
        if not db_client.file_exists(course, lecture, kind, "video.mp4"):
            return missing_prerequisite(
                "video.mp4 is required", "video.mp4", "download"
            )
        # ffmpeg reads the stored video in place: a multi-GB copy into RAM is the cost avoided.
        video = db_client.get_video_path(course, lecture, kind)
        if video.is_file() and video.stat().st_size == 0:
            require_nonempty("video.mp4", b"")
        with _db_workspace(course, lecture, kind, upload=["audio.mp3"]) as ws:
            strip_audio(str(video), str(ws["audio.mp3"]))
        return {"status": "done"}
    except Exception as e:
        return error_result(e)


def _exec_prepare(course: str, lecture: str, kind: str) -> dict:
    """Re-encode the original audio → audio.mp3 via ffmpeg. Returns {status: done|error}."""

    try:
        source = db_client.get_source_audio(course, lecture, kind)
        if source is None:
            return missing_prerequisite(
                "source_audio is required — add the lecture's audio file first",
                "source_audio",
                "prepare",
            )
        # Read in place like the video: a long recording is never copied through RAM.
        path = source["path"]
        if path.is_file() and path.stat().st_size == 0:
            require_nonempty("source_audio", b"")
        with _db_workspace(course, lecture, kind, upload=["audio.mp3"]) as ws:
            prepare_audio(str(path), str(ws["audio.mp3"]))
        return {"status": "done"}
    except Exception as e:
        return error_result(e)


def _persist_transcribe_partial(
    course: str, lecture: str, kind: str, tmp: Path
) -> None:
    """Persist transcription partial state. Runs on any transcribe mid-run failure."""

    for name in (PARTIAL_TXT, PARTIAL_META):
        p = tmp / name
        if p.exists():
            db_client.put_file_bytes(course, lecture, kind, name, p.read_bytes())


def _exec_transcribe(course: str, lecture: str, kind: str) -> dict:
    """Transcribe audio.mp3 → transcript.txt via Groq Whisper, resuming from partial state if present.
    A Groq 429 is an error flagged `groq_limit`, its partial transcript kept for the next run."""

    try:
        if not db_client.file_exists(course, lecture, kind, "audio.mp3"):
            return missing_prerequisite(
                "audio.mp3 is required — run Extract Audio first", "audio.mp3", "audio"
            )

        with tempfile.TemporaryDirectory() as tmp:
            audio_path = Path(tmp) / "audio.mp3"
            require_nonempty(
                "audio.mp3",
                db_client.download_file(course, lecture, kind, "audio.mp3", audio_path),
            )

            # Resume validates audio mtime+size against the meta, and re-downloading gives
            # audio a fresh mtime — so restore the recorded mtime or resume restarts from 0.
            partial_meta_bytes = None
            if db_client.file_exists(course, lecture, kind, PARTIAL_META):
                partial_meta_bytes = db_client.get_file_bytes(
                    course, lecture, kind, PARTIAL_META
                )
                (Path(tmp) / PARTIAL_META).write_bytes(partial_meta_bytes)
            if db_client.file_exists(course, lecture, kind, PARTIAL_TXT):
                (Path(tmp) / PARTIAL_TXT).write_bytes(
                    db_client.get_file_bytes(course, lecture, kind, PARTIAL_TXT)
                )
            if partial_meta_bytes is not None:
                try:
                    meta = json.loads(partial_meta_bytes.decode("utf-8"))
                    mtime = meta.get("audio_mtime")
                    if isinstance(mtime, (int, float)):
                        os.utime(audio_path, (mtime, mtime))
                except (json.JSONDecodeError, OSError):
                    pass

            try:
                transcript = transcribe_audio(str(audio_path))
            except TranscribeRateLimitError as e:
                _persist_transcribe_partial(course, lecture, kind, Path(tmp))
                return {**error_result(e), "groq_limit": True}
            except Exception as e:
                _persist_transcribe_partial(course, lecture, kind, Path(tmp))
                return error_result(e)

            transcript_bytes = transcript.encode("utf-8")
            require_nonempty("transcript.txt", transcript_bytes)
            db_client.put_file_bytes(
                course, lecture, kind, "transcript.txt", transcript_bytes
            )
            db_client.delete_file(course, lecture, kind, PARTIAL_TXT)
            db_client.delete_file(course, lecture, kind, PARTIAL_META)
            return {"status": "done"}
    except Exception as e:
        return error_result(e)


def _download_materials(
    course: str, lecture: str, kind: str, dest: Path, entries: list[dict] | None = None
) -> list[tuple[str, Path]]:
    """Fetch the attached materials (or the given selection) into `dest` as (name, file to send);
    an Office file is sent as extracted text. An empty or unreadable one is skipped, not fatal."""

    if entries is None:
        entries = attached_materials(db_client.list_materials(course, lecture, kind))
    sent: list[tuple[str, Path]] = []
    for entry in entries:
        name = entry["name"]
        data = db_client.get_file_bytes(course, lecture, kind, name)
        path = material_files.prepare_material(
            dest,
            name,
            data,
            f"{course}/{lecture} ({kind})",
            material_files.display_name(entry),
        )
        if path is not None:
            sent.append((name, path))
    return sent


@dataclass(frozen=True)
class SummaryDraft:
    """A summary Gemini wrote that no file holds yet, with what storing it needs."""

    text: str
    # Its crops in `files`, and the box call's failure; None with the figure setting off.
    figures: FigureSources | None
    # At least one material reached Gemini.
    used_material: bool
    # Every attached material, skipped ones included, so it matches what the UI has attached.
    materials: list[str]
    own_sections: list[str]
    from_materials: bool


def _no_transcript(message: str) -> CodedError:
    return CodedError(
        message, "missing_prerequisite", file="transcript.txt", step="transcribe"
    )


def _figure_sources(kind: str) -> FigureSources | None:
    """An empty source bag when this summary should carry the slides' graphs, else None."""

    if settings.summary_figures() and kind in FIGURE_KINDS:
        return FigureSources()
    return None


def _store_figures(
    course: str, lecture: str, kind: str, files: dict[str, bytes]
) -> None:
    """Write the new summary's figures, each best-effort: a failed write is logged and skipped, its
    link vanishing at render. The old ones were cleared before the summary was written."""

    for name, data in files.items():
        try:
            db_client.put_figure(course, lecture, kind, name, data)
        except Exception as e:
            log.warning(
                "%s/%s (%s): could not store %s: %s", course, lecture, kind, name, e
            )


def _summarize_from_materials(
    course: str,
    lecture: str,
    kind: str,
    entries: list[dict],
    figures: FigureSources | None,
    settings: summary_prompt.PromptSettings,
) -> tuple[str, list[str]]:
    """Summarize a materials-only lecture from its attached files alone; every one empty is a
    step error. Returns the summary and the names sent."""

    with tempfile.TemporaryDirectory() as tmp:
        sent = _download_materials(course, lecture, kind, Path(tmp), entries)
        if not sent:
            raise CodedError("every attached material is empty", "materials_empty")
        log.info("Summarize: no transcript — %d materials only", len(sent))
        paths = [p for _, p in sent]
        if figures is not None:
            figures.add_materials(
                sent,
                {e["name"]: material_files.display_name(e) for e in entries},
                Path(tmp),
            )
        summary = summarize_materials(paths, figures, settings=settings)
        return summary, [n for n, _ in sent]


def _summarize_source(course: str, lecture: str, kind: str) -> list[dict] | None:
    """The single summarize readiness rule: [] for the transcript path, the attached material
    listing for a lecture with no video.mp4/original audio/audio.mp3, or None when there is no
    input yet."""

    if db_client.file_exists(course, lecture, kind, "transcript.txt"):
        return []
    if (
        db_client.file_exists(course, lecture, kind, "video.mp4")
        or db_client.file_exists(course, lecture, kind, "audio.mp3")
        or db_client.get_source_audio(course, lecture, kind) is not None
    ):
        return None
    return attached_materials(db_client.list_materials(course, lecture, kind)) or None


def _record_run(
    course: str, lecture: str, kind: str, names: list[str], sections: list[str]
):
    """Record the attached selection (skipped files included, so it matches what the UI has attached) and
    the own sections asked for. Best-effort: the summary is already written, so it never fails the run."""

    try:
        db_client.put_summary_materials(course, lecture, kind, names, sections)
    except Exception as e:
        log.warning(
            "%s/%s (%s): could not record what the summary was built with: %s",
            course,
            lecture,
            kind,
            e,
        )


def _set_figures_pending(course: str, lecture: str, kind: str, pending: bool) -> bool:
    """Write (`pending`) or drop the `.figures_pending` marker, best-effort: the summary is already
    stored, so a failing marker call is logged, never the step's failure. True iff a write landed."""

    try:
        if pending:
            db_client.put_file_bytes(course, lecture, kind, FIGURES_PENDING_FILE, b"")
        else:
            db_client.delete_file(course, lecture, kind, FIGURES_PENDING_FILE)
        return pending
    except Exception as e:
        log.warning(
            "%s/%s (%s): could not %s %s: %s",
            course,
            lecture,
            kind,
            "write" if pending else "drop",
            FIGURES_PENDING_FILE,
            e,
        )
        return False


def write_draft(course: str, lecture: str, kind: str) -> SummaryDraft:
    """Write a summary via Gemini under the course's prompt settings, from transcript.txt with every
    attached material, or from the materials alone; stores nothing. Raises what stops it."""

    entries = _summarize_source(course, lecture, kind)
    if entries is None:
        raise _no_transcript("transcript.txt is required — run Transcribe first")
    figures = _figure_sources(kind)
    prompt = summary_settings.load(course)
    from_materials = bool(entries)
    if from_materials:
        material_files.check_sizes(entries)
        text, used = _summarize_from_materials(
            course, lecture, kind, entries, figures, prompt
        )
    else:
        entries = attached_materials(db_client.list_materials(course, lecture, kind))
        material_files.check_sizes(entries)
        with _db_workspace(course, lecture, kind, download=["transcript.txt"]) as ws:
            transcript = ws["transcript.txt"]
            sent = _download_materials(
                course, lecture, kind, transcript.parent, entries
            )
            log.info(
                "Summarize: %s",
                f"{len(sent)} materials found — passing to Gemini"
                if sent
                else "no materials found — transcript only",
            )
            if figures is not None:
                figures.add_materials(
                    sent,
                    {e["name"]: material_files.display_name(e) for e in entries},
                    transcript.parent,
                )
            text = summarize(transcript, [p for _, p in sent], figures, settings=prompt)
            used = [n for n, _ in sent]
    # Gemini can return HTTP 200 with no text (e.g. finish_reason MALFORMED_RESPONSE).
    require_nonempty("summary.md", text.encode("utf-8"))
    return SummaryDraft(
        text=text,
        figures=figures,
        used_material=bool(used),
        materials=[e["name"] for e in entries],
        own_sections=summary_prompt.own_titles(prompt),
        from_materials=from_materials,
    )


def render_draft(draft: SummaryDraft) -> bytes:
    """A draft's PDF, rendered as the pdf step would and stored nowhere."""

    with tempfile.TemporaryDirectory() as tmp:
        md_path = Path(tmp) / "summary.md"
        md_path.write_text(draft.text, encoding="utf-8")
        files = draft.figures.files if draft.figures is not None else {}
        if files:
            (md_path.parent / "figures").mkdir()
        for name, data in files.items():
            (md_path.parent / "figures" / name).write_bytes(data)
        pdf_path, _ = convert_to_pdf(str(md_path))
        return Path(pdf_path).read_bytes()


def _store_draft(course: str, lecture: str, kind: str, draft: SummaryDraft) -> dict:
    """Make a draft the lecture's summary; returns the summarize step's result."""

    # A video or audio that landed since supersedes the materials: write nothing and fail, so the run
    # stops and the transcribe path is what runs next.
    if draft.from_materials and (
        db_client.file_exists(course, lecture, kind, "video.mp4")
        or db_client.get_source_audio(course, lecture, kind) is not None
    ):
        log.info("Summarize: source arrived mid-run — discarding materials summary")
        raise _no_transcript(
            "the source arrived during summarize — run Transcribe first"
        )
    figures = draft.figures
    # With the setting on, clear the old figures first: a failed clear then fails the step having
    # written nothing, so the pdf step never renders old figN files under new links.
    if figures is not None:
        db_client.delete_figures(course, lecture, kind)
    db_client.put_summary(course, lecture, kind, draft.text, fresh=True)
    if kind in FIGURE_KINDS and figures is not None:
        _store_figures(course, lecture, kind, figures.files)
    _record_run(course, lecture, kind, draft.materials, draft.own_sections)
    result = {"status": "done", "usedMaterial": draft.used_material}
    if kind in FIGURE_KINDS:
        failed = figures.boxes_failed if figures is not None else None
        marked = _set_figures_pending(course, lecture, kind, failed is not None)
        if failed is not None and marked:
            result["figures_failed"] = {
                "message": str(failed),
                "code": failed.code,
                "params": failed.params,
            }
    return result


def _exec_summarize(
    course: str, lecture: str, kind: str, *, draft: SummaryDraft | None = None
) -> dict:
    """Write summary.md via Gemini, or store the `draft` a test summary already wrote. A daily Gemini
    429 is flagged."""

    try:
        return _store_draft(
            course, lecture, kind, draft or write_draft(course, lecture, kind)
        )
    except GeminiRateLimitError as e:
        return {**error_result(e), "daily_quota": e.info["is_daily"]}
    except Exception as e:
        return error_result(e)


def _exec_figures(course: str, lecture: str, kind: str) -> dict:
    """Crop the raw PDF figure links a failed box call left in summary.md and rewrite only those
    lines. `changed` means the PDF is stale; a failed box call changes nothing and fails."""

    try:
        if not db_client.file_exists(course, lecture, kind, "summary.md"):
            _drop_pending_marker(course, lecture, kind)
            return {"status": "done", "changed": False}
        summary = db_client.get_summary(course, lecture, kind)
        links = raw_pdf_links(summary)
        if not links:
            _drop_pending_marker(course, lecture, kind)
            return {"status": "done", "changed": False}
        wanted = {link.material for link in links}
        entries = [
            e
            for e in db_client.list_materials(course, lecture, kind)
            if e["name"] in wanted and e["name"].lower().endswith(".pdf")
        ]
        sources = FigureSources()
        with tempfile.TemporaryDirectory() as tmp:
            for name, path in _download_materials(
                course, lecture, kind, Path(tmp), entries
            ):
                sources.pdfs[name] = path
            first = next_figure_number(
                db_client.list_figures(course, lecture, kind), summary
            )
            pairs = crop_pdf_links(summary, sources, first)
        # Figures first, so a link never points at a figure that is not stored yet.
        for name, data in sources.files.items():
            db_client.put_figure(course, lecture, kind, name, data)
        if sources.files:
            db_client.notify("tree")
        # Re-read right before the write so a mid-call edit survives. A crop is no user edit: plain
        # file writes (no `put_summary`) take no revert snapshot and keep .summary_materials.json.
        current = db_client.get_summary(course, lecture, kind)
        rewritten = apply_replacements(current, pairs)
        if db_client.file_exists(course, lecture, kind, ORIGINAL_SUMMARY_FILE):
            original = db_client.get_file_bytes(
                course, lecture, kind, ORIGINAL_SUMMARY_FILE
            ).decode("utf-8")
            cropped = apply_replacements(original, pairs)
            if cropped != original and cropped.strip():
                db_client.put_file_bytes(
                    course, lecture, kind, ORIGINAL_SUMMARY_FILE, cropped.encode()
                )
        if rewritten != current:
            require_nonempty("summary.md", rewritten.encode("utf-8"))
            db_client.put_file_bytes(
                course, lecture, kind, "summary.md", rewritten.encode("utf-8")
            )
        db_client.notify("tree")
        # Kept while a raw line is left (an edited caption); best-effort, since a later run's
        # no-links path clears it and this run must still refresh the PDF.
        if not raw_pdf_links(rewritten):
            try:
                db_client.delete_file(course, lecture, kind, FIGURES_PENDING_FILE)
            except Exception as e:
                log.warning(
                    "%s/%s (%s): could not drop the marker: %s",
                    course,
                    lecture,
                    kind,
                    e,
                )
            db_client.notify("tree")
        return {"status": "done", "changed": True}
    except Exception as e:
        return error_result(e)


def _drop_pending_marker(course: str, lecture: str, kind: str) -> None:
    """Drop the marker when there is nothing left to crop; a failing delete fails the step."""

    db_client.delete_file(course, lecture, kind, FIGURES_PENDING_FILE)
    db_client.notify("tree")


def _drop_marker(course: str, lecture: str, kind: str, name: str) -> None:
    """Best-effort delete of a render marker: it runs after the render's real outcome is
    already persisted, so a failing cleanup call must not restate that outcome."""

    try:
        db_client.delete_file(course, lecture, kind, name)
    except Exception:
        log.exception("failed to delete %s", name)


def _download_figures(course: str, lecture: str, kind: str, dest: Path) -> None:
    """Fetch the summary's figures into `dest/figures/`, beside the markdown that links them."""

    names = db_client.list_figures(course, lecture, kind)
    if not names:
        return
    (dest / "figures").mkdir()
    for name in names:
        (dest / "figures" / name).write_bytes(
            db_client.get_figure(course, lecture, kind, name)
        )


def _exec_pdf(course: str, lecture: str, kind: str, *, fresh: bool = False) -> dict:
    """Render summary.md → summary.pdf via pandoc/tectonic. A render that errored but still
    produced a usable PDF is `done` with the warning persisted to .pdf_warning."""

    try:
        if not db_client.file_exists(course, lecture, kind, "summary.md"):
            return missing_prerequisite(
                "summary.md is required — run Summarize first",
                "summary.md",
                "summarize",
            )
        if fresh:
            # A PDF the database cannot delete (a viewer holds it) is one the upload cannot
            # overwrite either, so fail with its code before the render rather than after.
            db_client.delete_file(course, lecture, kind, "summary.pdf")
        with _db_workspace(course, lecture, kind, upload=["summary.pdf"]) as ws:
            # summary.md comes from get_summary (envelope-wrapped), not get_file_bytes.
            md_path = ws["summary.pdf"].parent / "summary.md"
            md = db_client.get_summary(course, lecture, kind)
            require_nonempty("summary.md", md.encode("utf-8"))
            md_path.write_text(md, encoding="utf-8")
            _download_figures(course, lecture, kind, md_path.parent)
            _, warning = convert_to_pdf(str(md_path))
        # After the workspace uploaded the PDF, so a warning never exists without it.
        # A clean render clears any stale warning (delete_file is a no-op when missing).
        if warning:
            db_client.put_file_bytes(
                course, lecture, kind, PDF_WARNING_FILE, warning.encode("utf-8")
            )
        else:
            _drop_marker(course, lecture, kind, PDF_WARNING_FILE)
        # The .tex a PREVIOUS hard failure left behind: any `l.<N>` now on offer indexes
        # this build, so a stale file would send the reader to the wrong line.
        _drop_marker(course, lecture, kind, PDF_BUILD_TEX_FILE)
        db_client.notify("tree")
        return {"status": "done"}
    except PdfRenderError as e:
        # Keep the generated .tex so the `l.<N>` in the message is lookup-able; it lives
        # in the render's tempdir, so the exception is what carries it out.
        stored_tex = False
        if e.tex_source:
            try:
                db_client.put_file_bytes(
                    course,
                    lecture,
                    kind,
                    PDF_BUILD_TEX_FILE,
                    e.tex_source.encode("utf-8"),
                )
                stored_tex = True
            except Exception:
                log.exception("failed to store %s", PDF_BUILD_TEX_FILE)
        # Any old summary.pdf survives, but overwriting the .tex just invalidated its
        # warning's `l.<N>`. Only that overwrite does — otherwise the old pair still agrees.
        if stored_tex:
            _drop_marker(course, lecture, kind, PDF_WARNING_FILE)
        return error_result(e)
    except Exception as e:
        return error_result(e)


def _exec_drive(course: str, lecture: str, kind: str) -> dict:
    """Upload summary.pdf to Google Drive and write the share URL to drive_url.txt."""

    try:
        if not db_client.file_exists(course, lecture, kind, "summary.pdf"):
            return missing_prerequisite(
                "summary.pdf is required — run PDF first", "summary.pdf", "pdf"
            )
        # Checked before the workspace download: an unconnected Drive fails every queued
        # lecture, and each one would otherwise fetch its PDF first.
        google_auth.get_credentials("drive")
        # Recitations live under a Recitations/ subfolder of the course folder in Drive.
        subfolder = RECITATIONS_DIR if kind == "recitation" else None
        with _db_workspace(
            course, lecture, kind, download=["summary.pdf"], upload=["drive_url.txt"]
        ) as ws:
            url = upload_to_drive(
                str(ws["summary.pdf"]),
                course,
                f"{lecture}.pdf",
                subfolder=subfolder,
            )
            ws["drive_url.txt"].write_bytes(url.encode("utf-8"))
        return {"status": "done", "url": url}
    except Exception as e:
        return error_result(e)


EXECUTORS = {
    "audio": _exec_audio,
    "prepare": _exec_prepare,
    "transcribe": _exec_transcribe,
    "summarize": _exec_summarize,
    "pdf": _exec_pdf,
    "drive": _exec_drive,
    "figures": _exec_figures,
}


def execute_step(course: str, lecture: str, kind: str, step: str) -> dict:
    """Public dispatch: called by backend_main.py route handlers."""

    return EXECUTORS[step](course, lecture, kind)


def summarize_ready(course: str, lecture: str, kind: str) -> bool:
    """True when summarize has an input — see _summarize_source."""

    return _summarize_source(course, lecture, kind) is not None
