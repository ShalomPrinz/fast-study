import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MATERIAL_EXTS } from '../materials.js';
import {
  SOURCE_VIDEO_EXTS,
  SOURCE_AUDIO_EXTS,
  SOURCE_AUDIO_MIME,
  SOURCE_VIDEO_MIME,
  SOURCE_EXTS,
} from '../sources.js';

test('source exts are the union of video and audio, lowercase and dotless', () => {
  assert.deepEqual(SOURCE_EXTS, [...SOURCE_VIDEO_EXTS, ...SOURCE_AUDIO_EXTS]);
  assert.deepEqual(SOURCE_VIDEO_EXTS, ['mp4']);
  for (const e of SOURCE_EXTS) assert.match(e, /^[a-z0-9]+$/);
  for (const [e, m] of Object.entries(SOURCE_AUDIO_MIME)) assert.match(m, /^audio\//, e);
});

test('video and audio are disjoint', () => {
  assert.equal(new Set(SOURCE_EXTS).size, SOURCE_EXTS.length);
});

test('sources never overlap materials, and webm is neither', () => {
  for (const e of SOURCE_EXTS) assert.ok(!MATERIAL_EXTS.includes(e), e);
  assert.ok(!SOURCE_EXTS.includes('webm'));
  assert.ok(!MATERIAL_EXTS.includes('webm'));
});

test('the literal matches sources.json, the copy Python reads', () => {
  const json = JSON.parse(readFileSync(new URL('../sources.json', import.meta.url), 'utf8'));
  assert.deepEqual(json, { video: SOURCE_VIDEO_MIME, audio: SOURCE_AUDIO_MIME });
});
