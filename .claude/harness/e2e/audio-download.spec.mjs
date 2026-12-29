// An audio on the lecture site is a lecture's source: auto lists it as an Audio row, downloading it runs Prepare audio to a summary, and the row then reads downloaded.
import { loadRecordings, openEditor, recordingCard } from '../lib/downloads.mjs';
import { test, expect, reseed, reset, step, treeLecture } from './fixtures.mjs';

const COURSE = 'hb-dl';
// Title from fakes/site.mjs: the audio of lecture 3 in `חומרי עזר`.
const AUDIO = 'הקלטת שמע שיעור 3';

test.use({ locale: 'en-US' });
test.beforeEach(reseed);
test.afterEach(reset);

const group = (page, title) =>
  page.locator('.new-media').filter({ has: page.locator('.new-media-title', { hasText: title }) });

test('a downloaded audio becomes the lecture source and the run reaches a summary', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const LECTURE = 'הרצאת שמע';
  await loadRecordings(page, COURSE);

  // The audio is listed under its own group, not as a material.
  const card = group(page, 'Audio').locator('.recording-card').filter({ hasText: AUDIO });
  await expect(card).toBeVisible();
  await openEditor(recordingCard(page, AUDIO));
  await card.locator('.recording-name-input').fill(LECTURE);
  await card.locator('.recording-download-btn').click();
  await expect(card.locator('.chip--ok')).toBeVisible({ timeout: 60_000 });

  await page.goto(`/${encodeURIComponent(COURSE)}/${encodeURIComponent(LECTURE)}`);
  const view = page.getByTestId('lecture-view');
  await expect(view).toHaveAttribute('data-lecture', LECTURE);
  await expect(step(view, 'prepare')).toBeVisible();
  await expect(view.getByTestId('pdf-thumbnail')).toBeVisible({ timeout: 200_000 });
  await expect(view.getByTestId('lecture-error')).toHaveCount(0);

  const entry = await treeLecture(COURSE, LECTURE);
  expect(entry.sourceAudio).toBeTruthy();
  for (const name of ['audio.mp3', 'transcript.txt', 'summary.md'])
    expect(entry.files[name]?.exists, name).toBe(true);
  expect(entry.files['video.mp4']?.exists).toBeFalsy();

  // Back on Downloads the row is held by its source, so it reads already downloaded.
  await loadRecordings(page, COURSE);
  await expect(recordingCard(page, AUDIO).locator('.chip--ok')).toBeVisible();
});
