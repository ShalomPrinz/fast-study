const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { app } = require('electron');
const { sentryEnv } = require('./reports');
const store = require('./store');
const { exitKind, reapChildren, signalChildren } = require('./teardown');
const { removeBridge, writeBridge, manifestVersion } = require('./extension');

const PORT_LINE = /^FASTSTUDY_PORT=(\d+)$/;
const HEALTH_TIMEOUT_MS = 60_000;
// Longer than a service's own Sentry shutdown flush (~2s), so a clean exit is never cut short.
const KILL_GRACE_MS = 3000;

// How a bundled binary fails to spawn once antivirus has quarantined it (gone) or is still scanning it.
const QUARANTINE_CODES = new Set(['ENOENT', 'UNKNOWN', 'EPERM', 'EACCES']);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function exe(name) {
  return process.platform === 'win32' ? `${name}.exe` : name;
}

/** The four children: their specs, spawns, health wait, the launch screen's state, and stopping them.
 *  `booting` reads main's flag, `send` pushes to the window as it is at call time. Creating it spawns
 *  nothing; `boot()` does. */
function createServices({
  log,
  secret,
  stateDir,
  logFile,
  repoRoot,
  bridgeFile,
  extensionSource,
  sentryDsn,
  sentryEnvironment,
  keepAwake,
  booting,
  send,
}) {
  const children = [];
  // In-flight SIGTERM→SIGKILL escalations; every exit path waits on them, or the timer dies with main.
  const reaping = new Set();
  // The launch screen's whole model: one row per child plus the failure, if the boot hit one.
  let bootState = null;
  // Set by a running `boot()`: fails it when a listed child exits, which a reported port can't catch.
  let failBoot = null;
  // The children that died on their own since the last successful boot, for a page that loads after it.
  const stopped = new Set();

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
        ? { cwd: path.join(repoRoot, 'downloader', dir), command: 'node', args: [entry] }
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
        ? { cwd: path.join(repoRoot, dir), command: 'uv', args: ['run', 'python', module] }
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
      FASTSTUDY_SECRET: secret,
      FASTSTUDY_STATE_DIR: stateDir,
      // What each service's Sentry init reads; `release` is `faststudy@<version>` in all five processes.
      FASTSTUDY_VERSION: app.getVersion(),
      SENTRY_ENVIRONMENT: sentryEnvironment,
      ...sentryEnv(sentryDsn),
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
    send('faststudy:boot', bootState);
  }

  function setService(name, patch) {
    Object.assign(
      bootState.services.find((service) => service.name === name),
      patch,
    );
    publishBoot();
  }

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
        if (spec.name === 'server' && listed) removeBridge(bridgeFile);
        const kind = exitKind({ listed, booting: booting() });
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
    send('faststudy:service-stopped', name);
  }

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
    removeBridge(bridgeFile);
    const specs = childSpecs();
    bootState = {
      services: specs.map((spec) => ({ name: spec.name, state: 'pending' })),
      error: null,
      update: null,
      logFile,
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
      writeBridge(bridgeFile, {
        port: Number(port),
        secret,
        extensionVersion: manifestVersion(extensionSource),
      });
      log('main', `bridge file written: ${bridgeFile}`);
    } catch (error) {
      log('main', `bridge file not written: ${error.message}`);
    }
  }

  /** A failed boot on the launch screen: the reason on the child that did not come up. */
  function showFailure(error) {
    const failing = bootState.services.find((service) => service.name === error.service);
    // Nothing is running any more, so no row may still read ready.
    for (const service of bootState.services) {
      service.state = service === failing ? 'failed' : 'pending';
    }
    bootState.error = error.message;
    bootState.update = null;
    publishBoot();
  }

  /** The updater's phase on a failed boot's screen. `error` guards the listener from a later
   *  successful retry, whose launch must stay silent. */
  function showUpdate(phase) {
    if (!bootState.error) return;
    bootState.update = phase;
    publishBoot();
  }

  /** Before a restart's kill: nothing reads ready while it runs; `boot()` then rebuilds the state
   *  from scratch. */
  function resetStates() {
    for (const service of bootState?.services ?? []) service.state = 'pending';
  }

  /** SIGTERM every child now — synchronous, for `process.on('exit')`, which cannot wait. Idempotent:
   *  the list is emptied as it goes. Returns the children still to reap. */
  function killChildren() {
    // Here because every exit path and a failed boot pass through it: no service, no bridge file
    // and nothing left to stay awake for.
    removeBridge(bridgeFile);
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

  return {
    boot,
    bootState: () => bootState,
    showFailure,
    showUpdate,
    resetStates,
    stoppedServices: () => [...stopped],
    clearStopped: () => stopped.clear(),
    killChildren,
    stopChildren,
    isReaping: () => reaping.size > 0,
  };
}

module.exports = { createServices };
