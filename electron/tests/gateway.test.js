const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { afterEach, beforeEach, mock, test } = require('node:test');

const { createGateway } = require('../gateway');

const SECRET = 'launch-secret-value';
let dir;
let keyStore;
let gateways;
let lines;
let stubs;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-'));
  // In-memory `gateway_key`, shared by every gateway a test restarts.
  keyStore = { pem: null, get: () => keyStore.pem, set: (pem) => (keyStore.pem = pem) };
  gateways = [];
  lines = [];
  stubs = [];
});
afterEach(async () => {
  mock.timers.reset();
  for (const gw of gateways) gw.stop();
  // Let stopped streams close and clear their heartbeat timers before a test mocks setInterval.
  await new Promise((r) => setImmediate(r));
  await Promise.all(stubs.map((s) => new Promise((r) => (s.closeAllConnections(), s.close(r)))));
  fs.rmSync(dir, { recursive: true, force: true });
});

function gateway(urls = {}, options = {}) {
  const gw = createGateway({
    dir,
    keyStore,
    secret: SECRET,
    urls: () => urls,
    version: '9.9.9',
    log: (l) => lines.push(l),
    ...options,
  });
  gateways.push(gw);
  return gw;
}

/** A local service that records each request and answers it with `handler` (default: echo JSON). */
async function upstream(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    const entry = { method: req.method, url: req.url, headers: req.headers, closed: false };
    seen.push(entry);
    req.socket.on('close', () => (entry.closed = true));
    req.on('end', () => {
      entry.body = body;
      if (handler) return handler(req, res);
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-extra': '1',
        'set-cookie': 'a=b',
      });
      res.end('{"ok":true}');
    });
  });
  stubs.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

const certPem = () => fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');

function open(port, { method = 'GET', url, token, body, headers = {} }) {
  return https
    .request({
      host: '127.0.0.1',
      port,
      method,
      path: url,
      agent: false,
      ca: certPem(),
      checkServerIdentity: () => undefined, // the phone pins the fingerprint; there is no host name
      headers: { ...headers, ...(token && { authorization: `Bearer ${token}` }) },
    })
    .end(body);
}

function call(port, options) {
  return new Promise((resolve, reject) => {
    const req = open(port, options);
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
  });
}

const json = (value) => ({
  body: JSON.stringify(value),
  headers: { 'content-type': 'application/json' },
});

async function pair(gw, name = 'Pixel') {
  const pairing = await gw.openPairing();
  const res = await call(pairing.port, {
    method: 'POST',
    url: '/pair',
    ...json({ code: pairing.code, name }),
  });
  assert.equal(res.status, 200);
  return { port: pairing.port, pairing, ...res.json };
}

const refused = (port) =>
  assert.rejects(call(port, { url: '/gateway/hello' }), (e) =>
    ['ECONNREFUSED', 'ECONNRESET'].includes(e.code),
  );

test('nothing listens until a pairing is opened', async () => {
  const gw = gateway();
  await gw.start();
  assert.equal(fs.existsSync(path.join(dir, 'devices.json')), false);
  const pairing = await gw.openPairing();
  assert.match(pairing.code, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(pairing.expiresAt > Date.now() && pairing.port > 0);
  assert.ok(Array.isArray(pairing.addresses));
  assert.match(keyStore.pem, /BEGIN PRIVATE KEY/);
  assert.equal(fs.existsSync(path.join(dir, 'key.pem')), false);
});

test('pairing trades the code once for a token, stored only as a hash', async () => {
  const gw = gateway();
  const { port, pairing, deviceId, token } = await pair(gw, '  My Pixel  ');
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    gw.devices().map((d) => [d.id, d.name]),
    [[deviceId, 'My Pixel']],
  );
  const again = await call(port, { method: 'POST', url: '/pair', ...json({ code: pairing.code }) });
  assert.equal(again.status, 403);
  assert.equal(again.json.code, 'gateway_pairing_closed');
  const saved = fs.readFileSync(path.join(dir, 'devices.json'), 'utf8');
  assert.ok(!saved.includes(token));
  assert.ok(saved.includes(crypto.createHash('sha256').update(token).digest('hex')));
  assert.equal(JSON.parse(saved).port, port);
  for (const l of lines)
    for (const secret of [SECRET, token, pairing.code]) assert.ok(!l.includes(secret), l);
});

test('a name defaults to Phone; a bad body or name is refused before the code is tried', async () => {
  const gw = gateway();
  const pairing = await gw.openPairing();
  const post = (options) => call(pairing.port, { method: 'POST', url: '/pair', ...options });
  assert.equal((await post({ body: '{nope' })).json.code, 'gateway_bad_request');
  assert.equal(
    (await post(json({ code: pairing.code, name: 'x'.repeat(61) }))).json.code,
    'gateway_bad_request',
  );
  assert.equal((await post(json({ code: pairing.code, name: 7 }))).status, 400);
  assert.equal((await post(json({ code: pairing.code, name: 'x'.repeat(2000) }))).status, 413);
  const ok = await post(json({ code: pairing.code }));
  assert.equal(ok.status, 200);
  assert.equal(gw.devices()[0].name, 'Phone');
});

test('five wrong codes close the pairing, and with no device the listener', async () => {
  const gw = gateway();
  const { port } = await pair(gw);
  let pairing = await gw.openPairing();
  for (let i = 0; i < 5; i++) {
    const res = await call(port, { method: 'POST', url: '/pair', ...json({ code: 'wrong' }) });
    assert.equal(res.json.code, 'gateway_pairing_code_invalid');
  }
  const late = await call(port, { method: 'POST', url: '/pair', ...json({ code: pairing.code }) });
  assert.equal(late.json.code, 'gateway_pairing_closed');

  gw.revoke(gw.devices()[0].id);
  await refused(port);
  pairing = await gw.openPairing();
  for (let i = 0; i < 5; i++) {
    await call(pairing.port, {
      method: 'POST',
      url: '/pair',
      ...json({ code: pairing.code.slice(1) + 'x' }),
    });
  }
  await refused(pairing.port);
});

test('an expired pairing is closed', async () => {
  const gw = gateway();
  const { port } = await pair(gw);
  const pairing = await gw.openPairing();
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  mock.timers.setTime(pairing.expiresAt);
  const res = await call(port, { method: 'POST', url: '/pair', ...json({ code: pairing.code }) });
  assert.equal(res.status, 403);
  assert.equal(res.json.code, 'gateway_pairing_closed');
});

test('every route but /pair needs a paired device token', async () => {
  const gw = gateway();
  const { port, token } = await pair(gw);
  for (const t of [undefined, 'f'.repeat(64), `${token}0`]) {
    const res = await call(port, { url: '/gateway/hello', token: t });
    assert.equal(res.status, 401);
    assert.deepEqual(res.json, {
      error: 'missing or unknown token',
      code: 'gateway_unauthorized',
      params: {},
    });
  }
  assert.equal(
    (await call(port, { url: '/database/tree', headers: { authorization: token } })).status,
    401,
  );
  const hello = await call(port, { url: '/gateway/hello', token });
  assert.deepEqual([hello.status, hello.json], [200, { version: '9.9.9', language: null }]);
});

test('cancelPairing refuses the code, and closes the listener when nothing is paired', async () => {
  const gw = gateway();
  const { port } = await pair(gw);
  const pairing = await gw.openPairing();
  gw.cancelPairing();
  const res = await call(port, { method: 'POST', url: '/pair', ...json({ code: pairing.code }) });
  assert.equal(res.json.code, 'gateway_pairing_closed');
  assert.equal(gw.devices().length, 1);

  gw.revoke(gw.devices()[0].id);
  const next = await gw.openPairing();
  gw.cancelPairing();
  await refused(next.port);
  gw.cancelPairing(); // nothing open: a no-op
});

test('a cancel during the first listen rejects the pairing and leaves nothing listening', async () => {
  const gw = gateway();
  const opening = gw.openPairing();
  gw.cancelPairing();
  await assert.rejects(opening, /pairing cancelled/);
  const again = await gw.openPairing(); // a newer pairing survives an older one's failure
  gw.cancelPairing();
  await refused(again.port);
});

test('onChange fires with the device list after a pair and a revoke', async () => {
  const gw = gateway();
  const seen = [];
  const unsubscribe = gw.onChange((list) => seen.push(list.map((d) => d.name)));
  const a = await pair(gw, 'A');
  await pair(gw, 'B');
  assert.equal(gw.revoke('unknown'), false);
  gw.revoke(a.deviceId);
  assert.deepEqual(seen, [['A'], ['A', 'B'], ['B']]);
  unsubscribe();
  gw.revoke(gw.devices()[0].id);
  assert.equal(seen.length, 3);
});

test('the pairing QR payload is compact JSON matching the returned fields', async () => {
  const gw = gateway();
  const pairing = await gw.openPairing();
  const payload = JSON.parse(pairing.qr);
  assert.deepEqual(payload, {
    v: 1,
    addresses: pairing.addresses,
    port: pairing.port,
    code: pairing.code,
    fingerprint: pairing.fingerprint,
  });
  assert.equal(pairing.qr, JSON.stringify(payload));
  assert.deepEqual(Object.keys(payload), ['v', 'addresses', 'port', 'code', 'fingerprint']);
  assert.equal(payload.fingerprint, new crypto.X509Certificate(certPem()).fingerprint256);
});

test('hello reports the language once set; anything but he or en is ignored', async () => {
  const gw = gateway();
  const { port, token } = await pair(gw);
  const language = async () => (await call(port, { url: '/gateway/hello', token })).json.language;
  assert.equal(await language(), null);
  gw.setLanguage('fr');
  assert.equal(await language(), null);
  gw.setLanguage('he');
  assert.equal(await language(), 'he');
  for (const bad of ['EN', 'he-IL', null, 7]) gw.setLanguage(bad);
  assert.equal(await language(), 'he');
  gw.setLanguage('en');
  assert.equal(await language(), 'en');
});

test('allowed routes reach the service with the secret; the rest are refused', async () => {
  const db = await upstream();
  const dl = await upstream();
  const gw = gateway({ database: db.url, downloadServer: dl.url });
  const { port, token } = await pair(gw);

  const tree = await call(port, {
    url: '/database/tree',
    token,
    headers: { accept: 'application/json', cookie: 'x' },
  });
  assert.deepEqual([tree.status, tree.json], [200, { ok: true }]);
  assert.equal(tree.headers['x-extra'], undefined);
  assert.equal(tree.headers['set-cookie'], undefined);
  const [seen] = db.seen;
  assert.equal(seen.url, '/tree');
  assert.equal(seen.headers['x-faststudy-secret'], SECRET);
  assert.equal(seen.headers.accept, 'application/json');
  assert.equal(seen.headers.authorization, undefined);
  assert.equal(seen.headers.cookie, undefined);

  const summary = '/courses/Calc%201/lectures/L%231/summary?kind=recitation';
  assert.equal((await call(port, { url: `/database${summary}`, token })).status, 200);
  assert.equal(db.seen[1].url, summary);

  const sent = await call(port, {
    method: 'POST',
    url: '/downloader/download-url',
    token,
    ...json({ url: 'https://x' }),
  });
  assert.equal(sent.status, 200);
  assert.deepEqual(
    [dl.seen[0].body, dl.seen[0].headers['content-type']],
    ['{"url":"https://x"}', 'application/json'],
  );
  const big = await call(port, {
    method: 'POST',
    url: '/downloader/download-url',
    token,
    body: 'x'.repeat(17_000),
  });
  assert.equal(big.json.code, 'gateway_body_too_large');

  for (const [method, url] of [
    ['DELETE', '/database/tree'],
    ['GET', '/database/settings'],
    ['GET', '/database/courses/a%2Fb/lectures/L/summary'],
    ['GET', '/database/courses/../lectures/L/summary'],
    ['GET', '/downloader/events?picker=1'],
  ]) {
    const res = await call(port, { method, url, token });
    assert.deepEqual([res.status, res.json.code], [404, 'gateway_route_refused'], url);
  }
  assert.equal(db.seen.length, 2);
  assert.equal(dl.seen.length, 1);

  const down = await call(port, { url: '/backend/status', token });
  assert.deepEqual(
    [down.status, down.json.code, down.json.params],
    [503, 'gateway_service_unavailable', { service: 'backend' }],
  );
});

test('marking a lecture done and clearing it reach the database with no body', async () => {
  const db = await upstream((_req, res) => res.writeHead(204).end());
  const gw = gateway({ database: db.url });
  const { port, token } = await pair(gw);
  const url = '/courses/Calc%201/lectures/L1/done?kind=recitation';
  for (const method of ['PUT', 'DELETE']) {
    // The phone's transport opens a body for both, with nothing in it.
    const res = await call(port, {
      method,
      url: `/database${url}`,
      token,
      headers: { 'content-length': '0' },
    });
    assert.deepEqual([res.status, res.text], [204, '']);
  }
  assert.deepEqual(
    db.seen.map(({ method, url, body }) => [method, url, body]),
    [
      ['PUT', url, ''],
      ['DELETE', url, ''],
    ],
  );
});

test('an upload streams past the JSON body limit, with its length and type', async () => {
  const db = await upstream();
  const gw = gateway({ database: db.url });
  const { port, token } = await pair(gw);
  const video = 'v'.repeat(100_000);
  const res = await call(port, {
    method: 'PUT',
    url: '/database/courses/C/lectures/L/video?kind=recitation',
    token,
    body: video,
    headers: { 'content-type': 'video/mp4', 'content-length': video.length },
  });
  assert.equal(res.status, 200);
  const [seen] = db.seen;
  assert.deepEqual(
    [seen.method, seen.url, seen.body.length, seen.headers['content-type']],
    ['PUT', '/courses/C/lectures/L/video?kind=recitation', video.length, 'video/mp4'],
  );
  assert.equal(seen.headers['content-length'], String(video.length));
});

test('the listener sets no whole-request deadline but keeps the header one', async () => {
  const https = require('node:https');
  const create = https.createServer;
  const options = [];
  https.createServer = (opts, ...rest) => (options.push(opts), create(opts, ...rest));
  try {
    const gw = gateway({});
    await pair(gw);
  } finally {
    https.createServer = create;
  }
  assert.deepEqual([options[0].requestTimeout, options[0].headersTimeout], [0, 60_000]);
});

test('an unreachable service answers 502', async () => {
  const free = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => free.once('listening', r));
  const url = `http://127.0.0.1:${free.address().port}`;
  await new Promise((r) => free.close(r));
  const gw = gateway({ backend: url });
  const { port, token } = await pair(gw);
  const res = await call(port, { url: '/backend/status', token });
  assert.deepEqual([res.status, res.json.code], [502, 'gateway_upstream_failed']);
});

/** An SSE stub: sends one event, then holds the stream open. */
const sse = () =>
  upstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write('data: one\n\n');
  });

function stream(port, token, url) {
  return new Promise((resolve, reject) => {
    const req = open(port, {
      url,
      token,
      headers: { accept: 'text/event-stream', 'last-event-id': '4' },
    });
    req.on('error', reject);
    req.on('response', (res) => {
      res.once('data', (chunk) => resolve({ req, res, first: String(chunk) }));
    });
  });
}

const until = async (check) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check());
};

test('SSE flows through, and a phone hanging up ends the upstream stream', async () => {
  const db = await sse();
  const gw = gateway({ database: db.url });
  const { port, token } = await pair(gw);
  const { req, res, first } = await stream(port, token, '/database/events');
  assert.equal(first, 'data: one\n\n');
  assert.equal(res.headers['content-type'], 'text/event-stream');
  assert.equal(db.seen[0].headers['last-event-id'], '4');
  assert.equal(db.seen[0].headers['x-faststudy-secret'], SECRET);
  assert.equal(db.seen[0].headers.authorization, undefined);
  req.destroy();
  await until(() => db.seen[0].closed);
});

test("a peer dying mid-stream closes the phone's stream", { timeout: 5000 }, async () => {
  let held;
  const db = await upstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: one\n\n');
    held = res;
  });
  const gw = gateway({ database: db.url });
  const { port, token } = await pair(gw);
  const { res } = await stream(port, token, '/database/events');
  const ended = new Promise((r) => res.on('close', r));
  held.socket.destroy();
  await ended;
});

const HEARTBEAT = 'event: heartbeat\ndata: {}\n\n';
const settle = () => new Promise((r) => setTimeout(r, 50));
const timers = () => process.getActiveResourcesInfo().filter((t) => t === 'Timeout').length;

test('an SSE stream gets a heartbeat every 15 s, never inside an event', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  let held;
  const db = await upstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: one\n\n');
    held = res;
  });
  const gw = gateway({ database: db.url });
  const { port, token } = await pair(gw);
  const { res } = await stream(port, token, '/database/events');
  let text = '';
  res.on('data', (c) => (text += c));
  mock.timers.tick(14_999);
  await settle();
  assert.equal(text, '');
  mock.timers.tick(1);
  await until(() => text === HEARTBEAT);
  held.write('data: tw');
  await until(() => text.endsWith('data: tw'));
  mock.timers.tick(15_000);
  await settle();
  assert.equal(text, `${HEARTBEAT}data: tw`);
  held.write('o\n\n');
  await until(() => text === `${HEARTBEAT}data: two\n\n${HEARTBEAT}`);
});

test('a heartbeat timer stops when the phone hangs up or the stream ends', async () => {
  let held;
  const db = await upstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: one\n\n');
    held = res;
  });
  const gw = gateway({ database: db.url });
  const { port, token } = await pair(gw);
  const before = timers();
  const first = await stream(port, token, '/database/events');
  assert.equal(timers(), before + 1);
  first.req.destroy();
  await until(() => timers() === before);
  const second = await stream(port, token, '/database/events');
  assert.equal(timers(), before + 1);
  held.end();
  await new Promise((r) => second.res.on('end', r));
  await until(() => timers() === before);
});

test('a JSON route gets no heartbeat timer', async () => {
  const backend = await upstream();
  const gw = gateway({ backend: backend.url });
  const { port, token } = await pair(gw);
  const before = timers();
  const req = open(port, { url: '/backend/status', token });
  const res = await new Promise((r) => req.on('response', r));
  assert.equal(timers(), before);
  res.resume();
});

test("revoking ends the device's streams and token; the last revoke stops the listener", async () => {
  const db = await sse();
  const gw = gateway({ database: db.url });
  const a = await pair(gw, 'A');
  const b = await pair(gw, 'B');
  const { res } = await stream(a.port, a.token, '/database/events');
  const ended = new Promise((r) => res.on('close', r));
  assert.equal(gw.revoke(a.deviceId), true);
  await ended;
  await until(() => db.seen[0].closed);
  assert.equal((await call(a.port, { url: '/gateway/hello', token: a.token })).status, 401);
  assert.equal((await call(a.port, { url: '/gateway/hello', token: b.token })).status, 200);
  assert.equal(gw.revoke(a.deviceId), false);
  gw.revoke(b.deviceId);
  assert.deepEqual(gw.devices(), []);
  await refused(a.port);
});

test('a restart reuses the saved port, and takes a new one when it is busy', async () => {
  const first = gateway();
  const { port, token } = await pair(first);
  const cert = certPem();
  first.stop();
  await refused(port);

  const second = gateway();
  await second.start();
  assert.equal((await call(port, { url: '/gateway/hello', token })).status, 200);
  assert.equal(certPem(), cert); // the stored key and cert.pem are reused, so the pin holds
  second.stop();

  const squatter = net.createServer().listen(port, '0.0.0.0');
  await new Promise((r) => squatter.once('listening', r));
  try {
    const third = gateway();
    await third.start();
    const moved = JSON.parse(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8')).port;
    assert.notEqual(moved, port);
    assert.equal((await call(moved, { url: '/gateway/hello', token })).status, 200);
    assert.ok(lines.some((l) => l.includes('busy')));
  } finally {
    squatter.close();
  }
});

test('a saved port Windows has reserved is replaced, not a gateway that never starts', async () => {
  const first = gateway();
  const { port, token } = await pair(first);
  first.stop();
  await refused(port);

  const listen = net.Server.prototype.listen;
  const denied = mock.method(net.Server.prototype, 'listen', function (at, ...rest) {
    if (at !== port) return listen.call(this, at, ...rest);
    const error = Object.assign(new Error(`listen EACCES ${port}`), { code: 'EACCES' });
    process.nextTick(() => this.emit('error', error));
    return this;
  });
  try {
    await gateway().start();
  } finally {
    denied.mock.restore();
  }
  const moved = JSON.parse(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8')).port;
  assert.notEqual(moved, port);
  assert.equal((await call(moved, { url: '/gateway/hello', token })).status, 200);
});

test('a paired device downloads the bundled APK; no token gets 401', async () => {
  const apk = path.join(dir, 'app.apk');
  const bytes = crypto.randomBytes(70_000);
  fs.writeFileSync(apk, bytes);
  const gw = gateway({}, { apkPath: apk });
  const { port, token } = await pair(gw);
  assert.equal((await call(port, { url: '/gateway/app.apk' })).status, 401);
  const got = await new Promise((resolve, reject) => {
    const req = open(port, { url: '/gateway/app.apk', token });
    req.on('error', reject);
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    });
  });
  assert.equal(got.res.statusCode, 200);
  assert.equal(got.res.headers['content-type'], 'application/vnd.android.package-archive');
  assert.equal(got.res.headers['content-length'], String(bytes.length));
  assert.ok(got.body.equals(bytes));
  assert.equal((await call(port, { url: '/gateway/app.apk?x=1', token })).status, 404);
});

test('with no APK path, or the file missing, the download is 404 gateway_app_unavailable', async () => {
  const unavailable = {
    error: 'no companion app is bundled',
    code: 'gateway_app_unavailable',
    params: {},
  };
  for (const options of [{}, { apkPath: path.join(dir, 'missing.apk') }, { apkPath: dir }]) {
    const gw = gateway({}, options);
    const { port, token } = await pair(gw);
    const res = await call(port, { url: '/gateway/app.apk', token });
    assert.deepEqual([res.status, res.json], [404, unavailable]);
    gw.stop();
  }
});

test('revoking a device ends its APK download', { timeout: 10_000 }, async () => {
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, '');
  fs.truncateSync(apk, 512 * 1024 * 1024); // sparse, and far past what socket buffers can hold
  const gw = gateway({}, { apkPath: apk });
  const { port, token, deviceId } = await pair(gw);
  const other = await pair(gw, 'B'); // keeps the listener up, so only per-device tracking ends it
  const res = await new Promise((resolve, reject) => {
    const req = open(port, { url: '/gateway/app.apk', token });
    req.on('error', reject);
    req.on('response', resolve);
  });
  res.pause(); // keep the download in flight
  const ended = new Promise((r) => res.on('close', r));
  gw.revoke(deviceId);
  res.resume();
  await ended;
  assert.equal(res.complete, false);
  assert.equal((await call(port, { url: '/gateway/hello', token: other.token })).status, 200);
  gw.stop();
});

test('lastSeen is kept in memory and written at most once a minute', async () => {
  const gw = gateway();
  const { port, token, deviceId } = await pair(gw);
  const stored = () =>
    JSON.parse(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8')).devices[0].lastSeen;
  const before = stored();
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 1000 });
  await call(port, { url: '/gateway/hello', token });
  assert.equal(stored(), before);
  assert.equal(gw.devices().find((d) => d.id === deviceId).lastSeen, Date.now());
  mock.timers.setTime(before + 61_000);
  await call(port, { url: '/gateway/hello', token });
  assert.equal(stored(), before + 61_000);
});
