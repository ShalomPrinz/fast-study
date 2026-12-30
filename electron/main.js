const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { app, dialog, powerSaveBlocker } = require('electron');
// An ES module, loaded by require(esm) — synchronous, which an init that must beat `ready` needs.
const sentryPolicy = require('@faststudy/sentry');
const { runStartupChecks } = require('./checks');
const { APP_ORIGIN, registerScheme, serveBundle } = require('./protocol');
const { reportsOn } = require('./reports');
const store = require('./store');
const { installPending, startUpdater } = require('./updater');
const { createGateway } = require('./gateway');
const { createKeepAwake } = require('./keepAwake');
const { bundlePath } = require('./macUpdate');
const { offerMove } = require('./macMove');
const { adoptHandoff: adoptReceived, receive } = require('./macHandoff');
const { registerHost, registerHostMac, syncExtension } = require('./extension');
const { createDiagnostics, SENTRY_DSN, SENTRY_ENVIRONMENT } = require('./diagnostics');
const { createServices } = require('./services');
const { createMainWindow } = require('./window');

const REPO_ROOT = path.resolve(__dirname, '..');
// One secret per launch, in every child's environment and in the renderer's bridge. 32 bytes of
// hex, not a uuid: the services compare it in constant time and never parse it.
const SECRET = randomBytes(32).toString('hex');

// Per-user writable state: what `statePath`/`state_path` join onto in every service. Passed
// explicitly rather than left to their fallback, so main's log lands beside the children's state.
const STATE_DIR = !app.isPackaged
  ? path.join(REPO_ROOT, '.state')
  : process.platform === 'darwin'
    ? // Already `~/Library/Application Support/FastStudy`; a second leaf would nest it.
      app.getPath('userData')
    : path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'FastStudy');

const LOG_FILE = path.join(STATE_DIR, 'logs', 'launch.log');
// The init wall's prefilled data folder: a suggestion only — nothing creates it until the user saves.
const DEFAULT_DATA_ROOT = path.join(STATE_DIR, 'data');

// Where Chrome reads the running server's port and secret from, through the native host
// (docs/EXTENSION.md). Present only while `server` is up: removed on teardown and if it dies.
const BRIDGE_FILE = path.join(STATE_DIR, 'bridge.json');
// The extension as shipped, and the folder Chrome loads it from: a stable copy under the state root
// packaged, since `resources/` is replaced by every update; the repo's own folder in dev.
const EXTENSION_SOURCE = app.isPackaged
  ? path.join(process.resourcesPath, 'extension')
  : path.join(REPO_ROOT, 'downloader', 'extension');
const EXTENSION_DIR = app.isPackaged ? path.join(STATE_DIR, 'extension') : EXTENSION_SOURCE;

// macOS: what the build this one replaced handed over, read and closed before anything is spawned
// that could inherit the pipe. Null on every launch that is not an update's relaunch (docs/UPDATES.md).
let handoff = process.platform === 'darwin' ? receive(process.env) : null;

// False until `adoptHandoff()` returns: decrypting before then can raise the Keychain prompt the handoff avoids.
let adopted = false;
// An update's relaunch is started from a background shell, so its first window opens unfocused.
let stealFocus = false;

let booting = false;
let serviceUrls = {};
// The phones' LAN gateway (docs/GATEWAY.md); created once the app is ready, listening only once paired.
let gateway = null;
const diagnostics = createDiagnostics({
  logFile: LOG_FILE,
  secret: SECRET,
  keysAdopted: () => adopted,
});
const { log } = diagnostics;
const keepAwake = createKeepAwake({
  blocker: powerSaveBlocker,
  secret: SECRET,
  log: (line) => log('main', line),
});

// The policy read its flag from main's env at import; the store's answer is the one that counts.
sentryPolicy.setReporting(reportsOn());
// Sentry must init before the app is ready; it runs first so an exception anywhere below is caught.
diagnostics.initSentry();
// Must run before the app is ready, or the scheme is registered too late to be privileged.
registerScheme();

const services = createServices({
  log,
  secret: SECRET,
  stateDir: STATE_DIR,
  logFile: LOG_FILE,
  repoRoot: REPO_ROOT,
  bridgeFile: BRIDGE_FILE,
  extensionSource: EXTENSION_SOURCE,
  sentryDsn: SENTRY_DSN,
  sentryEnvironment: SENTRY_ENVIRONMENT,
  keepAwake,
  booting: () => booting,
  // Resolved at call time: the window is created after this, and only once the app is ready.
  send: (channel, ...args) => appWindow.send(channel, ...args),
});
const appWindow = createMainWindow({
  log,
  secret: SECRET,
  defaultDataRoot: DEFAULT_DATA_ROOT,
  extensionDir: EXTENSION_DIR,
  urls: () => serviceUrls,
  gateway: () => gateway,
  stealFocus: () => stealFocus,
  bootState: services.bootState,
  stoppedServices: services.stoppedServices,
  stopChildren: services.stopChildren,
  runBoot,
  restartServices,
});

/** Packaged only: refresh the extension Chrome loads, and on Windows and macOS register the native host. Both
 *  run every launch and neither can fail the boot. */
function prepareExtension() {
  if (!app.isPackaged) return;
  try {
    log('main', syncExtension(EXTENSION_SOURCE, EXTENSION_DIR));
  } catch (error) {
    log('main', `extension not copied: ${error.message}`);
  }
  const host = {
    stateDir: STATE_DIR,
    exe: process.execPath,
    script: path.join(process.resourcesPath, 'bridge', 'host.js'),
    bridgeFile: BRIDGE_FILE,
    log,
  };
  if (process.platform === 'win32') registerHost(host);
  if (process.platform === 'darwin') registerHostMac({ ...host, home: app.getPath('home') });
}

/** Packaged macOS only: offer the move into an Applications folder, where an update can swap the
 *  bundle (docs/BOOT.md). True when it moved and the relaunch is pending; never fails the boot. */
async function movedToApplications() {
  if (!app.isPackaged || process.platform !== 'darwin') return false;
  try {
    return await offerMove({
      bundle: bundlePath(process.execPath),
      home: app.getPath('home'),
      pid: process.pid,
      log: (line) => log('main', line),
    });
  } catch (error) {
    log('main', `not moved to Applications: ${error.message}`);
    return false;
  }
}

/** An update's relaunch on macOS only: drop the replaced build's Safe Storage item, then re-encrypt
 *  what it handed over under this build's own. Runs before the first `safeStorage` call, which
 *  would otherwise ask for the old item; never fails the boot. */
async function adoptHandoff() {
  try {
    await adoptReceivedHandoff();
  } finally {
    adopted = true;
  }
}

async function adoptReceivedHandoff() {
  if (!handoff) return;
  stealFocus = true;
  const received = handoff;
  // The plaintext lives no longer than this call.
  handoff = null;
  const outcome = adoptReceived({
    handoff: received,
    store,
    service: `${app.getName()} Safe Storage`,
    log: (line) => log('main', line),
  });
  if (outcome.step) reportHandoff(outcome);
  if (outcome.lost) await tellKeysLost();
}

/** Send a failed handoff to Sentry (a no-op when it is off): the step, the message and the carried
 *  key names, never a value. */
function reportHandoff({ step, error, lost, fields }) {
  diagnostics.captureException(new Error(`macOS update key handoff failed at ${step}`), {
    tags: { handoff_step: step, handoff_keys_lost: String(lost) },
    contexts: { handoff: { step, error, lost, fields } },
  });
}

/** Tell the user the update could not carry the keys over. Awaited: the boot waits for OK, so the
 *  alert never sits behind the main window (a parentless macOS alert may block anyway). */
async function tellKeysLost() {
  app.focus({ steal: true });
  await dialog
    .showMessageBox({
      type: 'warning',
      message: 'FastStudy could not keep your saved keys',
      detail:
        'The update could not carry over your saved keys. Enter your Gemini and Groq API keys again in Settings, sign in to Moodle again, and pair any phone again.',
      buttons: ['OK'],
    })
    .catch((error) => log('main', `keys-lost dialog failed: ${error.message}`));
}

/** Ask `auto` to load Playwright now, so the first browser action skips that cost. Fire and forget:
 *  a failure only means the load happens on demand, so it is logged and never surfaced. */
function warmBrowser() {
  fetch(`${serviceUrls.autoDownloader}/warmup`, {
    method: 'POST',
    headers: { 'X-FastStudy-Secret': SECRET },
  })
    .then((response) => log('main', `auto warmup answered ${response.status}`))
    .catch((error) => log('main', `auto warmup failed: ${error.message}`));
}

/** Boot, then swap the launch screen for the app. A failure stays on the launch screen with the
 *  reason on the child that did not come up, and Try again re-runs this from a clean slate. `before`
 *  runs inside the `booting` guard, so a restart's kill counts as main's own. */
async function runBoot(before) {
  if (booting) return;
  booting = true;
  try {
    await before?.();
    serviceUrls = await services.boot();
    services.clearStopped();
    keepAwake.start(serviceUrls);
    // The site root, never `/index.html`, which no route matches. Not awaited, to stay off the boot
    // path; the `app loaded` line is what delivery/smoke times boot by.
    const appUrl = `${APP_ORIGIN}/`;
    appWindow.loadApp(appUrl);
    // After the window navigates, never before, so it stays off the path that decides whether the
    // app comes up — see docs/UPDATES.md.
    startUpdater(log, null, STATE_DIR);
    warmBrowser();
  } catch (error) {
    log('main', `boot failed: ${error.stack ?? error.message}`);
    // A retry re-spawns all four, so a surviving child would hold a port and a second DATA_ROOT writer.
    await services.stopChildren();
    services.showFailure(error);
    // The one visible update surface: a failed boot may be a bad install the next release fixes.
    startUpdater(log, services.showUpdate, STATE_DIR);
  } finally {
    booting = false;
  }
}

/** The window's Restart: kill all four, show the launch screen, boot again. All four, since a
 *  respawned peer gets a new port the others' env vars still hold the old one of. */
function restartServices() {
  return runBoot(async () => {
    log('main', 'restart requested');
    serviceUrls = {};
    services.resetStates();
    appWindow.loadLaunchScreen();
    await services.stopChildren();
  });
}

// A second launch would put two backends on one timing.db and two writers on one DATA_ROOT, so it
// hands focus to the running window instead.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => appWindow.focus());
  app.on('window-all-closed', () => app.quit());
  // Synchronous on Windows (`taskkill /F`), so `quit` — and a pending update install — still follows
  // the kill (docs/UPDATES.md); POSIX holds the quit until the reap is done, then quits again.
  app.on('will-quit', (event) => {
    gateway?.stop();
    const done = services.stopChildren();
    if (!services.isReaping()) return;
    event.preventDefault();
    done.finally(() => app.quit());
  });
  // The paths that skip `will-quit`; an orphaned service would keep writing DATA_ROOT (docs/BOOT.md).
  process.on('exit', services.killChildren);
  process.on('exit', () => gateway?.stop());
  // A signal or a crash exits without `close`, so the size is saved from the last snapshot here too.
  process.on('exit', appWindow.saveLastState);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => services.stopChildren().finally(() => process.exit(0)));
  }
  process.on('uncaughtException', (error) => {
    log('main', `uncaught: ${error.stack ?? error.message}`);
    // The SDK's own handler, registered first, has only queued the event; exiting now would drop it.
    Promise.allSettled([services.stopChildren(), diagnostics.flush(2000)]).finally(() =>
      process.exit(1),
    );
  });

  app.whenReady().then(async () => {
    diagnostics.openLog();
    await adoptHandoff();
    // macOS installs a downloaded update here, never on quit, so the new build is started with the
    // keys (docs/UPDATES.md). Ahead of the move offer: the new build asks that on its own launch.
    const mac = app.isPackaged && process.platform === 'darwin';
    if (mac && (await installPending(STATE_DIR, log))) return app.quit();
    // Before anything is registered or spawned against this bundle's path; the moved copy boots instead.
    if (await movedToApplications()) return app.quit();
    serveBundle();
    // Timed because they run inline in the boot path: a check that stops being cheap shows up here.
    const started = process.hrtime.bigint();
    const checks = runStartupChecks();
    const took = Number(process.hrtime.bigint() - started) / 1e6;
    log('main', `startup checks in ${took.toFixed(2)}ms — ${JSON.stringify(checks)}`);
    log('main', `error reports ${reportsOn() ? 'on' : 'off'} at launch`);
    prepareExtension();
    gateway = createGateway({
      dir: path.join(STATE_DIR, 'gateway'),
      keyStore: { get: store.gatewayKey, set: store.saveGatewayKey },
      secret: SECRET,
      urls: () => serviceUrls,
      version: app.getVersion(),
      // The companion APK the installer bundles; a dev run has none, so /gateway/app.apk answers 404.
      apkPath: app.isPackaged
        ? path.join(process.resourcesPath, 'mobile', 'FastStudy-Companion.apk')
        : null,
      log: (line) => log('gateway', line),
    });
    gateway.onChange((devices) => appWindow.send('faststudy:phones', devices));
    gateway.start();
    appWindow.open(checks);
    // The frontend loads only once all four are healthy: it builds its service clients at module
    // scope, against URLs that do not exist until then.
    runBoot();
  });
}
