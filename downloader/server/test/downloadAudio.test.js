// `POST /download` with `media:'audio'`: a captured audio replayed by curl as the lecture's audio source.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dlaudio-test-'));
fs.mkdirSync(path.join(scratch, 'out'));
process.env.FASTSTUDY_STATE_DIR = scratch;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const db = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => res.writeHead(204).end());
});
await new Promise((r) => db.listen(0, '127.0.0.1', r));
test.after(() => {
  db.closeAllConnections();
  db.close();
});
process.env.DATABASE_URL = `http://127.0.0.1:${db.address().port}`;

const { writeFolder } = await import('../src/generalFolder.js');
writeFolder(path.join(scratch, 'out'));
const { default: router } = await import('../src/routes/download.js');
const { listJobs } = await import('../src/jobs.js');

const server = express().use(express.json()).use(router).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
test.after(() => server.close());

const post = (body) =>
  fetch(`http://127.0.0.1:${server.address().port}/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
const jobOf = (id) => listJobs().find((j) => j.id === id);

// A port nothing listens on, so a started child dies at once and stays on loopback.
const AUDIO = 'http://127.0.0.1:1/a/lecture.M4A?token=x';
const base = { course: 'C', lecture: 'L1' };

test('media:audio starts a curl job marked audio', async () => {
  const { status, body } = await post({ ...base, url: AUDIO, media: 'audio', headers: [] });
  assert.equal(status, 200);
  const job = jobOf(body.jobId);
  assert.equal(job.media, 'audio');
  assert.equal(job.tool, 'curl');
});

test('no media keeps a video job', async () => {
  const { body } = await post({ ...base, url: 'http://127.0.0.1:1/v.mp4' });
  assert.equal(jobOf(body.jobId).media, null);
});

test('an unknown media is 400 on field media', async () => {
  for (const media of ['video', 'assignment', 5]) {
    const { status, body } = await post({ ...base, url: AUDIO, media });
    assert.equal(status, 400);
    assert.equal(body.code, 'invalid_request');
    assert.equal(body.params.field, 'media');
  }
});

test('an audio capture whose url is not a source-audio file or is a playlist is 400 on field url', async () => {
  for (const url of [
    'http://127.0.0.1:1/v.mp4',
    'http://127.0.0.1:1/a.mp3.m3u8',
    'http://127.0.0.1:1/x.m3u8',
  ]) {
    const { status, body } = await post({ ...base, url, media: 'audio' });
    assert.equal(status, 400, url);
    assert.equal(body.code, 'invalid_request');
    assert.equal(body.params.field, 'url');
  }
});

test('dest:folder with media:audio is a job marked audio', async () => {
  const { status, body } = await post({
    url: AUDIO,
    media: 'audio',
    dest: 'folder',
    fileName: 'Talk',
  });
  assert.equal(status, 200);
  assert.equal(jobOf(body.jobId).media, 'audio');
});
