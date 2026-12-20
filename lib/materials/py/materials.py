"""The lecture-material and lecture-source types, read from the JSON files that js/ also serves."""

import json
import sys
from pathlib import Path

# Frozen, the spec's datas drop the files at the bundle root; otherwise they sit in the sibling js/ package.
_DIR = (
    Path(sys._MEIPASS)
    if hasattr(sys, "_MEIPASS")
    else Path(__file__).resolve().parent.parent / "js"
)
_FILE = _DIR / "materials.json"

# Extension (no dot, lowercase) → mime sent to Gemini; docx/pptx/xlsx are text-extracted first.
MATERIAL_MIME: dict[str, str] = json.loads(_FILE.read_text(encoding="utf-8"))

MATERIAL_EXTS: frozenset[str] = frozenset(MATERIAL_MIME)

_SOURCES = json.loads((_DIR / "sources.json").read_text(encoding="utf-8"))

# Lecture-source extension (no dot, lowercase) → mime; never overlaps MATERIAL_EXTS.
SOURCE_VIDEO_MIME: dict[str, str] = _SOURCES["video"]
SOURCE_AUDIO_MIME: dict[str, str] = _SOURCES["audio"]

SOURCE_VIDEO_EXTS: frozenset[str] = frozenset(SOURCE_VIDEO_MIME)
SOURCE_AUDIO_EXTS: frozenset[str] = frozenset(SOURCE_AUDIO_MIME)
SOURCE_EXTS: frozenset[str] = SOURCE_VIDEO_EXTS | SOURCE_AUDIO_EXTS
