# Native code

The Java under `android/app/src/main/java/com/faststudy/companion/`: three classes, everything the
WebView cannot do itself. The page reaches it only through the `Companion` plugin, typed in
`src/services/native.ts`. What each call means for the gateway is in [GATEWAY.md](GATEWAY.md).

| Class                 | Does                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| `MainActivity`        | Capacitor's `BridgeActivity`: registers `CompanionPlugin`, draws edge to edge, Back walks the WebView's history before leaving (by the page's `history.back()`, since the WebView's own skips entries added before any touch); starts over when Android ends the page's own process |
| `CompanionPlugin`     | the plugin: pinned HTTPS, streams, secure storage, QR scan, shares and the picker, APK install, summary hand-off and copy, starting uploads |
| `UploadService`       | a `dataSync` foreground service that runs uploads, so they go on once the app is closed              |

## Calls and events

Rejections carry a `code`: among them `pin_mismatch` or `offline` for a transport failure, `cancelled`
when the user backs out of a scan or a pick, and the ones named below.

| Call                                | Does                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `request` / `cancelRequest`         | one pinned request, cancelled by its `id`; `binary` returns a 2xx body as base64          |
| `openStream` / `closeStream` / `closeAllStreams` | an SSE stream: resolves on the head, then `streamData` and one `streamEnd` per id |
| `secureGet` / `secureSet` / `secureRemove` | values sealed with AES-256-GCM under the Keystore key `faststudy_pairing`; one the key cannot open reads as unset |
| `scanQr`                            | Google's code scanner (Play services, no camera permission); `scan_failed` when it cannot open, a phone still downloading the scanner included |
| `ensureLocalNetwork` / `openAppSettings` | asks for `ACCESS_LOCAL_NETWORK` on API 37+; the app's settings page                 |
| `hasLan`                            | whether any network can lead to the desktop ([Without Wi-Fi](GATEWAY.md#without-wi-fi)); a `networkChanged` event says a Wi-Fi came or went, or the default network changed |
| `takeShared` / `pickFiles`          | the last share, once (a `shared` event says one came); Android's picker. Files reach the page as `{id, name, size, type}`, ids into a map the plugin keeps |
| `startUploadJob` / `cancelUploadJob` / `uploadJobs` | hands an upload to `UploadService`; `uploadJob` on every change. Rejects `file_unknown`, `file_unreadable` or `upload_start_failed` |
| `installApk`                        | downloads the APK pinned into `cache/updates/` and opens the installer, or the "install unknown apps" setting (`permission_needed`); rejects when Android opens neither |
| `openPdf`                           | writes the PDF under `cache/shared/` and opens Android's chooser; `no_app` when nothing views a PDF |
| `shareFile`                         | writes the file under `cache/shared/` and shares it: straight to `app` (a component; `no_app` once it is gone), or through Android's share sheet, FastStudy itself left out. With `pick`, a `sharePicked` event names what was picked: an app, or, from Android 15, the sheet's own Copy; a sheet closed without a pick, and Copy before 15, send nothing |
| `copyText`                          | copies a text (one over Android's limit of about 1 MB rejects `copy_failed`) and, given an `https` `url`, opens it: in the browser, or in the app that claims it; `no_app` when nothing opens it |
| `appVersion` / `deviceName`         | the installed `versionName`; the phone's name for pairing                                 |

`cache/updates/` and `cache/shared/` are the folders the plugin hands out through the `FileProvider`
(`res/xml/file_paths.xml`). Updates are cleared at each launch and before each download. Each hand-over writes
into its own folder of `shared/`, so names never collide. What is over 24 hours old there is deleted at each
launch and before each hand-over (Android may clear the cache sooner): the app that got a file may read it later.

## Errors

An exception out of a plugin call ends the app, and so does one on the UI thread or on a thread of the
plugin's own. So what is known to throw (another app's screen, a share, a file provider, memory on a large
file) is caught where it runs and rejects its call; new code does the same. An error while the page renders
shows `ErrorBoundary`; one in its event handlers or promises never ends the app.

## Pinned HTTPS

`CompanionPlugin.openPinned` is the one way out, for the plugin and the service alike: `https` only, the
leaf cert trusted only when its SHA-256 equals the paired pin, and no hostname check (the desktop is
reached by IP and its cert has no SAN). Connect timeout 3.5 s, past Android's resends
of an unanswered connect at 1 s and 3 s; read 15 s, none on a stream, 120 s on an
upload step, since the desktop answers only once the whole body is stored.

## Threads

The plugin runs calls on Capacitor's plugin thread, and the network and an upload's file opens on its own
cached pool (`io`); its events can come from any thread. A stream is registered before its io thread
connects, so a close that lands first still stops it. Streams live with the plugin, not the page: a
reloaded page calls `closeAllStreams` once; destroying the plugin closes them all, and stops it hearing
of uploads, but leaves the uploads running.

`UploadService` runs each job on a thread of its own pool. Its state (`JOBS`, every job of the process,
oldest first) and its `listener` (the open page's plugin; cleared only by the plugin that set it) are
static, so a reopened app lists them.

## Upload service

1. `startUploadJob` asks for `POST_NOTIFICATIONS` first on Android 13+, until granted (Android stops
   showing the prompt after repeated refusals); a refusal still uploads, without a visible notification.
2. It opens each file's stream at once, on `io` (a cloud provider may block an open), while the
   activity holds the read grant: a shared file's grant ends with the app's task, and an open stream
   outlives it.
3. `UploadService.start` lists the job and calls `startForegroundService`; a refused start (Android 12+
   from the background) unlists it and rejects `upload_start_failed`.
4. `onStartCommand` puts the job's notification in the foreground (the newest job leads) and holds a
   partial wake lock, capped at 6 h. A `startForeground` Android refuses (Android 15+ once the day's
   data-sync time is spent) fails the job as `upload_not_allowed`.
5. The steps run in order. A failed step that is not `optional` ends the rest, apart from `always`
   steps. A file body is chunked from its open stream, `uploadJob` every 256 KiB, the notification at
   most once a second. The body is ended only after its last byte: a failed or cancelled send drops the
   connection, so the desktop never takes a partial file as whole.
6. Cancel, from the page or the notification, disconnects a file step; once the last file's bytes are
   all written it is ignored, and the job reports `committed`, which takes Cancel off the
   notification and the page. `onTimeout` (Android 15+) cancels every running job, past its last byte
   too, which then fails as `upload_time_limit`, not as the user's cancel, and stops the service at once.
   A Cancel left on a killed process's notification removes it.
7. A finished job swaps its notification for its outcome (none when cancelled), hands the foreground to
   another running job, or, with none left, detaches the notification, releases the wake lock and stops, unless a newer start
   (another upload, or a Cancel) is still to be handled.

A failed job carries the failing step's status and body, or the transport's code. `START_NOT_STICKY`:
a process Android kills loses its jobs, and the service is not restarted.

## Permissions

| Permission                                       | For                                                    |
| ------------------------------------------------ | ------------------------------------------------------ |
| `INTERNET`                                       | the gateway                                            |
| `ACCESS_NETWORK_STATE`                           | `hasLan`, granted at install                           |
| `ACCESS_LOCAL_NETWORK`                           | LAN addresses on Android 17+, asked at runtime         |
| `REQUEST_INSTALL_PACKAGES`                       | installing the desktop's APK; granted in the "install unknown apps" setting the plugin opens |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC` | `UploadService`                                    |
| `POST_NOTIFICATIONS`                             | its notification, asked at runtime on Android 13+      |
| `WAKE_LOCK`                                      | sending with the screen off                            |

No camera or storage permission: the code scanner and the system picker need none.
