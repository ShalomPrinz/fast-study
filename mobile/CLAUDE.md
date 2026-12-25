# CLAUDE.md — mobile

The Android companion app: a Capacitor shell (`android/`) around a Vite + React + TypeScript UI, for a
phone on the same Wi-Fi as a running FastStudy. It talks only to the desktop's gateway
(`electron/gateway/`), never to a service port, and has its own UI and Lingui catalog.

## Running

```bash
npm run dev       # the UI in a browser at localhost:5173
npm run build     # tsc -b && vite build → dist/
npm test          # vitest run
npm run smoke     # the emulator smoke, against a booted emulator (docs/SMOKE.md)
npm run extract   # update src/locales/{he,en}/messages.po
npm run cap:sync  # copy dist/ into android/ (Capacitor CLI: Node 24+)
```

The APK build needs the Android SDK and Java 21 ([docs/BUILD.md](docs/BUILD.md)).

## Docs

| Doc                           | Covers                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| [GATEWAY.md](docs/GATEWAY.md) | the client contract: pinned native transport, auth, errors, SSE, pairing, connection, share to run, uploads, downloads, updates, the fake |
| [NATIVE.md](docs/NATIVE.md)   | the Java: each class, calls and events, pinned HTTPS, threads, the upload service's life cycle, permissions |
| [BUILD.md](docs/BUILD.md)     | the Android project, version stamping, release signing and its secrets, `mobile.yml`                    |
| [SMOKE.md](docs/SMOKE.md)     | the emulator smoke: what each screen check proves and leaves out, its screenshots                       |

## Rules

- `src/services/gateway.ts` is the only door to the desktop: no raw `fetch` or `EventSource` at a call
  site. Routes are the gateway's, consumed as they are. Its transport is the pinned native `fetch`
  (`src/services/pinnedFetch.ts`); the WebView's own `fetch` cannot reach the gateway.
- Native code is one local Capacitor plugin, `Companion` (`android/…/CompanionPlugin.java`, typed in
  `src/services/native.ts`), registered in `MainActivity`, plus the foreground service it starts for
  uploads (`UploadService.java`).
- From `frontend/` take only types, through `src/types.ts` (type-only; its `Lecture` is the database's, without the backend's `progress`); never runtime
  code. `tsconfig.json` maps `react` to this package's `@types/react`, so the typecheck holds with no
  `frontend/node_modules` (CI installs only `mobile/`).
- Every user-facing string goes through a Lingui macro and has a Hebrew row in `src/locales/he/`; the
  Hebrew voice follows [frontend's I18N.md](../frontend/docs/I18N.md#hebrew-voice-and-vocabulary).
  The locale is the one picked on the Settings tab, else `he` unless the device language is English.
- Colours, spaces and sizes come from `src/styles/tokens.css` (the desktop's palette: blue accent, white,
  tints); direction-sensitive CSS is a logical property.
- Import via `@/` (`src/*`) for anything outside the current directory.
- Add a dependency with `npx npm@11 install …`: npm 10's resolver crashes on vitest's optional peers
  here. `npm ci` works on either.
