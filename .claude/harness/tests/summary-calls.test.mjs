import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import { summaryHeads, summaryPrompt } from '../fakes/summary-calls.mjs';

const DIR = new URL('../../../backend/assets/instructions', import.meta.url).pathname;
const read = (file) => fs.readFileSync(file, 'utf8');
const heads = summaryHeads(DIR, read);
const request = (name) => [{ text: '--- INSTRUCTIONS ---' }, { text: read(`${DIR}/${name}.md`) }];

describe('summaryPrompt', () => {
  test('is the whole prompt of a transcript or materials summary', () => {
    for (const name of ['summarize', 'summarize_materials'])
      assert.equal(summaryPrompt(request(name), heads), read(`${DIR}/${name}.md`));
  });
  test('any other call has none', () => {
    for (const name of ['assignment_intuition', 'assignment_file_text', 'figure_boxes'])
      assert.equal(summaryPrompt(request(name), heads), null);
    assert.equal(summaryPrompt([{ fileData: {} }], heads), null);
  });
});
