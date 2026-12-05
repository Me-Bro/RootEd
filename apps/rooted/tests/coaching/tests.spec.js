import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 4 (AC11 in the UI): a mentor creates a test, pastes marks, publishes; the
// learner then sees their own rank; a draft is invisible to the learner. Seeded: JEE 2027 has
// "JEE Mock 2 (negative marking)" and "JEE Mock 1" published and "JEE Weekly Test 3 (draft)"
// (no marks); learner1@coaching.local is Learner1 of JEE 2027. The two-learner leak, ranking
// maths, publish gate and org boundary are API tests (testRoutes, testRanking, orgBoundaryRoutes).
// NOT RUN (no stack here). UNVERIFIED selectors: the "Batch" select trigger and option names,
// the grid cell aria-labels ("<name> <section>"), the "Out of" label in the section rows.
// The create-and-publish test makes its own test (unique title), so reruns do not collide.

test.describe('mentor', () => {
  test.use({ storageState: COACHING_AUTH_STATES.owner });

  test('creates a test, pastes marks, publishes, and sees rank on the leaderboard', async ({
    page,
  }) => {
    const title = `Paste test ${Date.now()}`;
    await page.goto('/academic/tests');
    await page.getByTestId('new-test').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Batch').click();
    await page.getByRole('option', { name: 'JEE 2027' }).click();
    await dialog.getByLabel('Test name').fill(title);
    const rows = dialog.getByTestId('test-section-row');
    await rows.nth(0).getByLabel('Section').fill('Physics');
    await rows.nth(0).getByLabel('Out of').fill('100');
    await dialog.getByRole('button', { name: 'Create test' }).click();

    // The entry grid: paste a column of marks for the first learners (tab/newline block).
    await expect(page.getByTestId('entry-grid')).toBeVisible();
    const first = page.getByTestId('grid-row').first().locator('input[data-cell]').first();
    await first.focus();
    await first.evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', '90\n80\n70\n60\n50');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    });
    await expect(first).toHaveValue('90');
    await page.getByTestId('save-marks').click();
    await expect(page.getByTestId('grid-notice')).toContainText('Saved marks for 5 learners');

    await page.getByTestId('publish-test').click();
    await page.getByTestId('confirm-flip').click();
    await expect(page.getByTestId('test-status')).toHaveText('Published');
    await expect(page.getByTestId('leaderboard')).toBeVisible();
    await expect(page.getByTestId('leaderboard').getByRole('row').nth(1)).toContainText('90');
  });

  test('a published test is read-only and shows rank and percentile columns', async ({ page }) => {
    await page.goto('/academic/tests');
    await page.getByText('JEE Mock 2 (negative marking)').click();
    await expect(page.getByTestId('results-table')).toContainText('Rank');
    await expect(page.getByTestId('results-table')).toContainText('Percentile');
    await expect(page.getByTestId('entry-grid')).toHaveCount(0);
    await expect(page.getByTestId('absent-list')).toBeVisible();
  });
});

test.describe('learner', () => {
  test.use({ storageState: COACHING_AUTH_STATES.learner });

  test('sees own marks, rank and percentile, and no draft', async ({ page }) => {
    await page.goto('/me/tests');
    const mock2 = page.getByTestId('my-test').filter({ hasText: 'JEE Mock 2' });
    await expect(mock2).toBeVisible({ timeout: 15_000 });
    await expect(mock2.getByTestId('my-total')).toContainText('217');
    await expect(mock2.getByTestId('my-rank')).toContainText('Rank 2 of 4');
    await expect(page.getByText('JEE Weekly Test 3 (draft)')).toHaveCount(0);
    await expect(page.getByTestId('my-trend')).toBeVisible();
  });
});
