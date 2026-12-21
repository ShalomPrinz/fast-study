// A downloaded audio is the lecture's source, never a material: its PUT goes to `…/audio?ext=`, the backend is told
// a source arrived, and the timing sample is the video's. A loopback stand-in database/backend records every call;
// the job's child is this node binary, never curl.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const calls = [];
const peer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    calls.push({
      method: req.method,
      url: new URL(req.url, 'http://x'),
      body: Buffer.concat(chunks),
    });
    if (req.url.includes('/audio/check')) return res.writeHead(204).end();
    res.writeHead(req.method === 'PUT' ? 204 : 200, { 'Content-Type': 'application/json' });
    res.end(req.method === 'PUT' ? undefined : '{}');
  });
});
await new Promise((r) => peer.listen(0, '127.0.0.1', r));
process.env.DATABASE_URL = `http://127.0.0.1:${peer.address().port}`;
process.env.BACKEND_URL = process.env.DATABASE_URL;
process.env.FASTSTUDY_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-src-state-'));

const { audioExtOf } = await import('../src/services/database.js');
const { audioCurl, audioFetch } = await import('../src/downloaders/audio.js');
const { toRun } = await import('../src/routes/downloadItem.js');
const { startJob } = await import('../src/routes/download.js');
const { listJobs } = await import('../src/jobs.js');
const { default: pdfRouter, parseFilename } = await import('../src/routes/pdf.js');
const { writeFolder } = await import('../src/generalFolder.js');

const app = express();
app.use(pdfRouter);
const server = await new Promise((r) => {
  const s = app.listen(0, '127.0.0.1', () => r(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-src-out-'));
test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(process.env.FASTSTUDY_STATE_DIR, { recursive: true, force: true });
  server.close();
  peer.closeAllConnections();
  peer.close();
});
test.beforeEach(() => {
  calls.length = 0;
});

const REF = 'eyJ0aXRsZSI6IkwxIn0-_+/=';
const until = async (check) => {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), 'condition never held');
};
const jobOf = (id) => listJobs().find((j) => j.id === id);
const hit = (method, part) =>
  calls.find((c) => c.method === method && c.url.pathname.includes(part));

test('audioExtOf takes the filename first, then the url path, and only a listed audio ext', () => {
  assert.equal(audioExtOf('Lecture 1.MP3', 'http://x/y.wav'), 'mp3');
  assert.equal(audioExtOf(undefined, 'http://x/dl/a.m4a?token=1'), 'm4a');
  assert.equal(audioExtOf('a.mp4', '/moodle/file/9'), null);
  assert.equal(audioExtOf('a.amr'), null);
  assert.equal(audioExtOf(), null);
});

test('toRun marks an audio answer, for a fetch and for a curl target, and refuses one without an ext', () => {
  const fetchRun = toRun(
    { tool: 'fetch', url: '/moodle/file/9', filename: 'L1.m4a', name: 'L1' },
    'audio',
  );
  assert.equal(fetchRun.media, 'audio');
  assert.equal(fetchRun.downloader.tool, 'fetch');
  assert.equal(fetchRun.downloader.timingTool, 'curl');
  assert.deepEqual(fetchRun.input, { url: fetchRun.input.url, filename: 'L1.m4a' });

  const curlRun = toRun(
    { tool: 'curl', url: 'http://h/x', headers: [], filename: 'L1.flac', name: 'L1' },
    'audio',
  );
  assert.equal(curlRun.media, 'audio');
  assert.equal(curlRun.downloader.tool, 'curl');
  assert.equal(curlRun.downloader.streams(), true);

  assert.equal(
    toRun({ tool: 'curl', url: 'http://h/x', headers: [], filename: 'L1' }, 'audio'),
    null,
  );
  assert.equal(toRun({ tool: 'ytdlp', url: 'http://h/x.mp3', filename: 'a.mp3' }, 'audio'), null);
  assert.equal(toRun({ tool: 'curl', url: 'http://h/x.mp4', headers: [] }, 'video').media, null);
});

// A curl-shaped audio job: the child writes bytes to stdout, which stream into the audio PUT.
test('a curl audio job preflights, streams into PUT …/audio?ext=&source=, then reports a source arrived', async () => {
  const downloader = {
    ...audioCurl('mp3'),
    probeSize: async () => 5,
    refusal: () => null,
    buildCommand: () => ({
      command: process.execPath,
      args: ['-e', "process.stdout.write('audio')"],
    }),
  };
  const jobId = startJob(
    downloader,
    { url: 'http://h/a.mp3', headers: [] },
    { course: 'C', lecture: 'L1', kind: 'recitation', media: 'audio', ref: REF },
  );
  assert.equal(jobOf(jobId).media, 'audio');
  await until(() => jobOf(jobId)?.status === 'done');
  const check = hit('GET', '/audio/check');
  assert.equal(check.url.searchParams.get('ext'), 'mp3');
  assert.equal(check.url.searchParams.get('kind'), 'recitation');
  const put = hit('PUT', '/audio');
  assert.equal(put.url.pathname, '/courses/C/lectures/L1/audio');
  assert.equal(put.url.searchParams.get('ext'), 'mp3');
  assert.equal(put.url.searchParams.get('kind'), 'recitation');
  assert.equal(put.url.searchParams.get('source'), REF);
  assert.equal(put.body.toString(), 'audio');
  await until(() => hit('POST', '/video-arrived'));
  assert.equal(hit('POST', '/video-arrived').url.searchParams.get('kind'), 'recitation');
  assert.equal(hit('POST', '/materials'), undefined);
  await until(() => hit('POST', '/timing'));
  assert.equal(JSON.parse(hit('POST', '/timing').body).operation, 'download:curl');
});

test('a non-streamed audioCurl upload PUTs the video.mp4 curl wrote, stored under the ext', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-src-tmp-'));
  fs.writeFileSync(path.join(tempDir, 'video.mp4'), 'curlbytes');
  await audioCurl('flac').upload(tempDir, 'C', 'L1', 'lecture', 'curl', REF);
  fs.rmSync(tempDir, { recursive: true, force: true });
  const put = hit('PUT', '/audio');
  assert.equal(put.url.searchParams.get('ext'), 'flac');
  assert.equal(put.body.toString(), 'curlbytes');
});

// A Moodle-shaped audio job: the child writes `audio.<ext>` in the temp dir, which is PUT as the source.
test('a fetch audio job uploads audio.<ext> as the source, times it as a video, and appends no material', async () => {
  const downloader = {
    ...audioFetch('m4a'),
    probeSize: async () => 5,
    buildCommand: () => ({
      command: process.execPath,
      args: ['-e', "require('fs').writeFileSync('audio.m4a', 'audio')"],
    }),
  };
  const jobId = startJob(
    downloader,
    { url: '/moodle/file/9', filename: 'L1.m4a' },
    { course: 'C', lecture: 'L1', kind: 'lecture', media: 'audio', ref: REF },
  );
  await until(() => jobOf(jobId)?.status === 'done');
  const put = hit('PUT', '/audio');
  assert.equal(put.url.searchParams.get('ext'), 'm4a');
  assert.equal(put.url.searchParams.get('source'), REF);
  assert.equal(put.body.toString(), 'audio');
  await until(() => hit('POST', '/video-arrived'));
  await until(() => hit('POST', '/timing'));
  assert.equal(JSON.parse(hit('POST', '/timing').body).operation, 'download:curl');
  assert.equal(jobOf(jobId).operation, 'download:curl');
  assert.equal(hit('POST', '/materials'), undefined);
});

const post = (query, body = 'bytes') =>
  fetch(`${base}/upload-file?${query}`, { method: 'POST', body });

test('parseFilename accepts a source-audio extension and flags it', () => {
  assert.deepEqual(parseFilename('Lec 1.MP3'), {
    filename: 'Lec 1.MP3',
    ext: '.mp3',
    stem: 'Lec 1',
    audio: true,
  });
  assert.equal(parseFilename('a.pdf').audio, false);
  assert.equal(parseFilename('a.amr').body.params.field, 'filename');
});

test('/upload-file in App mode sends audio to the audio source, not /materials', async () => {
  const res = await post('course=C&lecture=L1&kind=recitation&filename=Lec%201.M4A');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'Audio uploaded', target: 'C/L1' });
  const put = hit('PUT', '/audio');
  assert.equal(put.url.searchParams.get('ext'), 'm4a');
  assert.equal(put.url.searchParams.get('kind'), 'recitation');
  assert.equal(put.body.toString(), 'bytes');
  await until(() => hit('POST', '/video-arrived'));
  assert.equal(hit('POST', '/materials'), undefined);
});

test('/upload-file in General mode saves an audio file into the folder', async () => {
  writeFolder(dir);
  const out = await (await post('dest=folder&filename=Lec%201.mp3', 'snd')).json();
  assert.equal(out.fileName, 'Lec 1.mp3');
  assert.equal(fs.readFileSync(path.join(dir, 'Lec 1.mp3'), 'utf8'), 'snd');
  assert.equal(hit('PUT', '/audio'), undefined);
});
