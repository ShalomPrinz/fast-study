// Customize summary: sections set for all courses and a length for one survive a reload, a test summary of one lecture
// asks Gemini for exactly that, and the lecture's own summary changes only when the test replaces it.
import fs from 'node:fs';
import path from 'node:path';
import { BACKEND, DATABASE, PROVIDERS, bytes, call, json, lectureFile } from '../lib/api.mjs';
import { test, expect, harness, reseed } from './fixtures.mjs';

const COURSE = 'hb-edit';
const LECTURE = 'שיעור 2'; // transcribed and summarised; not the lecture the page offers first
const OWN = { title: 'מונחי מפתח', text: 'הגדרה של משפט אחד לכל מונח חדש' };
// The fake Gemini answers the text every seeded summary holds, so the lecture starts with another one.
const OLD = '# The summary before the test\n';
const NEW = fs.readFileSync(path.join(harness.fixtures, 'summary.md'), 'utf8').trim();

const encode = encodeURIComponent;
const lectureUrl = (service) => `${service}/courses/${encode(COURSE)}/lectures/${encode(LECTURE)}`;
const storedSummary = async () => (await call(`${lectureUrl(DATABASE)}/summary`)).body.content;
const courseSettings = async () =>
  (await call(`${BACKEND}/summary-prompt?course=${encode(COURSE)}`)).body;
const summaryPrompts = async () => (await json(`${PROVIDERS}/summary-prompts`, 'GET')).body.prompts;

// The reseed wipes the settings with the data root; a test summary lives in the backend's memory.
const clean = async () => {
  await call(`${lectureUrl(BACKEND)}/summary-try`, { method: 'DELETE' });
  await reseed();
};

test.use({ locale: 'en-US' });
test.beforeEach(clean);
test.afterEach(async () => {
  await expect
    .poll(async () => (await call(`${BACKEND}/status`)).body.in_flight.length, { timeout: 60_000 })
    .toBe(0);
  await clean();
});

test('customized sections and length shape a test summary, which replaces the stored one on request', async ({
  page,
}) => {
  // One real pandoc + tectonic render, of the test summary.
  test.setTimeout(100_000);
  await bytes(lectureFile(COURSE, LECTURE, 'summary.md'), 'PUT', OLD, 'text/markdown');

  const view = page.locator('.customize-view');
  const abstract = view.locator('[data-section="abstract"]');
  const own = view.locator('[data-section^="own-"]');
  const length = (value) => view.locator(`#customize-length input[value="${value}"]`);
  const pick = async (id, name) => {
    await page.locator(`#${id}`).click();
    await page.getByRole('option', { name, exact: true }).click();
  };

  // All courses: one built-in section off, one own section added.
  await page.goto('/customize-summary');
  await expect(view).toHaveAttribute('data-scope', '');
  await abstract.locator('.section-switch').click();
  await view.locator('.section-add').click();
  const added = view.locator('.section-row--open');
  await added.locator('.section-title-input').fill(OWN.title);
  await added.locator('.section-text-input').fill(OWN.text);

  // One course: another length. Its settings then hold all three changes, so everything is stored.
  await pick('customize-scope', COURSE);
  await expect(view).toHaveAttribute('data-scope', COURSE);
  await length('long').check();
  await expect
    .poll(async () => {
      const { sections, length } = await courseSettings();
      const { on } = sections.find((s) => s.id === 'abstract');
      return { on, text: sections.find((s) => s.title === OWN.title)?.text, length };
    })
    .toEqual({ on: false, text: OWN.text, length: 'long' });

  // Reloaded, the course has its own length and follows the general sections.
  await page.reload();
  await expect(length('long')).toBeChecked();
  await expect(view.locator('#customize-length .customize-changed')).toBeVisible();
  await expect(abstract.locator('.section-switch input')).not.toBeChecked();
  await expect(own.locator('.section-row-title')).toHaveText(OWN.title);

  // The general settings hold the sections and not the course's length.
  await pick('customize-scope', 'All courses');
  await expect(view).toHaveAttribute('data-scope', '');
  await expect(length('normal')).toBeChecked();
  await expect(abstract.locator('.section-switch input')).not.toBeChecked();
  await own.locator('.section-row-open').click();
  await expect(own.locator('.section-title-input')).toHaveValue(OWN.title);
  await expect(own.locator('.section-text-input')).toHaveValue(OWN.text);

  // Try it on one lecture of that course.
  await pick('try-course', COURSE);
  await pick('try-lecture', LECTURE);
  await view.locator('[data-try="none"] .try-create').click();
  const done = view.locator('[data-try="done"]');
  await expect(done.locator('.react-pdf__Page canvas').first()).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: path.join(harness.evidence, 'customize-summary-try.png') });

  const prompts = await summaryPrompts();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(`## ${OWN.title}\n\n${OWN.text}`);
  expect(prompts[0]).toMatch(/^## סיכום$/m);
  expect(prompts[0]).not.toMatch(/^## תקציר$/m);
  expect(prompts[0]).toContain('aim for 4-7 PDF pages');

  // The lecture keeps its summary until the test replaces it.
  expect(await storedSummary()).toBe(OLD);
  await done.locator('.try-replace').click();
  await expect(view.locator('[data-try="none"] .try-stored')).toBeVisible();
  expect((await storedSummary()).trim()).toBe(NEW);
  expect(await summaryPrompts()).toHaveLength(1);
});
