# lib/materials

The lecture-material file types (extension → mime) in one file, `js/materials.json`; `py/materials.py`
(`MATERIAL_MIME`, `MATERIAL_EXTS`) and `js/materials.js` (`MATERIAL_MIME`, `MATERIAL_EXTS`,
`MATERIAL_MIME_DOTTED`) read it, so `backend/`, `database/`, `downloader/server` (`routes/pdf.js`) and `downloader/auto` (the `MoodleFileExtractor` skip) cannot disagree.

`js/sources.json` is the lecture-*source* list (`video`/`audio`, ext → mime): `SOURCE_VIDEO_EXTS`, `SOURCE_AUDIO_EXTS`,
`SOURCE_EXTS`, `SOURCE_VIDEO_MIME`, `SOURCE_AUDIO_MIME` from `materials.py` and from `@faststudy/materials/sources` (`js/sources.js`, with `.d.ts`).
Sources never overlap the material list and `webm` is in neither (usually video); tests hold both.

Tests: `cd py && uv run --extra test pytest`; `cd js && npm test`.

- **The JSON lives in `js/`**, not the package root: `downloader/` installs with `install-links`, which
  copies only the `js/` dir into `node_modules`, and the Python half reads it from there in dev.
- **Frozen**, the Python half reads `sys._MEIPASS/materials.json` and `sources.json`, which `delivery/`'s spec must ship as data files.
- **`sources.js` is browser-safe** (no `node:fs`) so `frontend/` can import it. It holds a literal, not a JSON import (`with { type: 'json' }` fails the repo's ESLint parser); `sources.json` is Python's copy and the JS test fails on drift.
- **The extension keeps two committed copies** (`FILE_TYPES` = materials, `AUDIO_TYPES` = source audio, both in `downloader/extension/background.js`): it ships as
  plain files with no build, so it cannot import `lib/`. Both suites parse each list and fail when it drifts from the JSON; nothing else is checked.
- The module is `materials.py`, a single top-level name (`py-modules`).
