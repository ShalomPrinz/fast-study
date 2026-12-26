# The phone gateway

A LAN HTTPS listener in the main process (`gateway/`) that paired phones use to reach a small
allow-list of the services' routes. It is the launcher's one HTTP surface: nothing but a phone calls
it, and it calls `database`, `backend` and `server` with the launch secret, never the other way round,
so the service call graph stays acyclic. It is off until a phone is paired.

## Lifecycle

- Main creates it once the app is ready, after `adoptHandoff()` since its key is `safeStorage`
  ciphertext (`createGateway`, state in `<state root>/gateway`), and calls `start()`, which listens
  only if a device is already paired. A failure is logged, never fails boot.
- `openPairing()` issues the certificate if needed ([Certificate](#certificate)), starts the
  listener and returns `{ code, expiresAt, port, fingerprint, addresses, qr }` ([QR payload](#qr-payload)). A new call replaces an open pairing.
- `cancelPairing()` closes an open pairing, and the listener with it when no device is paired.
- `onChange(listener)` calls `listener(devices)` after every pair and revoke and returns its unsubscribe; main pushes the list to the window on `faststudy:phones`.
- The desktop window reaches it only over preload IPC, `window.faststudy.phones` ([`RENDERER.md`](RENDERER.md#windowfaststudy)) — no local HTTP route.
- The listener runs while a pairing is open or a device is paired. When the last device is revoked
  and no pairing is open (expired, used, or closed by wrong codes) it closes, destroying its sockets.
- `stop()` is synchronous and runs on `will-quit` and `process.on('exit')`, which the signal and
  uncaught-exception paths reach through `process.exit`.
- Binds `0.0.0.0`. The first listen takes an ephemeral port and saves it; later listens reuse it. If
  the saved port is busy, or reserved by Windows (`EACCES`), it takes a new one and saves that, and phones pair again.

## Pairing and auth

- Code: 32 random bytes, base64url, valid 5 minutes, one use. Five wrong codes close the pairing.
- `POST /pair` `{ code, name }` (≤ 1 KiB JSON; `name` trimmed, ≤ 60 chars, default `Phone`) →
  `200 { deviceId, token }`. The token is 32 random bytes hex, stored only as its sha256.
- Every other route needs `Authorization: Bearer <token>`. Codes and hashes compare in constant time.
- `GET /gateway/hello` → `{ version, language }`. `language` is `'he'`, `'en'` or `null`: the desktop window's, set by `phones.setLanguage` (`setLanguage(lang)` ignores anything else), held in memory only.
- The phone app does not follow `language`: its own Settings or the phone decides ([`mobile/CLAUDE.md`](../../mobile/CLAUDE.md)).
- `GET /gateway/app.apk` (no query) streams the companion APK the installer bundles, for the phone to
  update itself to `hello`'s `version`: `200`, `content-type: application/vnd.android.package-archive`,
  `content-length`. Main passes its path as `createGateway`'s `apkPath` —
  `<resources>/mobile/FastStudy-Companion.apk` when packaged, `null` in dev. Revoke ends a download in flight.
- Nothing logs the secret, a token or a code.

## QR payload

The pairing QR encodes `qr`, compact JSON in this key order — the contract the phone app reads:

```json
{"v":1,"addresses":["192.168.1.20"],"port":51234,"code":"<code>","fingerprint":"AB:CD:…"}
```

- `v` is the payload version, `1`; `addresses` the non-internal IPv4 addresses, `port` the listener's.
- `fingerprint` is the certificate's `fingerprint256` as Node prints it: uppercase hex pairs joined by `:`.

## Certificate

Self-signed EC P-256, `CN=FastStudy`, valid from a day ago for ten years, hand-built as DER in
`cert.js` (Node signs but cannot issue a certificate, and the gateway takes no dependency). No SAN:
the phone reaches it by IP and pins the SHA-256 fingerprint from the QR instead of a hostname.

- The private key is `safeStorage` ciphertext in the settings store's `gateway_key`, never a file:
  main passes `createGateway` a `keyStore` (`store.gatewayKey` / `store.saveGatewayKey`), so
  `gateway/` never requires `electron`. A macOS update carries it ([`UPDATES.md`](UPDATES.md#carrying-the-keys-across)).
- A stored key that decrypts and a `cert.pem` that matches it are reused. A missing or undecryptable
  key, or a missing, corrupt or mismatched `cert.pem`, issues and saves a new pair, logged; every
  paired phone then pairs again.
- With no key store (`isEncryptionAvailable()` false, as on WSL) the key cannot be saved, so nothing
  is written: `openPairing()` throws `secure storage is unavailable …`, and `start()` with a device
  paired logs it as `could not start: …`.

## Routes

A gateway path is a service prefix plus the service's own path; anything not listed is refused.
The gateway's own `GET /gateway/hello` and `GET /gateway/app.apk` ([Pairing and auth](#pairing-and-auth)) forward nowhere.

| Prefix        | Allowed                                                                              |
| ------------- | ------------------------------------------------------------------------------------ |
| `/database`   | `GET /health`, `GET /tree`, `GET /events` (SSE), `POST /notify`, `GET /courses/{c}/summaries`, `GET /courses/{c}/lectures/{l}/summary`, `…/figures`, `…/figures/{name}`, `…/files/summary.pdf`, `PUT` / `DELETE …/done`, `GET …/video/check`, `PUT …/video`, `GET …/audio/check`, `PUT …/audio`, `POST …/materials` |
| `/backend`    | `GET /status`, `POST /courses/{c}/lectures/{l}/pipeline`, `POST …/video-arrived`     |
| `/downloader` | `POST /download-url` (body ≤ 16 KiB), `GET /jobs`, `GET /events` (SSE) — forwarded to `server` |

- `/downloader/jobs` passes whole, folder downloads' paths and source links included: a paired phone is the user's own, and its Status lists the jobs.
- Lecture routes take no query or exactly `kind=recitation`; `POST …/materials` also takes one `filename`, held to the path-parameter rule below, and the two audio routes one `ext`, a bare word of 1-10 ASCII letters or digits (the database owns the audio type list and refuses the rest as `audio_type_unsupported`); the rest take none (so `?picker=1` and the uploads' `?source=` are refused).
- `GET /courses/{c}/summaries` returns every non-empty summary of the course in one answer; the phone searches them itself.
- `PUT` and `DELETE …/done` mark a lecture studied and clear the mark, with no body; the database's `tree` notify tells the window.
- The audio routes are the video ones' twins for a phone that sends an audio file as the source; `POST …/video-arrived` and `…/pipeline` already serve an audio source, and the material-to-source route and audio `import`/`path` are not exposed.
- `{c}`, `{l}`, `{name}` are refused when they hold a raw character outside RFC 3986's path set
  (a raw `#` would cut the path the service routes on), fail to decode, or decode to empty, `.`, `..`, or
  anything holding `/`, `\` or NUL — the services decode `%2F` before routing. `{name}` must match
  `^fig\d+\.(pdf|png|jpe?g|gif)$`. The original encoded path is what is forwarded.
- Request headers forwarded: `content-type`, `accept`, `last-event-id`, plus `X-FastStudy-Secret`;
  never `Authorization`. Response: status, `content-type`, `content-length`, `cache-control`.
- Bodies stream, so SSE flows; a phone that hangs up aborts the upstream call.
- The three uploads (`PUT …/video`, `PUT …/audio`, `POST …/materials`) pipe the phone's body through unbuffered and with no limit, forwarding its `content-length` or `transfer-encoding`; every other `POST` is read whole, ≤ 16 KiB. The database streams a video or audio to disk but reads a material whole into memory, as for the desktop's own upload.
- The server sets no whole-request deadline (`requestTimeout: 0`; Node's default of 5 minutes would cut a long video or audio upload); headers must still arrive within 60 s (`headersTimeout`).
- Every `text/event-stream` response gets `event: heartbeat` / `data: {}` every 15 s, a named event the
  phone's client sees, so a silent stream means a sleeping or gone PC; it waits for an event boundary and
  stops when the stream closes. No sleep blocking.

## Revoke and `lastSeen`

`revoke(id)` removes the device and destroys its in-flight calls and open streams. `lastSeen`
updates in memory on every request and is written only when the stored value is ≥ 60 s old.

## State files (`<state root>/gateway/`)

| File           | Holds                                                                          |
| -------------- | ------------------------------------------------------------------------------ |
| `devices.json` | `{ port, devices: [{ id, name, tokenHash, pairedAt, lastSeen }] }`, temp + rename |
| `cert.pem`     | The certificate                                                                |

## Failures

`{ error, code, params }`, `params` `{}` unless noted.

| Status | `code`                         | When                                                       |
| ------ | ------------------------------ | ---------------------------------------------------------- |
| 400    | `gateway_bad_request`          | `/pair` body not JSON `{code, name}`, or the name too long |
| 401    | `gateway_unauthorized`         | Missing or unknown token                                   |
| 403    | `gateway_pairing_closed`       | No pairing open: none, expired, used, or attempts used up  |
| 403    | `gateway_pairing_code_invalid` | Wrong code                                                 |
| 404    | `gateway_route_refused`        | Not on the allow-list                                      |
| 404    | `gateway_app_unavailable`      | `/gateway/app.apk` with no APK path, or the file missing   |
| 413    | `gateway_body_too_large`       | Body over its limit                                        |
| 502    | `gateway_upstream_failed`      | The service did not answer; `{service}`                    |
| 503    | `gateway_service_unavailable`  | The service is not running; `{service}`                    |
