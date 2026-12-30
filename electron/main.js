const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  powerMonitor,
  powerSaveBlocker,
  screen,
  shell,
} = require('electron');
// An ES module, loaded by require(esm) — synchronous, which an init that must beat `ready` needs.
const sentryPolicy = require('@faststudy/sentry');
const { runStartupChecks } = require('./checks');
const { APP_ORIGIN, registerScheme, serveBundle } = require('./protocol');
const { reportsOn, sentryEnv, writeSettings } = require('./reports');
const store = require('./store');
const {
  installPending,
  startUpdater,
  updateState,
  updateVersion,
  onUpdateState,
  restartToUpdate,
} = require('./updater');
const { exitKind, reapChildren, signalChildren } = require('./teardown');
const { createGateway } = require('./gateway');
const { createKeepAwake } = require('./keepAwake');
const windowState = require('./windowState');
const { bundlePath } = require('./macUpdate');
const { offerMove } = require('./macMove');
const { adoptHandoff: adoptReceived, receive } = require('./macHandoff');
const { dataFilePath, openDataFileWith, revealDataFile, revealPath } = require('./dataFiles');
const {
  registerHost,
  registerHostMac,
  removeBridge,
  syncExtension,
  writeBridge,
  manifestVersion,
} = require('./extension');

const REPO_ROOT = path.resolve(__dirname, '..');
// One secret per launch, in every child's environment and in the renderer's bridge. 32 bytes of
// hex, not a uuid: the services compare it in constant time and never parse it.
const SECRET = randomBytes(32).toString('hex');
const PORT_LINE = /^FASTSTUDY_PORT=(\d+)$/;
const HEALTH_TIMEOUT_MS = 60_000;
// Longer than a service's own Sentry shutdown flush (~2s), so a clean exit is never cut short.
const KILL_GRACE_MS = 3000;
// Env wins so dev and tests can point elsewhere; the packaged value is stamped into package.json at
// build. Neither set means no DSN anywhere: main and every child report nothing. The user's switch
// does not blank it — it gates each process's transport, so it can flip without a restart.
const SENTRY_DSN = process.env.FASTSTUDY_SENTRY_DSN || require('./package.json').sentryDsn || '';
// One value for main and every child, so all five processes report under the same environment.
const SENTRY_ENVIRONMENT = app.isPackaged ? 'production' : 'development';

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

const LOG_TAIL_BYTES = 200_000;
// The values the scrub reads from env that main holds elsewhere: the secret in a constant, the
// rest in the settings store.
const SCRUB_ENV = ['DATA_ROOT', 'GROQ_API_KEY', 'GEMINI_API_KEY'];

// macOS: what the build this one replaced handed over, read and closed before anything is spawned
// that could inherit the pipe. Null on every launch that is not an update's relaunch (docs/UPDATES.md).
let handoff = process.platform === 'darwin' ? receive(process.env) : null;

// False until `adoptHandoff()` returns: decrypting before then can raise the Keychain prompt the handoff avoids.
let adopted = false;
// An update's relaunch is started from a background shell, so its first window opens unfocused.
let stealFocus = false;

const children = [];
// In-flight SIGTERM→SIGKILL escalations; every exit path waits on them, or the timer dies with main.
const reaping = new Set();
let logFd = null;
let mainWindow = null;
// The window's latest normal size and maximized flag, kept current so the `exit` path can save it
// without touching a window that may already be going away.
let lastWindowState = null;
// The launch screen's whole model: one row per child plus the failure, if the boot hit one.
let bootState = null;
let booting = false;
// Set by a running `boot()`: fails it when a listed child exits, which a reported port can't catch.
let failBoot = null;
// The children that died on their own since the last successful boot, for a page that loads after it.
const stopped = new Set();
let serviceUrls = {};
// The phones' LAN gateway (docs/GATEWAY.md); created once the app is ready, listening only once paired.
let gateway = null;
const keepAwake = createKeepAwake({
  blocker: powerSaveBlocker,
  secret: SECRET,
  log: (line) => log('main', line),
});
// The main-process SDK, loaded only when a DSN is set; null otherwise, and everything here no-ops.
let sentry = null;

// The policy read its flag from main's env at import; the store's answer is the one that counts.
sentryPolicy.setReporting(reportsOn());
// Sentry must init before the app is ready; it runs first so an exception anywhere below is caught.
initSentry();
// Must run before the app is ready, or the scheme is registered too late to be privileged.
registerScheme();

/** Init the main-process SDK from the shared policy, or do nothing when no DSN is set. Inits whether
 *  reports are on or off: off is the policy's transport gate, since a second init throws here. */
function initSentry() {
  if (!sentryPolicy.enabled(SENTRY_DSN)) return;
  sentry = require('@sentry/electron/main');
  sentry.init({
    ...sentryPolicy.options('electron', {
      dsn: SENTRY_DSN,
      version: app.getVersion(),
      environment: SENTRY_ENVIRONMENT,
    }),
    beforeSend,
    // The gate sits under the offline queue: that queue re-sends saved envelopes ~5s after init,
    // past the client's own checks, and the gate drains them unsent while off.
    transport: sentry.makeElectronOfflineTransport(sentryPolicy.gate(sentry.makeElectronTransport)),
    // Renderers reach main over the SDK's own preload, which it registers on the session and which
    // runs sandboxed. No `sentry-ipc://` fallback: its privileged-scheme registration wraps `app://`'s.
    ipcMode: sentry.IPCMode.Classic,
    // A minidump is raw process memory — decrypted keys, DATA_ROOT paths — that no scrub can reach.
    integrations: (defaults) =>
      defaults.filter((integration) => integration.name !== 'SentryMinidump'),
  });
}

/** `beforeSend` for every event main sends, renderer ones included: tagged, scrubbed, and carrying
 *  the scrubbed tail of launch.log as an attachment. */
function beforeSend(event, hint) {
  // The SDK copies a renderer's scope tags onto main's, so main's own events are re-tagged here; a
  // renderer's event carries its own `service` and keeps it.
  if (event.tags?.['event.process'] !== 'renderer') {
    event.tags = { ...event.tags, ...sentryPolicy.tags('electron') };
  }
  return withScrubEnv(() => {
    const scrubbed = sentryPolicy.scrub(event, hint);
    if (!scrubbed) return null;
    const tail = sentryPolicy.scrub({ extra: { log: logTail() } })?.extra.log;
    if (tail) {
      hint.attachments = [
        ...(hint.attachments ?? []),
        { filename: 'launch.log', data: tail, contentType: 'text/plain' },
      ];
    }
    return scrubbed;
  });
}

/** Run `fn` with the values the scrub reads from env set on `process.env`, then restore it: main
 *  holds the secret and the stored settings outside its env. Synchronous, so no spawn sees the swap.
 *  Before the handoff is adopted the stored API keys are skipped: reading them decrypts. */
function withScrubEnv(fn) {
  const stored = adopted ? store.serviceEnv() : { DATA_ROOT: store.read().dataRoot };
  const values = { FASTSTUDY_SECRET: SECRET };
  for (const name of SCRUB_ENV) values[name] = stored[name];
  const saved = {};
  for (const [name, value] of Object.entries(values)) {
    saved[name] = process.env[name];
    if (value) process.env[name] = value;
  }
  try {
    return fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** Writes one `launch.log` line, stamped with the local date and time to the millisecond so a
 *  service's boot cost and a bug's moment read straight off the log. */
function log(source, line) {
  const now = new Date();
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  const stamp =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
  const text = `${stamp} [${source}] ${line}`;
  // Synchronous: a line written at quit (the updater's `install helper started`) must be on disk
  // before the process exits, which a buffered stream does not guarantee.
  if (logFd !== null) {
    try {
      fs.writeSync(logFd, `${text}\n`);
    } catch {
      // A full disk or a closed fd must not take the launcher down with it.
    }
  }
  if (!app.isPackaged) console.log(text);
}

// Truncated per launch: the log is what a bug report carries, and one launch's four children are
// the whole story — appending would grow without bound across a machine's lifetime.
function openLog() {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  logFd = fs.openSync(LOG_FILE, 'w');
  log('main', `FastStudy ${app.getVersion()} — electron ${process.versions.electron}`);
}

function exe(name) {
  return process.platform === 'win32' ? `${name}.exe` : name;
}

/** The four children, in launch-screen order. `bridgeKey` is each one's name in
 *  `window.faststudy.urls`; cwd branches with the command — see docs/BOOT.md. */
function childSpecs() {
  const dev = !app.isPackaged;
  // Not `services.exe`: that image name is Windows' SCM, which `taskkill` refuses to end whatever the path.
  const services = path.join(process.resourcesPath, 'services', exe('faststudy-services'));
  // Packaged, the Node services run on Electron's own binary as node — nothing else ships one.
  const node = (dir, entry) => {
    const staged = path.join(process.resourcesPath, 'downloader', dir);
    return dev
      ? { cwd: path.join(REPO_ROOT, 'downloader', dir), command: 'node', args: [entry] }
      : {
          cwd: staged,
          command: process.execPath,
          args: [path.join(staged, entry)],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        };
  };
  // Both Python services are the one frozen bundle, picked by argv[1], so both run out of its dir.
  const python = (dir, module, mode) =>
    dev
      ? { cwd: path.join(REPO_ROOT, dir), command: 'uv', args: ['run', 'python', module] }
      : { cwd: path.dirname(services), command: services, args: [mode] };
  return [
    {
      name: 'database',
      bridgeKey: 'database',
      ...python('database', 'database_main.py', 'database'),
    },
    {
      name: 'auto',
      bridgeKey: 'autoDownloader',
      ...node('auto', 'app.js'),
    },
    {
      name: 'backend',
      bridgeKey: 'backend',
      ...python('backend', 'backend_main.py', 'backend'),
    },
    {
      name: 'server',
      bridgeKey: 'downloadServer',
      ...node('server', path.join('src', 'index.js')),
    },
  ];
}

/** The environment every child shares: the launch contract plus the stored settings, read from the
 *  store at each boot — a later change reaches a running service through its own `POST /config`. */
function sharedEnv() {
  const packaged = app.isPackaged
    ? {
        FASTSTUDY_BIN_DIR: path.join(process.resourcesPath, 'bin'),
        // The shipped LaTeX cache; its presence also makes tectonic render `--only-cached`.
        TECTONIC_CACHE_DIR: path.join(process.resourcesPath, 'latex'),
      }
    : {};
  return {
    FASTSTUDY_PORT: '0',
    FASTSTUDY_SECRET: SECRET,
    FASTSTUDY_STATE_DIR: STATE_DIR,
    // What each service's Sentry init reads; `release` is `faststudy@<version>` in all five processes.
    FASTSTUDY_VERSION: app.getVersion(),
    SENTRY_ENVIRONMENT,
    ...sentryEnv(SENTRY_DSN),
    ...packaged,
    ...store.serviceEnv(),
  };
}

/** `auto`'s token key, or nothing: with no key store (or a failed key write) it spawns without it
 *  and stores its token in plaintext. The key is never logged. */
function tokenKeyEnv() {
  try {
    const { key, regenerated } = store.tokenKey();
    if (regenerated) log('main', 'token key could not be decrypted and was regenerated');
    if (!key) log('main', 'no token key — auto stores its Moodle token unencrypted');
    return key ? { FASTSTUDY_TOKEN_KEY: key } : {};
  } catch (error) {
    log('main', `token key unavailable: ${error.message}`);
    return {};
  }
}

/** Push the launch screen's state to it. A no-op once the window has navigated to the app, which
 *  is the only other thing that ever loads in this window. */
function publishBoot() {
  mainWindow?.webContents.send('faststudy:boot', bootState);
}

function setService(name, patch) {
  Object.assign(
    bootState.services.find((service) => service.name === name),
    patch,
  );
  publishBoot();
}

// How a bundled binary fails to spawn once antivirus has quarantined it (gone) or is still scanning it.
const QUARANTINE_CODES = new Set(['ENOENT', 'UNKNOWN', 'EPERM', 'EACCES']);

/** The launch screen's error for a child that could not be spawned; the raw error goes to the log. */
function spawnFailure(spec, error) {
  log(spec.name, `spawn failed: ${error.stack ?? error.message}`);
  const bundled =
    app.isPackaged &&
    process.platform === 'win32' &&
    spec.command.startsWith(process.resourcesPath + path.sep) &&
    QUARANTINE_CODES.has(error.code);
  if (!bundled) return new Error(`${spec.name} could not start: ${error.message}`);
  const file = path.basename(spec.command);
  return new Error(
    `Your antivirus probably quarantined FastStudy's ${file}, so the app cannot start.\n\n` +
      `Open Windows Security → Virus & threat protection → Protection history, find ${file}, ` +
      `and choose Restore or Allow. Then click Try again.\n\n` +
      `If it is not listed there, reinstall FastStudy.`,
  );
}

/** Spawn one child and resolve the port it reports on stdout. */
function startChild(spec, env) {
  let child;
  const posix = process.platform !== 'win32';
  try {
    child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: { ...process.env, ...env, ...spec.env, ...(posix && { FASTSTUDY_LIFELINE: '1' }) },
      // POSIX only: stdin is the lifeline, never written or closed, so it hits EOF only when main dies, even by SIGKILL.
      stdio: [posix ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      // Its own process group, so the kill on quit reaches the tools it spawned (ffmpeg, chrome)
      // and not just the service. Windows has no groups; `taskkill /T` is the equivalent there.
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
  } catch (error) {
    // Node throws, rather than emitting 'error', for spawn codes outside a short list — UNKNOWN among them.
    return Promise.reject(spawnFailure(spec, error));
  }
  children.push(child);
  // A child dying first can EPIPE the pipe; it carries no data, so the error is moot.
  child.stdin?.on('error', () => {});
  let reported = false;
  return new Promise((resolve, reject) => {
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      log(spec.name, line);
      const match = PORT_LINE.exec(line);
      // The service listens before printing, so connecting the instant this arrives is safe.
      if (match) {
        reported = true;
        resolve(Number(match[1]));
      }
    });
    readline.createInterface({ input: child.stderr }).on('line', (line) => log(spec.name, line));
    child.on('error', (error) => reject(spawnFailure(spec, error)));
    child.on('exit', (code, signal) => {
      log(spec.name, `exited (${code ?? signal})`);
      const listed = children.includes(child);
      // Still listed means nobody killed it: a dead `server` must not leave its port in the bridge.
      if (spec.name === 'server' && listed) removeBridge(BRIDGE_FILE);
      const kind = exitKind({ listed, booting });
      if (kind) unlistDead(child);
      if (kind === 'stopped') serviceStopped(spec.name);
      const error = new Error(
        `${spec.name} exited (${code ?? signal}) ${reported ? 'during the boot' : 'before reporting its port'}`,
      );
      error.service = spec.name;
      // Before the port line this rejection alone fails the boot; after it, only `failBoot` can.
      reject(error);
      if (kind === 'boot') failBoot?.(error);
    });
  });
}

/** Unlist a child that died on its own and, on POSIX, SIGKILL what its group still holds (chrome
 *  under `auto`). Windows has no group, and a dead pid gives `taskkill /T` no tree — docs/BOOT.md. */
function unlistDead(child) {
  children.splice(children.indexOf(child), 1);
  if (process.platform === 'win32') return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group died with its leader.
  }
}

/** A child died on its own after the boot: remember it and tell the window, whose banner offers the
 *  restart. Remembered, since a page still loading or reloaded later would miss the push. */
function serviceStopped(name) {
  // The backend's runs died with it, or can no longer store anything; only a restart brings either back.
  if (name === 'backend' || name === 'database') keepAwake.stop();
  stopped.add(name);
  log('main', `${name} stopped unexpectedly — window told`);
  mainWindow?.webContents.send('faststudy:service-stopped', name);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until a child answers `/health`, the one route exempt from the secret check. Polled
 *  because a booting child has no channel back to main: its stdout carries the port line alone. */
async function waitForHealth(spec, url, live) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  for (;;) {
    live();
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return;
    } catch {
      // Not yet serving; the child is alive or its exit already rejected the boot.
    }
    if (Date.now() > deadline) {
      throw new Error(
        `${spec.name} did not answer ${url}/health within ${HEALTH_TIMEOUT_MS / 1000}s`,
      );
    }
    await delay(150);
  }
}

/** Start the four, each handed only the peers it calls as plain env vars — valid only while the
 *  call graph stays acyclic (docs/BOOT.md). `auto` calls nobody, so it starts alongside `database`. */
async function boot() {
  // A crash of the last launch can leave one behind, pointing the extension at a dead port.
  removeBridge(BRIDGE_FILE);
  const specs = childSpecs();
  bootState = {
    services: specs.map((spec) => ({ name: spec.name, state: 'pending' })),
    error: null,
    update: null,
    logFile: LOG_FILE,
  };
  publishBoot();
  const shared = sharedEnv();
  const urls = {};
  // Set on the first failure, so the other track spawns nothing more and stops touching bootState.
  let failed = false;
  const live = () => {
    if (failed) throw new Error('boot abandoned');
  };
  // A child that dies once its port is in has no promise left to reject, so it fails the boot here.
  const died = new Promise((_resolve, reject) => {
    failBoot = (error) => {
      failed = true;
      reject(error);
    };
  });
  const up = async (name, env) => {
    const spec = specs.find((candidate) => candidate.name === name);
    live();
    setService(name, { state: 'starting' });
    try {
      const port = await startChild(spec, { ...shared, ...env });
      const url = `http://127.0.0.1:${port}`;
      await waitForHealth(spec, url, live);
      live();
      log('main', `${name} ready on ${url}`);
      setService(name, { state: 'ready' });
      urls[spec.bridgeKey] = url;
      return url;
    } catch (error) {
      // Synchronous, so no other track resumes past a `live()` before the boot is abandoned.
      failed = true;
      error.service ??= name;
      throw error;
    }
  };
  const start = async () => {
    await Promise.all([
      up('database', {}).then((database) => up('backend', { DATABASE_URL: database })),
      // Only `auto` gets the token key, so no other service can read the token it protects.
      up('auto', tokenKeyEnv()),
    ]);
    return up('server', {
      DATABASE_URL: urls.database,
      BACKEND_URL: urls.backend,
      AUTODL_URL: urls.autoDownloader,
    });
  };
  try {
    const server = await Promise.race([start(), died]);
    publishBridge(new URL(server).port);
    return urls;
  } finally {
    failBoot = null;
  }
}

/** Write the bridge file for the native host. A failure costs only the extension's connection, so it
 *  is logged and the boot goes on. Its contents carry the secret and are never logged. */
function publishBridge(port) {
  try {
    writeBridge(BRIDGE_FILE, {
      port: Number(port),
      secret: SECRET,
      extensionVersion: manifestVersion(EXTENSION_SOURCE),
    });
    log('main', `bridge file written: ${BRIDGE_FILE}`);
  } catch (error) {
    log('main', `bridge file not written: ${error.message}`);
  }
}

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
  sentry?.captureException(new Error(`macOS update key handoff failed at ${step}`), {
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
    serviceUrls = await boot();
    stopped.clear();
    keepAwake.start(serviceUrls);
    // The site root, never `/index.html`, which no route matches. Not awaited, to stay off the boot
    // path; the `app loaded` line is what delivery/smoke times boot by.
    const appUrl = `${APP_ORIGIN}/`;
    // `?.` short-circuits the whole chain: a window closed during boot leaves nothing to navigate.
    mainWindow
      ?.loadURL(appUrl)
      .then(() => log('main', `app loaded ${appUrl}`))
      .catch((error) => log('main', `app load failed ${appUrl}: ${error.message}`));
    // After the window navigates, never before, so it stays off the path that decides whether the
    // app comes up — see docs/UPDATES.md.
    startUpdater(log, null, STATE_DIR);
    warmBrowser();
  } catch (error) {
    log('main', `boot failed: ${error.stack ?? error.message}`);
    // A retry re-spawns all four, so a surviving child would hold a port and a second DATA_ROOT writer.
    await stopChildren();
    const failing = bootState.services.find((service) => service.name === error.service);
    // Nothing is running any more, so no row may still read ready.
    for (const service of bootState.services) {
      service.state = service === failing ? 'failed' : 'pending';
    }
    bootState.error = error.message;
    bootState.update = null;
    publishBoot();
    // The one visible update surface: a failed boot may be a bad install the next release fixes.
    // `error` guards the listener from a later successful retry, whose launch must stay silent.
    startUpdater(
      log,
      (phase) => {
        if (!bootState.error) return;
        bootState.update = phase;
        publishBoot();
      },
      STATE_DIR,
    );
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
    // Nothing reads ready while the kill runs; `boot()` then rebuilds the state from scratch.
    for (const service of bootState?.services ?? []) service.state = 'pending';
    mainWindow
      ?.loadFile(path.join(__dirname, 'boot.html'))
      .catch((error) => log('main', `launch screen load failed: ${error.message}`));
    await stopChildren();
  });
}

/** SIGTERM every child now — synchronous, for `process.on('exit')`, which cannot wait. Idempotent:
 *  the list is emptied as it goes. Returns the children still to reap. */
function killChildren() {
  // Here because every exit path and a failed boot pass through it: no service, no bridge file
  // and nothing left to stay awake for.
  removeBridge(BRIDGE_FILE);
  keepAwake.stop();
  return signalChildren(children.splice(0), (line) => log('main', line));
}

/** Stop every child and resolve once each is gone, SIGKILLed if it outlived the grace. */
function stopChildren() {
  const signalled = killChildren();
  if (signalled.length) {
    const pending = reapChildren(signalled, KILL_GRACE_MS, (line) => log('main', line)).finally(
      () => reaping.delete(pending),
    );
    reaping.add(pending);
  }
  return Promise.all(reaping);
}

/** Open one DATA_ROOT file in the user's own app: `undefined` or `{error, code?}`; `database/` resolves the
 *  path (docs/RENDERER.md). */
async function openDataFile(target) {
  const { path: file, ...lookup } = await dataFilePath(target, {
    url: serviceUrls.database,
    secret: SECRET,
  });
  if (lookup.error !== undefined) return lookup;
  // openPath answers the empty string on success and the OS's reason otherwise — it never throws.
  const failure = await shell.openPath(file);
  if (failure) return { error: failure };
}

/** Open a link in the user's browser: `undefined` or `{error}`. http(s) only: `openExternal`
 *  launches whatever handler a scheme is registered to, so an unchecked one can start a program. */
async function openExternalUrl(target) {
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return { error: `not a URL: ${target}` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: `refused scheme: ${parsed.protocol}` };
  }
  try {
    await shell.openExternal(parsed.href);
  } catch (error) {
    return { error: error.message };
  }
}

/** The tail of this launch's log, attached to every Sentry event. `launch.log` is main's to read: it
 *  sits outside `DATA_ROOT` and the renderer has no path to it. */
function logTail() {
  try {
    const { size } = fs.statSync(LOG_FILE);
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const fd = fs.openSync(LOG_FILE, 'r');
    try {
      const buffer = Buffer.alloc(size - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      return (start ? '…\n' : '') + buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return `(could not read ${LOG_FILE}: ${error.message})`;
  }
}

/** Open a phone pairing for Settings: `{ qr, expiresAt }`, or `{ error, code }` — never a throw. */
async function pairPhone() {
  try {
    if (!gateway) throw new Error('the phone gateway is not running');
    const { qr, expiresAt } = await gateway.openPairing();
    return { qr, expiresAt };
  } catch (error) {
    log('gateway', `pairing failed: ${error.message}`);
    return { error: error.message, code: 'gateway_pair_failed' };
  }
}

/** The OS folder dialog for any folder the frontend asks for: the chosen absolute path, or `null` if
 *  canceled. Creates and validates nothing — the caller and its owning service guard the path. */
async function pickFolder(sender, defaultPath) {
  const options = { properties: ['openDirectory', 'createDirectory'] };
  if (typeof defaultPath === 'string' && defaultPath !== '') options.defaultPath = defaultPath;
  const win = BrowserWindow.fromWebContents(sender);
  // A pick the extension triggers finds the window behind Chrome or minimized, and its modal dialog with it.
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    // Windows' focus-stealing rule turns a background focus() into a taskbar flash; topmost bypasses it.
    win.setAlwaysOnTop(true);
    win.focus();
    win.setAlwaysOnTop(false);
  }
  const { canceled, filePaths } = await dialog.showOpenDialog(win, options);
  return canceled || filePaths.length === 0 ? null : filePaths[0];
}

/** The one window of the app: it opens on the launch screen and later navigates to the frontend.
 *  Created before anything is spawned, so the four process starts have something on screen. */
function createWindow(checks) {
  // Drops the default File/Edit/View bar, and with it its Ctrl+R / Ctrl+Shift+I / zoom accelerators.
  Menu.setApplicationMenu(null);
  // Fitted to the primary display, which is where the window opens: centred, never at a saved position.
  const size = windowState.restoredSize(windowState.load(), screen.getPrimaryDisplay().workArea);
  mainWindow = new BrowserWindow({
    width: size.width,
    height: size.height,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const minimum = windowState.minimumSize(
    screen.getDisplayMatching(mainWindow.getBounds()).workArea,
  );
  mainWindow.setMinimumSize(minimum.width, minimum.height);
  // Normal bounds, so a launch restored maximized un-maximizes back to the last normal size.
  // Skipped while minimized, where Windows reports a window maximized before it as not maximized.
  const captureState = () => {
    if (mainWindow.isMinimized()) return;
    const { width, height } = mainWindow.getNormalBounds();
    lastWindowState = { width, height, maximized: mainWindow.isMaximized() };
  };
  for (const event of ['resize', 'maximize', 'unmaximize']) mainWindow.on(event, captureState);
  mainWindow.on('close', () => {
    captureState();
    if (lastWindowState) windowState.save(lastWindowState);
  });
  // The OS preference, not app.getLocale(): the latter resolves against the shipped packs and would report en-US for French.
  const osLocale = () => app.getPreferredSystemLanguages()[0] || app.getLocale();
  // The app's bridge; the URLs are filled in by the time the window navigates to the frontend.
  ipcMain.on('faststudy:config', (event) => {
    event.returnValue = {
      urls: serviceUrls,
      secret: SECRET,
      checks,
      version: app.getVersion(),
      locale: osLocale(),
      defaultDataRoot: DEFAULT_DATA_ROOT,
      errorReports: reportsOn(),
      packaged: app.isPackaged,
      extensionPath: EXTENSION_DIR,
      platform: process.platform,
    };
  });
  // Resolves either way: a folder that cannot open is logged, and the guide shows the path anyway.
  ipcMain.handle('faststudy:extension-reveal', async () => {
    const failure = await shell.openPath(EXTENSION_DIR);
    if (failure) log('main', `could not open ${EXTENSION_DIR}: ${failure}`);
  });
  ipcMain.handle('faststudy:open-file', (event, target) => openDataFile(target));
  ipcMain.handle('faststudy:open-file-with', (event, target) =>
    openDataFileWith(target, { url: serviceUrls.database, secret: SECRET }),
  );
  ipcMain.handle('faststudy:open-reveal', (event, target) =>
    revealDataFile(target, { url: serviceUrls.database, secret: SECRET }, shell.showItemInFolder),
  );
  ipcMain.handle('faststudy:open-reveal-path', (event, path) =>
    revealPath(path, shell.showItemInFolder),
  );
  ipcMain.handle('faststudy:open-external', (event, url) => openExternalUrl(url));
  ipcMain.handle('faststudy:pick-folder', (event, defaultPath) =>
    pickFolder(event.sender, defaultPath),
  );
  ipcMain.handle('faststudy:settings-read', () => store.read());
  ipcMain.handle('faststudy:settings-write', (event, patch) =>
    writeSettings(patch, {
      urls: serviceUrls,
      secret: SECRET,
      setReporting: sentryPolicy.setReporting,
      log,
    }),
  );
  ipcMain.handle('faststudy:boot-state', () => bootState);
  // The app's update row; a snapshot first, since a push can land before the frontend subscribes.
  onUpdateState((state) => mainWindow?.webContents.send('faststudy:update', state));
  ipcMain.handle('faststudy:update-state', () => updateState());
  ipcMain.handle('faststudy:update-version', () => updateVersion());
  // The same for a dead service: a page that loads after the push reads what it missed here.
  ipcMain.handle('faststudy:services-stopped', () => [...stopped]);
  // A failed install has already stopped the services: back to the launch screen and boot them again.
  ipcMain.handle('faststudy:update-restart', () =>
    restartToUpdate(
      stopChildren,
      () => {
        mainWindow?.loadFile(path.join(__dirname, 'boot.html'));
        runBoot();
      },
      log,
    ),
  );
  // Chromium fails in-flight requests across sleep; the frontend holds back its service banner on these.
  for (const event of ['suspend', 'resume']) {
    powerMonitor.on(event, () => mainWindow?.webContents.send('faststudy:power', event));
  }
  // Remote access page (docs/GATEWAY.md): the same action shape as `open`, never a throw.
  ipcMain.handle('faststudy:phones-list', () => gateway?.devices() ?? []);
  ipcMain.handle('faststudy:phones-pair', () => pairPhone());
  ipcMain.handle('faststudy:phones-cancel', () => {
    gateway?.cancelPairing();
  });
  ipcMain.handle('faststudy:phones-revoke', (event, id) => {
    if (typeof id !== 'string') return { error: 'invalid device id' };
    gateway?.revoke(id); // an unknown id is already gone, not a failure
  });
  ipcMain.on('faststudy:phones-language', (event, lang) => gateway?.setLanguage(lang));
  ipcMain.on('faststudy:boot-retry', () => runBoot());
  ipcMain.on('faststudy:services-restart', () => restartServices());
  ipcMain.on('faststudy:boot-quit', () => app.quit());
  // Denied, or the child would inherit the preload and so the secret (docs/RENDERER.md). The log
  // line is how a `target="_blank"` link that skipped `open.ts` shows up at all.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    log('main', `denied window.open: ${url} — UI links must go through open.external`);
    return { action: 'deny' };
  });
  // `maximize()` itself shows a hidden window, so calling it before `show()` never paints the normal size first.
  mainWindow.once('ready-to-show', () => {
    if (size.maximized) mainWindow.maximize();
    mainWindow.show();
    if (stealFocus) app.focus({ steal: true });
    captureState();
  });
  // Nulled so every `mainWindow?.` guard holds: a boot that fails after a close, as quitting
  // mid-boot does, must not send to a destroyed webContents.
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.loadFile(path.join(__dirname, 'boot.html'));
}

// A second launch would put two backends on one timing.db and two writers on one DATA_ROOT, so it
// hands focus to the running window instead.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('window-all-closed', () => app.quit());
  // Synchronous on Windows (`taskkill /F`), so `quit` — and a pending update install — still follows
  // the kill (docs/UPDATES.md); POSIX holds the quit until the reap is done, then quits again.
  app.on('will-quit', (event) => {
    gateway?.stop();
    const done = stopChildren();
    if (!reaping.size) return;
    event.preventDefault();
    done.finally(() => app.quit());
  });
  // The paths that skip `will-quit`; an orphaned service would keep writing DATA_ROOT (docs/BOOT.md).
  process.on('exit', killChildren);
  process.on('exit', () => gateway?.stop());
  // A signal or a crash exits without `close`, so the size is saved from the last snapshot here too.
  process.on('exit', () => lastWindowState && windowState.save(lastWindowState));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => stopChildren().finally(() => process.exit(0)));
  }
  process.on('uncaughtException', (error) => {
    log('main', `uncaught: ${error.stack ?? error.message}`);
    // The SDK's own handler, registered first, has only queued the event; exiting now would drop it.
    Promise.allSettled([stopChildren(), sentry?.flush(2000)]).finally(() => process.exit(1));
  });

  app.whenReady().then(async () => {
    openLog();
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
    gateway.onChange((devices) => mainWindow?.webContents.send('faststudy:phones', devices));
    gateway.start();
    createWindow(checks);
    // The frontend loads only once all four are healthy: it builds its service clients at module
    // scope, against URLs that do not exist until then.
    runBoot();
  });
}
