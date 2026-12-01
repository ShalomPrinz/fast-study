# Findings — sweep, 2026-12-01

**Run:** wave root `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt`, one stack per flow: `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings`, `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/mgmt`, `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl`, `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline`, `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/fail`, `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/edit`, `/tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/nav`. Flows: Settings, Course and lecture management, Downloads, Pipeline and course overview, Failure surfacing, Editor and PDF, Search, materials, other links, navigation.

All seven stacks booted `harness ready`, with no failed boot. Each stack's self-check proved that the escape alarm refuses a real outbound request, that the fake site serves a redirected `https://lemida.biu.ac.il`, that both Python services run on the fake keys, that a settings save misses the real `.env`, that the app in headless chromium lists the courses and reaches every service from its origin, and that `audio` → `transcribe` runs green. The self-check stops at `transcribe`, so it did not catch that this box's pandoc (3.1.3, below the pinned 3.13) cannot render a PDF (see What's left to hunt). The nav flow stopped partway on an API usage limit, and a worker restart then killed its stack. The stack was rebooted fresh at the same root `…/hunt/nav`, and the agent resumed and finished in about 15 tool calls.

**`hb refused --since 2026-12-01T13:42:19Z`:** `no escapes` on six stacks. The `settings` stack logged 6 refused connections, all from `downloader-auto`, and none left the machine:
- 2 × `moodle.huji.ac.il:443` (13:48:38). Picking the Hebrew University preset probes the real host because the fake site serves only the Bar-Ilan preset. This is a harness gap (Settings → Harness gaps), not an app bug.
- 4 × `http:443` (13:49:15, 13:49:32). These are the scheme-typo bug, finding 2: auto's `candidateRoots` turns `http:/x` into the site `https://http` and probes it.

Both causes are explained, so no escape is left unexplained.

**Left changed since the seed** (each flow's `hb state`):

*Settings:*

```
~ /settings/auto_run "full" → "off"
~ /courses/hb-pipeline/lectures/שיעור 4 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
+ /courses/hb-dl/lectures/שיעור 4 "video.mp4 audio.mp3"
```

*Course and lecture management:*

```
~ /fakes/providers/groq/mode "ok" → "slow"
~ /fakes/providers/groq/match null → "hb-mgmt/שיעור 1"
~ /fakes/providers/groq/ms null → 25000
~ /settings/auto_run "full" → "off"
~ /courses/hb-mgmt/lectures/שיעור 1 "video.mp4" → ""
+ /courses/hb-mgmt renamed/source_url null
+ /courses/hb-mgmt/lectures/שיעור 16 מבוא לנושא ארוך מאוד מבוא לנושא ארוך מאוד מבוא לנושא ארוך מאוד מבוא לנו ""
+ /courses/hb-mgmt/lectures/lecture 2 ""
+ /courses/hb-mgmt/lectures/שיעור 13 ""
+ /courses/hb-mgmt/lectures/שיעור 1 חדש "video.mp4 audio.mp3 transcript.txt summary.md"
+ /courses/hb-mgmt/lectures/שיעור 14 renamed 2 ""
+ /courses/hb-mgmt/lectures/שיעור 12 מבואסוף ""
+ /courses/hb-mgmt/recitations/שיעור 1 ""
```

*Downloads:*

```
~ /settings/auto_run "full" → "off"
~ /courses/hb-dl/lectures/שיעור 1 "video.mp4" → "video.mp4 material.pdf"
+ /courses/hb-dl/lectures/שיעור 3 "video.mp4 material.pptx"
+ /courses/hb-dl/lectures/שיעור 9 "material.png material.2.zip material.3.pdf"
+ /courses/hb-dl/lectures/שיעור 11 "video.mp4"
+ /courses/hb-dl/lectures/שיעור 4 "video.mp4"
+ /courses/hb-dl/lectures/שיעור 8 "video.mp4"
+ /courses/hb-dl/lectures/שיעור 2 "video.mp4"
+ /courses/hb-dl/lectures/שיעור 5 "video.mp4"
+ /courses/hb-dl/recitations/Recitation 2 "video.mp4 material.pdf"
+ /courses/hb-dl/recitations/Recitation 1 "video.mp4 material.pdf"
```

*Pipeline and course overview:*

```
~ /settings/auto_run "full" → "off"
~ /courses/hb-stats/lectures/שיעור 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-selfcheck/lectures/selfcheck "video.mp4 audio.mp3 transcript.txt" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-pipeline/lectures/שיעור 3 "video.mp4 audio.mp3 transcript.txt summary.md" → "video.mp4 audio.mp3 transcript.txt"
~ /courses/hb-pipeline/lectures/שיעור 4 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-pipeline/lectures/שיעור 2 "video.mp4 audio.mp3 transcript.txt" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-pipeline/lectures/שיעור 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-pipeline/lectures/שיעור 5 "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf drive_url.txt"
~ /courses/hb-pipeline/recitations/תרגול 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-algo/lectures/שיעור 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-mgmt/lectures/שיעור 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-mgmt/lectures/שיעור 11 — מבוא ארוך במיוחד שנועד לבדוק גלישת טקסט בכותרת, בתפריט הצד וברשימת הק "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-mgmt/recitations/תרגול 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-prog/lectures/שיעור 2 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-dl/lectures/שיעור 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-merge/lectures/שיעור 2 "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf drive_url.txt"
~ /courses/hb-merge/lectures/שיעור 1 "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf drive_url.txt"
~ /courses/hb-merge/recitations/תרגול 1 "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf drive_url.txt"
~ /courses/hb-fail/lectures/שיעור 4 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-fail/lectures/שיעור 2 "video.mp4 audio.mp3 transcript.txt" → "video.mp4 audio.mp3 transcript.txt summary.md"
~ /courses/hb-fail/lectures/שיעור 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md"
+ /courses/hb-dl/lectures/שיעור 3 "video.mp4 audio.mp3 transcript.txt summary.md"
+ /courses/hb-dl/lectures/שיעור 2 "video.mp4 audio.mp3 transcript.txt summary.md"
```

*Failure surfacing:*

```
~ /fakes/providers/groq/mode "ok" → "slow"
~ /fakes/providers/groq/match null → "hb-fail/שיעור 4"
~ /fakes/providers/groq/ms null → 4000
~ /settings/auto_run "full" → "off"
~ /drive/connected true → false
~ /drive/consent_needed false → true
~ /courses/hb-fail/lectures/שיעור 3 "video.mp4 audio.mp3 transcript.txt summary.md" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf"
~ /courses/hb-fail/lectures/שיעור 4 "video.mp4" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf drive_url.txt"
~ /courses/hb-fail/lectures/שיעור 2 "video.mp4 audio.mp3 transcript.txt" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf drive_url.txt"
~ /courses/hb-fail/lectures/שיעור 1 "video.mp4" → "video.mp4 audio.mp3 transcript.txt"
```

*Editor and PDF:*

```
~ /settings/auto_run "full" → "off"
~ /courses/hb-edit/lectures/שיעור 2 "video.mp4 audio.mp3 transcript.txt summary.md" → "video.mp4 audio.mp3 transcript.txt"
~ /courses/hb-edit/lectures/שיעור 1 "video.mp4 audio.mp3 transcript.txt summary.md" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf"
~ /courses/hb-edit/lectures/Lecture 3 "video.mp4 audio.mp3 transcript.txt summary.md" → "video.mp4 audio.mp3 transcript.txt summary.md summary.pdf"
+ /courses/hb-edit/recitations/תרגול 1  א "summary.md summary.pdf"
```

*Search, materials, other links, navigation:*

```
~ /settings/auto_run "full" → "off"
- /courses/hb-nav/lectures/שיעור 2 "video.mp4 audio.mp3 transcript.txt summary.md material.pdf"
```

**Not covered:** every flow reported, and none was skipped.
- **Nav's coverage may be thinner than the other flows'.** It stopped partway on an API usage limit, a worker restart killed its stack, and on a fresh stack it finished in only about 15 tool calls. Its fragment says it reproduced its findings again on the new stack. It drove every part of sweep item 8: search, add-material, links, deep links, reload mid-run and back/forward. Its fragment shows these were not driven:
  - The search header turning from "no PDF" to enabled, live, after an Export PDF. The PDF step cannot succeed on this box's pandoc.
  - The recitation and assignment search filters, because `hb-nav` has no recitations.
  - The edge cases the brief asks every flow to push are absent from its Driven list: a very long name, a double-click on a run button, and a slash in a name. It did cover quotes, `#`, `?` and `%` in a lecture rename, and two tabs.
- **The README's blind spots that affected this sweep:**
  - The Electron shell and installer. Settings could not reach the error-reports switch, the privacy modal, the native folder picker or `canStoreApiKeys=false`, and the macOS wording in finding 3 is inferred from the build config, not seen on a build.
  - Real provider behaviour and quota accounting. Every 429, 500 and invalid-key state in Failure surfacing came from the fake.
  - A real site's SSO and MFA. Downloads and Settings saw only the fake `launch.php`'s immediate redirect.
  - Google Drive semantics beyond create and update.
- **An environment gap outside the README:** `/usr/bin/pandoc` here is 3.1.3, so every `pdf` step and overview `to_pdf` phase failed with `Could not find data file /usr/share/pandoc/data/templates/document-metadata.latex`. Editor and PDF and Failure surfacing put a pinned pandoc 3.13 on the backend's PATH and rendered. Pipeline (everything after a real `summary.pdf`), mgmt and nav did not.

## Summary

| # | Severity | Owner | Symptom | Flow |
|---|---|---|---|---|
| 1 | minor | frontend/ | The first-run wall spins forever when the backend is down at load, and never recovers once it is back | Settings |
| 2 | minor | downloader/ | A University address with a scheme typo (`http:/x`) is accepted and saved as the bogus site `https://http` | Settings |
| 3 | minor | frontend/ | The first-run wall tells every user their keys are "encrypted by Windows" | Settings |
| 4 | minor | database/ | A Drive folder name with an apostrophe cannot be saved, and the toast does not say which setting | Settings |
| 5 | minor | frontend/ | A lecture name with any text after its number sorts above lecture 1 and becomes the course's "Current lecture" | Course and lecture management |
| 6 | minor | frontend/ | "Download all" on a section re-downloads a row whose own download is still running, so two jobs write one lecture | Downloads |
| 7 | minor | frontend/ | A dead link already marked Unsupported is never auto-skipped by "Download selected", so it stays in New permanently | Downloads |
| 8 | minor | frontend/ | A failed overview branch's "Generate" overwrites its existing outputs with no confirm | Pipeline and course overview |
| 9 | minor | frontend/ | Double-clicking Run Remaining shows a red "Pipeline already running" toast for the run the user just started | Pipeline and course overview |
| 10 | minor | frontend/ | A service that dies mid-run leaves the step spinning "Transcribing" with no banner, after the backend has already recorded the failure | Failure surfacing |
| 11 | minor | frontend/ | "Save & update PDF" is disabled with no tooltip while the disk-conflict banner is up | Editor and PDF |
| 12 | minor | frontend/ | Deleting a material does not update the same lecture open in another window/tab | Search, materials, other links, navigation |
| 13 | cosmetic | frontend/ | "checking Drive…" stays on the Google account chip for as long as the backend is down | Settings |
| 14 | cosmetic | frontend/ | An out-of-range retry number approved with Enter keeps showing what was typed, not the clamped value that was saved | Settings |
| 15 | cosmetic | frontend/ | Hebrew UI scrambles a Latin course or lecture name inside a "name taken" error | Course and lecture management |
| 16 | cosmetic | frontend/ | A phase being re-generated shows a done check instead of running in the expanded overview branch | Pipeline and course overview |

**Overlaps across flows:** none by location.

The per-flow sections follow, verbatim from each flow.

## Flow: Settings
**Driven:** On `/settings` in the `settings` browser session: probed and approved Gemini and Groq keys, both accepted and rejected (`AIzaSy-bad-key-123456` gave "Gemini rejected this key. Generate a new one in its console."; an approved key reached the backend as `POST /config` `{"applied":["gemini_api_key"]}`). Switched the data folder to `data-empty`, where the sidebar and Search went empty without a reload, then back with a trailing `/`, which the store normalized. Approved a relative path, `/etc/passwd` and `/proc/foo`, and each was refused with its coded toast. Changed the data folder while `hb-pipeline/שיעור 4` was running under a slow Groq: the split-runs confirm named the lecture, and No saved nothing. Disconnected and reconnected Drive, turned Drive upload off and on, blanked the Drive folder (Approve disabled, tooltip "Enter a Drive folder first") and tried a folder name with a quote. Picked university presets, Other… with `notmoodle.example` (unsupported), `moodle.uni.example/my/courses.php` (supported, saved at once, account chip went to not connected) and scheme typos, then went back to Bar-Ilan, where the account stayed connected. Turned on `hb no-browser`, saw the missing state, turned it off and pressed Check again. Typed out-of-range auto-retry numbers. Set course structure to chosen courses, ticked `hb-pipeline`, saw the sidebar list `תרגול 1` among the lectures live, then set it back to split. Set auto-run to audio only and downloaded `הקלטה 4 — גרפים` into `hb-dl`; the backend ran only `(lecture, audio)`, so the saved setting reached its reader. Applied an auto-remove rule and declined the confirm. Used the settings search and checked Hebrew/RTL. First-run wall: `hb wall`, reload, the probe-as-typed data folder (`/etc/passwd`, `relative`, `data-empty`), the disabled Start's tooltip, keys, Start, then `hb unwall`. Killed the backend with both `/settings` and the wall open, then restarted it.
**Not covered:** The Electron-only parts (error-reports switch, privacy modal, native folder picker, `canStoreApiKeys=false`), which this dev stack cannot show. The Hydrogen model offer, which dev reads as already answered. Summary-model reorder, covered by the harness's own spec. Two tabs on `/settings`: the docs say a save never reaches another open window, by design. University Connect/Disconnect, which belongs to the Downloads flow. All tools reported `ok` on `/tools`.

### Confirmed
#### 1. The first-run wall spins forever when the backend is down at load, and never recovers once it is back
- **Severity:** minor (a first-run user is stuck on a bare spinner with no message until they reload or restart the app)
- **Owner:** frontend/
- **Flow:**
  1. `hb wall`
  2. `hb kill backend`
  3. Reload `/`.
  4. `setup.mjs --restart backend`, then wait 30 s.
- **Observed:** The wall shows Language, a spinner (`.init-wall-loading .spinner`), "Fill in the fields above to continue." and a disabled Start. It gives no error, because the wall renders outside the toast container and the service banner lives in `Layout`. The browser log shows `failed GET http://localhost:44991/config/options net::ERR_CONNECTION_REFUSED`. After the backend restart, 30 s of polling still printed `true keys=false` (spinner present, no key fields), although the page's `/events` stream reconnected (`request 200 GET http://localhost:32903/events`). Reproduced twice. A reload with the backend up renders the wall normally.
- **Expected:** `/settings` refetches its missing half on every `settings`/untagged notify, so "a returning service fills in without a reload" (frontend/docs/SETTINGS.md §`/settings`). The wall loads options once in a `useEffect` with an empty catch, whose comment says "A downed service is already toasted centrally". Nothing is toasted there, and nothing retries.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-wall-backend-down.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-wall-backend-back.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/logs/browser-settings.log
- **Lands in:** `frontend/src/features/settings/InitWall.tsx:114`
- **Harness ruled out by:** `hb kill` only stops the backend process. The spinner comes from `InitWall.tsx:205` (`!options`), and `options` is only set by the one-shot `load()` at `InitWall.tsx:117`.

#### 2. A University address with a scheme typo (`http:/x`) is accepted and saved as the bogus site `https://http`
- **Severity:** minor (wrong information, and it stores a site that can never connect)
- **Owner:** downloader/ (auto: `candidateRoots`; the frontend trusts the probe's `site` before its own invalid rule)
- **Flow:**
  1. Settings → University → Other…
  2. Type `http:/x`, then Tab.
  3. Press the University section's Approve.
- **Observed:** The status reads "We couldn't check this site right now. You can still save it." (`moodle-site--unverified`) and Approve is enabled. The probe answered `{"status":"unverified","site":"https://http","params":{"site":"https://http","detail":"network"}}`. Approve then sent `PUT /settings {"moodle_site":"https://http"}` and `POST /config` to auto, which answered `{"applied":["moodle_site"]}`. `downloader-auto.log`: `↳ /config → moodle site → https://http`; `network.log`: `downloader-auto REFUSED http:443`. Reproduced with `http:/broken` too.
- **Expected:** frontend/docs/SETTINGS.md §The university: "`invalid` (text that is no web address: danger tone, saves nothing; a scheme typo like `http:/x` is invalid too)". `siteStatus.ts` implements that in `originOf`, but `toSiteStatus` uses `probe.site ?? originOf(url)`. Auto's `candidateRoots` prefixes `https://` to anything without `://`, so it returns `https://http` and the invalid rule never runs.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-mutations.jsonl (13:49:32–13:49:35), /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-site-scheme-typo-approved.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/logs/downloader-auto.log, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/logs/network.log
- **Lands in:** `downloader/auto/src/moodle/site.js:63`, `frontend/src/features/settings/utils/siteStatus.ts:24`
- **Harness ruled out by:** The bogus root is built by `candidateRoots` (`site.js:63`, `` `https://${url}` `` for text without `://`) before any network call. The harness only refused the resulting `http:443` connect.

#### 3. The first-run wall tells every user their keys are "encrypted by Windows"
- **Severity:** minor (wrong information on the macOS build, and in browser dev, where keys go to `.env` in plain text)
- **Owner:** frontend/
- **Flow:**
  1. `hb wall`
  2. Reload `/`.
  3. Read the note under "Your two API keys".
- **Observed:** "Your keys are kept only on this computer, encrypted by Windows. FastStudy has no servers of its own — each key is sent only to the service it belongs to." This is a fixed `<Trans>` with no platform switch. The same stack then wrote the keys in plain text to the scratch `.env` (`PUT /settings {"gemini_api_key":"AIzaSy-wall-gem",…}`). `.github/workflows/build.yml:333` builds a macOS release (`runs-on: macos-15`). Seen on both wall loads this session.
- **Expected:** The note names the keystore the platform actually uses, or no platform at all. frontend/docs/SETTINGS.md §When the computer can't store a key: "kept encrypted by the OS keystore".
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-wall.png
- **Lands in:** `frontend/src/features/settings/InitWall.tsx:226`
- **Harness ruled out by:** The string is a literal in `InitWall.tsx:226`, and the harness does not touch copy.

#### 4. A Drive folder name with an apostrophe cannot be saved, and the toast does not say which setting
- **Severity:** minor (browser-dev store only; the Electron store has no such rule)
- **Owner:** database/
- **Flow:**
  1. Settings → Google Drive → Drive folder name.
  2. Type `Rotem's notes`.
  3. Press Enter.
- **Observed:** `PUT /settings` answered 400 `{"error":"gdrive_root_folder may not contain quotes or line breaks","code":"setting_may_not_contain_quotes","params":{"field":"gdrive_root_folder"}}`. The toast reads "That setting may not contain quotes or line breaks.", and the field keeps the unsaved text.
- **Expected:** A Drive folder name with an apostrophe is a real value. `settings.py:163` says "no real value has one". At minimum, the catalog row should name the field it carries.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-drive-folder-quote.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-mutations.jsonl (13:46:57)
- **Lands in:** `database/settings.py:164`, `frontend/src/shared/i18n/serviceErrors.ts:183`
- **Harness ruled out by:** The 400 comes from `_incoming` in `database/settings.py:164`, the real store the harness runs unchanged.

#### 13. "checking Drive…" stays on the Google account chip for as long as the backend is down
- **Severity:** cosmetic (the service banner already says a service is down)
- **Owner:** frontend/
- **Flow:**
  1. `hb kill backend`
  2. Open `/settings` and wait 20 s.
- **Observed:** `#drive-connection` keeps class `drive-connection--unknown` with the chip "checking Drive…", although nothing is checking. It cleared to "Drive connected" once the backend was back. Reproduced twice.
- **Expected:** The component's own comment says that when the backend is down "the field only stops claiming a state". A status that says nothing, or "unavailable", fits that better than one that claims progress.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-drive-checking-backend-down.png
- **Lands in:** `frontend/src/features/settings/components/DriveConnection.tsx:88`
- **Harness ruled out by:** `refresh()` sets `status` to `null` on a connection error (`DriveConnection.tsx:34`), and `stateOf(null)` renders the "checking Drive…" chip.

#### 14. An out-of-range retry number approved with Enter keeps showing what was typed, not the clamped value that was saved
- **Severity:** cosmetic (corrects itself on blur)
- **Owner:** frontend/
- **Flow:**
  1. Settings → Automatic retry → Minutes between retries.
  2. Type `500`.
  3. Press Enter.
- **Observed:** The save sent `{"auto_retry_minutes":120}` and the backend applied it. The box still read `500` (`min=1 max=120`), and Approve disappeared, so the page looked saved at 500. A reload showed `120`. Reproduced with Number of retries `11`, which saved `10`.
- **Expected:** After an approve, the box shows the stored, clamped value, as `mergeApproved` does for the data folder's normalized spelling.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-retry-minutes-500.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/settings/evidence/settings-retry-11-after.png
- **Lands in:** `frontend/src/features/settings/components/AutoRetryField.tsx:33`
- **Harness ruled out by:** The box renders its local `text` state until `onBlur` clears it (`AutoRetryField.tsx:22`, `:40`). Enter approves without blurring.

### Unconfirmed / flaky
- After `setup.mjs --restart backend`, every service answered, but the "Part of FastStudy isn't responding. Restart the app." banner stayed until Dismiss. `serviceHealth.ts` has no path that clears it on recovery. In the packaged app a service probably does not come back on its own, so this may be by design. Left unrated.
- The PDF step of `hb-pipeline/שיעור 4` failed with "Could not convert the summary for printing. Could not find data file /usr/share/pandoc/data/templates/document-metadata.latex". The box's `/usr/bin/pandoc` is 3.1.3, and `backend/assets/templates/pandoc_template.tex:1` uses the `document-metadata.latex` partial that newer pandoc ships. `/tools` still reports `pandoc: ok`. Probably the dev box's pandoc, not the shipped one. The pipeline/edit flows will hit it.
- The wall probes an empty data folder on load and logs a 422 (`POST /settings/data-root/probe`). It renders correctly as "Choose a data folder."; the request is just a wasted round trip.

### Harness gaps
- University presets other than Bar-Ilan (`moodle.huji.ac.il`, Technion, BGU) are not served by the fake site. Picking one probes the real host, which `network.log` records as `downloader-auto REFUSED moodle.huji.ac.il:443`. That makes `hb refused` report escapes for an ordinary preset pick, and the preset can only read "unverified". Nothing left the machine. `hb refused --since 2026-12-01T13:43:35Z` printed 6 escapes: 2 from this preset pick, and 4 `http:443` from the scheme-typo finding above.
- `hb wall` keeps auto's in-memory site and token, so the Downloads page reads "University account connected" with no university stored. The README already says so.
- No harness files edited.

---

## Flow: Course and lecture management
**Driven:** In `hb-mgmt` (English and Hebrew UI) I created lectures with the suggested name and with typed names: a duplicate (`שיעור 1`), one that sanitizes onto an existing name (`שיעור 1:`), a case-only variant (`lecture 2` beside `Lecture 2`), quotes and a slash (`a/b "q"` became `ab q`), the reserved `overview`, `...` (no legal characters) and a name over 80 characters (silently capped). I pressed Enter three times on one create, and it sent one POST. I renamed lectures from the title pencil and with Shift+click in the sidebar: onto an existing name, with illegal characters (the page followed the sanitized name `שיעור 12 מבואסוף`), during a running pipeline (the pencil is disabled, with the tooltip "Can't rename while it's being processed or waiting in line"), and after a step error (the error does not follow the rename, and a new lecture made under the old name starts clean). I added a recitation with the suggested `תרגול 2` and renamed it onto `תרגול 1` (409), onto `recitations` (reserved, 409) and onto a lecture's name (allowed). For courses I created a duplicate, created `hb-mgmt "x"/y` (became `hb-mgmt xy`) and renamed courses: onto an existing name, with sanitized characters, from a recitation page with `.done` set (the page and the marker followed), and during a run (refused with a toast). For liveness I watched a full Run Remaining on `שיעור 1` update the page with no reload, and checked that a lecture created in a second tab appears in the first tab's sidebar. I also renamed a lecture while a second tab had it open, and deleted an open lecture on disk with `hb rm-lecture`. Both tabs end on "has no lecture named". I compared the sidebar order and the "Current lecture" tile with the seeded `שיעור 10` / `שיעור 10 - המשך` pair and the long-named lecture.
**Not covered:** Deleting a course or lecture from the UI. The app has none: no frontend service calls a lecture or course DELETE, and the database has no such route (`database/docs/API.md` lists only `…/done`, `…/files/{name}`, `…/figures` and `…/summary` deletes), so I tested deletion only on disk (`hb rm-lecture`). Case-only collisions (`lecture 2` beside `Lecture 2`, case-only course renames): ext4 makes two folders where NTFS or APFS would refuse, so this Linux box cannot show what the user's machine does. Renaming during a download job or a merged-PDF run: the lock covers both, but I drove neither. The PDF and Drive steps of the run: the pdf step failed, for a reason in the box's environment (see Harness gaps). All tools reported `ok` on `/tools`: backend ffmpeg/pandoc/tectonic, server yt-dlp/curl, auto yt-dlp.

### Confirmed
#### 5. A lecture name with any text after its number sorts above lecture 1 and becomes the course's "Current lecture"
- **Severity:** minor (wrong information shown: the study tile and the sidebar's current ring point at the wrong lecture)
- **Owner:** frontend/ (the rule is documented as deliberate in `frontend/docs/LECTURES.md`, so this may be a product decision)
- **Flow:**
  1. Open `/course/hb-mgmt/overview` on a fresh seed.
  2. Read the sidebar order and the "Current lecture" tile.
  3. Rename `שיעור 1` to `שיעור 1 חדש` with the title pencil.
- **Observed:** At step 2 the sidebar reads `שיעור 10 - המשך`, `שיעור 11 — מבוא ארוך במיוחד…`, `שיעור 1`, `Lecture 2`, `שיעור 10`. The tile reads "Current lecture שיעור 10 - המשך", and the current ring sits on that row, above lecture 1. After step 3, `שיעור 1 חדש` jumps to the top and becomes the current lecture. A lecture titled with its topic after the number (`שיעור 11 — מבוא…`, `שיעור 12 מבואסוף`) is always placed before every numbered one.
- **Expected:** `שיעור 10 - המשך` sorts beside `שיעור 10`, the topic-titled lectures sort by their number, and the "Current lecture" tile names the first unstudied lecture in course order (`שיעור 1`). `CurrentStudy.tsx` documents the tile as "its first lecture or recitation not marked done", which only works when the list order is course order.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/mgmt/evidence/mgmt-start.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/mgmt/evidence/mgmt-course-renamed.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/mgmt/evidence/mgmt-he-dup.png
- **Lands in:** `frontend/src/features/lectures/utils/lectureSort.ts:19`, `frontend/src/features/lectures/utils/nextName.ts:6`
  - `PATTERN = /^(.+?)\s+(\d+)(?:\.(\d+))?$/` only parses a name that ends in its number. `compareLectureNames` then sends every unparsed name to the head (`if (pa) return 1`). `SnapshotProvider.tsx:238` sorts the tree with it, and `studyProgress.ts:16` takes the first undone item as current.
- **Harness ruled out by:** the seed only creates the folders, and the order and the tile come from `sortLectures` plus `trackProgress` in the SPA.

#### 15. Hebrew UI scrambles a Latin course or lecture name inside a "name taken" error
- **Severity:** cosmetic (the sentence reads out of order, but the meaning survives)
- **Owner:** frontend/
- **Flow:**
  1. Switch the UI to עברית.
  2. In `hb-mgmt`, press "+" (Add lecture), type `Lecture 2`, and press Enter.
  3. Shift+click the course title, type `hb-mgmt renamed` (an existing course), and press Enter.
- **Observed:** The text is `כבר קיים קורס או הרצאה בשם "Lecture 2".` with no isolate characters, so the browser's bidi algorithm reorders it on screen. It renders as `Lecture" כבר קיים קורס או הרצאה בשם` / `."2`, and the toast as `hb-mgmt" כבר קיים קורס או הרצאה בשם` / `."renamed`. Toast innerText: `"כבר קיים קורס או הרצאה בשם \"hb-mgmt renamed\"."`. The database's answer is `{"error":"'hb-mgmt' already exists","code":"name_taken","params":{"name":"hb-mgmt"}}`.
- **Expected:** The name stays one run inside the Hebrew sentence. `frontend/docs/I18N.md` says names are wrapped in U+2068/U+2069 isolates, and `serviceErrors.ts:462` defines `isolate` for exactly this case. Only `failedRunSentence` applies it, not `resolveServiceError`, so `name_taken`, `name_reserved` and every other `{name}` / `{lecture}` / `{course}` param render bare.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/mgmt/evidence/mgmt-he-dup.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/mgmt/evidence/mgmt-he-rename-toast.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/mgmt/evidence/mgmt-mutations.jsonl
- **Lands in:** `frontend/src/shared/i18n/serviceErrors.ts:553`, `frontend/src/shared/i18n/serviceErrors.ts:525`
- **Harness ruled out by:** the 409 body is the real database's, and the sentence is built by `resolveServiceError` → `present()`, which never isolates the params.

### Unconfirmed / flaky
- After creating a course with "New course" while a lecture of `hb-mgmt` is open, the sidebar switches to the new empty course but the main pane stays on the `hb-mgmt` lecture. A reload puts the sidebar back on `hb-mgmt`, because the route forces it. LECTURES.md says the create "opens it (remembered too) and shows the course view" and does not say whether the main pane should follow, so this may be intended. Seen once (`mgmt-newcourse-created.png`).
- After `Run Remaining` finished on `שיעור 1`, the Study with AI card showed "Paste the lecture content with Ctrl+V, we already copied it for you." although I never pressed "Open chat" (`mgmt-after-run.png`). I did not check whether anything reached the clipboard, and this is not this flow's feature.
- A refused rename (409 `name_taken` / `name_reserved`) closes the input and loses the typed text, showing a toast. A refused create keeps the input open with the text and the error in place. This is inconsistent, but no doc says rename should keep the text.

### Harness gaps
- The pdf step fails on this box: `[runner] hb-mgmt/שיעור 1 (lecture) step pdf failed: pandoc failed: Could not find data file /usr/share/pandoc/data/templates/document-metadata.latex`. The system pandoc is 3.1.3, older than the template partial that `backend/assets/templates/pandoc_template.tex` needs. Yet backend `/tools` reports `"pandoc":"ok"` and the self-check stops at `transcribe`, so the stack boots "ready" with every PDF export broken. A pandoc version floor in the harness's preflight, or a pdf step in the self-check, would catch this. I changed nothing under `.claude/harness/`.
- The groq `slow` fake delays each call, and a 20 s video is transcribed in 4 chunks, so `"ms":25000` holds a transcribe for about 100 s, not 25 s. The README's `{"groq":{"mode":"slow","ms":20000}}` example reads as a total.

---

## Flow: Downloads
**Driven:** In the `dl` browser session, with `AUTO_RUN=off`, on Downloads → University → `hb-dl`: the New view (first-load banner, sections, checkboxes) and the All view. Expanded the YouTube playlist and ran its "Download all 2" (1 downloaded, 1 already there). Downloaded single rows: the videostream `הקלטה 4 — גרפים`, the sidebar `תרגול 2 - אוהד`, the Zoom `הרצאה מספר 5` (wrong passcode gave "That passcode didn't work. Try another one."; `harness` worked), `/gone/` (`הקלטה 9`, became Unsupported with Download disabled and the tooltip "The downloader can't fetch this file"), `/deny/` twice (both times a `♻️` re-resolve, then a toast "The site refused this file. / auto answered HTTP 403" and Retry ✗) and `/die/` (`♻️ curl cut short (exit 18)`, then the row landed). Ran a materials section's "Download all 7" (6 downloaded, 1 already there; pdf, pptx, png, zip and the 11 MB pdf all landed) and "Download selected" in the New view twice (assignments, unknown rows, auto-skip). Also checked: the "Download again" overwrite confirm; a name containing `"` and `/` (refused with 400 `invalid_request` and a readable toast); a double-click on Download (one POST); `downloadMs` 20 s and 60 s with a reload mid-download (the bar came back with an "elapsed / longest recorded" note and finished live over SSE, with no second reload). `hb refused` printed `no escapes`.
**Not covered:** Two browser tabs on the same row. The Extension and Manual tabs. Auto-run on video arrival (that belongs to the pipeline flow). All tools reported `ok`. I did not check whether a duplicate video PUT under `AUTO_RUN=full` wipes a run's outputs.

### Confirmed
#### 6. "Download all" on a section re-downloads a row whose own download is still running, so two jobs write one lecture
- **Severity:** minor (wasted download and a second video PUT to the same lecture; with auto-run on, it may hit a run that already started)
- **Owner:** frontend/ (the run's target builder has no check for an in-flight job; server/ `/download-section` does not dedupe against running jobs either)
- **Flow:**
  1. Run `curl -s $(hb url site)/control -d '{"downloadMs":60000}'`.
  2. Go to Downloads → University → pick `hb-dl` → All → Unknown.
  3. On `תרגול 1 — חזרה` (section `תרגולים`), press Download.
  4. While its bar is running, press that section's "Download all 1". It stays enabled.
- **Observed:** The section run posts the row as `"disposition":"pending"` and the server starts a second job for the same ref and target. `GET /jobs` shows two running jobs for `Recitation 1`: `0fd6184a running Recitation 1 1796132882869` and `eb373d51 running Recitation 1 1796132894169`. The row then shows two bars. The first run of this (Sidebar `תרגול 2 - אוהד`, after a reload) logged `✅ Uploaded video.mp4 to database (hb-dl/Recitation 2, kind=recitation)` twice (downloader-server.log lines 58 and 67). Reproduced twice, once with a reload in between and once without.
- **Expected:** A target with a download already running on it should not be queued again. It should go as `skipped`, or the section button should be gated like `other-run`. docs/BULK.md §Submit lists only on-disk, unsupported and pipeline-locked as skip reasons, and it does say "Two runs over one row would download it twice", which `bulkGate` prevents between runs but not between a row's own download and a run.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/evidence/dl-side-two-bars.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/evidence/dl-unk-dlall.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/evidence/dl-deny1.png (the Recitation 1 row with its doubled bars), /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/evidence/dl-mutations.jsonl (13:46:10 `/download-item` then 13:46:50 `/download-section`, same ref), /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/logs/downloader-server.log
- **Lands in:** `frontend/src/features/downloads/hooks/useBulkRun.ts:191`, `frontend/src/features/downloads/utils/runStatus.ts:191`
- **Harness ruled out by:** The second job comes from the page's own `POST /download-section` body (`disposition: "pending"`) built at `useBulkRun.ts:191-197`, which never reads the jobs. The fakes only serve bytes.

#### 7. A dead link already marked Unsupported is never auto-skipped by "Download selected", so it stays in New permanently
- **Severity:** minor (the row stays checked in every "Download selected"; the user has to mark it irrelevant by hand)
- **Owner:** frontend/ (it stamps the row `unsupported`, so the server's course-run auto-skip never sees the `link_dead` 422)
- **Flow:**
  1. Go to Downloads → `hb-dl` → All → Unknown, and press Download on `הקלטה 9 — הוסרה` (`/gone/`). It turns Unsupported.
  2. Switch to New and press "Download selected".
  3. When the run ends, `הקלטה 9 — הוסרה` is still listed. `קישור לסילבוס`, which was first probed inside the same run, has been auto-skipped.
  4. Press "Download selected" again. The row is still there.
- **Observed:** The course run posts `שיעור 9 unsupported unsupported` both times. `.skipped.json` holds only the syllabus ref (`len = 1`) after both runs. The summary reads `4 downloaded, 1 failed, 2 unsupported, 2 skipped` and then `0 downloaded, 1 failed, 1 unsupported, 2 skipped`, with `הקלטה 9 — הוסרה … Unsupported` still in New.
- **Expected:** downloader/server/docs/RUNS.md §Auto-skip says a row with `link_dead` "is recorded `unsupported` and its ref is added to the course's skip set". So a known-dead link should leave New the same way one probed inside the run does. Today the outcome depends on whether the user clicked the row first.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/evidence/dl-sel-done.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/evidence/dl-sel2-done.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/dl/evidence/dl-mutations.jsonl
- **Lands in:** `frontend/src/features/downloads/hooks/useBulkRun.ts:180`, `downloader/server/src/runs.js:168`, `downloader/server/src/runs.js:225`
- **Harness ruled out by:** The fake answers `/gone/` 404 as documented, and auto classifies it `link_dead` on the single download. The skip is lost because `useBulkRun.ts:180` pre-decides `unsupported` and `runs.js:168` then skips the row without ever reaching the auto-skip at :225.

### Unconfirmed / flaky
- Not tested: with `AUTO_RUN=full`, the duplicate video PUT from the first finding may queue two pipeline runs, or wipe the transcript or summary of a run the first landing already started.
- Seen, not judged a bug: unnumbered materials (`תרשים עצים`, `דוגמאות קוד`, `נספח גדול`) default to the next free lecture name (`suggestName`, max + 1). A "Download all" therefore created a materials-only `שיעור 9` folder, which the dead `הקלטה 9` row also targets. This follows `nameFromTitle.ts`'s documented fallback, but the user may not expect it.

### Harness gaps
- none

---

## Flow: Pipeline and course overview
**Driven:** In `hb-pipeline`, with `AUTO_RUN=off`, I ran each lecture step alone on `שיעור 1`: Extract Audio, then Transcribe (Groq `slow` 4 s, with the bar and ETA showing live), then Summarize, then Export PDF. I ran Upload to Drive alone on `שיעור 5`, and `drive/ops.jsonl` shows `שיעור 5.pdf` created under `Harness/hb-pipeline`. I ran full "Run Remaining" runs on `שיעור 4` and recitation `תרגול 1` at the same time; both ran side by side. I used "Run these now" on /running to queue 29 lectures, then pulled the queued `שיעור 2` out with a manual Run Remaining (the queue total went from 29 to 28 and the queue drained to 28/28). I re-ran over existing output with the Transcript ↻ and its confirm on `שיעור 3`. I tested auto-run with `AUTO_RUN=full` and a download in `hb-dl`: `run_all starting with 1 queued lecture(s): hb-dl/שיעור 3 (lecture, full)`. I checked the empty lecture `שיעור 6` (every disabled control has its reason tooltip), double-clicked Run Remaining, and opened two tabs on one lecture (the second tab followed Summarizing live). On the course overview I ran Generate Course Overviews, per-slug Generate, the ↻ re-generate confirm, a per-phase re-generate from Analyze, two slugs running at once, and Continue Generating, which skips existing files. Liveness: every lecture-step, queue and overview transition reached the open page by SSE without a reload.
**Not covered:** Anything after a real `summary.pdf` render. The box's pandoc is `/usr/bin/pandoc` 3.1.3, but the backend pins 3.13 (`backend/docs/PDF.md`). Every `pdf` step and every overview `to_pdf` phase fails with `pandoc failed: Could not find data file /usr/share/pandoc/data/templates/document-metadata.latex` (`logs/backend.log`). That is an environment gap, not a bug: `/tools` reports `pandoc: ok` by design, because `lib/tools/CLAUDE.md` says "The version probe is not a version *check*". The sandbox refused to let me install pandoc 3.13. Because of this, Drive after a fresh render, the PDF view, auto-remove and a done overview branch produced by a real run were not driven. I checked the ↻ confirm only on a `topics.pdf` I planted through the database's `PUT /overview/files`.

### Confirmed
#### 8. A failed overview branch's "Generate" overwrites its existing outputs with no confirm
- **Severity:** minor (it overwrites outputs without a confirm and pays for the Gemini analyze call again, when only the PDF phase had failed)
- **Owner:** frontend/
- **Flow:**
  1. Open `/course/hb-pipeline/overview` and click "Generate Course Overviews". Each branch writes `{slug}.txt` and `{slug}.md`, then fails at Export PDF and shows `!`.
  2. On the Exam Hints row, click "Generate".
- **Observed:** No confirm appears. The page sends `POST /courses/hb-pipeline/overview/generate?extractors=exam-hints` with no `skip_existing`, and the answer is `{"status":"started"}`. Both existing files are rewritten: `exam-hints.txt` at 13:58:16.336 and `exam-hints.md` at 13:58:20.402, with a new Gemini call. A second time, Student QA's "Generate" at 14:05:53 rewrote `student-qa.txt` (14:05:53.825) and `student-qa.md` (14:05:58.895).
- **Expected:** `frontend/docs/OVERVIEW.md` says "Explicit overwriting is always per-slug or per-phase and always behind a confirm". The row should either resume from the missing phase, as the header's "Continue Generating" does (`skip_existing=true`; that rewrote nothing when I used it), or confirm which `{slug}.*` files it rebuilds.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline/evidence/pipeline-mutations.jsonl (13:58:16.283Z and 14:05:53.760Z entries), /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline/evidence/pipeline-ov-expand.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline/logs/backend.log (lines 69 and 325)
- **Lands in:** `frontend/src/features/course-overview/components/ExtractorHeader.tsx:62`, `frontend/src/features/course-overview/components/ExtractorHeader.tsx:119`
- **Harness ruled out by:** `handleGenerate` calls `generate([slug])` with no `skipExisting`, and the button is the `!bs.done` branch at line 119, with no confirm on that path.

#### 9. Double-clicking Run Remaining shows a red "Pipeline already running" toast for the run the user just started
- **Severity:** minor (the error toast is wrong: the run started and goes on)
- **Owner:** frontend/
- **Flow:**
  1. Open `/hb-dl/שיעור 2`, a lecture with a video and steps left.
  2. Double-click "Run Remaining".
- **Observed:** Two POSTs go out 5 to 10 ms apart. The first answers `{"status":"started"}` and the second `{"status":"busy"}`. An error toast reads "Pipeline already running" while the lecture shows "Transcribing · step 2 of 5". This reproduced twice (14:03:54.946Z/.956Z and 14:04:31.591Z/.596Z).
- **Expected:** The first click marks the lecture in flight, so the button is disabled before a second click lands. `handleRetryFigures` in the same file already does this with `markStarted`. The user's own double-click should never read as an error.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline/evidence/pipeline-dbl.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline/evidence/pipeline-mutations.jsonl
- **Lands in:** `frontend/src/features/lectures/MainView.tsx:232`, `frontend/src/features/lectures/MainView.tsx:196`
- **Harness ruled out by:** `RunRemainingButton` is disabled only by `inflight`, which comes from the `/status` refetch after SSE. `handleRunRemaining` (and `handleStep`) never calls `markStarted`, so the button stays enabled until that refetch lands. `toastInitResult` turns `busy` into an error toast (`services/toaster.ts:43`).

#### 16. A phase being re-generated shows a done check instead of running in the expanded overview branch
- **Severity:** cosmetic
- **Owner:** frontend/
- **Flow:**
  1. On `/course/hb-pipeline/overview`, expand Pitfalls, which already has `pitfalls.txt` and `pitfalls.md`.
  2. Click the Analyze phase node and confirm "Generating from Analyze step will rebuild: pitfalls.md pitfalls.pdf".
  3. Look at the phase nodes while the row reads "Analyze… · 0:02".
- **Observed:** The nodes read `overview-phase--done|Extract`, `overview-phase--done|Analyze` and `overview-phase|Export PDF`. No node is running while Analyze runs. The DOM timeline for `.overview-phase--running` across Exam Hints' re-run from 14:05:51 to 14:05:56 shows it only on "Export PDF" at 14:05:56.853, for 50 ms. This reproduced on Exam Hints and on Pitfalls.
- **Expected:** The phase in progress shows as running, matching the row's "Analyze…".
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline/evidence/pipeline-ov-second.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/pipeline/evidence/pipeline-ov-pitfalls-mid.png
- **Lands in:** `frontend/src/features/course-overview/components/StepRow.tsx:46`
- **Harness ruled out by:** `const modifier = exists ? ' overview-phase--done' : stepRunning ? ...` checks `exists` first, so a phase whose old file is still on disk can never render as running.

### Unconfirmed / flaky
- In an expanded overview branch whose Export PDF phase failed, that node is disabled with the tooltip "Generate this step first" (`StepRow.tsx:51`). That tooltip is misleading for a step that was tried and failed. The way forward is the header's "Continue Generating", which the tooltip does not mention. This is a wording judgement, not a defect I could pin down.
- `/running` flagged `שיעור 4`'s transcribe as "Taking longer than expected · 0:19 · longest recorded: 1:10" under a forced Groq `slow` 5 s per chunk. It is probably right against the seeded timing samples, so I did not report it.

### Harness gaps
- The box's pandoc is 3.1.3 and the backend needs 3.13, so in this environment every lecture `pdf` step and overview `to_pdf` phase fails `pdf_pandoc_failed`. The self-check's pipeline run (`hb-selfcheck/selfcheck`) hits the same error, which `/status` shows. Any downstream flow (a real Drive upload of a new PDF, PDF view, auto-remove, a done overview branch from a real run) needs pandoc 3.13 on `PATH` or in `FASTSTUDY_BIN_DIR`. I made no harness edits.

---

## Flow: Failure surfacing
**Driven:** In the `fail` browser session, with `AUTO_RUN=off`, I took `hb-fail`'s lectures through these failures and read the lecture page, the toasts (DOM timeline), `/status`, the logs and the disk after each one:
  - Groq `429`, `500` and `empty`, targeted at `שיעור 4`, then Run Remaining and Continue transcription.
  - Gemini `429` (daily), `429min` (auto-retry countdown; `hb retry fire` once still failing and once after recovery, which landed the PDF and the Drive upload), `500`, `invalidkey`, `empty`, and `503` on every model (fallback toasts, then the retry).
  - A `bad` Gemini key typed into Settings and approved.
  - The site set to `blocked`, then `invalidtoken`, while loading `hb-dl`'s recordings (Downloads → University → pick course → Try again).
  - `hb lock` on `summary.pdf`: Export PDF, the lecture rename (`423 folder_in_use`), and an editor save with `summary.md` locked and then with only the PDF locked.
  - `hb rm-lecture` on `שיעור 4` during a slow transcribe.
  - `hb kill backend` and `hb kill database` during a slow transcribe, followed by `setup.mjs --restart` of each.
  - Drive disconnected in Settings, then Run Remaining up to the Drive step.
  - Liveness on `/running` and on the lecture page during runs.
**Not covered:** These were left out:
  - Groq's run-scoped `groq_rate_limit_blocked`, which needs one run spanning several lectures; "Run these now" would have queued 29 lectures across every course.
  - Gemini `504` and `reset`.
  - The overview and assignment failure paths.
  - The launcher's `services.onStopped` banner: `hb` sessions carry no launcher bridge.
  - The first PDF export with the system pandoc: it failed for an environment reason (see Harness gaps), so every PDF step after it ran with pandoc 3.13 on the backend's PATH.

### Confirmed
#### 10. A service that dies mid-run leaves the step spinning "Transcribing" with no banner, after the backend has already recorded the failure
- **Severity:** minor (the user sees a wrong "in progress" state and no hint that a service is down until the service comes back; packaged, the launcher's `onStopped` push would at least raise the banner)
- **Owner:** frontend/
- **Flow:**
  1. `curl -s $(hb url providers)/control -d '{"groq":{"mode":"slow","ms":8000,"match":"hb-fail/שיעור 4"}}'`
  2. Open `/hb-fail/שיעור 4` and click Run Remaining.
  3. 4 s later, run `hb kill database`.
  4. Watch the page for 45 s, then run `setup.mjs --restart database`.
- **Observed:** About 30 s after the kill, the backend recorded the step as failed. Its log reads `[runner] hb-fail/שיעור 4 (lecture) step transcribe failed: HTTPConnectionPool(host='127.0.0.1', port=37347): Max retries exceeded … Connection refused`, and `GET /status` holds `"code":"storage_error"` with `in_flight: []`. The page still showed `Transcribing · step 2 of 5`, the spinner and `Taking longer than expected · 0:50 · longest recorded: 1:10`, and no `.service-banner` ever mounted. The DOM timeline for `.service-banner` reads `0× absent` throughout. Meanwhile the browser log shows `failed GET http://localhost:37347/events net::ERR_CONNECTION_REFUSED` every 3 s. Only once the database was back did the reconnect's `open` refetch `/status` and show `Last error: FastStudy couldn't reach your files. Try again.` I reproduced this twice with the database. `hb kill backend` mid-run gives the same frozen "Transcribing" row and no banner for 60 s. In that case no request reaches the backend at all, because the page waits for the database's notify. After the backend restarts, the interrupted run just disappears: the step reads as never run, and no error is recorded.
- **Expected:** `frontend/docs/SERVICES.md` says a connection failure is reported to `serviceHealth.ts` and shows `ServiceBanner`. The brief requires "never a spinner that never ends." An `EventSource` that cannot connect should count as such a failure.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/fail/evidence/fail-l4-db-killed-43s.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/fail/evidence/fail-l4-db-killed-repro.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/fail/evidence/fail-l4-db-restarted.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/fail/evidence/fail-l4-backend-killed-40s.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/fail/logs/backend.log, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/fail/logs/browser-fail.log
- **Lands in:**
  - `frontend/src/services/events.ts:57`: the shared `EventSource` listens only for `notify` and `open`. It has no `error` listener, so a stream that cannot connect never calls `reportConnectionError()`.
  - `frontend/src/services/serviceHealth.ts:22`: the only report path, which fires only from `http.ts`/`database.ts` request failures.
- **Harness ruled out by:** `hb kill` ends the real service process group. The symptom comes from `events.ts:57-59`, which registers no `onerror`, and from the runner row depending solely on that stream for its refetch.

### Unconfirmed / flaky
- Groq's 429 carries `retry_after_seconds: 750.0` (Groq's text: "Please try again in 12m30s"). The row reads `Groq's rate limit was reached. Try again in a few minutes.` because the `groq_rate_limited` catalog row (`frontend/src/shared/i18n/serviceErrors.ts:84`) ignores the param. I saw this once and did not re-run it, so it is not a confirmed finding. It may also be an intentional wording choice.
- When a backend restart drops an in-flight run, nothing records it, and the lecture reads as never run (`/status` `errors: {}`). This may be by design, since `backend/docs/PIPELINE.md` says retries and timers are memory-only, but nothing tells the user their run was lost.
- Gemini `503` on every model ends with `The model Gemini 4 Hydrogen is under high demand` after all three models failed. `backend/docs/PIPELINE.md` documents this (the original error naming the main model is re-raised), so it is not a finding.

### Harness gaps
- The system pandoc here is 3.1.3, while the shipped and CI version is 3.13. `backend/assets/templates/pandoc_template.tex:1` calls `$document-metadata.latex()$`, which 3.1.3 lacks, so every PDF step failed with `pdf_pandoc_failed` `Could not find data file /usr/share/pandoc/data/templates/document-metadata.latex`. Meanwhile `/tools` reported `"pandoc":"ok"`. I worked around it without editing the harness: I downloaded pandoc 3.13 into `work/pandoc/` and ran `setup.mjs --restart backend PATH=…/pandoc-3.13/bin:$PATH`. `setup.mjs` could check the pandoc version, or install 3.13 as `.github/actions/harness-setup` does.
- `hb lock <glob> --browser fail` stored `--browser` and `fail` as two more globs in `locks.json`, even though the README says `--browser TAG` may follow any command. `lock` should strip the flag, or refuse it. I did not fix this.
- `hb` browser sessions have no launcher bridge, so the packaged `services.onStopped` banner path cannot be driven from a flow. Only specs can, with `launcherBridge: true`.
- A Bash PreToolUse hook rejected a command whose selector text contained `&` (`text=Save & update PDF`), reading it as backgrounding. I worked around it with `button.btn--primary`.

---

## Flow: Editor and PDF
**Driven:** In `hb-edit`, through the `edit` browser session (English and Hebrew UI). I opened the editor from the lecture page's "Edit summary" and by deep link. I edited and saved `שיעור 1`, `שיעור 2` and `Lecture 3`. I created a recitation `תרגול "1" / א` (sanitized to `תרגול 1  א`) and edited and saved it through the UI too. Each Save rendered a PDF, which I read back with PyMuPDF to check the Hebrew RTL output: headings, a list, `$…$` and `$$…$$` math, a table, a `::: definition` callout, a Python fence, `Big-O בפייתון`, English in parentheses, `3.5%`, `ש"ח`, and LaTeX specials (`% # _ & {} ~ ^ \`, an unbalanced `$\frac{1}{$`, `\foobarbaz{x}`). All rendered correctly or were escaped. Other paths:
  - Restore original, including during an in-flight summarize.
  - A disk conflict from another writer (`PUT …/summary`), resolved both ways ("Keep my edits", "Load new version").
  - Two tabs on one lecture. Tab B took tab A's save and showed "Updating PDF…" live, over SSE.
  - A reload mid-render of a 50-page summary: the spinner survived and the new PDF landed with no manual refresh.
  - PDF scroll position kept across a re-render (page 26/50 stayed 26/51).
  - Zoom limits, the pop-out (`popup 200 …/summary.pdf application/pdf`), a double-click on Save (one PUT, one run).
  - A blank buffer ("The summary is empty" tooltip). A comment-only summary failed truthfully: "The PDF could not be created." with xdvipdfmx's text.
  - `hb lock` on `summary.pdf` and on `summary.md`, which surfaced the right errors ("\"summary.pdf\" is open in another program. Close it and try again.") and cleared on unlock.
  - `hb rm-lecture` with the editor open and dirty, which led to the route miss. `hb kill database`, then restart: the editor recovered.
  - The editor for a lecture with no `summary.md`, and for a missing lecture (`"hb-edit" has no lecture named "nope".`).
  - Disabled-control tooltips on the lecture page's Export PDF, Upload to Drive and Open chat.
**Not covered:**
  - Rendering on this box's own pandoc. It is 3.1.3, below the pinned 3.13. `/tools` still reports `"pandoc":"ok"`, and the first Save failed with `pandoc failed: Could not find data file /usr/share/pandoc/data/templates/document-metadata.latex`. This is an environment gap, not reported as a bug. I restarted `backend` with a pinned pandoc 3.13 binary first on PATH and did every later render on that.
  - Summary figures (`SUMMARY_FIGURES` stays off).
  - Assignment-doc editing (`hb-assign`, not this flow's course).
  - Drive upload of the rendered PDF (the pipeline flow's).
  - A failed summary *load* card. Killing the database fails the whole route ("Courses failed to load."), so the editor's own `.edit-load-error` state was never reached.

### Confirmed
#### 11. "Save & update PDF" is disabled with no tooltip while the disk-conflict banner is up
- **Severity:** minor (breaks the root CLAUDE.md "Disabled controls" rule. The banner above explains the situation, but the button itself says nothing)
- **Owner:** frontend/
- **Flow:**
  1. Open `/hb-edit/Lecture 3/edit` and type a word into the markdown pane.
  2. From another writer, change the file: `curl -X PUT --data-binary @new.md "$DB/courses/hb-edit/lectures/Lecture%203/summary"`.
  3. The amber banner "This summary changed in another window or was regenerated…" appears.
  4. Hover "Save & update PDF".
- **Observed:** The button is disabled and no tooltip opens. Probe result: `{"banner":1,"dis":true,"tips":[]}`. This reproduced twice, on `שיעור 2` and on `Lecture 3`. For comparison, the same hover on a clean, up-to-date buffer gives `{"dis":true,"tips":["Already up to date"]}`. The same gap holds while `loading` is true. I did not see that state held long enough to hover (see Unconfirmed).
- **Expected:** The root CLAUDE.md §Disabled controls says every disabled button carries a tooltip saying why. `frontend/docs/EDITOR.md` §Changes from elsewhere says Save "is disabled until one is picked", so the tooltip should say to load the new version or keep the edits first.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/edit/evidence/edit-conflict-hover.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/edit/evidence/edit-conflict2-hover.png
- **Lands in:** `frontend/src/features/lectures/utils/summaryBuffer.ts:49`, `frontend/src/features/lectures/DocEditor.tsx:261`. `updatePdfDisabled` (line 42) counts `diskConflict` and `loading`, but `updatePdfReason` takes neither, so it returns `null` and the `Tooltip` gets `content={undefined}`.
- **Harness ruled out by:** The conflict comes from the database's real `PUT …/summary` plus its own notify, the same path another window's save takes. The missing tooltip is `updatePdfReason` returning `null` for `{inflight:false, generating:false, blank:false, canUpdate:true}`.

### Unconfirmed / flaky
- `Restore original` stays enabled (tooltip "Discard all edits") while another step holds the lecture: `{"save":{"dis":true,"tips":["Step already running"]},"restore":{"dis":false,…}}` during a slowed summarize. Pressing it rewrote `summary.md` mid-run (`DELETE …/Lecture%203/summary → 204`), and the summarize then overwrote it 16 s later. I saw no data loss, because the run replaces the text anyway. The gate is inconsistent with Save's `inflight` gate (`DocEditor.tsx`, the Restore `disabled={!hasOriginal || generating || loading}`). Whether that matters is a product call.
- The same no-tooltip gap probably applies while `loading` is true. That covers the failed-load state, which EDITOR.md says "keeps `loading` true" indefinitely. I could not reach that state, so I never saw it.
- The editor shows a mostly-Hebrew line that starts with a Latin word (`- Python list הוא מבנה נתונים דינמי.`) left-to-right (per-line `dir="auto"`). The PDF sets the same line right-to-left. EDITOR.md documents this for titles, so this is noted, not reported.
- `/tools` reports `"pandoc":"ok"` for pandoc 3.1.3, which cannot render (`text_direction.lua` requires 3.13). The packaged app bundles the pinned version, so only a dev machine would see this. Owner: `lib/tools/` (the probe checks only that `--version` exits 0).

### Harness gaps
- The harness does not ensure pandoc ≥ 3.13 on the box. Here `/usr/bin/pandoc` is 3.1.3, so every PDF render fails, and the self-check never renders a PDF to catch it. I worked around it by copying a pandoc 3.13 binary another flow had downloaded into `work/bin/` and running `setup.mjs --restart backend PATH=<work/bin>:$PATH`. No harness files were edited.
- `hb` commands whose arguments contain `&` are refused by the repo's PreToolUse hook as a backgrounded harness command, for example a selector `text=Save & update PDF`. Use `.edit-toolbar-actions .btn--primary` instead.

---

## Flow: Search, materials, other links, navigation
**Driven:** I ran AUTO_RUN=off and probed the tools first (backend ffmpeg/pandoc/tectonic ok, server yt-dlp/curl ok, auto yt-dlp ok).
- **Search:** I searched `hb-nav` from the course chip with Hebrew, regex characters (`O(n`, `[`), `·`, extra whitespace and one letter. I tried the Whole word and Lectures toggles, the paging and "Show N more" counts, and opened a hit's PDF from the header. I checked the disabled "no PDF" header and its tooltip, and confirmed that a summary landing elsewhere shows up when the page is next visited.
- **Materials:** I used `hb add-material` while the lecture was open, with a quote/hash/question-mark name, `.txt` and an unsupported `.xyz`. The chips appeared live, and the disabled switch shows the tooltip "Gemini can't read this file type". I opened each material, toggled attach (the Summary chip updates), deleted through the confirm, and repeated toggle and delete across two tabs.
- **Links:** Open PDF, Open in Drive (fake `/drive/view`), Open in full screen, Edit summary, and the overview's Current lecture tile. Every popup returned 200.
- **Deep links:** missing lecture, `?kind=recitation` on a lecture, missing course overview, missing assignment, the merged pages, `/:course` alone, a trailing slash, `%20`, `/running`, and unknown 4-segment paths. All gave a NotFoundPanel or a redirect to `/`.
- **Renames and history:** I renamed a lecture to names with `"`, `#`, `?`, `%` and a literal `%20`. Reload, deep link, back/forward and the file links all survived (`"` and `?` were stripped, as the database rule says).
- **Liveness and reloads:** I reloaded mid-Summarize (state kept, it finished live without a reload), switched courses in the sidebar, marked Done in one tab and saw it in another, and ran `hb rm-lecture` on the open lecture (NotFoundPanel shown live).

The stack was rebooted mid-sweep, so everything below was reproduced again on the new stack.

**Not covered:**
- The PDF step cannot succeed on this box: system pandoc 3.1.3 lacks the `document-metadata.latex` partial that the 3.13-based template uses (see Harness gaps). So "no PDF" → enabled search header liveness after an Export PDF was not observed.
- Recitation and assignment search filters: `hb-nav` has no recitations.

### Confirmed
#### 12. Deleting a material does not update the same lecture open in another window/tab
- **Severity:** minor (another open window shows a deleted material until some later notify or reload; the window that deleted refreshes itself)
- **Owner:** frontend/ (a raw `DELETE …/files/{name}` broadcasts nothing by design, so the caller must notify)
- **Flow:**
  1. `hb add-material hb-nav 'שיעור 1' --filename second.pdf`
  2. Open `/hb-nav/שיעור 1` in two tabs.
  3. In tab A, press the trash icon on `second.pdf` and confirm Yes.
  4. Wait 6 s and look at tab B's Materials.
- **Observed:**
  - Tab B still lists `material.pdf`, `second.pdf` 6 s after the delete. Before the delete it read "\nmaterial.pdf\nsecond.pdf"; after, still "\nmaterial.pdf\nsecond.pdf".
  - On disk only `material.pdf` remains. The mutation is `{"method":"DELETE","url":"…/courses/hb-nav/lectures/שיעור 1/files/material.2.pdf","status":204}`, and no `POST /notify` follows it.
  - Reproduced twice. In contrast, the attach toggle (PATCH `/materials/…`, which tags `tree`) flipped tab B's switch from true to false within 2.5 s, and so did Done.
- **Expected:** `database/docs/EVENTS.md` says the raw file writes and deletes "broadcast nothing … Their caller … sends its own `tree` notify once its writes are done". The frontend is the caller here and only calls `refreshCourses()` locally, so the delete should reach every open view the way the toggle does.
- **Evidence:** /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/nav/evidence/nav-tab2-stale-material.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/nav/evidence/nav-tab1-after-delete.png, /tmp/claude-0/-home-user-fast-study/d7c19490-0317-5111-a7f1-ccfdc9a56815/scratchpad/hunt/nav/evidence/nav-mutations.jsonl
- **Lands in:** `frontend/src/features/lectures/MainView.tsx:262`, `frontend/src/services/database.ts:42`, `database/database_main.py:533`
- **Harness ruled out by:** the delete is the SPA's own request to the real database route (`delete_file_endpoint` returns 204 with no `broadcast_notify`), and no fake is on that path.

### Unconfirmed / flaky
- Back/forward to `/search` restores the course chip but drops the typed query and its results. The docs promise only the course, so this may be intended.
- With the Lectures toggle off in a course with no recitations, search says "Nothing matched this search" rather than saying no kind is selected. It reads oddly but is not documented either way.
- Not a bug: `docs/ARCHITECTURE.md`'s route table omits `/course/:course/merged/new` and `/course/:course/assignment/:assignment`, which both resolve in the app.

### Harness gaps
- The PDF step fails on this box with `[runner] hb-nav/שיעור 2 (lecture) step pdf failed: pandoc failed: Could not find data file /usr/share/pandoc/data/templates/document-metadata.latex`, reproduced twice (logs/backend.log).
  - The cause is that system `/usr/bin/pandoc` is 3.1.3 while the template expects 3.13 (`delivery/docs/RELEASE.md`). `/tools` still reports `"pandoc":"ok"` because the probe checks only that the binary runs.
  - The harness gives dev no pinned pandoc, so every flow that needs a fresh `summary.pdf` fails on this box. I did not fix it.

---

## What's left to hunt

- **PDF-dependent flows on a pandoc 3.13 stack.** Pipeline's overview `to_pdf` and done branches from a real run, auto-remove after a real upload, and Nav's search-header liveness after Export PDF all need a renderable PDF. The harness should put pandoc 3.13 on the backend's PATH, and the self-check should render one PDF so the gap fails a boot instead of every flow. The `/tools` probe reporting `pandoc: ok` for an unusable 3.1.3 is a candidate `lib/tools/` finding (Editor and PDF → Unconfirmed).
- **Nav re-run.** Run it on a fresh stack with nothing else left over: the recitation and assignment search filters (seed a recitation in `hb-nav`), the long-name, slash-name and double-click edges, and a longer pass at two tabs and back/forward.
- **Non-Bar-Ilan university presets.** Have the fake site serve `moodle.huji.ac.il` (and Technion and BGU) so a preset pick can be verified and stops showing up in `hb refused`.
- **Service recovery.** The "Part of FastStudy isn't responding" banner that never clears (Settings → Unconfirmed), together with findings 1, 10 and 13, makes "a service comes back" a theme worth one focused pass: kill and restart each service under each page.
- **Cross-window notify gaps.** Finding 12 shows that a raw database file delete does not tell other windows. Other raw `…/files/{name}` writes and deletes the SPA makes (figures, summary delete) probably have the same caller-must-notify gap, and nobody drove them across two tabs.
- **Course and lecture deletion from the UI.** The app has none (Management → Not covered). That is a product question, not a hunt.
