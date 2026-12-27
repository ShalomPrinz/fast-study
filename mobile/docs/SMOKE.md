# Emulator smoke

`npm run smoke` checks that each screen of the installed debug APK opens and shows its content, on an
Android emulator, against a fake gateway, and saves a screenshot of each. It runs in the `smoke` job
of `.github/workflows/mobile.yml` on every PR that touches `mobile/`; the screenshots are that run's
`mobile-screens` artifact, named `<locale>-<n>-<screen>.png`.

## Scope

Each fact stays at the cheapest layer that proves it: what a module decides is a unit test, and the
smoke proves only what needs the real app on a device: the native transport pinned to a real
self-signed cert, the plugin's share intents, in and out, the WebView rendering the bundle and pdf.js, the locale.
It never walks a flow past opening a screen, or another app from the share sheet; the one exception is a summary
opened from the search and left again, since only a device shows the keyboard and the WebView's own history.

| Screen        | How it is reached                                                                | It shows                                                                                                             |
| ------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Pair          | a fresh install (`pm clear`)                                                     | `.screen--pair`, the app's `lang`/`dir`                                                                              |
| Home          | the scanner's answer replaced by the pairing QR's text, then a real `POST /pair` | four courses, the first open, then another expanded |
| Status        | the Status tab                                                                   | the in-flight run, its progress and a download                                                                       |
| A course      | "All lectures" on its Home card                                                  | its lectures and recitations with their done marks; one marked and cleared, a native `PUT` and `DELETE`; back leaves Home as it was |
| Search        | a real tap on Home's search row, a word typed over the DevTools Protocol, then the keyboard's Enter | the keyboard open, results in three courses, the same results after a summary (the first lecture with a PDF, saved here) and back, and a word found nowhere |
| Download      | the Offline tab, a course opened, one lecture ticked and unticked                | four courses and the download button; nothing is downloaded                                                         |
| Settings      | the Settings tab                                                                 | the language in use, the connection and the version from the native side; Unpair's question; the update sheet, up to date, and back |
| Summary       | the first lecture with a PDF                                                     | a page drawn by pdf.js, or, where the WebView lacks what pdf.js calls, the can't-show notice and Open |
| Study with AI | its button on that summary                                                       | the share button and three sites, then Android's share sheet over the app; an app picked there is reported, and the summary's one-tap button opens it straight |
| One-tap study | a choice put in the page's storage                                               | its button, pictured for a site and an AI app; the app, not installed, is forgotten and the full screen opens          |
| Share a link  | `am start` `SEND` `text/plain`                                                   | the link and the course form                                                                                         |
| Share a file  | `am start` `SEND` of one `file://` video (am has no URI-list extra)              | the file listed for review                                                                                           |
| Reconnecting  | the Settings tab; the fake stops its heartbeats, then resumes them                | the connection's state turns to Reconnecting and back                                                                |
| Offline       | online again, the fake drops every connection                                    | `.screen--offline`, and the one saved lecture                                                                        |
| Connecting    | Try again, then a reload, while the fake holds every request                     | the spinner over the saved lecture, then alone                                                                       |
| Giving up     | Try again, the fake down and the pairing's other two addresses silent            | `.screen--offline` within one connect timeout, not two                                                                |
| Clean         | its button on that list, the fake still down                                     | the one saved lecture, then back to the list                                                                         |
| Saved summary | that lecture, the fake still down                                                | as Summary, from the phone's copy                                                                                    |
| No Wi-Fi      | the fake up and the app online, then `svc wifi disable`, and a reload on mobile data | the one line over the saved lecture, with no request sent; online again once Wi-Fi is back |

The run goes through all of them in Hebrew, then in English, each from a fresh install with its
per-app language set by `cmd locale set-app-locales`.

The API 36 image's WebView (Chrome 133) lacks `Math.sumPrecise` and `Uint8Array.fromBase64`, which
pdf.js's modern build calls, so there the summary check proves the fallback instead; phones update their WebView
through Play.

Not covered: the release build's shrinking ([BUILD.md](BUILD.md#shrinking)), the real camera scan (Play services' scanner), what an AI app does with a shared summary, the copy and the site it opens, the share sheet's own Copy, the desktop's real gateway and network,
the phone as the desktop's hotspot, a VPN, an upload's bytes (a shared `file://` URI is never readable by the app), and an offered update and its install
screen (the smoke's build is the dev `0.0.0`, which is never offered one).

## How it works

- `smoke/fakeServer.ts` serves `src/services/fakeGateway.ts`'s route table over HTTPS with an
  openssl self-signed cert with no SAN, as the gateway's; the emulator reaches it at `10.0.2.2`. Its
  streams send a heartbeat every 5 s while `beating`; `down` cuts every connection; `holding` leaves
  each new request unanswered.
- `smoke/device.ts` drives the emulator with adb and the WebView over the Chrome DevTools Protocol,
  which only a debuggable build exposes, so the job builds its own debug APK. The scan is replaced in
  the page by wrapping `window.Capacitor.nativePromise`; the app itself has no test hook.
- `smoke/screens.smoke.ts` is a vitest file under `smoke/vitest.config.ts`, kept out of `npm test`.

Locally it needs a booted emulator or device on adb with the debug APK installed.
