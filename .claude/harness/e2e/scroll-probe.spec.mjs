// Measures where the downloads list stands after each filter change, on this branch and on the commit before the fix.
import { execFileSync } from 'node:child_process';
import { saveSettings } from '../lib/api.mjs';
import { serveBefore } from '../lib/before.mjs';
import { appUrl } from '../lib/browser.mjs';
import { exactly } from '../lib/downloads.mjs';
import { REPO_ROOT, ZOOM_ROW } from '../lib/env.mjs';
import { restart } from '../lib/stack.mjs';
import { expect, harness, reseed, reset, test } from './fixtures.mjs';

const OLD = '4ffba7393e561323c0c792c1202bfed75aacc665';
const STRIP = '.downloads-controls-strip';
const BODY = '.downloads-page .page-body:not(.source-panel-page)';
const LINK = '.recordings-paused-entry--link';

test.use({ locale: 'en-US', viewport: { width: 1400, height: 700 } });
test.setTimeout(240_000);

test.beforeEach(async () => {
  await reseed();
  await restart(harness, 'downloader-auto', {});
  await restart(harness, 'downloader-server', {});
  await saveSettings({ auto_run: 'off' });
});

test.afterEach(async () => {
  await reset();
  await saveSettings({ auto_run: 'full' });
});

async function open(page, base, course) {
  await page.goto(new URL('/downloads', base).href);
  await page.locator('.downloads-tabs [role=tab]').first().click();
  await page.locator('#course-source').click();
  await page.getByRole('option', { name: exactly(course) }).click();
  await expect(page.locator('.new-bar')).toBeVisible({ timeout: 30_000 });
}

const settle = (page) => page.waitForTimeout(350);
const offset = (page) => page.locator(BODY).evaluate((el) => Math.round(el.scrollTop));
const scope = (page, n) =>
  page.locator(`${STRIP} .downloads-scope-switch button.mode-toggle-btn:nth-child(${n})`);
const chip = (page, name) =>
  page.locator(`${STRIP} button.downloads-chip`, { hasText: new RegExp(`^${name}`) });
const prompt = (page) => page.locator('.modal').filter({ has: page.locator('.passcode-input') });

/** Scroll to `to` (default the end), run `act`, and print the offset before and after it. */
async function measure(page, side, name, act, to = 1e6) {
  await page.locator(BODY).evaluate((el, y) => el.scrollTo(0, y), to);
  await settle(page);
  const before = await offset(page);
  await act();
  await settle(page);
  const after = await offset(page);
  console.log(`PROBE ${side} | ${name} | ${before} -> ${after}`);
  return { side, name, before, after };
}

async function filters(page, base, side) {
  const out = [];
  const step = async (...args) => out.push(await measure(page, side, ...args));
  await open(page, base, 'hb-dl');
  await step('New to All', () => scope(page, 2).click());
  const names = await page.locator(`${STRIP} button.downloads-chip`).allTextContents();
  for (const label of names.map((n) => n.replace(/\d+$/, ''))) {
    await step(`chip ${label} off`, () => chip(page, label).click());
    await step(`chip ${label} on`, () => chip(page, label).click());
  }
  const box = page.locator(`${STRIP} .downloads-name-filter`);
  await step('name filter typed', () => box.pressSequentially('ה'));
  await step('name filter cleared', () => box.fill(''));
  await step('All to New', () => scope(page, 1).click());
  await scope(page, 2).click();
  const pencil = page.locator('.course-source-bar .pipeline-icon-btn');
  const panel = page.locator('.source-panel-page');
  for (const [name, close] of [
    ['Cancel', () => panel.getByRole('button', { name: 'Cancel' }).first().click()],
    ['Back', () => page.goBack()],
  ])
    await step(
      `edit panel, closed by ${name}`,
      async () => {
        await pencil.click();
        await expect(panel).toBeVisible();
        await close();
        await expect(panel).toHaveCount(0);
      },
      700,
    );
  return out;
}

async function sectionRun(page, base, side) {
  const out = [];
  await open(page, base, 'hb-dl');
  await scope(page, 2).click();
  const section = page
    .locator('.new-media')
    .filter({ has: page.locator('.new-media-title', { hasText: /^Videos/ }) })
    .locator('.recordings-section')
    .filter({ has: page.locator('.recordings-section-title', { hasText: /^הרצאות$/ }) });
  await section.locator('.recording-playlist-toggle').click();
  await section.locator('.recordings-section-run').click();
  await expect(prompt(page)).toBeVisible({ timeout: 45_000 });
  await page.keyboard.press('Escape');
  await expect(prompt(page)).toHaveCount(0);

  const press = (deep) => async () => {
    const link = page.locator(LINK).first();
    await (deep ? link.evaluate((el) => el.click()) : link.click());
    await expect(prompt(page)).toBeVisible();
  };
  for (const [from, prepare] of [
    ['All, Videos chip off', () => chip(page, 'Videos').click()],
    ['New', () => scope(page, 1).click()],
  ])
    for (const [how, deep, to] of [
      ['mouse', false, 25],
      ['from the end', true, 1e6],
    ]) {
      await scope(page, 2).click();
      await prepare();
      out.push(await measure(page, side, `section link in ${from}, ${how}`, press(deep), to));
      await expect(scope(page, 2)).toHaveAttribute('aria-pressed', 'true');
      await expect(chip(page, 'Videos')).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(prompt(page)).toHaveCount(0);
    }
  await page.locator(LINK).first().click();
  await prompt(page).getByRole('button', { name: 'Cancel' }).first().click();
  await expect(page.locator(LINK)).toHaveCount(0, { timeout: 20_000 });
  return out;
}

async function courseRun(page, base, side) {
  const out = [];
  await open(page, base, 'hb-dl-fresh');
  for (const box of await page.locator('.new-row-check:not([disabled])').all())
    await box.setChecked(((await box.getAttribute('aria-label')) ?? '').includes(ZOOM_ROW));
  await page.locator('.new-bar-download').click();
  await expect(prompt(page)).toBeVisible({ timeout: 45_000 });
  await page.keyboard.press('Escape');
  await expect(prompt(page)).toHaveCount(0);
  for (const [how, deep, to] of [
    ['mouse', false, 25],
    ['from the end', true, 1e6],
  ]) {
    await scope(page, 2).click();
    const act = async () => {
      const link = page.locator(LINK).first();
      await (deep ? link.evaluate((el) => el.click()) : link.click());
      await expect(prompt(page)).toBeVisible();
    };
    out.push(await measure(page, side, `course link in All, ${how}`, act, to));
    await expect(scope(page, 1)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(prompt(page)).toHaveCount(0);
  }
  await page.locator(LINK).first().click();
  await prompt(page).getByRole('button', { name: 'Cancel' }).first().click();
  await expect(page.locator(LINK)).toHaveCount(0, { timeout: 20_000 });
  return out;
}

for (const [name, flow] of Object.entries({ filters, sectionRun, courseRun }))
  for (const side of ['fixed', 'before'])
    test(`${name} ${side}`, async ({ page }) => {
      let server;
      if (side === 'before') {
        execFileSync('git', ['fetch', '--quiet', '--depth=1', 'origin', OLD], { cwd: REPO_ROOT });
        server = await serveBefore(harness, OLD);
      }
      try {
        const rows = await flow(page, server?.url ?? appUrl(), side);
        const moved = rows.filter((r) => !r.name.startsWith('edit panel'));
        expect(moved.some((r) => r.before > 0)).toBe(true);
        for (const r of rows.filter((x) => x.name.startsWith('edit panel')))
          expect(r.after, r.name).toBe(r.before);
        if (side === 'fixed') for (const r of moved) expect(r.after, r.name).toBe(0);
        else expect(moved.some((r) => r.after > 0)).toBe(true);
      } finally {
        await server?.close();
      }
    });
