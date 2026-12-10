import re
from pathlib import Path

import materials

_REPO = Path(__file__).resolve().parents[4]


def test_mapping_and_set_agree():
    assert materials.MATERIAL_EXTS == frozenset(materials.MATERIAL_MIME)
    assert {"pdf", "png", "docx", "xlsx"} <= materials.MATERIAL_EXTS


def test_entries_are_lowercase_dotless_with_a_mime():
    for ext, mime in materials.MATERIAL_MIME.items():
        assert ext == ext.lower() and "." not in ext
        assert "/" in mime


def test_extension_copy_matches():
    src = (_REPO / "downloader" / "extension" / "background.js").read_text(
        encoding="utf-8"
    )
    body = re.search(r"const FILE_TYPES = \[(.*?)\];", src, re.S).group(1)
    assert set(re.findall(r"'([^']+)'", body)) == materials.MATERIAL_EXTS
