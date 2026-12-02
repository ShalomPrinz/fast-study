import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { COMMON_LAUNCH_ARGS } from './browserLaunch.js';
import { resolveBrowserChannel } from './browserChannel.js';
import { windowMarker } from './windowStyle.js';
import { zoomPlatform } from './zoomCaptcha.js';
import { CodedError } from '../lib/errors.js';

// Stealth minus 'user-agent-override' on playwright-extra's chromium only, loaded and registered
// once on first use (`/warmup` or a zoom launch); a failed load is not cached. See docs/ZOOM.md.
let stealthChromium = null;
export function loadStealthChromium() {
  stealthChromium ??= (async () => {
    const [{ chromium }, { default: StealthPlugin }] = await Promise.all([
      import('playwright-extra'),
      import('puppeteer-extra-plugin-stealth'),
    ]);
    const stealth = StealthPlugin();
    stealth.enabledEvasions.delete('user-agent-override');
    chromium.use(stealth);
    return chromium;
  })().catch((err) => {
    stealthChromium = null;
    throw err;
  });
  return stealthChromium;
}

// Managed Xvfb virtual display, Linux only (Windows parks the window off-screen and macOS hides the
// app by pid, so this stays null there). Spawned lazily on the first zoom launch; killed on session close / process exit.
let xvfb = null; // { proc: ChildProcess, display: ':N', authFile: string }

// Every way the virtual display fails to come up is one code; whatever Xvfb itself said rides in
// the message, which is also the `detail` param.
function xvfbUnavailable(message) {
  return new CodedError('xvfb_unavailable', { detail: message }, message);
}

const XVFB_READY_TIMEOUT_MS = 10_000;

// Pick a free display EXPLICITLY (up from :99), never via `-displayfd`: WSLg's read-only
// /tmp/.X11-unix needs the abstract socket only an explicit `:N` falls back to. See docs/ZOOM.md.
function findFreeDisplay() {
  for (let n = 99; n < 1000; n++) {
    if (fs.existsSync(`/tmp/.X${n}-lock`)) continue;
    if (fs.existsSync(`/tmp/.X11-unix/X${n}`)) continue;
    return n;
  }
  throw xvfbUnavailable('no free X display number found (:99-:999 all taken)');
}

// Per-run XAUTHORITY (MIT-MAGIC-COOKIE for :N), handed to both Xvfb (-auth) and the browser
// (env XAUTHORITY) so it can authenticate to the virtual display.
function writeXauthority(display) {
  const authFile = path.join(os.tmpdir(), `autodl-xvfb-${process.pid}-${display}.Xauthority`);
  fs.writeFileSync(authFile, ''); // xauth appends to an existing file
  const cookie = randomBytes(16).toString('hex');
  execFileSync('xauth', ['-f', authFile, 'add', `:${display}`, '.', cookie], { stdio: 'ignore' });
  return authFile;
}

/**
 * Spawn Xvfb on an explicit free display; resolve once it accepts connections, polled on
 * the abstract Unix socket it binds on this ro-tmpfs box (the `failed to bind listener`
 * lines it prints for the impossible FS socket are harmless). See docs/ZOOM.md.
 * @returns {Promise<{ proc: import('node:child_process').ChildProcess, display: string, authFile: string }>}
 */
function startXvfb() {
  const num = findFreeDisplay();
  const authFile = writeXauthority(num);
  const proc = spawn(
    'Xvfb',
    [`:${num}`, '-screen', '0', '1280x1024x24', '-nolisten', 'tcp', '-auth', authFile],
    { stdio: ['ignore', 'ignore', 'pipe'] }, // stderr captured (not inherited) — surfaced only on failure
  );
  let err = '';
  proc.stderr.on('data', (c) => {
    err += c.toString();
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = Date.now() + XVFB_READY_TIMEOUT_MS;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };
    proc.once('error', (e) =>
      finish(reject, xvfbUnavailable(`Failed to spawn Xvfb (${e.message}); is it installed?`)),
    );
    proc.once('exit', (code) => {
      fs.rmSync(authFile, { force: true });
      finish(
        reject,
        xvfbUnavailable(
          `Xvfb exited early (code ${code}).${err ? ` Xvfb said: ${err.trim()}` : ''}`,
        ),
      );
    });

    // Poll the abstract socket until the server accepts a connection or we time out.
    const attempt = () => {
      if (settled) return;
      const probe = net.connect(`\0/tmp/.X11-unix/X${num}`);
      probe.once('connect', () => {
        probe.destroy();
        xvfb = { proc, display: `:${num}`, authFile };
        finish(resolve, xvfb);
      });
      probe.once('error', () => {
        probe.destroy();
        if (Date.now() >= deadline) {
          proc.kill('SIGKILL');
          fs.rmSync(authFile, { force: true });
          finish(
            reject,
            xvfbUnavailable(
              `Xvfb :${num} did not accept connections within timeout.${err ? ` Xvfb said: ${err.trim()}` : ''}`,
            ),
          );
        } else {
          setTimeout(attempt, 100).unref?.();
        }
      });
    };
    attempt();
  });
}

/** Ensure the managed Xvfb is running; return { display, authFile }. Reuses a live instance. */
async function ensureXvfb() {
  if (xvfb && xvfb.proc.exitCode === null) return xvfb;
  return startXvfb();
}

/** Kill the managed Xvfb and remove its auth file, if any. No-op off Linux; safe to repeat. */
export function stopXvfb() {
  if (xvfb) {
    xvfb.proc.kill('SIGTERM');
    fs.rmSync(xvfb.authFile, { force: true });
    xvfb = null;
  }
}

/** Does the zoom browser on `platform` run on the managed Xvfb display? */
export const usesXvfb = (platform) => platform !== 'win32' && platform !== 'darwin';

/**
 * The zoom launch's args on `platform`; `visible` (FASTSTUDY_ZOOM_VISIBLE=1) keeps the window on
 * screen to watch a capture.
 * @param {string} platform
 * @param {boolean} visible
 */
export function zoomLaunchArgs(platform, visible) {
  const args = [...COMMON_LAUNCH_ARGS, '--disable-blink-features=AutomationControlled'];
  // Windows has no Xvfb, so the window is parked off-screen instead — otherwise a batch of N
  // lectures steals focus N times.
  if (platform === 'win32' && !visible) {
    args.push('--window-position=-32000,-32000', windowMarker('zoom'));
  }
  // macOS clamps a window on screen, so the app is hidden by pid once its page exists
  // (zoomCaptcha.js); a hidden window counts as occluded and must keep rendering the player.
  if (platform === 'darwin') args.push('--disable-backgrounding-occluded-windows');
  return args;
}

/**
 * Launch the browser the zoom player needs: the user's Chrome or Edge, stealth-cloaked, HEADED
 * but hidden per platform, with no bundled fallback. Hard constraints in docs/ZOOM.md.
 * @returns {Promise<import('playwright-core').Browser>}
 */
export async function launchZoomBrowser() {
  const { channel } = await resolveBrowserChannel();
  const chromium = await loadStealthChromium();
  const platform = zoomPlatform();
  const opts = {
    headless: false,
    channel,
    ignoreDefaultArgs: ['--enable-automation'],
    args: zoomLaunchArgs(platform, process.env.FASTSTUDY_ZOOM_VISIBLE === '1'),
  };
  if (!usesXvfb(platform)) return chromium.launch(opts);

  const { display, authFile } = await ensureXvfb();
  // Point the browser at the virtual display AND its auth cookie so it can connect.
  return chromium.launch({
    ...opts,
    env: { ...process.env, DISPLAY: display, XAUTHORITY: authFile },
  });
}

// Kill Xvfb on process exit as a safety net (the registry also stops it on /close and signal
// shutdown; a no-op off Linux). Sync-only work is allowed in an 'exit' handler.
process.once('exit', stopXvfb);
