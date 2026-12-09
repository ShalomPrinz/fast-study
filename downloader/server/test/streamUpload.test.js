// A curl download streamed into the database's video PUT: bytes counted off the pipe, the body ended
// cleanly only after a clean exit, and an early refusal stops the child. The child is this node
// binary; the "database" is a loopback server.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// One scripted answer per request: `reply` answers at once (a refusal, before the body ends),
// otherwise the server answers 204 after reading the whole body. Each request is logged.
const requests = [];
let reply = null;
let check = { status: 204, body: null }; // the preflight's answer
const checks = [];
const database = http.createServer((req, res) => {
  if (req.url.includes('/video/check')) {
    checks.push(req.url);
    res.writeHead(check.status, { 'content-type': 'application/json' });
    return res.end(check.body ? JSON.stringify(check.body) : undefined);
  }
  if (req.method !== 'PUT') return res.end('{}'); // the frontend ping after a stored video
  const seen = { url: req.url, bytes: 0, complete: false, closedEarly: false };
  requests.push(seen);
  req.on('data', (c) => (seen.bytes += c.length));
  req.on('end', () => {
    seen.complete = true;
    if (!reply) res.writeHead(204).end();
  });
  req.on('close', () => {
    if (!seen.complete) seen.closedEarly = true;
  });
  if (reply) {
    res.writeHead(reply.status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(reply.body));
  }
});
await new Promise((r) => database.listen(0, '127.0.0.1', r));
process.env.DATABASE_URL = `http://127.0.0.1:${database.address().port}`;
const backend = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => res.end('{}'));
});
await new Promise((r) => backend.listen(0, '127.0.0.1', r));
process.env.BACKEND_URL = `http://127.0.0.1:${backend.address().port}`;
test.after(() => {
  database.closeAllConnections();
  database.close();
  backend.close();
});

const { commitsUpload, openPutStream } = await import('../src/streamUpload.js');
const { openVideoStream, checkVideo } = await import('../src/services/database.js');
const { runDownloadJob, STREAM_RETRY } = await import('../src/downloaders/runner.js');
const { cancelJob } = await import('../src/jobs.js');
STREAM_RETRY.delayMs = 20;
const { createJob, listJobs } = await import('../src/jobs.js');

const job = (id) => listJobs().find((j) => j.id === id);
async function until(check) {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), 'condition never held');
}

test('commitsUpload: only a clean, uncancelled, unrefused exit ends the body', () => {
  assert.equal(commitsUpload({ code: 0 }), true);
  assert.equal(commitsUpload({ code: 18 }), false);
  assert.equal(commitsUpload({ code: null }), false); // killed by a signal
  assert.equal(commitsUpload({ code: 0, aborted: true }), false);
  assert.equal(commitsUpload({ code: 0, early: { code: 'x' } }), false);
});

test('openPutStream counts every byte and a finished body is complete on the server', async () => {
  requests.length = 0;
  reply = null;
  let counted = 0;
  const put = openPutStream(
    `${process.env.DATABASE_URL}/v`,
    {},
    { onBytes: (n) => (counted += n) },
  );
  put.input.write(Buffer.alloc(1000));
  put.input.write(Buffer.alloc(234));
  put.finish();
  const res = await put.outcome;
  assert.equal(res.status, 204);
  assert.equal(counted, 1234);
  assert.equal(requests[0].bytes, 1234);
  assert.equal(requests[0].complete, true);
});

test('openPutStream.abort drops the request mid-body: the server never sees an end', async () => {
  requests.length = 0;
  reply = null;
  const put = openPutStream(`${process.env.DATABASE_URL}/v`, {});
  put.input.write(Buffer.alloc(5000));
  await until(() => requests[0]?.bytes > 0);
  put.abort();
  const res = await put.outcome;
  assert.ok(res.error, 'an abort is an error outcome, never a status');
  await until(() => requests[0].closedEarly);
  assert.equal(requests[0].complete, false);
});

test('a refusal that arrives before the body ends resolves the outcome at once', async () => {
  requests.length = 0;
  reply = { status: 409, body: { error: 'locked', code: 'video_locked', params: { x: 1 } } };
  const put = openVideoStream('C', 'L', 'lecture', 'curl');
  put.input.write(Buffer.alloc(10));
  const failure = await put.outcome; // body never finished
  assert.deepEqual(failure, { error: 'locked', code: 'video_locked', params: { x: 1 } });
  put.abort();
  reply = null;
});

// A curl-shaped descriptor: the child is `node -e script`, its stdout the video.
function streamed(script) {
  return {
    tool: 'curl',
    measure: 'file',
    probeSize: async () => 4000,
    streams: () => true,
    preflight: checkVideo,
    openStream: openVideoStream,
    upload: async () => assert.fail('a streamed job must not use the temp-file upload'),
    buildCommand: () => ({ command: process.execPath, args: ['-e', script] }),
  };
}
function run(downloader, lecture) {
  const jobId = createJob({ course: 'C', lecture, kind: 'video', tool: 'curl' });
  runDownloadJob(
    downloader,
    { url: 'http://example.invalid/v.mp4' },
    {
      course: 'C',
      lecture,
      kind: 'video',
      jobId,
    },
  );
  return jobId;
}

test('exit 0: the whole stdout reaches the database, the job is done with its byte count', async () => {
  requests.length = 0;
  reply = null;
  const id = run(streamed('process.stdout.write(Buffer.alloc(4000))'), 'ok');
  await until(() => job(id).status === 'done');
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/courses\/C\/lectures\/ok\/video\?kind=video/);
  assert.equal(requests[0].bytes, 4000);
  assert.equal(requests[0].complete, true);
});

test('a non-zero exit mid-body aborts the PUT: no clean end, the job errors', async () => {
  requests.length = 0;
  reply = null;
  const id = run(
    streamed('process.stdout.write(Buffer.alloc(2000), () => process.exit(18))'),
    'cut',
  );
  await until(() => job(id).status === 'error');
  await until(() => requests[0]?.closedEarly);
  assert.equal(requests[0].complete, false);
  assert.equal(job(id).code, 'download_tool_failed');
});

test('a middleware-style refusal (answered before the body ends) kills the child and fails the job with its code', async () => {
  requests.length = 0;
  reply = { status: 409, body: { error: 'locked', code: 'video_locked', params: {} } };
  // Keeps writing forever: only the runner's kill can end it.
  const id = run(
    streamed('setInterval(() => process.stdout.write(Buffer.alloc(100000)), 20)'),
    'refused',
  );
  await until(() => job(id).status === 'error');
  assert.equal(job(id).code, 'video_locked');
  reply = null;
});

// A child that dies mid-body on its first `fails` runs (counted in a file), then streams the whole video.
function flaky(fails) {
  const counter = `${process.env.TMPDIR ?? '/tmp'}/stream-retry-${process.pid}-${Math.random()}`;
  return streamed(`const fs=require('fs');const n=(fs.existsSync(${JSON.stringify(counter)})?+fs.readFileSync(${JSON.stringify(counter)}):0)+1;
fs.writeFileSync(${JSON.stringify(counter)},String(n));
if(n<=${fails}) process.stdout.write(Buffer.alloc(2000),()=>process.exit(56));
else process.stdout.write(Buffer.alloc(4000))`);
}

test('a retried stream aborts the old PUT, opens a new one from zero and ends done', async () => {
  requests.length = 0;
  reply = null;
  const id = run(flaky(1), 'retry-once');
  await until(() => job(id).status === 'done');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].complete, false);
  assert.equal(requests[0].closedEarly, true);
  assert.equal(requests[1].bytes, 4000);
  assert.equal(requests[1].complete, true);
});

test('a stream failing every attempt ends in error after 3 retries (4 PUTs, none committed)', async () => {
  requests.length = 0;
  reply = null;
  const id = run(flaky(99), 'retry-never');
  await until(() => job(id).status === 'error');
  assert.equal(requests.length, 4);
  assert.ok(requests.every((r) => !r.complete));
  assert.equal(job(id).code, 'download_tool_failed');
});

test('cancelling during the retry delay ends the job cancelled with no new PUT', async () => {
  requests.length = 0;
  reply = null;
  STREAM_RETRY.delayMs = 5000;
  try {
    const id = run(flaky(99), 'retry-cancel');
    await until(() => requests.length === 1 && requests[0].closedEarly);
    cancelJob(id);
    await until(() => job(id).status === 'cancelled');
    assert.equal(requests.length, 1);
  } finally {
    STREAM_RETRY.delayMs = 20;
  }
});

test('preflight 204 lets the job run; the check names the lecture and kind', async () => {
  requests.length = 0;
  checks.length = 0;
  reply = null;
  const id = run(streamed('process.stdout.write(Buffer.alloc(100))'), 'pre-ok');
  await until(() => job(id).status === 'done');
  assert.match(checks[0], /\/courses\/C\/lectures\/pre-ok\/video\/check\?kind=video/);
});

test('a refused preflight fails the job with the database code and never spawns curl', async () => {
  requests.length = 0;
  checks.length = 0;
  const marker = `${process.env.TMPDIR ?? '/tmp'}/spawned-${process.pid}`;
  check = {
    status: 423,
    body: { error: 'locked', code: 'file_locked', params: { file: 'video.mp4' } },
  };
  try {
    const id = run(
      streamed(`require('fs').writeFileSync(${JSON.stringify(marker)},'x')`),
      'pre-423',
    );
    await until(() => job(id).status === 'error');
    assert.equal(job(id).code, 'file_locked');
    assert.deepEqual(job(id).params, { file: 'video.mp4' });
    assert.equal(requests.length, 0, 'no PUT');
    assert.equal((await import('node:fs')).existsSync(marker), false, 'curl never ran');
  } finally {
    check = { status: 204, body: null };
  }
});

test('an uncoded preflight refusal is database_store_failed', async () => {
  check = { status: 500, body: { error: 'boom' } };
  try {
    const failure = await checkVideo('C', 'L', 'lecture', 'curl');
    assert.equal(failure.code, 'database_store_failed');
  } finally {
    check = { status: 204, body: null };
  }
});
