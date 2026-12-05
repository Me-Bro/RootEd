import { test, expect } from '@playwright/test';
import { TUITION_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 4 (R29, EH8 in the UI): a tuition-profile centre shows marks and remarks
// but no rank or percentile, for the mentor and for the learner. Seeded: "Class 9 Maths Unit
// Test 1" (published; Tara 41/50 "Good work", Tej 27/50); learner1@tuition.local is Tara.
// NOT RUN (no stack here).

test.describe('mentor', () => {
  test.use({ storageState: TUITION_AUTH_STATES.owner });

  test('sees marks and remarks, no rank or percentile, no leaderboard', async ({ page }) => {
    await page.goto('/academic/tests');
    await page.getByText('Class 9 Maths Unit Test 1').click();
    const table = page.getByTestId('results-table');
    await expect(table).toContainText('Tara');
    await expect(table).toContainText('Good work');
    await expect(table).not.toContainText('Rank');
    await expect(table).not.toContainText('Percentile');
    await expect(page.getByTestId('leaderboard')).toHaveCount(0);
  });
});

test.describe('learner', () => {
  test.use({ storageState: TUITION_AUTH_STATES.learner });

  test('sees own marks without rank', async ({ page }) => {
    await page.goto('/me/tests');
    const card = page.getByTestId('my-test').filter({ hasText: 'Unit Test 1' });
    await expect(card.getByTestId('my-total')).toContainText('41');
    await expect(card).toContainText('Good work');
    await expect(page.getByTestId('my-rank')).toHaveCount(0);
  });
});
