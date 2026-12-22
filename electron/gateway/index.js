const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const { pipeline } = require('node:stream');
const { ensureCert, fingerprint } = require('./cert');
const { openDevices } = require('./devices');
const { matchRoute } = require('./routes');

// The LAN gateway paired phones reach the services through (docs/GATEWAY.md). Listening only while
// a pairing is open or a device is paired; it never logs a secret, token or code.
const PAIRING_MS = 5 * 60_000;
const PAIRING_ATTEMPTS = 5;
const PAIR_BODY_LIMIT = 1024;
const PROXY_BODY_LIMIT = 16 * 1024;
const NAME_LIMIT = 60;
const REQUEST_HEADERS = ['content-type', 'accept', 'last-event-id'];
// An upload streams its body as it comes, so its length is the phone's to state.
const STREAM_HEADERS = ['content-length', 'transfer-encoding'];
const RESPONSE_HEADERS = ['content-type', 'content-length', 'cache-control'];
// A named event, not an SSE comment, so the phone's client sees it and reads silence as a sleeping PC.
const HEARTBEAT_MS = 15_000;
const HEARTBEAT = 'event: heartbeat\ndata: {}\n\n';

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

/** The request body, or null once it passes `limit` (the request is then left unread). */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) return resolve(null);
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.removeAllListeners('data');
        resolve(null);
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** A heartbeat on `res` every HEARTBEAT_MS until it closes, held back while `answer` is mid-event. */
function heartbeat(answer, res) {
  let tail = '\n\n'; // the stream's last bytes; it starts on an event boundary
  let owed = false;
  const atBoundary = () => /(\r?\n){2}$/.test(tail);
  const beat = () => {
    if (!res.writableEnded && !res.destroyed) res.write(HEARTBEAT);
  };
  // Runs after the pipe's own listener, so `tail` is what the phone has already been sent.
  answer.on('data', (chunk) => {
    tail = (tail + chunk.toString('latin1')).slice(-4);
    if (owed && atBoundary()) {
      owed = false;
      beat();
    }
  });
  const timer = setInterval(() => (atBoundary() ? beat() : (owed = true)), HEARTBEAT_MS);
  res.on('close', () => clearInterval(timer));
}

// forward()'s marker for a body piped through as it arrives.
const STREAM = Symbol('stream');

function tooLarge(res) {
  res.setHeader('connection', 'close');
  send(res, 413, { error: 'request body too large', code: 'gateway_body_too_large', params: {} });
}

const addresses = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => (a.family === 'IPv4' || a.family === 4) && !a.internal)
    .map((a) => a.address);

/** `keyStore` holds the TLS private key (`get()` → PEM or null, `set(pem)` throws when it cannot keep it);
 *  `apkPath` is the bundled companion APK `/gateway/app.apk` serves, or null when there is none. */
function createGateway({ dir, keyStore, secret, urls, version, apkPath = null, log }) {
  const devices = openDevices(dir, log);
  let server = null;
  let listening = null;
  let certPem = null;
  let pairing = null; // { code: Buffer, expiresAt, attempts, timer }
  // Per device, the responses still open — revoking a device ends its in-flight calls and streams.
  const live = new Map();
  // The desktop window's language, told to phones by `/gateway/hello`; null until the window sets it.
  let language = null;
  // Called with the device list after a pair or a revoke, so main can push it to the window.
  const listeners = new Set();
  const changed = () => {
    const list = devices.list();
    for (const listener of listeners) {
      try {
        listener(list);
      } catch (error) {
        log(`change listener failed: ${error.message}`);
      }
    }
  };

  function closePairing() {
    if (pairing) clearTimeout(pairing.timer);
    pairing = null;
  }

  /** Listen if anything needs the gateway and nothing listens yet; resolves to the port. */
  function listen() {
    listening ??= new Promise((resolve, reject) => {
      const { key, cert } = ensureCert(dir, keyStore, log);
      certPem = cert;
      const candidate = https.createServer(
        // No whole-request deadline (Node's default is 5 min): a phone's video upload can run longer.
        { key, cert, requestTimeout: 0, headersTimeout: 60_000 },
        (req, res) =>
          handle(req, res).catch((error) => {
            log(`request failed: ${error.message}`);
            res.destroy();
          }),
      );
      const bind = (port) => {
        candidate.once('error', (error) => {
          // EACCES: Windows reserved the saved port (Hyper-V re-draws its excluded ranges on a reboot).
          if ((error.code === 'EADDRINUSE' || error.code === 'EACCES') && port !== 0) {
            log(`port ${port} busy or reserved, taking a new one; phones must pair again`);
            return bind(0);
          }
          reject(error);
        });
        candidate.listen(port, '0.0.0.0', () => {
          server = candidate;
          candidate.removeAllListeners('error');
          candidate.on('error', (error) => log(`listener error: ${error.message}`));
          const actual = candidate.address().port;
          if (actual !== devices.port) devices.setPort(actual);
          log(`listening on port ${actual}`);
          resolve(actual);
        });
      };
      bind(devices.port ?? 0);
    }).catch((error) => {
      listening = null; // a failed listen (or key or certificate save) may be retried
      throw error;
    });
    return listening;
  }

  /** Close the listener, every open connection with it, once no pairing and no device remain. */
  function closeIfUnused() {
    if (pairing || devices.count() || !server) return;
    server.close();
    server.closeAllConnections();
    server = null;
    listening = null;
    log('stopped: no pairing open and no device paired');
  }

  async function pair(req, res) {
    const body = await readBody(req, PAIR_BODY_LIMIT);
    if (body === null) return tooLarge(res);
    let input;
    try {
      input = JSON.parse(body.toString('utf8'));
    } catch {
      input = null;
    }
    const name =
      typeof input?.name === 'string' ? input.name.trim() : input?.name === undefined ? '' : null;
    if (typeof input?.code !== 'string' || name === null || name.length > NAME_LIMIT) {
      return send(res, 400, {
        error: 'body must be JSON {code, name}',
        code: 'gateway_bad_request',
        params: {},
      });
    }
    if (!pairing || Date.now() >= pairing.expiresAt) {
      closePairing();
      res.once('finish', closeIfUnused);
      return send(res, 403, {
        error: 'no pairing is open',
        code: 'gateway_pairing_closed',
        params: {},
      });
    }
    const given = Buffer.from(input.code);
    if (given.length !== pairing.code.length || !crypto.timingSafeEqual(given, pairing.code)) {
      if (++pairing.attempts >= PAIRING_ATTEMPTS) {
        log('pairing closed after too many wrong codes');
        closePairing();
        res.once('finish', closeIfUnused);
      }
      return send(res, 403, {
        error: 'wrong pairing code',
        code: 'gateway_pairing_code_invalid',
        params: {},
      });
    }
    closePairing();
    const paired = devices.add(name || 'Phone');
    log(`paired device ${paired.deviceId}`);
    send(res, 200, paired);
    changed();
  }

  /** Stream the companion APK, opened once so a file swapped mid-call cannot change its length. */
  async function sendApk(res) {
    let file = null;
    let stat = null;
    try {
      if (apkPath) file = await fs.promises.open(apkPath, 'r');
      stat = file && (await file.stat());
    } catch {
      // unreadable: answered as unavailable below
    }
    if (!stat?.isFile()) {
      await file?.close().catch(() => {});
      return send(res, 404, {
        error: 'no companion app is bundled',
        code: 'gateway_app_unavailable',
        params: {},
      });
    }
    res.writeHead(200, {
      'content-type': 'application/vnd.android.package-archive',
      'content-length': stat.size,
    });
    // A hang-up or revoke destroys `res`, and the pipeline closes the file with it.
    pipeline(file.createReadStream(), res, (error) => {
      if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE')
        log(`app download failed: ${error.message}`);
    });
  }

  function proxy(req, res, route) {
    const base = urls()[route.key];
    if (!base) {
      return send(res, 503, {
        error: `${route.key} is not running`,
        code: 'gateway_service_unavailable',
        params: { service: route.key },
      });
    }
    const headers = { 'x-faststudy-secret': secret };
    for (const name of REQUEST_HEADERS)
      if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    if (route.stream)
      for (const name of STREAM_HEADERS)
        if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    const forward = (body) => {
      if (Buffer.isBuffer(body)) headers['content-length'] = body.length;
      const target = new URL(base);
      const upstream = http.request(
        // Unpooled: a revoked or hung-up phone destroys this socket, never one another call reuses.
        {
          hostname: target.hostname,
          port: target.port,
          method: req.method,
          path: route.path,
          headers,
          agent: false,
        },
        (answer) => {
          const copied = {};
          for (const name of RESPONSE_HEADERS)
            if (answer.headers[name] !== undefined) copied[name] = answer.headers[name];
          res.writeHead(answer.statusCode, copied);
          res.flushHeaders(); // an SSE stream's headers must reach the phone before its first event
          answer.pipe(res);
          if (/^text\/event-stream\b/.test(answer.headers['content-type'] ?? ''))
            heartbeat(answer, res);
          // A peer that dies mid-stream never ends the pipe; close the phone's side so its SSE reconnects.
          answer.on('close', () => answer.complete || res.destroy());
        },
      );
      upstream.on('error', (error) => {
        if (res.destroyed) return;
        if (res.headersSent) return res.destroy();
        log(`${route.key} ${req.method} failed: ${error.message}`);
        send(res, 502, {
          error: `${route.key} did not answer`,
          code: 'gateway_upstream_failed',
          params: { service: route.key },
        });
      });
      // The phone hung up, or was revoked: stop the upstream call or SSE stream with it.
      res.on('close', () => upstream.destroy());
      if (body === STREAM) return req.pipe(upstream);
      upstream.end(body);
    };
    if (route.stream) return forward(STREAM);
    if (req.method !== 'POST') return forward(null);
    return readBody(req, PROXY_BODY_LIMIT).then((body) =>
      body === null ? tooLarge(res) : forward(body),
    );
  }

  async function handle(req, res) {
    if (req.method === 'POST' && req.url === '/pair') return pair(req, res);
    const auth = req.headers.authorization ?? '';
    const device = auth.startsWith('Bearer ') ? devices.authenticate(auth.slice(7)) : null;
    if (!device)
      return send(res, 401, {
        error: 'missing or unknown token',
        code: 'gateway_unauthorized',
        params: {},
      });
    devices.touch(device);
    if (!live.has(device.id)) live.set(device.id, new Set());
    live.get(device.id).add(res);
    res.on('close', () => live.get(device.id)?.delete(res));
    if (req.method === 'GET' && req.url === '/gateway/hello')
      return send(res, 200, { version, language });
    if (req.method === 'GET' && req.url === '/gateway/app.apk') return sendApk(res);
    const route = matchRoute(req.method, req.url);
    if (!route)
      return send(res, 404, {
        error: 'route not allowed',
        code: 'gateway_route_refused',
        params: {},
      });
    return proxy(req, res, route);
  }

  return {
    /** Listen when a device is already paired; a failure is logged, never thrown into boot. */
    async start() {
      if (!devices.count()) return;
      try {
        await listen();
      } catch (error) {
        log(`could not start: ${error.message}`);
      }
    },

    /** Open a pairing, replacing any open one, and listen for it. */
    async openPairing() {
      closePairing();
      const code = crypto.randomBytes(32).toString('base64url');
      const expiresAt = Date.now() + PAIRING_MS;
      const timer = setTimeout(() => {
        closePairing();
        closeIfUnused();
      }, PAIRING_MS).unref();
      pairing = { code: Buffer.from(code), expiresAt, attempts: 0, timer };
      try {
        const port = await listen();
        // Cancelled while the listener started: close it again and report no pairing.
        if (pairing?.code.toString() !== code) {
          closeIfUnused();
          throw new Error('pairing cancelled');
        }
        log('pairing opened');
        const fp = fingerprint(certPem);
        const lan = addresses();
        // The exact string the pairing QR encodes, the phone app's contract (docs/GATEWAY.md).
        const qr = JSON.stringify({ v: 1, addresses: lan, port, code, fingerprint: fp });
        return { code, expiresAt, port, fingerprint: fp, addresses: lan, qr };
      } catch (error) {
        if (pairing?.code.toString() === code) closePairing(); // never a newer pairing's
        throw error;
      }
    },

    /** Close an open pairing, and the listener with it when no device is paired. */
    cancelPairing() {
      if (pairing) log('pairing cancelled');
      closePairing();
      closeIfUnused(); // also when a cancel raced the listen and found no pairing left
    },

    devices: () => devices.list(),

    /** Call `listener(devices)` after every pair and revoke; returns its unsubscribe. */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** The language `/gateway/hello` reports: 'he' or 'en'; anything else is ignored. */
    setLanguage(lang) {
      if (lang === 'he' || lang === 'en') language = lang;
    },

    /** Forget a device and end its open calls; true when it was paired. */
    revoke(id) {
      if (!devices.remove(id)) return false;
      for (const res of live.get(id) ?? []) res.destroy();
      live.delete(id);
      log(`revoked device ${id}`);
      closeIfUnused();
      changed();
      return true;
    },

    /** Close the listener and every connection; synchronous, so every quit path can call it. */
    stop() {
      closePairing();
      if (!server) return;
      server.close();
      server.closeAllConnections();
      server = null;
      listening = null;
    },
  };
}

module.exports = { createGateway };
