# Building the APK

`android/` is the Capacitor-generated Gradle project, committed. `npx cap sync android` copies `dist/`
and the generated config into it; those copies, Gradle output and `local.properties` are ignored by
`android/.gitignore`. Capacitor is pinned to one major across `@capacitor/core`, `android` and `cli`.

Locally: `npm run build && npm run cap:sync`, then `./gradlew assembleDebug` in `android/` (Android SDK
and Java 21). The APK lands in `android/app/build/outputs/apk/debug/app-debug.apk`.

## Target SDK

`targetSdkVersion` comes from `android/variables.gradle` (`app/build.gradle` reads it; a missing line falls back to
minSdk). Raising it means re-checking the behaviour changes of that API level: 37 added the
`ACCESS_LOCAL_NETWORK` permission the gateway calls need ([GATEWAY.md](GATEWAY.md#local-network-permission)).

## Icon

The launcher icon is the desktop's (`electron/assets/make_icon.py`): the same art as a vector,
`drawable/ic_launcher_foreground.xml`, on `ic_launcher_background`. minSdk 26 always takes the adaptive icon, so
there are no PNG copies. The art stays inside the centre 66 of its 108 units, since launchers mask the rest.
The launch screen (`AppTheme.NoActionBarLaunch`) shows the same two on the page's background.

## Version

`app/build.gradle` reads `-PappVersionName` and `-PappVersionCode`; without them a build is `0.0.0`,
code 1. A release build takes `mobile.yml`'s `version` input (`MAJOR.MINOR.PATCH`) and packs the code as
`MAJOR*1000000 + MINOR*1000 + PATCH` (MINOR and PATCH at most 3 digits), so codes never collide.

## Signing

`app/build.gradle` signs the release build when the Gradle property `releaseStoreFile` is set, with
`releaseStorePassword`, `releaseKeyAlias` and `releaseKeyPassword`; without it nothing changes, and a
local build stays `assembleDebug`. One key signs every CI and release APK, so each installs over the
last (Android refuses an update under another key: uninstall first, losing the pairing).

Repository secrets: `ANDROID_KEYSTORE_BASE64` (the `.jks`, base64) and `ANDROID_KEYSTORE_PASSWORD`. The key's
alias is `faststudy`, fixed in `mobile.yml`, and a PKCS12 keystore (keytool's default) uses one password for
the file and the key. Make the key once and keep a copy outside GitHub; a lost key means every phone reinstalls:

```bash
keytool -genkeypair -v -keystore faststudy.jks -alias faststudy \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=FastStudy Companion"
base64 -w0 faststudy.jks   # → ANDROID_KEYSTORE_BASE64
```

## Shrinking

A release build is shrunk by R8 (`minifyEnabled`); a debug build never is. A library that builds its classes
from names in its manifest breaks only in the first, when R8 drops a constructor nothing calls: the keep rules
are in `app/proguard-rules.pro`, and `mobile.yml` fails when a class the scanner builds this way has none.

## `mobile.yml`

Every run does `npm ci`, `npm run build`, `npx cap sync android`, then, with `ANDROID_KEYSTORE_BASE64`
present, decodes it to `$RUNNER_TEMP`, passes the rest as `ORG_GRADLE_PROJECT_*` env (never argv),
runs `./gradlew assembleRelease` and logs the signer's SHA-256; without it, `assembleDebug` with a
`::warning::` (a fork's PR has no secrets). Either way the output is artifact `mobile-apk`,
`FastStudy-Companion.apk`. Tests are `test.yml`'s.

- Pull request touching `mobile/` or the workflow: the dev `0.0.0`. A PR from this repo's `claude/*`
  branch skips it: `build.yml` already builds that branch's APK on every push, through `workflow_call`.
- `workflow_dispatch`: rebuilds the chosen ref, dev version.
- `workflow_call`, for the desktop release (`secrets: inherit`): input `version` (`MAJOR.MINOR.PATCH`,
  a leading `v` dropped, stamped as above) and `require-signing` (boolean, default `false`; `true`
  fails the job when the key is missing). It builds the caller's ref; the caller bundles the artifact in
  the installer and attaches it to the Release.

Its `smoke` job, on pull requests only (a `claude/*` head too), builds a debug APK of its own and runs
the emulator smoke ([SMOKE.md](SMOKE.md)); the screenshots are artifact `mobile-screens`.
