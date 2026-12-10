"""Which lecture-material file types reach Gemini, as what, and which are selected for a summary."""

from materials import MATERIAL_MIME

MAX_GEMINI_FILE_BYTES = 10 * 1024 * 1024

# MATERIAL_MIME maps extension → mime sent to Gemini; these types are extracted to text first, then sent as text/plain.
_EXTRACTED = {"docx", "pptx", "xlsx"}


def _ext(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def file_ext(name: str) -> str:
    """The lowercase extension of a file name, without the dot ("" when none)."""

    return _ext(name)


def supported_extensions() -> list[str]:
    return list(MATERIAL_MIME)


def gemini_mime(name: str) -> str | None:
    """The mime type Gemini receives this file as, or None for an unsupported type."""

    return MATERIAL_MIME.get(_ext(name))


def needs_extraction(name: str) -> bool:
    """True for an Office file whose text is extracted rather than sent as is."""

    return _ext(name) in _EXTRACTED


def attached_materials(entries: list[dict]) -> list[dict]:
    """The listing entries a summary uses: a supported type the user has not switched off."""

    return [e for e in entries if gemini_mime(e["name"]) and e.get("attach", True)]
