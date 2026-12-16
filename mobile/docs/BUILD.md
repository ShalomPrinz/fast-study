# Building the APK

`android/` is the Capacitor-generated Gradle project, committed. `npx cap sync android` copies `dist/`
and the generated config into it; those copies, Gradle output and `local.properties` are ignored by
`android/.gitignore`. Capacitor is pinned to one major across `@capacitor/core`, `android` and `cli`.

Locally: `npm run build && npm run cap:sync`, then `./gradlew assembleDebug` in `android/` (Android SDK
and Java 21). The APK lands in `android/app/build/outputs/apk/debug/app-debug.apk`.

## Version

`app/build.gradle` reads `-PappVersionName` and `-PappVersionCode`; without them a build is `0.0.0`,
code 1. A release build takes the tag's `MAJOR.MINOR.PATCH` and packs the code as
`MAJOR*1000000 + MINOR*1000 + PATCH` (MINOR and PATCH at most 3 digits), so codes never collide.

## Signing

Debug-signed: the APK installs by sideloading. CI signs with a fresh debug key per runner, so a CI APK
does not install over an earlier one (uninstall first) until release signing, which waits on a signing
key held as a repository secret.

## `mobile.yml`

On a pull request or a push to `claude/**` touching `mobile/` or the workflow, it runs `npm ci`,
`npm run build`, `npx cap sync android` and `./gradlew assembleDebug`, and uploads the APK as artifact
`mobile-apk` (`FastStudy-Companion.apk`). Tests are `test.yml`'s.
A PR from this repo's `claude/*` branch is built by its push runs only, so a push touching no `mobile/` file builds nothing (the app is unchanged).

`workflow_dispatch` with a `tag` builds that tag, stamps its version, and a second job, the only one
with `contents: write`, attaches `FastStudy-Companion.apk` to that Release (`--clobber`). Dispatching it
from the release flow is the release workflow's job.
