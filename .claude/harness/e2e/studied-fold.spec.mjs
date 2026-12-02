// Studied fold → the open course's tree collapses the lectures done when it mounts into one summary row;
// expanding shows them, a lecture marked done while open stays visible, and a remount retakes the snapshot.
import { DATABASE, call } from '../lib/api.mjs';
import { test, expect, reseed } from './fixtures.mjs';

const COURSE = 'hb-pipeline';
test.beforeEach(reseed);

test('done lectures fold into one summary row, a fresh mark stays visible until the tree remounts', async ({
  page,
}) => {
  // Two lectures studied before the tree mounts.
  for (const lecture of ['שיעור 1', 'שיעור 2']) {
    await call(
      `${DATABASE}/courses/${encodeURIComponent(COURSE)}/lectures/${encodeURIComponent(lecture)}/done`,
      {
        method: 'PUT',
      },
    );
  }
  const group = page.locator('.course-group').filter({
    has: page.locator('.course-header .course-name', { hasText: new RegExp(`^${COURSE}$`) }),
  });
  const row = (name) =>
    group.locator(`[data-testid="lecture"][data-lecture="${name}"][data-kind="lecture"]`);
  const summary = group.locator('[data-testid="studied-summary"][data-track="lecture"]');
  const count = summary.locator('.lecture-mark--stack');

  await page.goto(`/${encodeURIComponent(COURSE)}/${encodeURIComponent('שיעור 3')}`);
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(count).toHaveText('2');
  await expect(summary).toContainText('2 studied');
  await expect(row('שיעור 1')).toHaveCount(0);
  await expect(row('שיעור 2')).toHaveCount(0);
  await expect(row('שיעור 3')).toBeVisible();

  await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  await expect(summary).toContainText('Hide 2 studied');
  await expect(row('שיעור 1')).toBeVisible();
  await expect(row('שיעור 2')).toBeVisible();
  await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(row('שיעור 1')).toHaveCount(0);

  // Marked done while open: the row stays, the summary count does not move.
  const doneButton = page.getByTestId('lecture-view').locator('button[aria-pressed]');
  await doneButton.click();
  await expect(doneButton).toHaveAttribute('aria-pressed', 'true');
  await expect(row('שיעור 3').locator('.lecture-mark')).toHaveClass(/lecture-mark--done/);
  await expect(row('שיעור 3')).toBeVisible();
  await expect(count).toHaveText('2');

  // Courses view and back remounts the tree: the snapshot retakes and folds the new one too.
  await page.locator('.pane-switch-btn').click();
  await page.locator('.pane-switch-btn').click();
  await expect(count).toHaveText('3');
  await expect(row('שיעור 3')).toHaveCount(0);
  await expect(row('שיעור 4')).toBeVisible();
});
