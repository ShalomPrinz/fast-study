# Remote access page — `features/remote/RemoteView.tsx`

`/remote` (`ROUTES.remote`), the Android companion app over `services/phones.ts` (the gateway: [../../electron/docs/GATEWAY.md](../../electron/docs/GATEWAY.md)). Nothing is stored or saved.
The sidebar row sits directly above Settings and, like the page, exists only with the bridge's `phones` (`phonesAvailable`); without it (browser dev, older launchers) the row is hidden and the route redirects home.
A two-paragraph intro (`.remote-intro`) opens the page: what the phone app does (read and search summaries, mark lectures done, follow runs, send files or a video link), then what it needs (FastStudy open, the same network) and that saved summaries open without the computer. It names only what `mobile/` offers: whether a sent lecture is processed is the computer's auto-run setting, so the intro promises no run.
Under it an info note (`.remote-android-only`, accent tint) says remote access works only with Android phones, not iPhones.
**Layout** (`.phones-layout`): the phones list with the Pair button under it in the flexible inline-start column, the QR slot in a fixed 15rem column at the inline-end, wrapping below the list when narrow.
**One QR slot** (`PairPhone`), top to bottom the QR, its hint (then countdown and Cancel while pairing): by default the install QR of `installUrl()` (this release's APK packaged, the latest release's unpackaged; `QrCode`, `qrcode`'s SVG, white with a 4-module quiet zone).
`usePairing` holds the session for the slot and `PairButton` (under the list, hidden while a pairing is open). "Pair a phone" swaps the same slot for `pair()`'s `qr` verbatim with an `m:ss` countdown to `expiresAt` and Cancel, so two QRs are never on screen; logic in `pairing.ts`.
The pairing closes (back to the install QR) on a push holding a phone id not paired when it opened (`hasNewPhone`), and on expiry, Cancel or unmount; all but the first call `cancelPairing`.
Pair is disabled with a `Tooltip` while `checks.secureStorage` is false (`canPairPhones`), since the gateway's key needs the OS keystore.
A refusal renders through `ServiceError`: the `gateway_pair_failed` row over the gateway's reason, which `pairPhone` hands over as `detail`.
**Phones with access** (`PhoneList`, `usePhones`): `list()` on mount, then every `subscribe` push; newest pairing first, last seen via `formatDateTime`, `EmptyCard` when none.
Revoke (`--danger`) asks a `ConfirmModal` with a red (`danger`) confirm first; the row leaves on the push, not on the click.
Hebrew avoids the "pairing" noun: access wording (`חיבור טלפון`, `ביטול גישה`).
The empty-list card gets extra block padding from `RemoteView.css` only; the shared `EmptyCard` is untouched.
Selectors: `#phones`, `.phones-layout`, `.phones-qr-column`, `.phones-install`, `.phones-qr`, `.phones-pair-row` (button and error centered in the list column), `.phones-pair`, `.phones-pairing`, `.phones-countdown`, `.phones-pair-cancel`, `.phones-pair-error`, `.phones-row[data-phone-id]` with `.phones-revoke`.
