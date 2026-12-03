// A captcha on a zoom share: on Windows and macOS the hidden zoom window comes on screen for the user
// to solve it, mirroring the Moodle challenge window; on Linux (Xvfb, no screen to show) it is refused.
// See docs/ZOOM.md § Captcha.
import { EventEmitter } from 'node:events';
import { CodedError } from '../lib/errors.js';
import { macHider } from './macHide.js';
import { windowStyler } from './windowStyle.js';

const OFF_SCREEN = { left: -32000, top: -32000 };
const ON_SCREEN = { left: 80, top: 80 };
const MINIMIZED = { windowState: 'minimized' };
const NORMAL = { windowState: 'normal' };

// Playwright checks only a selector list's first DOM match, so each alternative carries `:visible`:
// a hidden earlier match (reCAPTCHA's idle bframe) never masks a visible one.
const visible = (...alts) => alts.map((a) => `${a}:visible`).join(', ');

// The player renders only past the passcode gate and any captcha; zoom shows the gate either way.
const PLAYER = visible('video', '.video-js');
const GATE = visible('input#passcode', 'input[type="password"]');
// A reCAPTCHA / hCaptcha / Turnstile frame; reCAPTCHA v3's always-present invisible badge is not one.
const CAPTCHA = visible(
  'iframe[src*="recaptcha"]:not([src*="size=invisible"])',
  'iframe[src*="hcaptcha"]',
  'iframe[src*="challenges.cloudflare.com"]',
);

// detectMs: how long the player gets to show once the gate is cleared; solveMs: the user's solve.
const deps = { platform: process.platform, detectMs: 30_000, solveMs: 10 * 60_000 };

let shown = false;
// The `{ hide(), show() }` of the open zoom browser's window: the Win32 tool style, or on macOS the
// hide by pid; null when not hidden (FASTSTUDY_ZOOM_VISIBLE=1).
let style = null;
// The page on screen for a captcha solve, so POST /window/show can raise it again.
let waiting = null;

/** 'change' whenever `zoomCaptchaState()` may have changed (/auth/events subscribes). */
export const zoomCaptchaEvents = new EventEmitter();

/** True while the zoom window is on screen waiting for the user to solve a captcha. */
export function zoomCaptchaState() {
  return shown;
}

/** Tests swap the platform and the timeouts; → a function restoring the previous ones. */
export function configureZoomCaptcha(overrides) {
  const prev = { ...deps };
  Object.assign(deps, overrides);
  return () => Object.assign(deps, prev);
}

const SHOWS_WINDOW = new Set(['win32', 'darwin']);

/** A zoom browser's page now exists: give its window a fresh hider and hide it (macOS: the app, by pid; Windows: off the taskbar). */
export function zoomOpened(browser) {
  if (process.env.FASTSTUDY_ZOOM_VISIBLE === '1') style = null;
  else style = deps.platform === 'darwin' ? macHider(browser) : windowStyler('zoom');
  void style?.hide();
}

/** The platform the zoom window code targets; the one source zoomBrowser launches by too. */
export const zoomPlatform = () => deps.platform;

/** The solve budget, so the caller can keep its .mp4 sniff armed across it. */
export const captchaSolveMs = () => deps.solveMs;

function setShown(value) {
  if (shown === value) return;
  shown = value;
  zoomCaptchaEvents.emit('change');
}

// A Playwright wait that ran out → false; anything else (the window closed) propagates.
function timedOut(err) {
  if (err?.name === 'TimeoutError') return false;
  throw err;
}

/** Is a captcha frame on screen right now? */
export const captchaVisible = (page) => page.isVisible(CAPTCHA);

/** Past the gate: → 'frame' (a visible captcha frame), 'noPlayer' (no player in detectMs) or null. */
export async function detectCaptcha(page) {
  const found = await page
    .waitForSelector(`${PLAYER}, ${CAPTCHA}`, { state: 'visible', timeout: deps.detectMs })
    .then(() => true, timedOut);
  if (!found) return 'noPlayer';
  return (await captchaVisible(page)) ? 'frame' : null;
}

/**
 * On Linux there is no window to show: a captcha frame is refused, and a share with no player
 * (expired, deleted, sign-in only, or a captcha we cannot see) is the plain no-media failure.
 * @param {string} url  the share
 * @param {'frame'|'noPlayer'} found  what detectCaptcha saw
 */
export function requireCaptchaWindow(url, found) {
  if (SHOWS_WINDOW.has(deps.platform)) return;
  if (found === 'noPlayer') throw noMediaRequest(url);
  throw new CodedError(
    'zoom_captcha_unsupported',
    { url },
    `zoom share ${url} shows a captcha, which can only be solved in a visible window (Windows and macOS)`,
  );
}

/** No .mp4 could be captured from the share at `url`. */
export function noMediaRequest(url) {
  return new CodedError(
    'zoom_no_media_request',
    { url },
    `No .mp4 request captured on zoom share ${url} (passcode/player may need a manual trigger)`,
  );
}

/**
 * Show the window until the player shows with no captcha frame, handing a bare gate to `passGate`;
 * `zoom_captcha_timeout` after solveMs. The state clears and the window hides however it ends.
 * @param {import('playwright-core').Page} page
 * @param {string} url  the share
 * @param {() => Promise<unknown>} passGate  submits the stored passcode (throws PasscodeError)
 */
export async function awaitCaptchaSolve(page, url, passGate) {
  const deadline = Date.now() + deps.solveMs;
  const styler = style;
  waiting = page;
  setShown(true);
  try {
    await showWindow(page, styler);
    if (!(await solved(page, deadline, passGate))) {
      throw new CodedError(
        'zoom_captcha_timeout',
        { url },
        `the captcha on zoom share ${url} was not solved in time`,
      );
    }
    console.log('[zoom] captcha solved');
  } finally {
    if (waiting === page) waiting = null;
    setShown(false);
    await hideWindow(page, styler);
  }
}

// Back out of sight: parked off-screen on Windows; macOS clamps a window on screen, so there the
// hide by pid is all. FASTSTUDY_ZOOM_VISIBLE=1 keeps the window on screen for watching (zoomBrowser.js).
async function hideWindow(page, styler) {
  if (process.env.FASTSTUDY_ZOOM_VISIBLE === '1') return;
  if (deps.platform !== 'darwin') await bounds(page, OFF_SCREEN);
  void styler?.hide();
}

// The player visible and no captcha frame over it, before the deadline; false once it passes. A
// captcha solved in front of the gate leaves the gate, which takes the stored passcode again.
async function solved(page, deadline, passGate) {
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    const shown = await page
      .waitForSelector(`${PLAYER}, ${GATE}`, { state: 'visible', timeout: left })
      .then(() => true, timedOut);
    if (!shown) return false;
    if (!(await captchaVisible(page))) {
      if (await page.isVisible(PLAYER)) return true;
      await passGate();
      continue;
    }
    await page
      .waitForSelector(CAPTCHA, { state: 'detached', timeout: Math.max(1, deadline - Date.now()) })
      .catch(timedOut);
  }
}

// On screen and in front: the minimize and restore gets past Windows' foreground lock, which a bare bringToFront does not.
// On macOS `show` first unhides and activates the app.
async function showWindow(page, styler) {
  await styler?.show();
  await bounds(page, ON_SCREEN, MINIMIZED, NORMAL);
  await page.bringToFront().catch(() => {});
}

/** Raise the window waiting on a captcha in front of the user's work. → false when no captcha waits. */
export async function raiseZoomCaptcha() {
  const page = waiting;
  if (!page) return false;
  const styler = style;
  await showWindow(page, styler);
  // The wait ended mid-raise: its move off-screen may have landed before ours, so park it again.
  if (waiting !== page) await hideWindow(page, styler);
  return true;
}

// Window state through CDP, each of `steps` in turn from a normal window (a minimized one takes no
// position); as the challenge window moves its own, and cosmetic, so a failure never fails the capture.
async function bounds(page, ...steps) {
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: NORMAL });
    for (const step of steps) await cdp.send('Browser.setWindowBounds', { windowId, bounds: step });
    await cdp.detach().catch(() => {});
  } catch {
    // the window may already be gone
  }
}
