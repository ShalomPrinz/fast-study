// A job records `via: 'extension'` when the extension's routes (`/download`, `/download-youtube`)
// started it, app or folder dest; any other start leaves it null, and a restart keeps it.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A scratch state root whose general folder exists, so a folder-dest start is accepted.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'via-test-'));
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
const { default: router, startJob } = await import('../src/routes/download.js');
const { listJobs, restartJob, cancelJob } = await import('../src/jobs.js');

const app = express().use(express.json()).use(router);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
test.after(() => server.close());

const post = (path, body) =>
  fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
const jobOf = (id) => listJobs().find((j) => j.id === id);

// A port nothing listens on, so a started child dies at once and stays on loopback.
const URL_MP4 = 'http://127.0.0.1:1/v.mp4';
const YT = 'https://www.youtube.com/watch?v=x';

test('/download tags an app job via extension', async () => {
  const { body } = await post('/download', { url: URL_MP4, course: 'C', lecture: 'L1' });
  assert.equal(jobOf(body.jobId).via, 'extension');
});

test('/download-youtube tags an app job via extension', async () => {
  const { body } = await post('/download-youtube', { url: YT, course: 'C', lecture: 'L2' });
  assert.equal(jobOf(body.jobId).via, 'extension');
});

test('a folder-dest job from either route is tagged too', async () => {
  for (const [path, url] of [
    ['/download', URL_MP4],
    ['/download-youtube', YT],
  ]) {
    const { status, body } = await post(path, { url, dest: 'folder', fileName: 'Talk' });
    assert.equal(status, 200);
    assert.equal(jobOf(body.jobId).dest, 'folder');
    assert.equal(jobOf(body.jobId).via, 'extension', path);
  }
});

const hanging = {
  tool: 'curl',
  measure: 'file',
  probeSize: async () => null,
  upload: async () => null,
  buildCommand: () => ({ command: process.execPath, args: ['-e', 'setTimeout(()=>{},60000)'] }),
};
const meta = (lecture, extra) => ({ course: 'C', lecture, kind: 'lecture', ...extra });

test('a job started without the extension has via null', () => {
  const id = startJob(hanging, { url: URL_MP4 }, meta('Pasted'));
  assert.equal(jobOf(id).via, null);
  cancelJob(id);
});

test('a restarted extension job keeps via', () => {
  const first = startJob(hanging, { url: URL_MP4 }, meta('Rs', { via: 'extension' }));
  const { id } = restartJob(first);
  assert.equal(jobOf(id).via, 'extension');
  cancelJob(id);
});
