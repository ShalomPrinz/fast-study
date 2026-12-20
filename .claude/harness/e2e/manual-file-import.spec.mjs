// Downloads → Manual → "File from computer" in a plain browser: one .mp4 plus material files are Copied
// by upload (Move needs the desktop app); an unsupported type is refused with a toast; a second video warns and disables Copy/Move.
import fs from 'node:fs';
import os from 'node:os';
import { call, DATABASE, lectureFile, saveSettings } from '../lib/api.mjs';
import { test, expect, dropFile, harness, reseed, reset } from './fixtures.mjs';

const VIDEO = `${harness.fixtures}/video.mp4`;
const COURSE = 'hb-mgmt';
const LECTURE = 'הרצאה מיובאת';

test.use({ locale: 'en-US' });
test.beforeEach(async ({ page }) => {
  await reseed();
  // A saved video would queue the pipeline under the default auto-run; the import is the subject here.
  await saveSettings({ auto_run: 'off' });
  await page.goto('/downloads');
  await page.locator('.downloads-tabs [role=tab]').nth(2).click();
  await page.getByRole('button', { name: 'File from computer' }).click();
});
test.afterEach(async () => {
  await saveSettings({ auto_run: 'full' });
  await reset();
});

test('a chosen .mp4 is copied by upload; Move is off without the desktop app', async ({ page }) => {
  await page.locator('input[type=file]').setInputFiles(VIDEO);
  const line = page.locator('.manual-download-file');
  await expect(line.locator('.manual-download-file-name')).toHaveText('video.mp4');
  await expect(line.locator('.manual-download-file-size')).toContainText('KB');
  await expect(page.getByRole('button', { name: 'Add more files' })).toBeVisible();
  await expect(line.getByRole('button', { name: 'Remove video.mp4' })).toBeVisible();

  const move = page.getByRole('button', { name: 'Move', exact: true });
  await expect(move).toBeDisabled();
  await move.hover({ force: true });
  await expect(
    page.getByRole('tooltip').filter({ hasText: 'Moving needs the desktop app' }),
  ).toBeVisible();

  // Course and name are the link form's: pick an existing course, name a new lecture.
  await page.locator('.manual-download-course input').click();
  await page.getByRole('option', { name: COURSE, exact: true }).click();
  await page.locator('.manual-download-name input').fill(LECTURE);

  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  const card = page.locator('.recording-card').filter({ hasText: LECTURE });
  await expect(card.locator('.chip--ok')).toHaveText('Copied ✓', { timeout: 30_000 });

  const response = await fetch(lectureFile(COURSE, LECTURE, 'video.mp4'));
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer()).equals(fs.readFileSync(VIDEO))).toBe(true);
});

test('an unsupported type is refused; a second .mp4 warns and disables import until one is removed', async ({
  page,
}) => {
  const zone = page.locator('.manual-download');
  // Until the supported-types read answers, every type is accepted; `accept` is set once it has.
  await expect(page.getByTestId('manual-file-input')).toHaveAttribute('accept', /\.pdf/);
  const odd = `${os.tmpdir()}/odd.xyz`;
  fs.writeFileSync(odd, 'x');
  await dropFile(zone, odd, 'application/octet-stream');
  await expect(
    page.locator('.Toastify__toast--error', { hasText: "This file type isn't supported: odd.xyz" }),
  ).toBeVisible();
  await expect(page.locator('.manual-download-file')).toHaveCount(0);
  await expect(
    page.getByText('Drop the lecture video or audio and its material files here'),
  ).toBeVisible();

  await dropFile(zone, `${harness.fixtures}/handout.pdf`, 'application/pdf');
  await expect(page.locator('.manual-download-file-name')).toHaveText('handout.pdf');

  await dropFile(zone, VIDEO, 'video/mp4');
  await expect(page.locator('.manual-download-file-name')).toHaveText(['handout.pdf', 'video.mp4']);

  const second = `${os.tmpdir()}/second.mp4`;
  fs.copyFileSync(VIDEO, second);
  await dropFile(zone, second, 'video/mp4');
  await expect(page.locator('.manual-download-file')).toHaveCount(3);
  await expect(page.getByTestId('manual-many-sources')).toBeVisible();
  const copy = page.getByRole('button', { name: 'Copy', exact: true });
  await expect(copy).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Move', exact: true })).toBeDisabled();
  await copy.hover({ force: true });
  await expect(
    page.getByRole('tooltip').filter({ hasText: 'Pick only one video or audio file' }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Remove second.mp4' }).click();
  await expect(page.getByTestId('manual-many-sources')).toHaveCount(0);
  await expect(page.locator('.manual-download-file-name')).toHaveText(['handout.pdf', 'video.mp4']);
});

test('one .mp4 and one pdf are copied together into the lecture', async ({ page }) => {
  await page.locator('input[type=file]').setInputFiles([VIDEO, `${harness.fixtures}/handout.pdf`]);
  await expect(page.locator('.manual-download-file')).toHaveCount(2);
  await page.locator('.manual-download-course input').click();
  await page.getByRole('option', { name: COURSE, exact: true }).click();
  await page.locator('.manual-download-name input').fill(LECTURE);

  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  const card = page.locator('.recording-card').filter({ hasText: LECTURE });
  await expect(card.locator('.chip--ok')).toHaveText(['Copied ✓', 'Copied ✓'], { timeout: 30_000 });

  expect((await fetch(lectureFile(COURSE, LECTURE, 'video.mp4'))).status).toBe(200);
  const { body } = await call(
    `${DATABASE}/courses/${encodeURIComponent(COURSE)}/lectures/${encodeURIComponent(LECTURE)}/materials?kind=lecture`,
  );
  expect(body.materials.map((m) => m.name)).toEqual(['material.pdf']); // materials are renamed at upload
});
