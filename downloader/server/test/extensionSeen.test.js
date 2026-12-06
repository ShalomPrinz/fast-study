import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXTENSION_ID } from '../src/config.js';
import {
  getExtensionSeen,
  isExtensionRequest,
  markExtensionSeen,
  noteExtension,
  resetExtensionSeen,
} from '../src/extensionSeen.js';
import { subscribe } from '../src/events.js';

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-seen-test-'));
  t.after(() => {
    resetExtensionSeen();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  resetExtensionSeen();
  return path.join(dir, 'state', 'extension-seen.json');
}

const reqWith = (origin, h2 = {}) => ({ get: (h) => (h === 'origin' ? origin : h2[h]) });

test('only the pinned extension origin counts', () => {
  assert.equal(isExtensionRequest(reqWith(`chrome-extension://${EXTENSION_ID}`)), true);
  assert.equal(isExtensionRequest(reqWith('chrome-extension://other')), false);
  assert.equal(isExtensionRequest(reqWith('http://localhost:5173')), false);
  assert.equal(isExtensionRequest(reqWith(undefined)), false);
  const gets = { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'cors' };
  assert.equal(isExtensionRequest(reqWith(undefined, gets)), true);
  assert.equal(isExtensionRequest(reqWith('http://localhost:5173', gets)), false);
  assert.equal(
    isExtensionRequest(reqWith(undefined, { ...gets, 'sec-fetch-site': 'cross-site' })),
    false,
  );
});

test('the secret-exempt GET /health never marks seen, another route does', (t) => {
  const file = scratch(t);
  const prev = process.env.FASTSTUDY_STATE_DIR;
  process.env.FASTSTUDY_STATE_DIR = path.dirname(file); // noteExtension writes to the default state file
  t.after(() => {
    if (prev === undefined) delete process.env.FASTSTUDY_STATE_DIR;
    else process.env.FASTSTUDY_STATE_DIR = prev;
  });
  const headers = { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'cors' };
  const mk = (method, p) => ({ ...reqWith(undefined, headers), method, path: p });
  let nexts = 0;
  const next = () => nexts++;
  noteExtension(mk('GET', '/health'), {}, next);
  assert.equal(getExtensionSeen().seen, false);
  noteExtension(mk('GET', '/jobs'), {}, next);
  assert.equal(getExtensionSeen().seen, true);
  assert.equal(nexts, 2);
});

test('first mark persists once, later marks do not rewrite, a restart reloads it', (t) => {
  const file = scratch(t);
  assert.deepEqual(getExtensionSeen(file), { seen: false });
  assert.equal(markExtensionSeen(file, new Date('2026-01-02T03:04:05.000Z')), true);
  assert.equal(markExtensionSeen(file, new Date('2027-01-01T00:00:00.000Z')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
    seenAt: '2026-01-02T03:04:05.000Z',
  });
  assert.equal(fs.existsSync(`${file}.tmp`), false);
  resetExtensionSeen();
  assert.deepEqual(getExtensionSeen(file), { seen: true, seenAt: '2026-01-02T03:04:05.000Z' });
});

test('a write failure keeps the in-memory fact', (t) => {
  const file = scratch(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(`${file}.tmp`); // a directory where the temp file goes: the write throws
  markExtensionSeen(file, new Date('2026-01-02T03:04:05.000Z'));
  assert.equal(getExtensionSeen(file).seen, true);
});

test('the flip is pushed as extension:seen with seenAt', (t) => {
  const file = scratch(t);
  const frames = [];
  const res = {
    writeHead() {},
    write: (f) => frames.push(f),
    on() {},
  };
  subscribe(res);
  markExtensionSeen(file, new Date('2026-01-02T03:04:05.000Z'));
  markExtensionSeen(file);
  const events = frames.filter((f) => f.startsWith('event: extension:seen'));
  assert.deepEqual(events, [
    'event: extension:seen\ndata: {"seenAt":"2026-01-02T03:04:05.000Z"}\n\n',
  ]);
});
