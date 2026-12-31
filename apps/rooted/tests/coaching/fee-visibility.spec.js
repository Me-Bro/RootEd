import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-013: a coaching centre reaches Pending fees too (one-off fees and installments),
// but monthly plans for a whole batch are the tuition profile's.

test.use({ storageState: COACHING_AUTH_STATES.owner });

test('Pending fees is in the sidebar and lists a learner whose installment is overdue', async ({
  page,
}) => {
  await page.goto('/dashboard');
  await page.getByRole('link', { name: 'Pending fees' }).first().click();
  await expect(page).toHaveURL(/\/fee\/pending/);
  await expect(page.getByTestId('pending-total')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('pending-learners')).not.toHaveText('0');
});

test('there is no "Start plans for a batch" action on the coaching profile', async ({ page }) => {
  await page.goto('/fee/structures');
  await expect(
    page.getByRole('heading', { name: /Fee structures|Structures/ }).first()
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('start-plans-open')).toHaveCount(0);
});

test('the admission form offers a fee structure', async ({ page }) => {
  await page.goto('/academic/students');
  await page.getByRole('button', { name: 'Add Student' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Fee structure')).toBeVisible();
});
