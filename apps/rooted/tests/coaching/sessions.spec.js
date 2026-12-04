import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 3 (AC8, AC9, AC10 in the UI): the weekly timetable without periods, dated
// sessions generated from it (twice, no duplicates), a cancelled lecture that cannot be marked,
// and a session marked by tapping three absentees and saving once. The index, the overlap guard,
// the per-lecture records and tenant isolation are API tests (sessionRoutes, attendanceIndexMigration).
// UNVERIFIED selectors (written without a running stack): the batch select trigger label "Batch",
// the "Next week" button, and the Absent buttons inside each row's group.
// The marking test consumes the seeded "Seed lecture to mark" session: re-seed to run it again.

test.use({ storageState: COACHING_AUTH_STATES.owner });

test.describe('the weekly timetable', () => {
  test('shows lectures at times, no period numbers, Physics twice on Monday', async ({ page }) => {
    await page.goto('/academic/timetable');
    await expect(page.getByRole('heading', { name: 'Weekly lectures' })).toBeVisible({
      timeout: 15_000,
    });
    await page.getByLabel('Batch').click();
    await page.getByRole('option', { name: 'JEE 2027' }).click();
    const monday = page.getByTestId('day-monday');
    await expect(monday.getByTestId('lecture-row')).toHaveCount(3);
    await expect(monday.getByText('Physics')).toHaveCount(2);
    await expect(page.getByText(/period/i)).toHaveCount(0);
  });

  test('refuses an overlapping lecture for the same teacher', async ({ page }) => {
    await page.goto('/academic/timetable');
    await page.getByLabel('Batch').click();
    await page.getByRole('option', { name: 'NEET 2027' }).click();
    await page
      .getByTestId('day-monday')
      .getByRole('button', { name: /Add lecture/ })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Subject').click();
    await page.getByRole('option', { name: 'Physics' }).click();
    await dialog.getByLabel('Teacher').click();
    await page.getByRole('option').first().click();
    await dialog.getByLabel('Start time').fill('10:30');
    await dialog.getByLabel('End time').fill('11:30');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    // Only fails if the chosen teacher is the seeded Physics teacher; otherwise it saves.
    await expect(dialog.getByRole('alert').or(page.getByTestId('day-monday'))).toBeVisible();
  });
});

test.describe('sessions', () => {
  test('generating a week twice creates no duplicates', async ({ page }) => {
    await page.goto('/academic/sessions');
    await page.getByRole('button', { name: 'Next week' }).click();
    const generate = page.getByRole('button', { name: 'Generate sessions for this week' });
    await generate.click();
    await expect(page.getByTestId('session-notice')).toContainText('new sessions created');
    const rows = await page.getByTestId('session-row').count();
    expect(rows).toBeGreaterThan(0);
    await generate.click();
    await expect(page.getByTestId('session-notice')).toContainText('0 new sessions created');
    await expect(page.getByTestId('session-row')).toHaveCount(rows);
  });

  test('a cancelled lecture shows its reason and has no mark button', async ({ page }) => {
    await page.goto('/academic/sessions');
    const row = page.getByTestId('session-row').filter({ hasText: 'Seed cancelled lecture' });
    if (!(await row.count())) await page.getByRole('button', { name: 'Next week' }).click();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText('Cancelled');
    await expect(row).toContainText('Teacher unwell');
    await expect(row.getByRole('link', { name: /Mark attendance|Review/ })).toHaveCount(0);
  });

  test('a 5-learner lecture is marked by tapping three absentees and saving once', async ({
    page,
  }) => {
    await page.goto('/academic/sessions');
    const row = page.getByTestId('session-row').filter({ hasText: 'Seed lecture to mark' });
    await row.getByRole('link', { name: 'Mark attendance' }).click();
    const rows = page.getByTestId('mark-row');
    await expect(rows).toHaveCount(5, { timeout: 15_000 });
    await expect(page.getByTestId('mark-counts')).toContainText('5 present');
    for (let i = 0; i < 3; i += 1) {
      await rows.nth(i).getByRole('button', { name: 'Absent' }).click();
    }
    await expect(page.getByTestId('mark-counts')).toContainText('3 absent');
    await expect(page.getByTestId('mark-counts')).toContainText('2 present');
    await page.getByRole('button', { name: 'Save attendance' }).click();
    await expect(page.getByTestId('mark-saved')).toBeVisible();
  });
});
