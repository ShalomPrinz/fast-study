import test from 'node:test';
import assert from 'node:assert/strict';
import { materialTypeRefusal } from '../src/lib/fileMedia.js';

test('a supported extension passes, case-insensitively', () => {
  assert.equal(materialTypeRefusal('Slides.PDF', 'application/pdf'), null);
  assert.equal(materialTypeRefusal('notes.txt', null), null);
});

test('an unsupported extension is refused with file and ext', () => {
  assert.deepEqual(materialTypeRefusal('a.b.zip', 'application/zip'), {
    code: 'material_type_unsupported',
    params: { file: 'a.b.zip', ext: 'zip' },
  });
});

test('no extension, or no filename, is material_extension_missing', () => {
  assert.equal(materialTypeRefusal('README', null).code, 'material_extension_missing');
  assert.equal(materialTypeRefusal('.hidden', null).code, 'material_extension_missing');
  assert.equal(materialTypeRefusal('', 'application/zip').code, 'material_extension_missing');
  assert.equal(materialTypeRefusal('', 'application/pdf'), null);
});

import { toItem } from '../src/http/server.js';

const row = (filename, extra = {}) => ({
  title: 't',
  kind: 'lecture',
  strategy: 'moodle-file',
  fileurl: 'https://moodle.test/f',
  filename,
  section: '',
  ...extra,
});

test('a material row of an unsupported type is listed with an unsupported reason', () => {
  assert.deepEqual(toItem(row('x.zip')).unsupported, {
    code: 'material_type_unsupported',
    params: { file: 'x.zip', ext: 'zip' },
  });
  assert.equal('unsupported' in toItem(row('x.pdf')), false);
});

test('an assignment file is never gated', () => {
  assert.equal('unsupported' in toItem(row('x.zip', { assignment: 'A1' })), false);
});
