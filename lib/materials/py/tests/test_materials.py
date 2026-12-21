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


def test_extension_audio_copy_matches():
    src = (_REPO / "downloader" / "extension" / "background.js").read_text(
        encoding="utf-8"
    )
    body = re.search(r"const AUDIO_TYPES = \[(.*?)\];", src, re.S).group(1)
    assert set(re.findall(r"'([^']+)'", body)) == materials.SOURCE_AUDIO_EXTS


def test_sources_are_disjoint_from_materials_and_each_other():
    assert materials.SOURCE_VIDEO_EXTS == {"mp4"}
    assert not materials.SOURCE_VIDEO_EXTS & materials.SOURCE_AUDIO_EXTS
    assert not materials.SOURCE_EXTS & materials.MATERIAL_EXTS
    assert (
        materials.SOURCE_EXTS
        == materials.SOURCE_VIDEO_EXTS | materials.SOURCE_AUDIO_EXTS
    )
    assert "webm" not in materials.SOURCE_EXTS | materials.MATERIAL_EXTS
    for ext, mime in materials.SOURCE_AUDIO_MIME.items():
        assert ext == ext.lower() and "." not in ext and mime.startswith("audio/")
