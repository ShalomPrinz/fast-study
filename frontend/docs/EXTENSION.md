# Browser extension guide

The Downloads page's Extension tab (`features/extension/ExtensionTab`, [DOWNLOADS.md](DOWNLOADS.md)
§Layout) top to bottom: `ExtensionGuide`, whether open or folded, then `ExtensionJobList`, which carries its own "Videos from the extension" heading and renders nothing before connect when it has no jobs ([JOBS.md](JOBS.md) §Extension jobs; with nothing live or recent it shows an `EmptyCard` saying what will appear, centered in the content column, but only once the extension has connected). The guide walks the user once
through loading the shipped extension unpacked in Chrome or Edge: open the extensions page, Developer mode, Load
unpacked, pin, use. The downloader server knows whether the extension has ever called it: `GET /extension` → `{seen}` on load and each
SSE reconnect, and the `extension:seen` event on `/events` when it first flips (`shared/hooks/useExtensionSeen`, one
shared stream; no initial event, so no polling). `setupState.ts` turns that into `checking` (read in flight: the guide
renders nothing, so no flash of it open), `needed` or `connected`; a failed read settles as `needed`. `needed`: the guide
is open under "A one-time setup of about three minutes." and the Browser extension tab wears an amber "Set up" badge
(`DownloadsTabs`). `connected`: no badge, and the guide is one folded card (icon, "Extension setup", "5 steps · about three
minutes · Chrome or Edge", a green "Extension connected" chip) whose "Show guide" / "Hide guide" button (`aria-expanded`,
local state, not remembered) unfolds it. The user marks nothing by hand. `ExtensionTab` owns the browser choice and passes it down.
A labelled Chrome / Microsoft Edge switch (`BrowserSwitch`, inside the open guide above step 1; default Chrome,
remembered in `localStorage` under `BROWSER_KEY`) picks the step text, address and closing note; same
folder and extension ID in both; steps 4 and 5 share their text (each browser has its own screenshots); the step 2 title and step 3 body have an `edge` msgid context because Hebrew Edge words "Developer mode" and "Load unpacked" differently. Per-browser decisions are in `browsers.ts`.

- **Copy, not open** — `open.external` refuses `chrome://` and `edge://`, so step 1 copies the address instead.
- **The folder** — step 3 shows `window.faststudy.extension.path` with Copy and Open folder (`reveal()`).
  With no `extension` on the bridge (browser dev, an older launcher) both hide behind
  `.extension-note--no-bridge`; the steps still render. How the folder is kept is
  [electron/docs/EXTENSION.md](../../electron/docs/EXTENSION.md).
- **Screenshots** — `import.meta.glob` picks up `src/assets/extension-guide/<chrome|edge>/<step>.png` by name
  (`1-open-extensions`, `2-developer-mode`, `3-load-unpacked`, `4-pin`, `5-use`), so adding or
  replacing one changes no code; a missing file renders `.extension-shot--placeholder`, a 16:10 box at
  column width. Each image keeps its own aspect ratio: shrunk to the step column (up to ~840px), never
  upscaled, never cropped. Capture from a Hebrew Chrome (or Edge, for `edge/`) at 1x; a wider capture shows smaller text, so a
  small UI (a menu) is cropped tight and then shows at its own pixel size.
- **Zoom** — a note above step 1 says so; clicking a screenshot opens it over a `.modal-overlay` dimmed
  darker than other modals, fit with a labelled Close pill below it (never upscaled, clear of the
  corner toasts); any click, Close or Esc closes it and returns focus to that screenshot. Close has its
  own msgid context, since the shared "Close" is "סגירה" and this one is "סגור".
- **General video** — the popup's "Choose folder…" arrives as `folder:pick {folder}` on a dedicated `/events?picker=1` stream;
  `useGeneralFolderPicker`, mounted in `Layout` so any page answers, opens `pickFolder` at that folder and
  `POST /general-folder`s the choice (cancel saves nothing, a request while the dialog is up is dropped,
  a refusal toasts). With no `pickFolder` it opens no picker stream, so the server answers the popup
  409 `folder_picker_unavailable`.
