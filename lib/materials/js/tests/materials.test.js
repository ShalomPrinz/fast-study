import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MATERIAL_MIME, MATERIAL_EXTS, MATERIAL_MIME_DOTTED } from '../materials.js';
import { SOURCE_AUDIO_EXTS } from '../sources.js';

test('the three shapes describe the same entries', () => {
  assert.deepEqual(MATERIAL_EXTS, Object.keys(MATERIAL_MIME));
  assert.deepEqual(
    Object.keys(MATERIAL_MIME_DOTTED),
    MATERIAL_EXTS.map((e) => `.${e}`),
  );
  for (const e of MATERIAL_EXTS) assert.equal(MATERIAL_MIME_DOTTED[`.${e}`], MATERIAL_MIME[e]);
  assert.equal(MATERIAL_MIME.pdf, 'application/pdf');
});

test('the extension copy of the list matches', () => {
  const src = readFileSync(
    new URL('../../../../downloader/extension/background.js', import.meta.url),
    'utf8',
  );
  const body = /const FILE_TYPES = \[(.*?)\];/s.exec(src)[1];
  const copy = [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...copy].sort(), [...MATERIAL_EXTS].sort());
});

test('the extension copy of the audio list matches', () => {
  const src = readFileSync(
    new URL('../../../../downloader/extension/background.js', import.meta.url),
    'utf8',
  );
  const body = /const AUDIO_TYPES = \[(.*?)\];/s.exec(src)[1];
  const copy = [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...copy].sort(), [...SOURCE_AUDIO_EXTS].sort());
});
