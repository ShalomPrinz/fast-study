// Throwaway: prints how a download row's name editor behaves on open; removed before the merge.
/* global document, innerWidth, innerHeight, scrollY -- read inside page.evaluate */
import { loadRecordings, showRecording } from '../lib/downloads.mjs';
import { DATABASE, json, saveSettings } from '../lib/api.mjs';
import { test, expect, reseed, reset } from './fixtures.mjs';

const ROWS = {
  video: 'הקלטה 2 — סיבוכיות',
  material: 'tirgul-01.pdf',
  assignment: 'ex1-instructions.pdf',
};

const look = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    const rect = (e) => {
      const r = e?.getBoundingClientRect();
      return r && [r.x, r.y, r.width, r.height].map(Math.round);
    };
    const line = el.closest('.recording-editor');
    return {
      nameBox: el.matches('.recording-name-input'),
      value: el.value,
      caret: [el.selectionStart, el.selectionEnd],
      end: el.value?.length,
      input: rect(el),
      list: rect(document.querySelector('.combobox-listbox')),
      options: document.querySelectorAll('.combobox-option').length,
      done: rect(line?.querySelector('.btn--secondary')),
      viewport: [innerWidth, innerHeight],
      scrollY,
    };
  });

async function shoot(page, name) {
  const jpg = await page.screenshot({ type: 'jpeg', quality: 35 });
  console.log(`SHOT ${name} ${jpg.toString('base64')}`);
}

for (const locale of ['en-US', 'he-IL']) {
  test.describe(locale, () => {
    test.use({ locale });
    test.beforeEach(async () => {
      await reseed();
      // Enough recitations for the material row to show a full-height list; the next reseed drops them.
      for (let n = 1; n <= 8; n += 1)
        await json(`${DATABASE}/courses/hb-dl/lectures?kind=recitation`, 'POST', {
          name: `תרגול ${n}`,
        });
      await saveSettings({ auto_run: 'off' });
    });
    test.afterEach(async () => {
      await reset();
      await saveSettings({ auto_run: 'full' });
    });

    test('focus probe', async ({ page }) => {
      test.setTimeout(120_000);
      await loadRecordings(page, 'hb-dl');
      const input = page.locator('.recording-name-input');
      const note = (step, data) => console.log(`PROBE ${locale} ${step} ${JSON.stringify(data)}`);
      const check = async (step) => {
        await expect(input).toHaveCount(1);
        const seen = await look(page);
        note(step, seen);
        expect.soft(seen.nameBox, step).toBe(true);
        expect.soft(seen.caret, step).toEqual([seen.end, seen.end]);
        return seen;
      };

      for (const [kind, title] of Object.entries(ROWS)) {
        const card = await showRecording(page, title);
        const edit = card.locator('.recording-target, .recording-target-edit');
        await edit.click();
        const first = await check(`${kind} open`);
        if (kind !== 'assignment') await shoot(page, `${locale}-${kind}`);
        await page.keyboard.type(' 9');
        await expect.soft(input, `${kind} typed`).toHaveValue(`${first.value} 9`);
        note(`${kind} typed`, await look(page));
        await card.locator('.recording-editor .btn--secondary').click();
        await expect(input).toHaveCount(0);
        await edit.click();
        await check(`${kind} reopen after Done`);
        await edit.click();
        await expect(input).toHaveCount(0);
        await edit.click();
        await check(`${kind} reopen after the chip`);
        await input.fill('שם ארוך מאוד '.repeat(12).trim());
        await edit.click();
        await edit.click();
        await check(`${kind} long name`);
        note(
          `${kind} long scroll`,
          await input.evaluate((el) => [el.scrollLeft, el.scrollWidth, el.clientWidth]),
        );
        await input.fill(first.value);
        await edit.click();
      }

      // The pencil of a row that is already in the course.
      const settled = await showRecording(page, 'הקלטה 1 — מבוא');
      await settled.locator('.recording-target-edit').click();
      await check('downloaded row pencil');

      await page.locator('.downloads-tabs [role=tab]').nth(2).click();
      await page.getByTestId('manual-name-input').waitFor();
      note(
        'manual tab focus',
        await page.evaluate(() => document.activeElement.outerHTML.slice(0, 120)),
      );
      expect.soft(await page.locator('.combobox-listbox').count()).toBe(0);
    });
  });
}
