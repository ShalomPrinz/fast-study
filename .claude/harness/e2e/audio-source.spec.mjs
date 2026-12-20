// A local audio file is a lecture's source: imported from Downloads → File from computer it runs
// Prepare audio → transcribe → summarize → PDF → Drive; and over a lecture holding a video it asks to
// replace, wiping the video and what derived from it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveSettings } from '../lib/api.mjs';
import {
  test,
  expect,
  driveFile,
  expectRunComplete,
  reseed,
  reset,
  step,
  treeLecture,
} from './fixtures.mjs';

const COURSE = 'hb-mgmt';

// A real, tiny audio file: random bytes would fail Prepare audio's ffmpeg decode.
const audioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-audio-'));
const AUDIO = path.join(audioDir, 'lecture.m4a');
test.beforeAll(() => {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=d=3', AUDIO]);
});
test.afterAll(() => fs.rmSync(audioDir, { recursive: true, force: true }));

test.use({ locale: 'en-US' });
test.beforeEach(reseed);
test.afterEach(async () => {
  await saveSettings({ auto_run: 'full' });
  await reset();
});

async function importAudio(page, lecture) {
  await page.goto('/downloads');
  await page.locator('.downloads-tabs [role=tab]').nth(2).click();
  await page.getByRole('button', { name: 'File from computer' }).click();
  await page.locator('input[type=file]').setInputFiles(AUDIO);
  await expect(page.locator('.manual-download-file-name')).toHaveText('lecture.m4a');
  await page.locator('.manual-download-course input').click();
  await page.getByRole('option', { name: COURSE, exact: true }).click();
  await page.locator('.manual-download-name input').fill(lecture);
  // An existing name opens a suggestion list over Copy; pick it, or leave a new name as typed.
  const existing = page.getByRole('option', { name: lecture, exact: true });
  if (await existing.isVisible()) await existing.click();
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
}

test('an audio file imported as a new lecture runs Prepare audio to a PDF on Drive', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const LECTURE = 'הרצאת אודיו';
  await saveSettings({ auto_run: 'off' });

  await importAudio(page, LECTURE);
  const card = page.locator('.recording-card').filter({ hasText: LECTURE });
  await expect(card.locator('.chip--ok')).toHaveText('Copied ✓', { timeout: 30_000 });

  await page.goto(`/${encodeURIComponent(COURSE)}/${encodeURIComponent(LECTURE)}`);
  const view = page.getByTestId('lecture-view');
  await expect(view).toHaveAttribute('data-lecture', LECTURE);
  // The audio source swaps Video and Extract audio for one Prepare audio row.
  await expect(step(view, 'prepare')).toBeVisible();
  await expect(step(view, 'audio')).toHaveCount(0);

  await view.locator('.page-header-actions .btn--primary').click();
  await expect(step(view, 'prepare')).toHaveAttribute('data-status', /^(running|done)$/);
  await expectRunComplete(view, 200_000);
  await expect(view.getByTestId('open-pdf')).toBeVisible();
  await expect(view.getByTestId('lecture-error')).toHaveCount(0);

  const entry = await treeLecture(COURSE, LECTURE);
  expect(entry.sourceAudio).toBeTruthy();
  for (const name of ['audio.mp3', 'transcript.txt', 'summary.md', 'summary.pdf'])
    expect(entry.files[name]?.exists, name).toBe(true);
  expect(entry.files['video.mp4']?.exists).toBeFalsy();
  expect(driveFile('Harness', COURSE, `${LECTURE}.pdf`)).not.toBeNull();
});

test('an audio added to a lecture holding a video replaces it after a confirm', async ({
  page,
}) => {
  const LECTURE = 'שיעור 1';
  await saveSettings({ auto_run: 'off' });
  expect((await treeLecture(COURSE, LECTURE)).files['video.mp4'].exists).toBe(true);

  await importAudio(page, LECTURE);
  await page.locator('.modal-actions .btn--primary').click();
  const card = page.locator('.recording-card').filter({ hasText: LECTURE });
  await expect(card.locator('.chip--ok')).toHaveText('Copied ✓', { timeout: 30_000 });

  const entry = await treeLecture(COURSE, LECTURE);
  expect(entry.files['video.mp4']?.exists).toBeFalsy();
  expect(entry.sourceAudio).toBeTruthy();
});
