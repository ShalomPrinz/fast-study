# lib/materials

The lecture-material file types (extension → mime) in one file, `js/materials.json`; `py/materials.py`
(`MATERIAL_MIME`, `MATERIAL_EXTS`) and `js/materials.js` (`MATERIAL_MIME`, `MATERIAL_EXTS`,
`MATERIAL_MIME_DOTTED`) read it, so `backend/`, `database/`, `downloader/server` (`routes/pdf.js`) and `downloader/auto` (the `MoodleFileExtractor` skip) cannot disagree.

Tests: `cd py && uv run --extra test pytest`; `cd js && npm test`.

- **The JSON lives in `js/`**, not the package root: `downloader/` installs with `install-links`, which
  copies only the `js/` dir into `node_modules`, and the Python half reads it from there in dev.
- **Frozen**, the Python half reads `sys._MEIPASS/materials.json`, which `delivery/`'s spec must ship as a data file.
- **The extension keeps a committed copy** (`FILE_TYPES` in `downloader/extension/background.js`): it ships as
  plain files with no build, so it cannot import `lib/`. Both suites parse that one list and fail when it drifts from the JSON; nothing else is checked.
- The module is `materials.py`, a single top-level name (`py-modules`).
