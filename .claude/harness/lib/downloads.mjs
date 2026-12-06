// Downloads → University as a user drives it, on a Playwright page: a spec imports these, and
// `hb download` runs the same code inside a browser session.
import { appUrl } from './browser.mjs';

export const exactly = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

/** The recording card titled `title` (a substring, as Playwright's hasText reads it). */
export const recordingCard = (page, title) =>
  page
    .locator('.recording-card')
    .filter({ has: page.locator('.recording-title', { hasText: title }) });

/** Open Downloads' University tab and pick `course` (exact name) in the course combobox, which loads it. */
export async function pickCourse(page, course) {
  await page.goto(new URL('/downloads', appUrl()).href);
  await page.locator('.downloads-tabs [role=tab]').first().click();
  await page.locator('#course-source').click();
  await page.getByRole('option', { name: exactly(course) }).click();
}

/** Pick `course` and switch the loaded list to All, the old per-card view. */
export async function loadRecordings(page, course) {
  await pickCourse(page, course);
  // ScopeControls.tsx renders the buttons `new`, then `all`; the text is localized, the order is not.
  // The loading skeleton draws the same classes as inert spans, so only the loaded panel's real buttons count.
  const all =
    '.recordings-panel:not([aria-busy="true"]) .downloads-scope-switch button.mode-toggle-btn:nth-child(2)';
  await page.locator(all).click();
  await page.locator(`${all}[aria-pressed="true"]`).waitFor();
}

/** Find the card for `title`, switching on a media chip (Videos, Materials, Unknown) if it is off; → its card. */
export async function showRecording(page, title) {
  const card = recordingCard(page, title);
  const shown = () =>
    card.waitFor({ timeout: 1_000 }).then(
      () => true,
      () => false,
    );
  if (await shown()) return card;
  // Every selected media is listed at once; a chip left off hides its media, so switch those on.
  for (const chip of await page.locator('.recordings-panel .downloads-chip').all()) {
    if ((await chip.getAttribute('aria-pressed')) === 'true') continue;
    await chip.click();
    if (await shown()) return card;
  }
  throw new Error(`no recording titled "${title}" in the loaded list`);
}

/** Unfold `card`'s target editor (the chip, or the pencil of a done row); a no-op when it is already open. */
export async function openEditor(card) {
  const input = card.locator('.recording-name-input');
  if (await input.isVisible()) return card;
  await card.locator('.recording-target, .recording-target-edit').click();
  await input.waitFor();
  return card;
}

/** Load `course`'s recordings and press Download on the row titled `title`; → its card. */
export async function downloadRecording(page, course, title) {
  await loadRecordings(page, course);
  const card = await showRecording(page, title);
  await card.locator('.recording-download-btn').click();
  return card;
}
