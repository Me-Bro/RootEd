import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';
import { setTime } from '../support/timeInput.js';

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
    await page.getByRole('option', { name: 'Priya Verma' }).click();
    await setTime(dialog, 'Start Time', '10:30');
    await setTime(dialog, 'End Time', '11:30');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    // The centre's only teacher already takes JEE 2027 Monday 10:00-11:00, so this overlaps.
    await expect(dialog.getByRole('alert')).toContainText(
      'Teacher already has a class that overlaps'
    );
  });
});

test.describe('sessions', () => {
  test('generating a week twice creates no duplicates', async ({ page }) => {
    await page.goto('/academic/sessions');
    await page.getByRole('button', { name: 'Next week' }).click();
    const generate = page.getByRole('button', { name: 'Generate sessions for this week' });
    await generate.click();
    await expect(page.getByTestId('session-notice')).toContainText('new sessions created');
    // The list refetches after the notice appears: wait for rows before counting them.
    await expect(page.getByTestId('session-row').first()).toBeVisible();
    const rows = await page.getByTestId('session-row').count();
    expect(rows).toBeGreaterThan(0);
    await generate.click();
    await expect(page.getByTestId('session-notice')).toContainText('0 new sessions created');
    await expect(page.getByTestId('session-row')).toHaveCount(rows);
  });

  test('a cancelled lecture shows its reason and has no mark button', async ({ page }) => {
    await page.goto('/academic/sessions');
    const row = page.getByTestId('session-row').filter({ hasText: 'Seed cancelled lecture' });
    // Let the week load before deciding whether the lecture is in it (it is tomorrow, which on a
    // Sunday falls in next week).
    await expect(page.getByTestId('session-row').first()).toBeVisible({ timeout: 15_000 });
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
    // Five seeded learners, plus the one the funnel spec admits into this batch when it ran first.
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    const roster = await rows.count();
    expect(roster).toBeGreaterThanOrEqual(5);
    await expect(page.getByTestId('mark-counts')).toContainText(`${roster} present`);
    for (let i = 0; i < 3; i += 1) {
      await rows.nth(i).getByRole('button', { name: 'Absent' }).click();
    }
    await expect(page.getByTestId('mark-counts')).toContainText('3 absent');
    await expect(page.getByTestId('mark-counts')).toContainText(`${roster - 3} present`);
    await page.getByRole('button', { name: 'Save attendance' }).click();
    await expect(page.getByTestId('mark-saved')).toBeVisible();
  });
});
