const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
// An ES module, loaded by require(esm) — synchronous, which an init that must beat `ready` needs.
const sentryPolicy = require('@faststudy/sentry');
const store = require('./store');

// Env wins so dev and tests can point elsewhere; the packaged value is stamped into package.json at
// build. Neither set means no DSN anywhere: main and every child report nothing. The user's switch
// does not blank it — it gates each process's transport, so it can flip without a restart.
const SENTRY_DSN = process.env.FASTSTUDY_SENTRY_DSN || require('./package.json').sentryDsn || '';
// One value for main and every child, so all five processes report under the same environment.
const SENTRY_ENVIRONMENT = app.isPackaged ? 'production' : 'development';

const LOG_TAIL_BYTES = 200_000;
// The values the scrub reads from env that main holds elsewhere: the secret in a constant, the
// rest in the settings store.
const SCRUB_ENV = ['DATA_ROOT', 'GROQ_API_KEY', 'GEMINI_API_KEY'];

/** Main's launch.log and its Sentry SDK. `keysAdopted` reads main's handoff flag: false until
 *  `adoptHandoff()` returns. Creating it opens nothing; `openLog` and `initSentry` do. */
function createDiagnostics({ logFile, secret, keysAdopted }) {
  let logFd = null;
  // The main-process SDK, loaded only when a DSN is set; null otherwise, and everything here no-ops.
  let sentry = null;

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
      transport: sentry.makeElectronOfflineTransport(
        sentryPolicy.gate(sentry.makeElectronTransport),
      ),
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
    const stored = keysAdopted() ? store.serviceEnv() : { DATA_ROOT: store.read().dataRoot };
    const values = { FASTSTUDY_SECRET: secret };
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
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    logFd = fs.openSync(logFile, 'w');
    log('main', `FastStudy ${app.getVersion()} — electron ${process.versions.electron}`);
  }

  /** The tail of this launch's log, attached to every Sentry event. `launch.log` is main's to read: it
   *  sits outside `DATA_ROOT` and the renderer has no path to it. */
  function logTail() {
    try {
      const { size } = fs.statSync(logFile);
      const start = Math.max(0, size - LOG_TAIL_BYTES);
      const fd = fs.openSync(logFile, 'r');
      try {
        const buffer = Buffer.alloc(size - start);
        fs.readSync(fd, buffer, 0, buffer.length, start);
        return (start ? '…\n' : '') + buffer.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      return `(could not read ${logFile}: ${error.message})`;
    }
  }

  return {
    log,
    openLog,
    initSentry,
    // Both no-op with no SDK; `flush` then answers undefined rather than a promise.
    captureException: (error, context) => sentry?.captureException(error, context),
    flush: (timeout) => sentry?.flush(timeout),
  };
}

module.exports = { createDiagnostics, SENTRY_DSN, SENTRY_ENVIRONMENT };
