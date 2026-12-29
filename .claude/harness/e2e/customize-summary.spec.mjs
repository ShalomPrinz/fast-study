// The AI content page: sections set for all courses and a length for one survive a reload and show in the preview
// without asking Gemini; the next real summary in that course is asked for exactly them, until the course is
// returned to the general settings.
import path from 'node:path';
import { BACKEND, PROVIDERS, call, json, saveSettings } from '../lib/api.mjs';
import { test, expect, harness, reseed, step } from './fixtures.mjs';

const COURSE = 'hb-fail';
const LECTURE = 'שיעור 2'; // transcribed, so Summarize is the next step
const OWN = { title: 'מונחי מפתח', text: 'הגדרה של משפט אחד לכל מונח חדש' };

const LENGTH = { min: 5, max: 9 };

const generalSettings = async () => (await call(`${BACKEND}/summary-prompt`)).body;
const courseSettings = async () =>
  (await call(`${BACKEND}/summary-prompt?course=${encodeURIComponent(COURSE)}`)).body;
// What the settings say; `changed` and `deletable` tell which scope says it.
const said = ({ sections, length, instructions }) => ({
  sections: sections.map(({ id, title, text, on }) => ({ id, title, text, on })),
  length,
  instructions,
});
const summaryPrompts = async () => (await json(`${PROVIDERS}/summary-prompts`, 'GET')).body.prompts;

test.use({ locale: 'en-US' });
// AUTO_RUN=full would run the transcribed lecture before the spec acts.
test.beforeEach(async () => {
  await reseed();
  await saveSettings({ auto_run: 'off' });
});
// The customized settings live in the data root, so the reseed wipes them too.
test.afterEach(async () => {
  await expect
    .poll(
      async () => {
        const { in_flight, runner } = (await call(`${BACKEND}/status`)).body;
        return in_flight.length > 0 || runner.running;
      },
      { timeout: 60_000 },
    )
    .toBe(false);
  await reseed();
});

test('customized sections and length show in the preview and shape the next summary', async ({
  page,
}) => {
  // The reseed and one whole Summarize run, on a slow CI machine.
  test.setTimeout(100_000);
  const view = page.locator('.customize-view');
  const section = (id) => view.locator(`[data-section="${id}"]`);
  const own = view.locator('[data-section^="own-"]');
  const length = (value) => view.locator(`#customize-length input[value="${value}"]`);
  const block = (key) => view.locator(`#customize-preview [data-preview="${key}"]`);
  const blockOrder = () =>
    view
      .locator('#customize-preview [data-preview]')
      .evaluateAll((blocks) => blocks.map((b) => b.dataset.preview));
  const scope = (value) => view.locator(`#customize-scope input[value="${value}"]`);
  const scopeBack = view.locator('.scope-back');
  const pick = async (select, name) => {
    await view.locator(select).click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  const pickCourse = async () => {
    await scope('course').check();
    await pick('#customize-course', COURSE);
    await expect(view).toHaveAttribute('data-scope', COURSE);
  };

  // All courses: one built-in section off, one own section added.
  await page.goto('/customize-summary');
  await expect(view).toHaveAttribute('data-scope', '');
  await expect(block('abstract')).toBeVisible();
  await section('abstract').locator('.section-switch').click();
  await view.locator('.section-add').click();
  await section('new').locator('.section-title-input').fill(OWN.title);
  const added = view.locator('.section-row--open');
  await added.locator('.section-text-input').fill(OWN.text);

  // The preview shows the own section last and not the one switched off; moving it in the list moves it there.
  const key = await added.getAttribute('data-row');
  await expect(block(key).locator('.preview-title')).toHaveText(OWN.title);
  await expect(block(key).locator('.preview-text')).toHaveText(OWN.text);
  await expect.poll(blockOrder).toEqual(['topics', 'personal', 'summary', 'tasks', key]);
  await own.locator('.section-up').click();
  await expect.poll(blockOrder).toEqual(['topics', 'personal', 'summary', key, 'tasks']);
  await page.screenshot({ path: path.join(harness.evidence, 'customize-summary-preview.png') });

  // One course: a length of its own. Its settings then hold every change, so everything is stored.
  await pickCourse();
  await expect(scopeBack).toHaveCount(0);
  await length('own').check();
  await pick('#summary-pages-min', String(LENGTH.min));
  await pick('#summary-pages-max', String(LENGTH.max));
  await expect
    .poll(async () => {
      const { sections, length } = await courseSettings();
      const on = sections.filter((s) => s.on);
      return { on: on.map((s) => (s.id.startsWith('own-') ? s.text : s.id)), length };
    })
    .toEqual({ on: ['topics', 'personal', 'summary', OWN.text, 'tasks'], length: LENGTH });

  // Reloaded, the course has its own length and follows the general sections.
  await page.reload();
  await expect(length('own')).toBeChecked();
  await expect(view.locator('#summary-pages-min')).toHaveText(String(LENGTH.min));
  await expect(view.locator('#summary-pages-max')).toHaveText(String(LENGTH.max));
  await expect(scopeBack).toBeVisible();
  await expect(section('abstract').locator('.section-switch input')).not.toBeChecked();
  await expect(own.locator('.section-row-title')).toHaveText(OWN.title);

  // The general settings hold the sections and not the course's length.
  await scope('all').check();
  await expect(view).toHaveAttribute('data-scope', '');
  await expect(length('normal')).toBeChecked();
  await expect(section('abstract').locator('.section-switch input')).not.toBeChecked();
  await own.locator('.section-row-open').click();
  await expect(own.locator('.section-title-input')).toHaveValue(OWN.title);
  await expect(own.locator('.section-text-input')).toHaveValue(OWN.text);
  expect(await summaryPrompts()).toEqual([]);

  // Summarize one lecture of that course from its page.
  await page.goto(`/${encodeURIComponent(COURSE)}/${encodeURIComponent(LECTURE)}`);
  const summarize = step(page.getByTestId('lecture-view'), 'summarize');
  await expect(summarize).not.toHaveAttribute('data-status', 'done');
  await summarize.locator('.btn--ghost').click();
  await expect(summarize).toHaveAttribute('data-status', 'done', { timeout: 30_000 });

  const prompts = await summaryPrompts();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(`## ${OWN.title}\n\n${OWN.text}`);
  expect(prompts[0]).toContain('aim for 5-9 PDF pages.Never exceed 9 pages');
  // The Hebrew headings are the asked sections: the off one gone, the own one before the tasks.
  expect(prompts[0].match(/^## [א-ת].*$/gm)).toEqual([
    '## הערות אישיות והדגשות המרצה',
    '## סיכום',
    `## ${OWN.title}`,
    '## משימות נדרשות',
  ]);

  // Back to the general settings: the course keeps nothing of its own.
  await page.goto('/customize-summary');
  await pickCourse();
  await scopeBack.click();
  await page.locator('.modal-actions .btn--danger').click();
  await expect(scopeBack).toHaveCount(0);
  await expect(length('normal')).toBeChecked();
  await expect.poll(async () => (await courseSettings()).changed).toEqual([]);
  expect(said(await courseSettings())).toEqual(said(await generalSettings()));
});
