# site/

The public download page at `https://shalomprinz.github.io/fast-study/`, for Hebrew-speaking students
on Windows and Apple Silicon Macs. Plain HTML/CSS/JS with no build step and no dependency, deployed by
`.github/workflows/pages.yml`. Owned by `site-dev`.

| File          | What it is                                                                       |
| ------------- | -------------------------------------------------------------------------------- |
| `index.html`  | Every section, both languages' copy side by side as `.he` / `.en` spans          |
| `code-signing.html` | The code signing policy SignPath Foundation requires: its title and team roles on top, the full privacy policy as the last section (`#privacy`) — also the privacy URL Google OAuth brand verification holds, so it keeps the Drive scope, token and Limited Use lines |
| `style.css`   | The app's own tokens, light only, logical properties for both directions        |
| `main.js`     | The visitor's OS (`html[data-os="mac"]`, set first; Windows without it) and the language toggle for every page: `?lang=`, then `localStorage`, then Hebrew; English title from `<title data-en>`. The install guide's Windows / Mac switch (`#install-mac`, on load or a later hash change, opens the Mac one; with no JS both guides show, without the switch), the phone demo (below) and the demo player (below). Every part is optional: `code-signing.html` and the Windows-only page lack some |
| `stamp.sh`    | Writes the latest release's version and both installers' sizes into a staged `index.html`, and applies the Mac-less release gate (below) |
| `capture.mjs` | Recaptures the seven app screenshots on a live app-harness stack, using the showcase dataset and helpers in `.claude/harness/showcase/` |
| `img/captured-version` | Release tag whose becoming latest triggered the last capture, taken from main at that time (`v1.2.3`); `pages.yml`'s `capture` job compares it with the latest release and never deploys it |
| `img/`        | The app screenshots (a 1280×800 layout at 2×, 2560×1600 JPEG: `hero`, three `feature-*`, three `journey-*`), the logo (`icon.svg`, plus `logo-120.png`, the same art for Google OAuth brand verification), the SmartScreen steps (no Gatekeeper images, see below) |
| `demo/`       | The demo video's source, never deployed: a Remotion project (`src/`), its footage (`public/footage/`), the music cut and `capture.mjs` |
| `video/`      | The rendered demo: `demo-he.mp4`, `demo-en.mp4` and a `poster-*.jpg` for each, a frame of it |
| `sitemap.xml` | Both page URLs, for Search Console; a new page gets a `<url>` here               |

`index.html`'s `<head>` carries the `google-site-verification` meta for the Search Console property
`https://shalomprinz.github.io/fast-study/` — removing or moving it out of `<head>` unverifies the
property. Each page's `<meta name="description">` is English only, since it is what a search result
shows; it names what sets the app apart from the other "FastStudy"s. No `robots.txt`: under a project
page it would sit at `/fast-study/robots.txt`, which crawlers never read.

Both pages load GoatCounter (site code `faststudy`, dashboard https://faststudy.goatcounter.com) for
visits, no cookies; every download link (both buttons, both OSes, the "other OS" links) carries `data-goatcounter-click="download"`, one shared click count.

## What the page covers

Hero, the demo video (`#demo`), three steps (`#how`), the phone app (`#phone`), the lecture page, editor and
Study with AI (`#features`), privacy (error reports included), install (`#install`: the SmartScreen steps, the macOS Gatekeeper
steps in `#install-mac`, and what to have ready) and a short FAQ in everyday words (`#faq`). The footer links `code-signing.html`, which carries the
policy title and the roles SignPath's conditions require. Its role names (Committers and reviewers, Approvers) and the term "Code signing policy" — shown
in English in the Hebrew view too — follow [SignPath's conditions](https://signpath.org/terms.html) verbatim. The site is generally updated ahead of the release
that ships a change, not after it. Every claim is still checked against the owning service's docs or the change being shipped. `index.html`'s privacy section is the short version and links the
full policy, whose text mirrors the app's in-app policy plus one website-only GoatCounter line; its one contact channel is the repo's GitHub issues.

## The download links are frozen

`https://github.com/ShalomPrinz/fast-study/releases/latest/download/FastStudy-Setup.exe` — GitHub's
latest-release redirect onto the one name `electron/package.json`'s `artifactName` gives the
installer. Renaming the installer breaks every copy of this link.

`https://github.com/ShalomPrinz/fast-study/releases/latest/download/FastStudy-mac-arm64.dmg` — the
same for the `mac` block's `artifactName` (`FastStudy-mac-${arch}.${ext}`); Apple Silicon only, no Intel build.

Every download spot is a pair of elements, `.for-win` and `.for-mac`: the hero and closing buttons and the line under each, with
its "other OS" link, and the version size. `main.js` sets `data-os="mac"` on `<html>` for a Mac
(not iPadOS) and CSS hides the other half; with no JS, Windows shows. Mac minimum is Electron 44.2.0's
`LSMinimumSystemVersion`, 13.0 (read from its darwin-arm64 zip; re-derive when `electron` is bumped).
The Mac build is ad-hoc signed, never notarized, and not SignPath-signed (SignPath signs Windows only).

## The Mac-less release gate

Temporary, removed per `docs/MIGRATIONS.md` ("Mac-less release gate"). Until the latest release carries `FastStudy-mac-arm64.dmg` (no release or an unreadable one counts as none), `stamp.sh` strips the stage down to the Windows-only page: it deletes every `<!--mac-only-->…<!--/mac-only-->` block (Mac buttons, links, the guide's switch, `#install-mac`, size span), swaps each `<!--win-only:…:win-only-->` comment's copy in (what to have ready, the FAQ answers) and each `<meta data-win-content>` over its `content` (both pages' descriptions), and drops the ` for-win` class so `data-os="mac"` can never hide a Windows element. With the dmg it only removes the markers and the Windows copy. The unstamped source shows the Mac content.

## The version line

`<p class="version" hidden data-stamp>` holds `__VERSION__` in both languages; the sizes `__SIZE__` (Windows) and `__SIZE_MAC__` sit in `.size.for-win` / `.size.for-mac` spans outside the `.he`/`.en` spans. At deploy
`pages.yml` copies `site/` to `_site/`, reads `gh api repos/…/releases/latest`, and `stamp.sh` fills
both from its `tag_name` and the `FastStudy-Setup.exe` / `FastStudy-mac-arm64.dmg` assets' `size`
(MB), sets `data-version` / `data-size` / `data-size-mac`, and drops `hidden`; the visitor's OS shows its own size.
A missing asset omits its `data-size*` attribute, adds `data-nowin` / `data-nomac`, and only that size hides; no release, or neither asset,
leaves the line hidden and the deploy goes on. `publish.yml` dispatches `pages.yml` after each release, so the line follows every publish;
the page never calls the GitHub API itself.

```bash
cp -r site/. /tmp/stage && bash site/stamp.sh /tmp/stage release.json   # a releases/latest answer
python3 -m http.server -d /tmp/stage 8080
```

## Screenshots

`node site/capture.mjs --harness DIR` against a running stack (`node .claude/harness/setup.mjs
--harness DIR`) restores the harness baseline (`hb reseed`), wipes the scratch data root, writes the
showcase dataset (`.claude/harness/showcase/`) through the database routes, renders its PDFs and Drive links with the real steps
on the fakes, and rewrites `hero.jpg`, `feature-*.jpg` and `journey-*.jpg` in Hebrew; it is rerunnable.
Every name and text a shot shows comes from the showcase dataset, which is separate from the harness's test fixtures. The journey
follows `JOURNEY`: downloaded from the fake Moodle course's videostream row `הקלטה 4 — גרפים` on the `וידאו` tab, whose
probed size gives the download card a bar with time left, its run held on a slow fake Groq, then
given its dataset text. `feature-ai` is the lecture view of a finished lecture other than the hero's, with the Study with AI card in its side column.

The page shows each shot but the hero through a `.crop`: `--x --y --w --h`, in the 1280×800 layout's pixels, cut to
whole elements so no text or card is sliced. The boxes are fixed, so after a recapture that follows a layout change
in the app, look at every crop and move its box.

The phone demo (`#app`, and the still phone in the hero) is no screenshot: `main.js` draws the companion app's Home
(each course's current lecture, and a search over the two demo summaries), a course's page, Status and
summary screens, and the bottom bar under Home and Status (no Offline or Settings tab), with the app's words (`mobile/src/locales/`), icons
(`mobile/src/screens/icons.tsx`) and styles (`mobile/src/screens/screens.css`), over text from the showcase dataset. A change to those screens is followed here by hand.

`pages.yml`'s `capture` job runs this before every deploy: when the latest release's tag differs from
`img/captured-version` (no marker counts as different; no release skips), it sets up the harness
(`.github/actions/harness-setup`), captures, writes the marker and commits `site/img/` to main as
`github-actions[bot]` — one parent, rebased onto `origin/main` with retries, the shape `publish.yml`'s
walk-back over first-parent commits matches. `deploy` follows even when capture failed, checks out
main so it ships the new images, and drops the marker from `_site`. Heebo comes from the
`@fontsource/heebo` npm package (Hebrew subset included), so the runner needs no system Hebrew font.

The SmartScreen steps come from a real Windows install and cannot be captured here. `smartscreen-1` and `-2` have a
transparent edge that the page fills black; `-3` gets the same black edge in CSS.

The Gatekeeper steps (`#install-mac`) are text only: no image licensed for reuse exists (Wikimedia
Commons holds no macOS Gatekeeper or Privacy & Security screenshot, and Apple's UI is its copyright), so
none is used. Add one only with source URL, licence and attribution recorded here and shown beside it.

## Demo video

A 60-second walk through one lecture in Hebrew and English: a title card, four flows — downloading a
recording from the course's Moodle, the pipeline's steps completing, the summary PDF, the Drive
control on the finished lecture — and an end card with the page's own call to action. Each MP4 is
1920×1080 at 30 fps, H.264 yuv420p + AAC, moov atom first. Each poster is the frame at 32 seconds, the
finished lecture beside its summary PDF.

`demo/` is the one place in `site/` with a `package.json`: Remotion `4.0.543` (pinned), React and
`@fontsource/heebo`. The picture is stills of the app animated in code — camera, cursor, crossfades —
inside a drawn frame, never a screen recording. `src/strings/{he,en}.json` hold every word the video
draws and its direction, `src/timeline.mjs` every scene's and caption's frame; the composition takes
the language as a prop and picks that language's strings and footage.

```bash
node site/demo/capture.mjs --harness DIR   # rewrites demo/public/footage/ on a live app-harness stack
cd site/demo && npm ci && npm run render   # rewrites the four files in video/
REMOTION_BROWSER_EXECUTABLE=/path/to/chrome-headless-shell npm run render   # when Remotion cannot download its own Chrome
cd site/demo && npm run posters            # takes the two posters again from the MP4s as they are
```

`capture.mjs` seeds the showcase dataset and drives the journey lecture with two pages on one stack,
Hebrew acting and English watching, so both languages show the same state: the download's bar at five
points, each provider step held on its slow fake, the finished lecture, and the summary PDF's text
block as one sheet. Beside each language's stills, `manifest.json` records every still's place in the
1280×800 layout and the boxes the camera and cursor aim at, so the composition holds no coordinates.

The Downloads shots never frame anything under the card below the recording's: the rows further
down are the fake Moodle's own fixtures, so `Download` in `src/Scenes.jsx` ends every camera rect there.

On the page (`#demo`) nothing of the video loads before the click: the page language's poster, lazy, sits
under a play button in a 16:9 frame, and the click swaps in a
`<video controls playsinline>` on `video/demo-<lang>.mp4`, playing with sound; its native controls
are the mute control. The language toggle swaps the poster, or a loaded video's file at the same
time and play state — both languages share one timeline. When it ends the poster returns. Without JS
the play button is a plain link to `video/demo-he.mp4` over the Hebrew poster.

Recapture and render are manual and their output is committed: rendering in CI would need Remotion
and a headless browser on the runner and would commit about 10 MB of binaries to main per release.
`pages.yml` deletes `demo/` from the staged copy.

Music: "Spring At Last" by HoliznaCC0, from "Spring at last (LOFI TAPE)", CC0 1.0 Universal —
https://freemusicarchive.org/music/holiznacc0/spring-at-last-lofi-tape/spring-at-last. `demo/public/music.mp3`
is the cut the video uses.
