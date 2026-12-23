// A cancelled job: the child is killed (or never spawned), its partial file goes with the temp dir,
// and neither an upload nor a timing sample follows. The child is this node binary, never curl.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PassThrough } from 'node:stream';

// A stand-in backend that counts `POST /timing` samples; set before the runner reads its config.
const samples = [];
const bodies = [];
const backend = http.createServer((req, res) => {
  if (req.url === '/timing') samples.push(req.method);
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url === '/timing') bodies.push(JSON.parse(raw));
    res.end('{}');
  });
});
await new Promise((r) => backend.listen(0, '127.0.0.1', r));
process.env.BACKEND_URL = `http://127.0.0.1:${backend.address().port}`;
test.after(() => backend.close());

const { runDownloadJob, STREAM_RETRY } = await import('../src/downloaders/runner.js');
const { cancelJob, createJob, listJobs } = await import('../src/jobs.js');

const WRITE_THEN_HANG =
  "require('fs').writeFileSync('video.mp4', 'partial'); setInterval(() => {}, 1000)";

// A curl-shaped downloader whose child is `node -e script`; records what the runner did with it.
function fakeDownloader(script, { probe = async () => 7, tool = 'curl' } = {}) {
  const seen = { tempDir: null, built: false, uploads: 0 };
  const downloader = {
    tool,
    measure: 'file',
    probeSize: probe,
    upload: async () => {
      seen.uploads += 1;
      return null;
    },
    buildCommand: (_input, tempDir) => {
      seen.built = true;
      seen.tempDir = tempDir;
      return { command: process.execPath, args: ['-e', script] };
    },
  };
  return { downloader, seen };
}

function job(id) {
  return listJobs().find((j) => j.id === id);
}

async function until(check) {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), 'condition never held');
}

function start(downloader, lecture, tool = 'curl') {
  const jobId = createJob({ course: 'C', lecture, kind: 'video', tool });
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

test('a clean exit uploads and records one timing sample', async () => {
  const before = samples.length;
  const { downloader, seen } = fakeDownloader("require('fs').writeFileSync('video.mp4', 'x')");
  const id = start(downloader, 'clean');
  await until(() => job(id).status === 'done');
  assert.equal(seen.uploads, 1);
  await until(() => samples.length === before + 1);
});

test('a fetch job reports and records download:material', async () => {
  const before = bodies.length;
  const { downloader } = fakeDownloader("require('fs').writeFileSync('video.mp4', 'x')", {
    tool: 'fetch',
  });
  const id = start(downloader, 'fetched', 'fetch');
  assert.equal(job(id).operation, 'download:material');
  await until(() => job(id).status === 'done');
  await until(() => bodies.length === before + 1);
  assert.equal(bodies.at(-1).operation, 'download:material');
  assert.ok(bodies.at(-1).file_size_bytes > 0);
});

test('the timing sample starts at the first byte, not the spawn', async () => {
  const before = bodies.length;
  const { downloader } = fakeDownloader(
    "setTimeout(() => { require('fs').writeFileSync('video.mp4', 'x'); setTimeout(() => {}, 150) }, 800)",
  );
  const id = start(downloader, 'late-byte');
  await until(() => job(id).status === 'done');
  await until(() => bodies.length === before + 1);
  const d = bodies.at(-1).duration_seconds;
  assert.ok(d >= 0.1 && d < 0.6, `got ${d}`);
});

test('a tiny fast file records a positive sample that excludes the wait before it', async () => {
  const before = bodies.length;
  const { downloader } = fakeDownloader(
    "setTimeout(() => { require('fs').writeFileSync('video.mp4', 'x'); setTimeout(() => {}, 150) }, 600)",
  );
  const id = start(downloader, 'tiny');
  await until(() => job(id).status === 'done');
  await until(() => bodies.length === before + 1);
  const d = bodies.at(-1).duration_seconds;
  assert.ok(d >= 0.1 && d < 0.4, `got ${d}`);
});

test('a pre-spawn cookies.txt does not start the clock', async () => {
  const before = bodies.length;
  const { downloader } = fakeDownloader(
    "setTimeout(() => require('fs').writeFileSync('cookies.txt', 'jar2'), 300);" +
      "setTimeout(() => { require('fs').writeFileSync('video.mp4', 'x'); setTimeout(() => {}, 200) }, 700)",
  );
  downloader.measure = 'dir';
  const build = downloader.buildCommand;
  downloader.buildCommand = (input, tempDir) => {
    fs.writeFileSync(path.join(tempDir, 'cookies.txt'), 'jar');
    return build(input, tempDir);
  };
  const id = start(downloader, 'cookie', 'yt-dlp');
  await until(() => job(id).status === 'done');
  await until(() => bodies.length === before + 1);
  const d = bodies.at(-1).duration_seconds;
  assert.ok(d >= 0.1 && d < 0.35, `got ${d}`);
});

test('a clean exit with no byte seen records no sample', async () => {
  const before = samples.length;
  const { downloader } = fakeDownloader('0');
  const id = start(downloader, 'no-byte');
  await until(() => job(id).status === 'done' || job(id).status === 'error');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(samples.length, before);
});

test('cancelling a running job kills the child and leaves no file, upload or sample', async () => {
  const before = samples.length;
  const { downloader, seen } = fakeDownloader(WRITE_THEN_HANG);
  const id = start(downloader, 'running');
  await until(() => seen.tempDir && fs.existsSync(path.join(seen.tempDir, 'video.mp4')));
  assert.equal(job(id).status, 'running');

  cancelJob(id);
  await until(() => job(id).status === 'cancelled');
  const { message, code, params } = job(id);
  assert.deepEqual({ message, code, params }, { message: null, code: null, params: null });
  assert.ok(!fs.existsSync(seen.tempDir), 'the partial download goes with the temp dir');
  assert.equal(seen.uploads, 0);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(samples.length, before);
});

test('a job cancelled before its spawn never spawns', async () => {
  let release;
  const probing = new Promise((r) => (release = r));
  const { downloader, seen } = fakeDownloader(WRITE_THEN_HANG, { probe: () => probing });
  const id = start(downloader, 'queued');
  assert.equal(job(id).status, 'queued');

  cancelJob(id);
  release(7);
  await until(() => job(id).status === 'cancelled');
  assert.equal(seen.built, false);
  assert.equal(job(id).startedAt, null);
});

test('a streamed tool that cannot start ends once and is never retried', async () => {
  let builds = 0;
  const downloader = {
    tool: 'curl',
    measure: 'file',
    probeSize: async () => 7,
    streams: () => true,
    openStream: () => ({
      input: new PassThrough(),
      outcome: new Promise(() => {}),
      abort: () => {},
      finish: () => {},
    }),
    buildCommand: () => {
      builds += 1;
      return { command: path.join(import.meta.dirname, 'no-such-tool'), args: [] };
    },
  };
  const id = start(downloader, 'unspawnable');
  await until(() => job(id).status === 'error');
  await new Promise((r) => setTimeout(r, STREAM_RETRY.delayMs + 300));
  assert.equal(builds, 1);
  assert.equal(job(id).status, 'error');
  assert.equal(job(id).code, 'download_tool_spawn_failed');
});

// A child that exits 22 with a 403 on stderr; `fresh` is the re-resolve's replacement downloader.
const REFUSED =
  "console.error('curl: (22) The requested URL returned error: 403'); process.exit(22)";

test('a 403 right after the re-resolve is download_refused', async () => {
  const { downloader } = fakeDownloader(REFUSED);
  const { downloader: fresh } = fakeDownloader(REFUSED);
  const jobId = createJob({ course: 'C', lecture: 'refused', kind: 'video', tool: 'curl' });
  runDownloadJob(
    downloader,
    { url: 'http://example.invalid/v.mp4' },
    {
      course: 'C',
      lecture: 'refused',
      kind: 'video',
      jobId,
      fromCache: true,
      reresolve: async () => ({
        downloader: fresh,
        input: { url: 'http://example.invalid/v.mp4' },
      }),
    },
  );
  await until(() => job(jobId).status === 'error');
  assert.equal(job(jobId).code, 'download_refused');
  assert.equal(job(jobId).params.exit_code, 22);
  assert.match(job(jobId).params.detail, /403/);
});

test('a 403 with no re-resolve stays download_auth_failed', async () => {
  const { downloader } = fakeDownloader(REFUSED);
  const id = start(downloader, 'noresolve');
  await until(() => job(id).status === 'error');
  assert.equal(job(id).code, 'download_auth_failed');
});
