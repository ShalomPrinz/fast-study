# PyInstaller spec for `services`, the one-dir bundle holding both Python services, picked by entry.py's
# argv[1]; built from backend/'s environment, paths off SPECPATH — see docs/RELEASE.md.

import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files

# GNU strip off the runner's PATH would rewrite MSVC-built, Authenticode-signed DLLs; PyInstaller has no Windows guard.
_STRIP = sys.platform != "win32"

_REPO = Path(SPECPATH).parent  # noqa: F821 — SPECPATH is injected by PyInstaller
_BACKEND = _REPO / "backend"
_DATABASE = _REPO / "database"

# The read-only files backend/services/resources.py resolves at runtime: fonts, the pandoc filter
# and template, and the prompt instructions.
datas = [(str(_BACKEND / "assets"), "assets")]

# Required though uncommitted: the Google OAuth client arrives as an Actions secret written to disk
# in the workflow, and a bundle without it ships an app whose Drive connect cannot work.
_credentials = _BACKEND / "credentials.json"
if not _credentials.is_file():
    raise SystemExit(f"{_credentials} is missing: the Google OAuth client is required to freeze")
datas.append((str(_credentials), "."))

# Data files no import reaches: certifi's CA bundle, and googleapiclient's API discovery JSON, cut
# to the one document the app reads by the prune below.
datas += collect_data_files("certifi")
datas += collect_data_files("googleapiclient")

# lib/materials reads these at sys._MEIPASS/<name> when frozen — the bundle root, so dest ".".
for _name in ("materials.json", "sources.json"):
    datas.append((str(_REPO / "lib" / "materials" / "js" / _name), "."))

# uvicorn picks its protocol, lifespan and loop implementations by string at runtime, so the module
# graph never sees them. Each one fails only at startup, on a clean machine.
hiddenimports = [
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.wsproto_impl",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
]

# Dead weight no service reaches: uvloop (loops.auto falls back to asyncio), optional uvicorn extras, the
# setuptools family, and Pillow's AVIF/Tk/Qt/Grab pieces (figures open only png/jpg/jpeg/gif).
EXCLUDES = [
    "uvloop",
    "yaml",
    "watchfiles",
    "setuptools",
    "pkg_resources",
    "pydoc_data",
    "tkinter",
    "_tkinter",
    "PIL._avif",
    "PIL.AvifImagePlugin",
    "PIL._imagingtk",
    "PIL.ImageTk",
    "PIL.ImageQt",
    "PIL.ImageGrab",
]

a = Analysis(  # noqa: F821
    [str(Path(SPECPATH) / "entry.py")],  # noqa: F821
    # lib/'s source dirs, explicitly: PyInstaller never runs an editable install's .pth hook, so
    # `runtime`, `logging_setup`, `tools`, `sentry_policy` and `materials` are otherwise unresolvable.
    pathex=[
        str(_BACKEND),
        str(_DATABASE),
        *(str(_REPO / "lib" / name / "py") for name in ("runtime", "logging", "tools", "sentry", "materials")),
    ],
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=EXCLUDES,
    # -OO: no asserts, no docstrings; nothing in the services or their deps reads either at runtime.
    optimize=2,
)

# The app builds one client — build("drive", "v3") in backend/pipeline/upload_to_drive.py, which
# reads its document off disk, not the network — so the other 581 are 97MB of the bundle for nothing.
_DOCUMENTS = "googleapiclient/discovery_cache/documents/"
_DRIVE_DOC = _DOCUMENTS + "drive.v3.json"


def _dest(entry):
    # A TOC entry's bundle-relative destination, slash-separated whatever the build host is.
    return entry[0].replace("\\", "/")


# Pruned on the finished TOC, not on `datas`: PyInstaller's own googleapiclient.model hook collects
# every document a second time, out of reach of the collect_data_files above.
a.datas = [
    entry
    for entry in a.datas
    if not _dest(entry).startswith(_DOCUMENTS) or _dest(entry) == _DRIVE_DOC
]

# A second build() call, or an upstream rename, would otherwise ship a bundle that imports fine and
# dies on a user's first upload — silently, and only on Windows.
if not any(_dest(entry) == _DRIVE_DOC for entry in a.datas):
    raise SystemExit(f"services.spec: nothing collects {_DRIVE_DOC}")

pyz = PYZ(a.pure)  # noqa: F821

# UTF-8 mode: piped stdio on Windows otherwise takes the ANSI codepage, so a Hebrew log line reaches
# launch.log as backslash escapes (stderr) or not at all (stdout).
options = [("X utf8=1", None, "OPTION")]

exe = EXE(  # noqa: F821
    pyz,
    a.scripts,
    options,
    exclude_binaries=True,
    # Never plain `services`: that image name is Windows' Service Control Manager, so taskkill refuses it.
    name="faststudy-services",
    # Console, not windowed: the launcher reads the FASTSTUDY_PORT line off stdout, and tool spawns (no
    # CREATE_NO_WINDOW) stay hidden only by sharing this console, which windowsHide hides for console exes.
    console=True,
    strip=_STRIP,
)

coll = COLLECT(  # noqa: F821
    exe,
    a.binaries,
    a.datas,
    strip=_STRIP,
    name="services",
)
