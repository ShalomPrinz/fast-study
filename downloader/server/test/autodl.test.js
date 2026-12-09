// The edge to auto/: /resolve over node:http (a waiting call outlives undici's 300s headers timeout),
// its failure codes, and Moodle files fetched from auto with the secret and the wait marker, which
// curl reads from a file rather than argv. auto is a local stand-in; nothing leaves loopback.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// The stand-in's behaviour per test; it records what each request carried.
let answer = (req, res) => res.end();
const seen = [];
const auto = http.createServer((req, res) => {
  seen.push({ path: req.url, wait: req.headers['x-faststudy-moodle-wait'] ?? null });
  answer(req, res);
});
await new Promise((r) => auto.listen(0, '127.0.0.1', r));
test.after(() => {
  auto.closeAllConnections();
  auto.close();
});

process.env.AUTODL_URL = `http://127.0.0.1:${auto.address().port}`;
process.env.FASTSTUDY_SECRET = 'launch-secret';
const { AUTODL_URL } = await import('../src/config.js');
const { onAutodl, resolve, targetUrl } = await import('../src/services/autodl.js');
const { downloadItem, itemAnswer } = await import('../src/routes/downloadItem.js');
const { fetchFile } = await import('../src/downloaders/fetch.js');
const { listJobs } = await import('../src/jobs.js');
const { curl } = await import('../src/downloaders/curl.js');
const { finalStatus, autodlRefusal, readAutodlRefusal, readAutodlHeaderRefusal } =
  await import('../src/services/autodl.js');
const { exitFailure, recovery } = await import('../src/downloaders/runner.js');

const json = (status, body) => (req, res) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

test('a waiting resolve is marked, and keeps waiting however long auto holds it', async () => {
  // Headers come only after a long hold — fetch's own cutoff is 300s; this proves no cutoff of
  // ours sits in front of it, at a length a test can afford.
  answer = (req, res) =>
    setTimeout(() => json(200, { media: 'material', targets: [] })(req, res), 1500);
  seen.length = 0;
  const { status, body } = await resolve({
    ref: 'r',
    course: 'C',
    name: 'L',
    kind: 'lecture',
    wait: true,
  });
  assert.equal(status, 200);
  assert.equal(body.media, 'material');
  assert.deepEqual(seen, [{ path: '/resolve', wait: '1' }]);

  seen.length = 0;
  await resolve({ ref: 'r', course: 'C', name: 'L', kind: 'lecture' });
  assert.deepEqual(seen, [{ path: '/resolve', wait: null }], 'a button press is never marked');
});

test('an abandoned wait leaves auto (the request closes) and starts no job', async () => {
  let closed;
  const gone = new Promise((r) => (closed = r));
  answer = (req, res) => {
    res.on('close', closed); // auto's gate drops a queued caller on exactly this
  };
  const stop = new AbortController();
  const pending = downloadItem({
    ref: 'r',
    course: 'Abandoned',
    name: 'L',
    kind: 'lecture',
    wait: true,
    signal: stop.signal,
  });
  await new Promise((r) => setTimeout(r, 50));
  stop.abort();
  await gone;
  assert.deepEqual(await pending, { status: 0, body: null });
  assert.equal(listJobs().filter((j) => j.course === 'Abandoned').length, 0);
});

test("a button press's 429 moodle_busy is forwarded verbatim", async () => {
  const busy = { status: 'busy', error: 'busy', code: 'moodle_busy', params: {} };
  answer = json(429, busy);
  assert.deepEqual(await downloadItem({ ref: 'r', course: 'C', name: 'L', kind: 'lecture' }), {
    status: 429,
    body: busy,
  });
});

test('an unreachable auto/ is one code whichever half produced the body', async () => {
  answer = (req) => req.socket.destroy();
  const { status, body } = await resolve({ ref: 'r', course: 'C', name: 'L', kind: 'lecture' });
  assert.equal(status, 0);
  assert.equal(body.code, 'autodl_unreachable');
  assert.equal(typeof body.params.detail, 'string');

  // The other shape: auto answered a non-2xx with nothing parseable.
  answer = (req, res) => {
    res.writeHead(502);
    res.end('not json');
  };
  assert.deepEqual(await downloadItem({ ref: 'r', course: 'C', name: 'L', kind: 'lecture' }), {
    status: 502,
    body: {
      error: 'auto-downloader unreachable',
      code: 'autodl_unreachable',
      params: { detail: 'HTTP 502' },
    },
  });
});

test('a 2xx with nothing runnable is its own code', async () => {
  answer = json(200, { media: 'video', targets: [] });
  const { status, body } = await downloadItem({
    ref: 'r',
    course: 'C',
    name: 'L',
    kind: 'lecture',
  });
  assert.equal(status, 502);
  assert.deepEqual(body, {
    error: 'auto returned no usable target',
    code: 'autodl_no_target',
    params: {},
  });
});

test('a relative target is a URL on auto; an absolute one is left alone', () => {
  assert.equal(targetUrl('/moodle/file/abc'), new URL('/moodle/file/abc', AUTODL_URL).toString());
  assert.equal(targetUrl('https://cdn.test/a.pdf'), 'https://cdn.test/a.pdf');
  assert.equal(onAutodl(targetUrl('/moodle/file/abc')), true);
  assert.equal(onAutodl('https://cdn.test/a.pdf'), false);
});

const HEADER_LINES = 'X-FastStudy-Moodle-Wait: 1\nX-FastStudy-Secret: launch-secret\n';

for (const [label, downloader] of [
  ['fetch', fetchFile],
  ['curl', curl],
]) {
  test(`${label} fetches a file on auto with the secret and the wait marker, never on argv`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-hdr-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { args } = downloader.buildCommand(
      { url: targetUrl('/moodle/file/abc'), headers: [] },
      dir,
    );
    assert.equal(args.join(' ').includes('launch-secret'), false);
    assert.deepEqual(args.slice(0, 2), ['-H', '@request-headers.txt']);
    assert.equal(fs.readFileSync(path.join(dir, 'request-headers.txt'), 'utf8'), HEADER_LINES);
  });

  test(`${label} never retries auto and keeps its refusal body; any other host keeps its retries`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-retry-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const onAuto = downloader.buildCommand(
      { url: targetUrl('/moodle/file/abc'), headers: [] },
      dir,
    );
    for (const flag of ['--fail', '--retry', '--retry-all-errors'])
      assert.equal(onAuto.args.includes(flag), false, flag);
    assert.equal(onAuto.args.includes('--dump-header'), true);
    assert.equal(onAuto.args.join(' ').includes('--connect-timeout 10'), true);
    for (const flag of ['--speed-limit', '--speed-time'])
      assert.equal(onAuto.args.includes(flag), false, flag);
    const other = downloader.buildCommand({ url: 'https://cdn.test/a.mp4', headers: [] }, dir);
    for (const flag of ['--fail', '--retry', '--retry-all-errors'])
      assert.equal(other.args.includes(flag), true, flag);
    assert.equal(other.args.includes('--dump-header'), false);
    assert.equal(other.args.join(' ').includes('--connect-timeout 30'), true);
    assert.equal(other.args.join(' ').includes('--speed-limit 1 --speed-time 120'), true);
  });

  test(`${label} sends any other URL none of auto's headers`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-plain-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { args } = downloader.buildCommand({ url: 'https://cdn.test/a.mp4', headers: [] }, dir);
    assert.equal(args.join(' ').includes('Moodle-Wait'), false);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
}

const BLOCKED = {
  status: 'blocked',
  message: 'Moodle answered a bot challenge',
  code: 'site_blocked',
  params: { detail: 'radware', challengeWindow: 'captcha' },
};

test('a Moodle 5xx refusal from /moodle/file ends the job with auto code and params', () => {
  const body = {
    error: 'gateway',
    code: 'moodle_upstream_error',
    params: { detail: 'HTTP 502, text/html' },
  };
  const refusal = autodlRefusal(503, JSON.stringify(body));
  assert.deepEqual(exitFailure('fetch', 0, '', refusal), {
    auth: false,
    message: 'gateway',
    code: 'moodle_upstream_error',
    params: body.params,
  });
});

test('the final status of a header dump is the last of a redirect chain', () => {
  assert.equal(
    finalStatus('HTTP/1.1 302 Found\r\nLocation: /x\r\n\r\nHTTP/1.1 503 Service Unavailable\r\n'),
    503,
  );
  assert.equal(finalStatus('HTTP/2 200\r\n'), 200);
  assert.equal(finalStatus(''), null);
});

test("auto's refusal carries its own code and params; a body that is not its envelope has none", () => {
  assert.deepEqual(autodlRefusal(503, JSON.stringify(BLOCKED)), {
    status: 503,
    error: BLOCKED.message,
    code: 'site_blocked',
    params: BLOCKED.params,
  });
  assert.deepEqual(autodlRefusal(502, 'Bad Gateway'), {
    status: 502,
    error: 'auto answered HTTP 502',
    code: null,
    params: null,
  });
});

test('a refusal is read off the temp dir only for a non-2xx answer from auto', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-refusal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(readAutodlRefusal(dir, 'out'), null, 'no header dump: another host');
  fs.writeFileSync(path.join(dir, 'out'), JSON.stringify(BLOCKED));
  fs.writeFileSync(path.join(dir, 'response-headers.txt'), 'HTTP/1.1 200 OK\r\n');
  assert.equal(readAutodlRefusal(dir, 'out'), null);
  fs.writeFileSync(path.join(dir, 'response-headers.txt'), 'HTTP/1.1 503 Service Unavailable\r\n');
  assert.equal(readAutodlRefusal(dir, 'out').code, 'site_blocked');
});

test("a job refused by auto ends with auto's code; otherwise with the exit's", () => {
  const blocked = autodlRefusal(503, JSON.stringify(BLOCKED));
  assert.deepEqual(exitFailure('fetch', 0, '', blocked), {
    auth: false,
    message: BLOCKED.message,
    code: 'site_blocked',
    params: BLOCKED.params,
  });
  const unknown = autodlRefusal(
    401,
    JSON.stringify({ error: 'x', code: 'moodle_file_unknown', params: {} }),
  );
  assert.equal(
    exitFailure('fetch', 0, '', unknown).auth,
    true,
    'a 401 still drives the re-resolve',
  );
  assert.deepEqual(exitFailure('fetch', 0, '', autodlRefusal(502, '')).params, {
    tool: 'fetch',
    exit_code: 0,
    detail: 'auto answered HTTP 502',
  });
  assert.equal(exitFailure('curl', 0, '', null), null);
  assert.equal(
    exitFailure('curl', 22, 'curl: (22) The requested URL returned error: 403', null).code,
    'download_auth_failed',
  );
  const refused = exitFailure('curl', 22, 'curl: (22) returned error: 403', null, true);
  assert.equal(refused.code, 'download_refused');
  assert.deepEqual(refused.params, {
    tool: 'curl',
    exit_code: 22,
    detail: 'curl: (22) returned error: 403',
  });
  assert.equal(refused.auth, true);
  assert.equal(exitFailure('curl', 6, 'x', null, true).code, 'download_tool_failed');
  assert.equal(
    exitFailure('curl', 6, 'curl: (6) Could not resolve host', null).code,
    'download_tool_failed',
  );
});

test('a job gets at most one cut-short re-run and one re-resolve, in either order', () => {
  const onAuto = targetUrl('/moodle/file/abc');
  const reresolve = () => {};
  const blocked = autodlRefusal(503, JSON.stringify(BLOCKED));
  const start = { fromCache: true, reresolve, rerun: false };
  for (const exit of [18, 52, 56])
    assert.equal(recovery(start, onAuto, exit, null, false).step, 'rerun');
  assert.equal(recovery(start, onAuto, 7, null, false), null, 'auto down');
  assert.equal(recovery(start, onAuto, 56, blocked, false), null, 'a refusal is never re-run');
  assert.equal(
    recovery(start, 'https://cdn.test/a.pdf', 18, null, false),
    null,
    'curl retries its own',
  );

  // cut short → re-run → 401 → re-resolve → cut short again: the third run ends the job.
  const afterRerun = recovery(start, onAuto, 56, null, false).next;
  const afterResolve = recovery(afterRerun, onAuto, 0, null, true);
  assert.deepEqual(afterResolve, {
    step: 'reresolve',
    next: { rerun: true, reresolved: true, retries: 0 },
  });
  assert.equal(recovery(afterResolve.next, onAuto, 18, null, false), null);

  // 401 → re-resolve → cut short → re-run → 401: no second re-resolve.
  const resolved = recovery(start, onAuto, 0, null, true).next;
  const rerunAfter = recovery(resolved, onAuto, 18, null, false);
  assert.equal(rerunAfter.step, 'rerun');
  assert.equal(recovery(rerunAfter.next, onAuto, 0, null, true), null);
});

test('a streamed run retries any non-zero exit three times, but re-resolves a cached auth failure first', () => {
  const url = 'https://cdn.test/v.mp4';
  const state = { fromCache: false, reresolve: null, rerun: false, streaming: true };
  for (const exit of [18, 28, 56, 7])
    assert.equal(recovery(state, url, exit, null, false).step, 'retry');
  let at = state;
  for (let n = 1; n <= 3; n++) {
    const r = recovery(at, url, 56, null, false);
    assert.equal(r.next.retries, n);
    at = { ...state, ...r.next, streaming: true };
  }
  assert.equal(recovery(at, url, 56, null, false), null, 'budget spent');
  assert.equal(
    recovery({ ...state, streaming: false }, url, 56, null, false),
    null,
    'file mode: curl flags',
  );
  const onAuto = targetUrl('/moodle/file/abc');
  assert.equal(
    recovery({ ...state, rerun: true }, onAuto, 7, null, false),
    null,
    'auto: no stream retry',
  );
  assert.equal(
    recovery({ ...state, rerun: true }, onAuto, 56, null, false),
    null,
    'auto: only the one rerun',
  );
  const cached = { ...state, fromCache: true, reresolve: () => {} };
  assert.equal(recovery(cached, url, 22, null, true).step, 'reresolve');
  assert.equal(
    recovery({ ...cached, fromCache: false, reresolved: true }, url, 22, null, true).step,
    'retry',
  );
});

test('a re-run of the fresh-token run still counts as re-resolved', () => {
  const onAuto = targetUrl('/moodle/file/abc');
  const start = { fromCache: true, reresolve: () => {}, rerun: false };
  // cached 401 → re-resolve → fresh run cut short → re-run
  const fresh = recovery(start, onAuto, 0, null, true).next;
  const rerun = recovery(fresh, onAuto, 56, null, false);
  assert.equal(rerun.step, 'rerun');
  assert.equal(rerun.next.reresolved, true);
  assert.equal(
    exitFailure('curl', 22, 'curl: (22) returned error: 403', null, rerun.next.reresolved).code,
    'download_refused',
  );
});

test("auto's captchaSolved crosses to the /download-item answer, and is absent otherwise", () => {
  const solved = itemAnswer({ media: 'video', targets: [], captchaSolved: true }, ['j'], []);
  assert.deepEqual(solved, { media: 'video', jobIds: ['j'], renames: [], captchaSolved: true });
  const plain = itemAnswer({ media: 'video', targets: [] }, ['j'], []);
  assert.equal('captchaSolved' in plain, false);
});

test('a streamed auto curl gets --fail, writes the video to stdout and keeps only the header files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curl-auto-stream-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = { url: targetUrl('/moodle/file/abc'), headers: [] };
  assert.equal(curl.streams(input), true);
  const { args } = curl.buildCommand(input, dir, { stream: true });
  assert.equal(args.includes('--fail'), true);
  assert.equal(args[args.indexOf('--output') + 1], '-');
  assert.equal(args.includes('--dump-header'), true);
  for (const flag of ['--retry', '--retry-all-errors']) assert.equal(args.includes(flag), false);
  assert.deepEqual(fs.readdirSync(dir), ['request-headers.txt']);
});

test('a header refusal: the envelope decodes; a missing or malformed header is status-only', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'header-refusal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dump = (text) => fs.writeFileSync(path.join(dir, 'response-headers.txt'), text);
  assert.equal(readAutodlHeaderRefusal(path.join(dir, 'nope')), null, 'no dump: another host');
  dump('HTTP/1.1 200 OK\r\n\r\n');
  assert.equal(readAutodlHeaderRefusal(dir), null);
  const env = encodeURIComponent(JSON.stringify(BLOCKED));
  dump(`HTTP/1.1 503 Service Unavailable\r\nX-FastStudy-Error: ${env}\r\n\r\n`);
  assert.deepEqual(readAutodlHeaderRefusal(dir), autodlRefusal(503, JSON.stringify(BLOCKED)));
  dump(
    `HTTP/1.1 302 Found\r\nLocation: /x\r\n\r\nHTTP/1.1 503 X\r\nx-faststudy-error: ${env}\r\n\r\n`,
  );
  assert.equal(readAutodlHeaderRefusal(dir).code, 'site_blocked', 'last of a -L chain, any case');
  dump('HTTP/1.1 404 Not Found\r\nContent-Type: text/html\r\n\r\n');
  assert.deepEqual(readAutodlHeaderRefusal(dir), {
    status: 404,
    error: 'auto answered HTTP 404',
    code: null,
    params: null,
  });
  for (const bad of ['%E0%A4%A', encodeURIComponent('not json'), '']) {
    dump(`HTTP/1.1 401 Unauthorized\r\nX-FastStudy-Error: ${bad}\r\n\r\n`);
    assert.equal(readAutodlHeaderRefusal(dir).code, null, bad);
    assert.equal(readAutodlHeaderRefusal(dir).status, 401);
  }
});
