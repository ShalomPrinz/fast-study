import { VideoExtractor } from './VideoExtractor.js';
import { cacheCap, getCap } from '../core/replayCache.js';
import { toTarget } from '../core/targets.js';
import { browserClosed, getSession } from '../browser/browserSession.js';
import { BadRefError, CodedError, PasscodeError } from '../lib/errors.js';
import { splitName } from '../lib/naming.js';
import * as passcodes from '../lib/passcodes.js';
import {
  awaitCaptchaSolve,
  captchaSolveMs,
  captchaVisible,
  detectCaptcha,
  noMediaRequest,
  requireCaptchaWindow,
} from '../browser/zoomCaptcha.js';

/** Path ends in .mp4, ignoring query/hash — mirrors background.js's capture filter. */
function endsWithMp4(url) {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.mp4');
  } catch {
    return false;
  }
}

/** Identity of an mp4 stream, ignoring its (per-request, token-bearing) query. */
function mp4Key(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

const MP4_WAIT_MS = 30000;
// Resolves null after `ms`, never holding the process open.
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms, null).unref?.());
// Best-effort wait for the second clip's .mp4 (not a full video length); ship one file if none.
const SECOND_MP4_WAIT_MS = 15000;
// Fill+click attempts at the passcode gate, each waiting 3s for it to detach.
const PASSCODE_ATTEMPTS = 2;
// Pause between passcode attempts, so back-to-back resubmits don't look automated and draw a captcha.
const PASSCODE_RETRY_PAUSE_MS = 2000;

// The user closed the zoom window mid-capture: a handled 503 (no `status`), never a 500 — the
// session already forgot that browser, so a retry launches a fresh one. Playwright's text is `detail`.
function windowClosed(err) {
  return new CodedError(
    'zoom_browser_closed',
    { detail: err?.message ?? null },
    'the zoom browser window was closed during the capture',
  );
}

// Invert splitName: '<base>.1'/'<base>.2' -> base; any other name is its own base. Used to
// recover the whole recording's base name from a single split target on `only` retry.
function baseName(name) {
  const m = /^(.*)\.[12]$/.exec(name);
  return m ? m[1] : name;
}

// One clip of a share from the replay cache as { name, cap }, or null.
function cachedClip({ course, kind, ref }, name) {
  const hit = getCap(course, name, kind, 'video', ref);
  return hit && { name, cap: hit.cap };
}

// Both halves of the pair split from `base`, or null; a partial pair is a miss, since one share sniffs both.
function cachedPair(request, base) {
  const pair = [1, 2].map((part) => cachedClip(request, splitName(base, part)));
  return pair.every(Boolean) ? pair : null;
}

// A share's cached clips, or null when it must be captured: the one under `name` itself, else the whole pair.
function cachedClips(request) {
  const single = cachedClip(request, request.name);
  if (single) return [single];
  return request.only ? null : cachedPair(request, request.name);
}

// The stored passcode for this resolve. A split half's was saved under its lecture's name, but `<name>.2` may
// be a lecture of its own: the base name's override outranks the course default only for a pair this row resolved.
function passcodeOf(request) {
  const { course, name, only } = request;
  if (!only) return passcodes.lookup(course, [name]);
  const base = baseName(name);
  const names = cachedPair(request, base) ? [name, base] : [name];
  return passcodes.lookup(course, names) ?? passcodes.lookup(course, [base]);
}

// A capped clip as its target: only curl can fetch one, by replaying the captured headers.
const clipTarget = ({ name, cap }, fromCache) => toTarget({ name, cap, tool: 'curl', fromCache });

/**
 * Zoom cloud recording from a passcode-gated `zoom.us/rec/share/…` link (found in a section
 * summary, not a module). Serves a direct `.mp4`; one share can hold two. See docs/ZOOM.md.
 */
export class ZoomExtractor extends VideoExtractor {
  /** Recording.strategy this extractor produces — used to route echoed-back recordings. */
  get strategy() {
    return 'zoom';
  }

  /** The zoom recording player rejects headless/SwiftShader Chrome — needs the heavyweight profile. */
  get browserProfile() {
    return 'zoom';
  }

  /**
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {boolean}
   */
  canHandle(activity) {
    return activity.modType === 'zoom';
  }

  // A zoom share is fetched from zoom alone; Moodle only listed it.
  reachesMoodle() {
    return false;
  }

  /**
   * One Recording per share link; the passcode is NOT carried in the ref — it's
   * looked up per course/lecture at resolve (lib/passcodes.js, docs/ZOOM.md).
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {import('./VideoExtractor.js').Recording[]}
   */
  toRecordings(activity) {
    return [
      {
        title: activity.title,
        pageUrl: activity.pageUrl,
        kind: activity.kind,
        strategy: 'zoom',
        section: activity.sectionName,
      },
    ];
  }

  /**
   * Resolve a share on the shared zoom browser, one target per captured .mp4. A share is gated by a
   * passcode, not the Moodle login; the gate is cleared on a blank session. See docs/ZOOM.md.
   * @param {import('./VideoExtractor.js').Recording} recording
   * @param {import('./VideoExtractor.js').ResolveRequest} request
   * @returns {Promise<import('./VideoExtractor.js').Resolved>}
   */
  async resolve(recording, request) {
    if (!recording.pageUrl) throw new BadRefError();
    const session = getSession(this.browserProfile);
    // null → the gate throws PasscodeError('missing') so the page can prompt.
    const passcode = passcodeOf(request);
    // Rides on this one answer, so a resolve queued behind the wait never claims it.
    let captchaSolved = false;
    const onCaptchaSolved = () => {
      captchaSolved = true;
    };
    // The cache is read under the lock, so a share an earlier call just captured needs no browser; open()
    // too, so a browser the user closed while that call held it is relaunched.
    const targets = await session.withLock(async () => {
      const cached = request.forceCapture ? null : cachedClips(request);
      if (cached) return cached.map((clip) => clipTarget(clip, true));
      let page = null;
      try {
        // Inside the try: a window closed during the launch itself maps the same way.
        await session.open();
        page = session.page;
        return await this.#captureTargets(page, recording, {
          ...request,
          passcode,
          onCaptchaSolved,
        });
      } catch (e) {
        if (browserClosed(e, page)) throw windowClosed(e);
        throw e;
      }
    });
    return { media: 'video', targets, ...(captchaSolved && { captchaSolved: true }) };
  }

  // The share's targets captured on `page`. `only`: just the one named target, whose `name` may be a
  // split pair's `<base>.1`/`<base>.2`.
  async #captureTargets(page, recording, request) {
    const { name, only } = request;
    if (!only) {
      const clips = await this.#captureClips(page, recording, request);
      return clips.map((clip) => clipTarget(clip, false));
    }
    // One share sniffs BOTH clips, so re-capture the whole recording (under the inverted base name so
    // the split matches) and keep only the clip asked for.
    const clips = await this.#captureClips(page, recording, { ...request, name: baseName(name) });
    const chosen =
      clips.find((clip) => clip.name === name) ?? (clips.length === 1 ? clips[0] : null);
    if (!chosen)
      throw new CodedError('zoom_clip_missing', { name }, `captured clips don't include ${name}`);
    return [clipTarget(chosen, false)];
  }

  // Capture the share fresh → [{ name, cap }], caching each. `name` is the BASE name: a share with a
  // distinct second .mp4 yields `<name>.1`/`<name>.2`, anything else one.
  async #captureClips(page, recording, { course, name, kind, ref, passcode, onCaptchaSolved }) {
    const caps = await this.captureVideo(page, recording, { passcode, onCaptchaSolved });
    const names = caps.length === 2 ? [splitName(name, 1), splitName(name, 2)] : [name];
    const clips = caps.map((cap, i) => ({ name: names[i], cap }));
    for (const clip of clips) cacheCap(course, clip.name, kind, 'video', clip.cap, ref);
    return clips;
  }

  /**
   * DOWNLOAD PHASE: open the share, clear the passcode gate, sniff the `.mp4`(s).
   * Returns 1-or-2 captures (a share can hold two recordings); #captureClips splits the name.
   * @param {import('playwright-core').Page} page
   * @param {import('./VideoExtractor.js').Recording} rec
   * @param {{ passcode?: string|null, onCaptchaSolved?: () => void }} [opts]  passcode resolved per
   *   course/lecture upstream; onCaptchaSolved runs when an on-screen wait ended with the player
   * @returns {Promise<import('./VideoExtractor.js').VideoCapture[]>}
   */
  async _captureVideo(page, rec, { passcode, onCaptchaSolved } = {}) {
    // Register the listener BEFORE navigating so an autoplay .mp4 firing during
    // load isn't missed (mirrors VideostreamExtractor / background.js).
    const seen = new Set();
    const sniff = (timeout) =>
      page.waitForRequest((req) => endsWithMp4(req.url()), { timeout }).catch(() => null);
    let firstWait = sniff(MP4_WAIT_MS);

    await page.goto(rec.pageUrl, { waitUntil: 'load' });
    // The player renders only past the gate, so the captcha check runs after it (docs/ZOOM.md).
    const gate = await this.#submitPasscode(page, passcode);
    const found = gate === 'captcha' ? 'frame' : await detectCaptcha(page);
    if (found) {
      // On Windows and macOS a share with no player is shown too: it may be a captcha we cannot recognise.
      requireCaptchaWindow(rec.pageUrl, found);
      // The solve can outlast firstWait's 30s: a sniff armed now catches an .mp4 fired right after
      // it, and still gets only MP4_WAIT_MS once the solve is done.
      const solveWait = sniff(captchaSolveMs() + MP4_WAIT_MS);
      await awaitCaptchaSolve(page, rec.pageUrl, () => this.#submitPasscode(page, passcode));
      firstWait = Promise.race([solveWait, delay(MP4_WAIT_MS)]);
      onCaptchaSolved?.();
    }

    let request = await firstWait;
    if (!request) {
      // The player may not autoplay after the gate clears — nudge playback, then
      // wait once more for the .mp4 request.
      await this.#triggerPlay(page);
      request = await page
        .waitForRequest((req) => endsWithMp4(req.url()), { timeout: MP4_WAIT_MS })
        .catch(() => null);
    }
    if (!request) {
      throw noMediaRequest(rec.pageUrl);
    }
    seen.add(mp4Key(request.url()));
    const captures = [await this.#toCapture(request, rec)];

    // A share can hold two recordings; "Total N Recordings" (N>1) is the authoritative
    // signal to advance and sniff the second (docs/ZOOM.md).
    if (await this.#hasMultipleClips(page)) {
      const second = await this.#captureSecond(page, seen);
      if (second) captures.push(await this.#toCapture(second, rec));
    }
    return captures;
  }

  /**
   * Fill the passcode gate (`input#passcode` + `#passcode_btn` "Watch Recording") with
   * the resolved `passcode`. No-op when the player shows directly (already authorized /
   * no gate). Throws PasscodeError so the caller can steer the user to enter/fix it:
   * `missing` (gate present, no passcode) up front; `incorrect` (gate never clears). → 'captcha'
   * instead when the gate outlasts its attempts under a visible captcha frame, which a wrong code is not.
   * @param {import('playwright-core').Page} page
   * @param {string|null|undefined} passcode
   * @returns {Promise<'none'|'cleared'|'captcha'>}
   */
  async #submitPasscode(page, passcode) {
    const field = await page
      .waitForSelector('input#passcode, input[type="password"]', { timeout: 5000 })
      .catch(() => null);
    if (!field) return 'none';
    // Gate is up but we have nothing to type — don't burn empty submits; ask upstream
    // for a passcode straight away.
    if (!passcode) throw new PasscodeError('missing');
    // Vue binds the input a beat after it appears and drops an early fill, so re-fill + click
    // until #passcode detaches. See docs/ZOOM.md.
    for (let i = 0; i < PASSCODE_ATTEMPTS; i++) {
      if (i > 0) await delay(PASSCODE_RETRY_PAUSE_MS);
      await page.fill('input#passcode, input[type="password"]', passcode).catch(() => {});
      await page.click('#passcode_btn, button:has-text("Watch Recording")').catch(() => {});
      const cleared = await page
        .waitForSelector('input#passcode', { state: 'detached', timeout: 3000 })
        .then(() => true)
        .catch(() => false);
      if (cleared) {
        console.log(`[zoom] passcode gate cleared on attempt ${i + 1}`);
        return 'cleared';
      }
    }
    if (await captchaVisible(page)) return 'captcha';
    // Gate outlasted all attempts → the stored passcode is wrong (a Vue-timing drop
    // clears on the re-fill; a persistent gate means a bad code).
    throw new PasscodeError('incorrect');
  }

  /**
   * Does the player expose more than one clip? The `.vjs-multiple-clip-control`
   * strip renders "Total N Recordings" only for multi-clip shares.
   * @param {import('playwright-core').Page} page
   * @returns {Promise<boolean>}
   */
  async #hasMultipleClips(page) {
    const el = await page
      .waitForSelector('.vjs-multiple-clip-control', { timeout: 5000 })
      .catch(() => null);
    if (!el) return false;
    const text = (await el.textContent().catch(() => '')) || '';
    const m = text.match(/Total\s+(\d+)\s+Recordings/i);
    return m ? Number(m[1]) > 1 : false;
  }

  /**
   * Advance to the next clip (the "Go Forward to next clip" control) and sniff a
   * DISTINCT .mp4. Only kept when it's genuinely a different stream.
   * @param {import('playwright-core').Page} page
   * @param {Set<string>} seen  keys of already-captured .mp4s
   * @returns {Promise<import('playwright-core').Request|null>}
   */
  async #captureSecond(page, seen) {
    const wait = page
      .waitForRequest((req) => endsWithMp4(req.url()) && !seen.has(mp4Key(req.url())), {
        timeout: SECOND_MP4_WAIT_MS,
      })
      .catch(() => null);
    await page.click('.vjs-multiple-clip-control-button.button-next button').catch(() => {});
    const request = await wait;
    if (request) seen.add(mp4Key(request.url()));
    return request;
  }

  /** Best-effort start playback so a gated .mp4 request fires. */
  async #triggerPlay(page) {
    await page
      .evaluate(() => {
        const v = document.querySelector('video');
        if (v) return v.play?.();
        document.querySelector('.vjs-big-play-button, button[aria-label*="play" i]')?.click();
      })
      .catch(() => {});
  }

  /**
   * Map a captured request to server/'s [{name,value}] header shape. MUST use
   * allHeaders() (async), not headers(): the sync one omits `Cookie`, so the curl
   * replay of the token-gated .mp4 would land unauthenticated (403).
   */
  async #toCapture(request, rec) {
    const headers = await request.allHeaders();
    return {
      title: rec.title,
      url: request.url(),
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      kind: rec.kind,
      strategy: 'zoom',
    };
  }
}
