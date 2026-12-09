"""The supported lecture-material types, read from the one materials.json that js/ also serves."""

import json
import sys
from pathlib import Path

# Frozen, the spec's datas drop the file at the bundle root; otherwise it sits in the sibling js/ package.
_FILE = (
    Path(sys._MEIPASS) / "materials.json"
    if hasattr(sys, "_MEIPASS")
    else Path(__file__).resolve().parent.parent / "js" / "materials.json"
)

# Extension (no dot, lowercase) → mime sent to Gemini; docx/pptx/xlsx are text-extracted first.
MATERIAL_MIME: dict[str, str] = json.loads(_FILE.read_text(encoding="utf-8"))

MATERIAL_EXTS: frozenset[str] = frozenset(MATERIAL_MIME)
