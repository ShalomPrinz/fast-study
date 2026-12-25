# Downloads page

`/downloads` — connect the university account (the site chosen in [SETTINGS.md](SETTINGS.md)), keep each
course's source URL, then discover and download recordings into the same `DATA_ROOT` courses the pipeline uses. Discovery and auth go to the
auto-downloader (:3053), downloads and bulk runs to the downloader server (:3052); their clients and
error classes are in [SERVICES.md](SERVICES.md). A download's progress is [JOBS.md](JOBS.md), a
section's "Download all" is [BULK.md](BULK.md).

## Layout

The header is the compact `PageHeader` (`tabbed`; 123px), frozen while `.page-body` scrolls. Row 1 is a fixed-height
bar: the "Downloads" title and, at the end, the account chip. Row 2 is the page tabs (`DownloadsTabs`: "University
site", "Browser extension", "Link or file"), each an icon, a label and a tooltip saying what it is for (Browser extension also wears an amber "Set up" badge until the extension has connected, [EXTENSION.md](EXTENSION.md)), underlined in
the accent when selected; they sit on the header's bottom border (no bottom padding, the 2px underline overlaps the 1px
line). The row's position never changes between tabs (the chip keeps row 1's height). `AccountStatus` stays mounted on
every tab so its account read always runs, and is `visibility: hidden` off University. No tab chosen yet shows only the
body spinner. The body is keyed by tab, so each opens at its top. Extension is `ExtensionTab` (the setup guide with the browser switch, folded once the extension has connected, then the extension downloads; [EXTENSION.md](EXTENSION.md)), Manual is `ManualDownload` (below).

`useDownloadsTab` picks the tab through the pure `defaultTab`: a valid stored choice
(`fastStudyDownloadsTab`, written only on a click), else University when the account is connected and
Extension when signed out or the account read failed. Only with no valid stored choice does the page wait
for the first account answer (`AuthStatusContext`'s `settled`: a pushed frame, or `AccountStatus`'s
one-shot read finishing or failing — it is mounted on every tab, so that read always runs); meanwhile the
body is a spinner and no tab is selected. That default is then fixed for the app session, so a later
sign-out or a return to the page never moves it.

The University toolbar (`CourseSourceBar`, only while University is chosen) sits on the page background just under the tab line, in a frozen strip above the scrolling body (`.downloads-toolbar`, 20px 56px, bottom border), and is start-aligned: an "All courses" button
(only while a course is chosen; it closes the open course and clears the box, returning the body to its no-course state), the
box under a visible "Course" label, a pencil ("Edit source URL"; always shown, disabled with a "Choose a course first" hint until
a course is picked), "+ Add course", and at the end the loaded course's item count ("23 items"; none while loading or failed). The box
is the shared `Combobox` in pick-only mode (`onPick`; typed text filters and reverts to the picked name on blur,
so it never creates) over every course. Picking loads at once (`discover`); a course with no source
is still pickable: it opens the Moodle picker (`EditSourcePanel`) at once, one `/courses` fetch per open, and
if cancelled leaves a "No source URL yet" note instead of recordings (the pencil reopens it); a pick made while
discovery is barred (account disconnected, Moodle lock busy) closes the open recordings, shows the reason
as a note, and loads when the bar lifts (held by course name, so it loads the source URL current then; a
cleared one loads nothing). Saving a source on the picked course loads it the same way. A discovery that
fails leaves the box on the picked course, which the inline error below names. An unconfigured
site is the nudge, not a note (it reads as disconnected too). The body then holds
the nudge, the `.source-list-failed` danger note when `courseLoadNotice` says the load failed, the
source-less note, the barred-pick note and, in turn, its `.recordings-panel` skeleton (loading), its `.recordings-error` (failed) or its `.recordings-panel` (loaded). The 880px measure
fits a recording's second line: kind toggle, name input and action side by side.

The filter row (`ScopeControls`) is a second frozen strip under the toolbar (`.downloads-controls-strip`, full width, the
same gutter, bottom border): `DownloadsView` renders it empty outside the scroller and `RecordingsPanel` (or
`RecordingsSkeleton`) portals the row into it, so the row's state stays with the panel. Empty, it takes no space; behind
the add/edit panel it is hidden. The `.recordings-panel` card holds only the New or All list.

With no course chosen (and nothing loading or failed) the body ends in `CourseHome` (`course-home/`): the heading
"Pick a course to see its recordings", a filter input (case-insensitive name contains, one line when nothing
matches) beside "+ Add course", then a three-column grid of course cards, courses with a source first (name,
lecture and recitation counts), source-less ones after as dashed "No Moodle source yet / Set source →" cards.
A card is a real button calling `pickCourse`, so it behaves exactly like the combobox; only that click can reach
Moodle: rendering and filtering call no Moodle or downloader service, and the counts are the local course tree's
(`Course.lectures` / `recitations`, what is on disk), never a Moodle number. No courses is an empty state with "+ Add course"; loading is a `sk-shape` grid;
a failed first load (no courses yet) shows only the `.source-list-failed` note, and a failed refresh keeps the last list.

A recording is a one-line (~56 px) card: title with its date right after it (`dir="auto"`, muted), a target chip
(`Lecture · <name>`, pencil; the typed name shows) and the action — Download, the primary button, on a row not yet downloaded. Clicking the
chip unfolds `Save as`, the kind toggle, the name and `Done` as a second line under an accent edge; a lock folds it. States are tints: accent
while downloading (the title line reads `Downloading · 62% · 1:05 left` from the job's timing stats, with a per-row Cancel; a stalled job's
note stays beneath), `--ok` once the target is in the course (a green `In course · <lecture>` chip linking to the lecture that holds the video (`sourceHolder`, which can differ from the suggested name) — `In <lecture>` on
a material row — a pencil to retarget, and an icon-only `Download again`, always visible so it is keyboard- and touch-reachable, routed into
the overwrite confirm; on a material it just appends), faded for `unsupported`.
The chip is disabled from Download until the job ends (`pending`, running, or a clip retry in flight), since the kind and name pick the target the bars are scoped to; it shows a not-allowed cursor and a "Can't change while downloading" tooltip; a card only queued by a bulk run stays editable.
A section's or playlist's heading adds `· N in course` to its item count when some are (`rows/rowDone.ts`: stored by source or under the suggested name, as New's done test).

## Course sources

The pencil's `EditSourcePanel` and "+ Add course"'s `AddCoursePanel` are their own routes, `/downloads/edit-source/:course`
and `/downloads/add-course`, nested under `/downloads` so `DownloadsView` stays mounted: the loaded course, row
edits, locks and the box keep their state. On a panel route the header stays, and the course bar with it on the University tab only; the body is
only the panel (`.source-panel-page--add|--edit`, opening at the top); the recordings
body stays mounted but `hidden`, and its scroll offset is saved and restored on return. A panel opened
in-app carries `state.fromDownloads`; cancel, a tab click, a bar pick, a successful add and the
browser's back all pop to the entry it was opened from, so no duplicate `/downloads` is left (a cold-opened
panel URL replaces to `/downloads`). A successful add then picks the new course in the box, loading it when it has a source
(`addedCoursePick`); an edit's save closes the panel, then reloads as below. While the edit route is
active its `:course` names the box (`boxCourse`), so a Forward or cold open onto another course's edit
route never saves under a mismatched box. Picking a course with a source on a panel route closes it; picking
a source-less one switches to that course's edit route.

A course's source is the course page URL (`…/course/view.php?id=N`) — what picking a course and auto's
`/list` read. `CoursePicker` sets it: the pencil and a source-less pick (`EditSourcePanel`) and "+ Add course"
(`AddCoursePanel`) open it on its own route, replacing the body. With a saved source the picker leads with the paste input,
URL selected, above the list that marks the matching course current; "+ Add course" opens on the list. It fetches auto's `GET /courses?lang=<UI locale>` once per open
(`useEnrolledCourses`, through the Moodle lock with `{ wait: true }`, one request even across StrictMode's
remount — the site walls a second call seconds after the first) and lists current courses, then the `past`
ones (hidden or ended) behind "Show past courses". Each row is the name in that language plus the course
`code`, when Moodle has one, as a muted `.chip` before it — picker-only, never prefilled or saved. Each list is a
grid whose rows are subgrids, so names align in a column after its widest chip; a code over `CODE_COLUMN_CAP` (16 chars, `codeOverCap`)
sets no column width and its name just follows its chip. Names stay
in the open-time language: a mounted picker holds the locale (`useLocaleHold`, a module store, no provider),
which disables the sidebar's `LanguageSwitcher` under a "close the course list" hint. `pickerView` opens it straight on the paste input when the account is known to be
not connected (with the Load-recordings hint), when the list is `available: false` (the site closes it to
the Moodle app) or empty, or after a failed fetch, which first gets the page's usual word: the reconnect
hint, the block toast, or the service's reason. While the list loads the picker shows skeleton rows (the real `.course-picker-item` box, `sk-shape` bars, no visible text beyond a visually-hidden label) and the page header runs its loadbar (`useReportPickerLoading` / `usePickerLoading`, a module store, no provider).

A picked course saves its `url` unchecked — Moodle built it. A pasted one is checked first with `POST
/courses/check` (`useCourseUrlCheck`); any refusal — not a course page, off the site, not accessible,
reconnect, blocked, busy — shows its reason under the input (`CourseCheckFailure`, `.course-check-failure`)
with "Save anyway" (saves unchecked) and "Edit". An empty paste saves with no check: it clears the source.
`needsCheck` is that one rule. In the add form, a picked course prefills the name (editable) and fixes the
URL (`addFormDraft`); a typed URL is checked on Create the same way. A URL saved anyway that `/list` then
refuses reads as the service's reason on picking the course — `invalid_request` with `field: courseUrl` has its
own branch in the catalog row, so it never reads as the bare generic line.

## Manual download

The Manual tab (`ManualDownload`), always open: paste a video link, type a course
(the existing ones are suggestions; any other name is created first),
kind and name, and `POST /download-url` queues it. auto decides the route: a link on the configured
Moodle site's origin is proxied through auto under the Moodle lock (below), any other runs yt-dlp; both
fetch with no session or cookies, so the link must open without signing in. The name is `suggestName`'s next free one, also skipping names
this session's manual downloads already claimed (`suggestManualName`), since an in-flight one is not in
the tree yet; replacing a stored video confirms first. The link is never cleared for the user, whether
the download starts, lands or fails. Its jobs are [JOBS.md](JOBS.md) §Manual jobs.
The whole draft (link, course, kind, name) is a module store, so it survives leaving the page but not an app restart.
The course field is the shared `Combobox`, an in-app ARIA combobox rather than a `<datalist>`, whose Chromium popup
can't be styled or made to list everything: unedited since it opened it lists every course, after an edit
only those containing the text (`filterOptions`); arrows move, Enter or a click picks, Escape closes.
The name field is the same `Combobox` over the course's existing items of the chosen kind (both kinds in a lectures-only
course), so an existing one can be picked or any new name typed; a new course has none.
The form is a two-column grid in reading order: link and course a full row each, kind beside name, then
the wide Download button centred; its text and controls are one type step above the page's other forms.

A light segmented switch above the source row (`Link | File from computer`, `ManualFileSource`) swaps only that
row; the choice is remembered in `localStorage` (`manualSource.ts`, Link by default) and the link warning shows in
Link mode only. File mode is a dashed drop zone ("Drop the lecture video or audio and its material files here, or Choose files") that lists each chosen
file with its size and a remove ✕, beside "Add more files"; the chosen `File`s (`files`) live in the same draft store as the link.
The whole tab body is a drop target (accent-dashed veil while dragging). `addToSelection` takes every source (a video or audio by the shared `lib/materials` list, `shared/utils/sources.ts`; a source is never refused or sent as a material, even before the supported set is read) plus
any other file whose type is in the app's supported-materials set (`pickableExtensions`: the set once read, else anything and the database decides); an unsupported type toasts and is skipped.
More than one source in the selection (`hasManySources`) shows a warning box and disables every import button with the reason as tooltip ("Pick only one video or audio file").
An audio is copied or moved under the same Copy and Move as any file, to the audio routes (`sourceMedia`); only a video moves under **Move video**. Copy and
Move apply to every file and replace Download in File mode, starting one import per file ([JOBS.md](JOBS.md) §Manual
jobs), under a muted hint that Copy keeps the originals and Move takes them out of their folders. With a video plus
at least one other file a third button, **Move video**, moves the video and copies the rest (`ImportAction`, `modeFor`). Each is disabled
with its reason as tooltip: Move and Move video say "Moving needs the desktop app" in a plain browser, where a `File` has no path to move;
Copy there uploads the bytes. A running import into the same lecture (same course and kind, names casefolded and trimmed) disables
all of them and Download with "An import into this lecture is already running"; a finished video import counts as holding a video until
the course tree next refreshes (then the tree is the truth), so a video import triggers the overwrite confirm (`importsInto`) and a
material-only one never does. Course, kind, name and the overwrite confirm are
the link form's. A disabled Download (or Copy / Move / Move video) also shows its reason as a muted line under the button, beside the tooltip.
When a chosen file's path (desktop app only; a plain browser has none) is inside the data folder (`settings.dataRoot`; `dataFolder.ts`'s `isInsideDataRoot`: Windows case and separators, trailing separators, a sibling like `D:\Data2` excluded), a centred note under the buttons says moving or copying between lectures by hand isn't recommended. It is a note, not a block, and covers the .mp4 and Copy and Move alike.

A discovery item may carry `unsupported: {code, params}` (a Moodle material whose type the app can't store). Its row renders greyed with a disabled Download whose tooltip and a note are the catalog sentence for the code; the New view gives it a disabled, unticked box and leaves it out of select-all and the queue, and a section's "Download all" skips it. A target built from one carries `unsupported`, so the server records it `unsupported` without downloading, even in a course run. A 422 on a single download stamps the error's code and params onto the item as `unsupported` (`resolveMedia`'s third argument), so a material row it condemns greys the same way and is never selected or retried; a run target the server recorded `unsupported` stamps the same code and params onto its item mid-run (`useBulkRun` passes them to `resolveMedia`), and its row shows them too (`useUnsupportedTarget` over `SectionRunsContext`, keyed course + ref).

## Auth

The Downloads header mounts `AccountStatus compact`: one chip ("Connected" with a green dot, or the warn/danger/checking
tones in the same spot) that opens an `OverflowMenu` of what the state offers today: Disconnect, Connect or Reconnect,
and the unverified state's verify button. Every confirm and the Moodle-lock disabling still apply, and a disabled item
carries its why as a tooltip (`OverflowAction.disabled`). Settings and the init wall render the full chip and buttons.

`AuthStatusProvider` sits in `Layout` so the header chip and every course row read one state: the
auto-downloader's `GET /auth/events` stream (`subscribeAuth`, the current state on subscribe and on every
change), opened on mount. It never toasts, so a route with no account control never reports the service
as down. The stream cannot say "no university configured" (it reads as idle), so `AccountStatus` also
asks `/auth/status` once per mount (`refresh`), and the provider adds `unconfigured` while the pushed
phase is idle. `status: null` is "unknown", never "not connected": the chip reads "Checking…" with no button, and
"Can't reach the downloader" once it has stayed unknown 10 s (`useUnreachable`); a real status replaces either at once, a
later loss restarts the 10 s. A dropped stream returns the status to unknown; the native
reconnect's first frame refills it and the reopen re-runs `refresh` to bring `unconfigured` back. There is no manual
retry; a stream closed for good (non-200, wrong MIME) stays on "Can't reach" until reload.

A frame's `zoomCaptcha` (absent reads false) is a zoom download waiting on a captcha in the on-screen
Chrome window, and `challenge.captcha` the university site's challenge window doing the same.
`CaptchaBanner`, in `Layout` atop the content column so it follows every route without covering the
sidebar, shows while either is true (`captchaWait`, which names the site when both are) and hides on the
frame that clears them. While shown it publishes its measured height as `--captcha-banner-h` on `:root`,
which `toaster.css` adds as a top margin to top toast containers so a toast never covers it. Its "Show captcha window" button calls `POST /window/show` (`showWindow`) to raise
a window the OS left behind the user's work; a 409 `no_window_waiting` toasts like any coded failure. If
auto dies mid-wait, the banner stays until the stream reconnects and its first frame reads false.

The capture's other end is `captchaSolved: true` (absent otherwise, never false), never the stream: it
means this very item waited on that captcha and its player then appeared, so a queued download is never
mistaken for the one that waited. A row download reads it off its `/download-item` answer; a section run
carries it on the target (`run.targets[i]`, never the run), read off the `/runs` resync. Either way
`toastCaptchaSolved` shows a short success toast and never touches the held one, whose lifetime is
the stream's flag alone: an earlier item's late answer must not close the next item's wait. Every resync
repeats a target's flag, so `createCaptchaCatches` toasts once per run id + target index, and its first
snapshot per provider mount only seeds: a reload never replays a catch that already happened.

The site's captcha needs no such answer: a routed Moodle call that meets it waits in auto for the solve
and carries on, so the row stays pending (its `/download-item` simply takes longer) and every other Moodle
button reads busy, since the wait holds the lock. The solve's toast is pushed instead: `challenge.solved`
counts auto's solves, and `createSiteCaptchaSolves` (fed by `AuthStatusProvider`, toasting through
`Layout`) toasts once per rise: "Captcha solved. Continuing." when the last captcha frame before it had
`moodleBusy` (a call already waiting inside the captcha window), else "Captcha solved." (a call merely queued behind it included) The first frame after each (re)connect only
seeds, and a lower count (auto restarted) seeds afresh. A solve the unverified account's panel already
announces ("The captcha is solved. Finishing the connection…") does not toast while an `AccountStatus` is
mounted (`useAccountPanelShown`, `siteSolveToasts`); on any other page it toasts. A captcha left unsolved for 10 minutes fails the
call with `site_captcha_timeout`, toasted like any coded failure.

Connect only posts `/auth/connect`, which returns at once: the service runs the whole login itself and
pushes `phase: 'pending'` from window open through verification, so the chip reads "finish login in the
browser window" (no button) from the stream, and a reload mid-login shows it again from the subscribe frame.
Success arrives as `connected`. A failed attempt arrives as the state's `error`; `loginToast` toasts it
once, on the frame that ends a run this tab watched (previous frame `pending`, this one not), so a replayed
state after a resubscribe or reload never re-toasts the leftover error. Disconnect sits behind a
`ConfirmModal`, since getting the token back is another MFA round-trip. Connect sits behind one too while the frame's
`storedSite` (renamed `tokenSite` past `subscribeAuth`, so it never reads as the configured site) names
another university's token, which that Connect deletes; `foreignSiteName` names it by its preset, else its host. Both settings screens reuse
`AccountStatus` with the `--danger` tone retoned ([SETTINGS.md](SETTINGS.md)) — only this page is blocked
by a missing session.

A `ReconnectError` anywhere toasts a hint and bumps `reconnectKey`, the `key` on `<AccountStatus>`:
remounting re-runs the probe, since the cached status predates the 401. That is why the probe lives in
the component, not the never-remounting provider. A `BlockedError` (the site's bot protection answering
a burst with a captcha) is deliberately not that path: it says nothing about the token, so it toasts
`toastBlocked(challengeWindow)` and leaves the chip alone. `challengeWindow` (`challengeWindowOf`) is
`'captcha'` (solve it in the window, then repeat — only the site probe, or a call that already waited
out two solves, still answers it), `'ready'` (just repeat), `'walled'` (the window sits on the site and the call is still refused: wait, no window to show), `false` (no browser could open:
wait) or `null` (a path the window can't carry: the generic wait). The wording is `site_blocked`'s catalog
row, a `select` on that param, so a job failure carrying it reads the same; `blockedToastKind` makes the two
instructions (`'captcha'`, `'ready'`) info toasts and the waits errors, wherever a block is toasted. Nothing retries or resumes by
itself, a section run included.

**Unverified is its own state.** `unverified: true` (a token kept after a bot challenge blocked the
post-login check) is neither connected nor not: `accountView` (`account/accountView.ts`, the one decision of
chip and panel) gives it a `data-account="unverified"` warn chip ("waiting for you to solve the captcha"),
the button that finishes a login (it calls `/auth/complete`, which re-verifies the stored token, reopening
the window if the wall is still up) and Disconnect, and an `.account-panel` (inline in Settings, floating under the header on Downloads). The panel comes from the
state's `site_blocked` `challengeWindow` corrected by the pushed
`challenge: { open, captcha }`: a captcha on screen is `window` (button "I solved the captcha", though auto
verifies by itself once it is solved); a recorded captcha gone from a still-open window that showed it (`captchaSeen`,
folded over the frames, since a reopening window shows none yet either) is `solved` (auto is verifying, so
no button); gone from a closed window is `closed` (closed unsolved — never read as passed;
button "Open the captcha again"); a recorded `'ready'` (a repeat would go through: a probe passed, a wall met while the clearance holds, or a captcha solved while the window reopened) is `ready` (no captcha, button "Try again"); `'walled'` is `walled` (wait a few minutes, button "Try again"); `false` is `own-browser` and nothing known is `unknown` (both "I
confirmed, try again"). A refused
`/auth/complete` toasts from its own rejection (`BlockedError`, `UnsupportedError`; a 401 `reconnect` means
the token is gone, so "sign in again"), and the outcome also arrives on the stream. The same component
serves the first-run wall ([SETTINGS.md](SETTINGS.md)).

`/auth/status`'s 409 `moodle_site_not_configured` is an answer, not a failure: `fetchAuthStatus` maps it to
`unconfigured`: the chip reads "no university chosen" with no Connect, the page leads with a nudge linking to
Settings, and a picked course does not load — the init wall lets a user in without one. A login the site's post-login
check refuses answers with 422 (a rejected `/auth/complete`, or the state's error) `moodle_site_unsupported`, which `loginFailure` toasts in
its `reason`'s sentence.

Picking a course defers its load only on `connected: false`; unknown leaves it enabled, since guessing
"disconnected" from an unanswered probe would lock a working session out.

## The Moodle lock

auto talks to Moodle one request at a time and holds one global lock for each request plus 3 s after it
(and for a whole login, or while a challenge window is open) — `downloader/auto/docs/GATE.md`. Every
frontend call that can reach Moodle goes through `withMoodleLock(fn)` (`useWithMoodleLock`, from
`MoodleLockProvider`, which `AuthStatusProvider` renders): Connect, Complete, picking a course,
"Download all", the settings site probe, and a row's Download, Download again and clip retry — but only on
a row whose `moodle` flag auto set (`rowLocked`); a Zoom, YouTube or Drive row calls directly and stays
enabled. The flag is the only source for a row: the frontend infers nothing from kind or URL, and a wrong
`false` is the quiet 429 below. The manual form's Download and Retry have no flag, so they apply auto's own
test — the link's origin equals the configured `moodleSite`'s (`onMoodleSite`, in `useManualStart`); a
YouTube link stays enabled through a long section run. A playlist's expand is not gated — its children are YouTube. The
store is `moodle-lock/moodleLock.ts`: its state is the pushed `moodleBusy` (every `/auth/events` frame) OR a
call of this tab in flight — counted on call, so a double click can't send two before the frame lands.
There is no local timer; the push says when the cooldown ends.

While `moodleLocked(state)` holds, every one of those buttons is disabled with the `moodleBusyMessage()` tooltip.
A row's overwrite confirm (Yes) and passcode modal (Submit) replay that row's download, so they follow the
same `rowLocked` rule and re-enable in place once the push clears; Cancel never locks.
The exemption is an open challenge window (`accountView`'s `panel === 'window'`): it holds the lock itself
and is waiting for Complete, so Complete and Connect stay enabled unless this tab's own call is in flight.
A button that still races the push gets 429 `moodle_busy` → `MoodleBusyError`, which every caller swallows:
no toast, no "Retry ✗", no row error. A call nobody pressed passes `{ wait: true }`: it waits for the lock
to free and asks again after a 429 — woken by any frame, since a reconnected stream repeats `false`
rather than flipping — so it never fails on busy; its `stale()` drops it before it is sent once its caller
moved on (a superseded site probe). A section run and a job's re-resolve queue
inside `server/` instead, so they never see the 429.

## The page session

`DownloadsSessionProvider` (in `Layout`) holds everything the page accumulates — `selected`/`pending`,
`items`, row edits, `reconnectKey`, plus `discover` and `close` — so a trip to a lecture and back
finds the same course and typed names, and a discovery in flight when the user leaves still lands. State
and an identity-stable actions bag are separate contexts; the memoized rows bail out on the setters'
identity.

`discover` empties the page the moment it starts (the old course's rows, typed names, expansions; a
failure never brings them back), sets `pending`, and promotes the course to `selected` only once
`listRecordings` resolves. While `pending`, the body is
`RecordingsSkeleton`: a `.recordings-panel[aria-busy]` (its filter row portalled into the strip) built from the loaded panel's own classes and following the current scope's layout, so the first row lands where the real one does at any width. Both carry the real `PausedRunsBanner` (its runs are in a context, known before the load). New: the filter row (ghost switch, three chip placeholders, name field), then `.new-media` with its `MediaNote ghost` under the heading, `.new-section` and five `.new-row` placeholders. All: the same row, `MediaNote ghost` of the first chosen media (stored under `fastStudyDownloadsMediaHidden`; never Unknown), a `.recordings-section` head with its run-button slot and five `.sk-row` cards. It cannot know the course's content, so it shows only the real banner; it has a visually hidden label and no spinner, and `PageHeader`'s `loading` draws the 3px `.page-header-loadbar` on the header's bottom
border (University tab only). A failure lands in the session's `failed` (`{ course, detail }`, kept
across leaving the page) and shows `.recordings-error` in place of the skeleton: the headline naming the
course, `detail` (the service's reason, only for a coded refusal) and a **Try again** button that goes through `loadCourse`: disabled with `moodleBusyMessage()` while the
Moodle lock is busy (re-enabled by the free push), and while the account is disconnected it defers like any
barred pick (the error gives way to the barred note); above a failure of the box's own course the Moodle-busy note is not shown, since the error says it and the gate's cooldown would shift the error (`loadNoteFor`), but the account-disconnected note stays. It never toasts; the reconnect hint, `blockedMessage(challengeWindow)` (a toast), a downed
service's banner and the Moodle-busy push keep their own channels and show the generic headline only.
Each discovery takes a ticket; `close` or
another course bumps it, so an answer the user walked away from writes nothing. The reconnect hint is
the exception — an expired session is true whichever discovery found it.

Saving a new source URL on the picked course keeps the panel open, with a "Saving…" note, until the write resolves; the picker's choose, paste and Save controls are disabled meanwhile (`disabled` on `CoursePicker`); a failure shows `.edit-source-error` above the picker and keeps the attempted URL, picked, pasted or empty (a failed clear), in the paste input (`draftUrl`). Cancel closes it at any time, and so does leaving it any other way (tab, another course, Back; the panel is keyed by course); a save already in flight still lands (the tree is refreshed, nothing reloads). On success it closes the panel and, unless the URL was cleared,
rediscovers from the new one (`sourceChangeAction`, called from `EditSourcePanel`) with
`{ wait: true }`, since nobody pressed it; a cleared URL closes what was loaded or loading but keeps
the course in the box with that note; a failed reload leaves the panel closed with the inline error. Other courses' edits touch nothing.

## Discovery

`listRecordings(sourceUrl)` returns a flat `Item[]` in page order. `media` is `'video'` (lands as
`video.mp4`), `'audio'` (the lecture's source audio, `audio.<ext>`; always a source, never a material), `'material'` (a Moodle file of any type, appended as the next `material.N.<ext>`), `'assignment'` (a file of a
Moodle assignment, `origin: 'assign'`, carrying `assignment` — its title verbatim — and `filename`) or `'unknown'` (a
Google Drive row — no filename, so only a download-time probe can tell). The destination is derived
server-side from the opaque `ref`; the frontend branches its own affordances on `media` and never sends
it.

Each row shows auto's optional `modifiedAt` (unix ms, omitted when Moodle has no time) as muted date + time via
`formatDateTime`; display only, row order is unchanged.

`AllView` lists every chosen media (a chip in the filter row; one with no items hides) under its own heading with its count, each followed by `MediaNote`: `mediaNote(media,
autoRun)` picks the hint, and only the video side's follows AUTO_RUN and links to Settings, since only a
video download starts a pipeline step. Then `groupSections(items, media)` filters
by media _before_ grouping by Moodle heading (first-seen order, blank → "Other"; auto's `section: 'Sidebar'` on BIU sidebar-block videos is its own
real section, `SIDEBAR_SECTION`), so a section with
nothing on the active side does not render and "Download all" covers one media only.

`Other` and `Sidebar` are untranslated sentinels in the run key; `sectionTitle()` translates them only at render.

A row auto stamps `likelyRecording: false` (a `url` module with no recording keyword) moves into a
synthetic **Other links** bucket, placed last — this keeps stray links out of the lecture sections, and
on Unknown keeps "Download all" from serially probing each one. The bucket is marked `synthetic`, never
recognised by title, and has **no run identity**: `section.id = null`, no "Download all", out of every
bulk queue. Giving it an id would collide with a real heading of the same name in the server's run map.
`useSectionRun(null)` reads as "no run".

A playlist row is `expandable` and renders as a collapsible group (`PlaylistGroup`, with its own
"Download all" — [BULK.md](BULK.md) §Playlists). Expansion state and fetched children live in a module store
(`session/RowExpansionsContext.ts`), not the row: the section's bulk queue needs resolved children, its "Download all" needs to
know every playlist is expanded, and the state must survive a segment switch. Each playlist subscribes to its
own ref; children are cached on first expand; the session's `clear()` calls `clearExpansions()`.

Each section header (`GroupHeader`, shared with playlists) has a caret + title toggle whose hit area stretches over the whole line (only
"Download all" sits above it); it hides (never unmounts) everything below it — the rows and the passcode
prompt hold in-flight state. Collapsed keys live in
a sibling module store (`session/SectionCollapseContext.ts`, keyed `section.id`, or `course:media` for the synthetic pile, open by
default), so they survive a segment switch; `clear()` resets it, and a paused run re-opens its section so
the passcode prompt can't stay hidden.

## Scope and the control row

Above the panel, in the frozen strip, is `ScopeControls`, one wrapping row identical in New and All: the **New | All** switch with its counts
("New 18", "All 23"), a divider, one pill chip per media with its count ("Videos 4"), then a "Filter by name" field at the
end. `RecordingsPanel` owns the state and takes the New counts from `useNewList` (the same pure `buildNewView` read
`NewView` renders from, so the row counts without remounting it). Chip counts follow the scope: New counts rows to approve per
media, All every discovered item; a chip with none in the scope hides. Each chip has a `Tooltip` with a one-sentence summary
of that media (the same `mediaNote` kind as `MediaNote`, so the video one follows AUTO_RUN). Chips multi-select (`aria-pressed`), all on by default,
persisted as a JSON list of the _hidden_ media under `fastStudyDownloadsMediaHidden` (`source/scope.ts`), so a media added later shows by default; an empty selection lists nothing and says
so. The name filter is a case-insensitive contains on the title, in both scopes (`recordings/recordingFilter.ts`); sections
with no match hide, a playlist header stays for a matching child, and nothing matching says so. The filter is not persisted
and resets per load with the panel. Changing the scope, a chip or the name scrolls the list back to its top. `showAll(media)` (a paused section run's prompt) switches to All, turns that media's chip on and clears the name filter.
The scope persists in `localStorage` as `fastStudyDownloadsScope` (`source/scope.ts`, try/catch, default New). Recordings
load when a course is picked — on demand, never on launch.

## New view

`NewView` (mounted per load, `key={loadKey}` from the session, so checks reset on every
reload) lists the rows that are neither downloaded nor skipped, grouped by media (Videos, Audio, Materials, Assignments, Unknown; `MEDIA_ORDER` — audio lists after video, nothing hidden, the user skips what they don't want) and then Moodle
section (each media heading is followed by its `MediaNote`, as in All), each section header with a select-all checkbox; `buildNewView` in `recordings/recordingGroups.ts` holds the rules. Every row keeps its
editable name, kind and target and starts checked; one sticky bar (white, accent border) acts on exactly the checked rows that the chips and name filter leave listed: a select-all checkbox, "21 selected" over a breakdown by media (`queueBreakdown`, zero parts omitted), **Skip selected**
(`updateSkipped(course, { add })`) and **Download 21** (one course run — [BULK.md](BULK.md) §Course run).

- A row is done when its ref is held (`recognisedByRef`: video or audio source, material source, assignment-file source) or `hasResource` holds for its
  **suggested** name — never the typed one, so a row does not vanish while the user retypes onto an existing lecture.
- An **engaged** row — a run walking it, or a download running on it — stays listed, checked and disabled, until it lands. A row of an accepted submit (not a refused one) that the run then releases without landing — `queue-failed`, `unsupported`, `skipped` (also at submit), or a failed job — comes back unchecked (`leftWithoutLanding`) — within one mount of the view, since the submitted set is component state: a reload or a switch to All and back mid-run forgets it; no chip, the box alone. The section select-all reads checked while all its rows are engaged.
- A playlist renders as `PlaylistGroup expandOnly`: only the expand toggle, no checkbox and no run controls. Its expanded children join the
  list as ordinary rows, minus the done and skipped ones, in the playlist's section.
  The section, media and chip counts count a playlist as 1 while its children were never fetched, else its listed children (not skipped, not done unless engaged), so one found empty stays 0 and a collapsed one keeps its count.
- `PausedRunsBanner` (media `null`) shows the course run's passcode entry; paused section runs of the All view send the user there via `onShowAll`.

## Skipped rows in All

All is today's page. A row whose ref is in the course's `skipped` set (and a skipped playlist header) also shows a **Skipped** chip and a
**Restore** action (`SkippedMark`, `updateSkipped(course, { remove })`), which returns the row to New.

Downloading a skipped row un-skips it when the download starts, not on landing, so a failed download shows in New for retry. A row's own download (not a clip retry) un-skips once the server accepts the request, so a refused one leaves the row skipped; a section, playlist or course run (only its `pending` targets) un-skips before the run is posted, so the run driver's own auto-skips cannot be undone and a refused run still un-skips. Each sends one `updateSkipped(course, { remove })` with just the refs in the skip set (`unskipForDownload`). A failed write toasts and never blocks the download. Downloading a child deliberately leaves a skipped playlist header skipped: wanting one recording is not wanting the rest of the playlist back in New.

## Unknown rows

An `unknown` row carries a chip — `?`, then `Video` / `Audio` / `Unsupported` — and **never changes
segment** once resolved. A probe resolves to video or audio only: any other file (a PDF included) is `unsupported`,
since the app cannot tell a material from an assignment (those arrive as their own `media`). `resolvedMedia` comes from auto's session probe cache on listing, or from a
download: `POST /download-item`'s `media` and a 422 `UnsupportedError` are both verdicts, reported
through the dispatch-only `ResolvedMediaContext` and stamped onto the item. It sits above the segments
because a segment switch unmounts every row. An `unsupported` row (a dead link included) fades with Download disabled, never offering
Retry (`rowAction`).

## Row name and kind

`RowEditsContext` stores **only overrides** (`{ name?, kind? }` per `ref`); `resolveRow` derives the
displayed values from the override plus the live tree. In a lectures-only course it ignores the kind
override and auto's keyword guess and hides the toggle: the name keeps the guess's prefix (a `תרגול 5`
recording never takes `Lecture 5`'s name) and the kind follows the name — `lecture`, unless it is an
existing recitation's (`lecturesOnlyKind`), so one downloaded before the switch still reads as on disk.
Name matching (`findByName`) is trimmed, exact first and then case-insensitive (`sameName`), and a
typed name is sent in the spelling the database will store (`storedName`, a port of `safe_name`; the input keeps what was typed), or in a matching item's of its kind (`canonicalName`),
since the database folds no case; a name holding `/` or `\`, or with no legal character, goes as typed, for the server to refuse (`sentName`). An assignment row's name is cleaned the same way; the Manual tab's course loses a `/` or `\` too, as the Add course form's does, since the database creates it before the server could refuse the name. The on-disk and replace lookups in `existingItems.ts` and the rename lock match the same way.
The Manual tab does the same, reading a course the tree lacks yet as lectures-only under `lectures_all`
(`useNewCoursesLecturesOnly`, the database's live `GET /course_structure`). So an untouched name keeps tracking the kind
toggle, and the green row and the bulk skip read the same resolved values. Edits persist for the whole
course (SSE refresh, segment switch, navigation) and reset on another course or close, so refs never
collide. State and dispatch are split: only `SectionGroup` and `ChildRows` subscribe to the map, and the
memoized `RecordingRow` takes its slice as a prop, so a keystroke re-renders one row. A bulk submit reads
the map at click time through the dispatch bag's identity-stable `read()`, so a playlist header never subscribes.

**A download locks its row's name.** An untitled row's suggestion is the tree's next free name, so once
its lecture lands the suggestion would move on and the row would lose its bars and green state. A
download the server accepts — the row's own (`useRecordingDownload`, not a clip retry) or each `pending`
target of "Download all" (`startAndLock`) — records `{ course, name, kind }` per `ref`; a refused one
locks nothing, so it never claims a name another row then fills. `resolveRow` uses the lock in place of the
suggestion while course and kind still match; a typed or server-renamed `edit.name` still wins. Other rows
keep following the suggestion. The locks live in `DownloadsView` (`useRowLocks`), not the session, so
leaving the page drops them and every name is worked out afresh on return.

**The server owns the on-disk spelling.** Both submit endpoints canonicalize names (`:` is illegal on
NTFS) and answer `renames`; `applyRenames` writes them back through `setName` with one toast per
submission. The stored name is then the on-disk one, which is what lets every "already there" check
match — no client-side sanitizing, which would only hide the desync.

`hasResource(item, name, kind, courses, course)` is the single already-downloaded rule: a lecture whose `videoSource` or `audioSource` equals the row's `ref` holds it (a video and an audio row alike), else the named node
holds a source with no recorded `videoSource`/`audioSource` (`holdsSource`: `video.mp4` or an original audio, a removed one included; a node whose video came from a different ref reads as not downloaded: the row shows an amber **Not in course** chip (tooltip "This lecture holds a different source", `holdsOtherSource`, named node only) beside the normal Download, which still confirms; a ref-less caller keeps the plain name rule), or for a material the named node holding a material whose `source` equals the row's `ref`
(`materialHeldAt`; equality only, a source-less manual or legacy file matches no row, and several materials share one
node) — the same per-target answer as the material row's green, so a lecture typed on a material row that lacks the file is downloaded by a bulk run even when another lecture holds it. The New view alone asks the course-wide `materialSourceHeld`, as a discovery list has no typed target. For an assignment row `name` is the assignment and a file of it with `source === ref` counts the same way. It decides the bulk skip, `targetStatus`'s already-there and `targetLanded`. An unprobed `unknown` or an `unsupported` row
is always false rather than ever showing a wrong "downloaded". The overwrite guard is the separate
`overwritesSource`: any non-material, non-unsupported row — an unprobed `unknown` included, since it may be a
video and a video PUT wipes the transcript and summary — confirms when its target holds a source (`holdsSource`: `video.mp4` or an original audio) in the tree — never because of a job;
`splitSiblings` also catches `${name}.1`/`.2` (a zoom row splits into those) with a "might
overwrite" confirm. **Material and assignment rows never confirm** — they append, and show the target's material or file
count instead.

Two video or audio downloads into one lecture replace each other (a zoom part, `8.2`, can also be a lecture's own name), so
a video or audio row's Download and a clip retry confirm when another row's download is queued (or waiting
its turn in a bulk run), running or just starting into that course, kind and name (`anyDownloadInto`; a whole-row video also counts the split parts). Manual
and extension jobs count. It replaces the overwrite confirm, never stacks on it. A bulk run skips such a row instead.

A row whose target lecture — or, for a video row, a `splitSiblings` name — the pipeline is running or
queued on is disabled with a tooltip, and `useRecordingDownload` re-checks at start (a confirm replays an
older render): a video PUT would wipe the folder under a run that keeps writing the old video's outputs,
and a material would race the summary. "Download all" skips such targets instead (see `BULK.md`). An
assignment row is never pipeline-locked: it writes no lecture.

## Assignment rows

An assignment row has no kind toggle and its input is a `Combobox` of the course's assignment names (free
text for a new one; `aria-label` "Assignment"). The suggestion is `item.assignment` verbatim (`resolveRow`'s
assignment branch) — no number extraction, so `תרגיל 1` and `תרגילון 1` never merge and every file of one
assignment lands in one node. The segment groups rows by Moodle heading, a blank one under "Other". The
download carries the assignment name where a lecture's goes and `kind: 'lecture'`, which is moot. A name that is an
existing assignment marked done (`isAssignmentDone`, live as the name is edited) shows a soft `--warn` note
"You've finished this assignment." (with a warning icon) under the row; the download keeps the mark and is never blocked or confirmed.

## Material rows and name suggestion

A material row's destination is a `Combobox` of `existingNames(kind, …)`:
existing lectures plus free text for a new one, listing every one while the prefilled name is unedited. Its `aria-label`
reads "Attach material to".

A material row (declared, or an `unknown` row a probe resolved to material) has per-target state: it is green (`In <name>` chip, `materialHeldAt`, the same rule bulk skip and `targetLanded` use) only when the lecture or recitation
typed in the row holds a material with `source === ref`. When the typed target lacks it but others hold it
(`materialHolders`), the row shows the normal Download plus a quiet "Also in <names>" line (first two, then `+N`);
Download appends without a confirm. `↻ Download again` stays on a green row and appends too. While the name is
unedited, `resolveRow` points it at a holder of the row's kind (the guess itself if it holds the ref; a lock or typed
name wins), so the common case reads green.

`suggestItemName` turns the title's first integer into `<prefix> N`, plus at most one sub-session marker
glued to it as a decimal (a Latin letter, a Hebrew letter א–י, or a digit after a separator). Ambiguity
voids the marker rather than guessing. A title with no number takes the number from its Moodle section
heading, only when a lecture/recitation keyword precedes it ("הרצאה 3א: …", sub-marker included); date
ranges and "שבוע 3" don't count, a range heading ("הרצאות 3-4") takes its first number, and numberless items of one section share the name. Otherwise it falls
back to the tree's next name. A "part N" / "חלק N" marker becomes the decimal of the title's own keyword number, else the
section's ("חלק 1" under "הרצאה 5" → "הרצאה 5.1"); only a number right after a lecture/recitation keyword counts, so a
bare one ("5 חלק 1") keeps its old name and drops the marker. A base with its own sub-marker ("הרצאה 11א חלק 2") gets no decimal.

A row's failure to _start_ flips its button to "Retry ✗" and toasts through `toastDownloadError`;
reconnect, passcode and a cancelled prompt don't toast, they steer the UI. A coded failure — here, in a
section run and in a playlist's in-row `expandErrorText` — reads in the service's words; only a codeless
one gets the generic line.

## Add files from a lecture

The lecture header's "Add files…" action (in both header shapes) calls `prefillAddFiles`: it stores `manual` as the Downloads tab, sets the
draft to the File source with the lecture's course, kind and name, and navigates to Downloads. No upload UI lives on the lecture page.
