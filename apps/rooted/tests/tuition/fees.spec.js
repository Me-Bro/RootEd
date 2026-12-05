import { test, expect } from '@playwright/test';
import { openStudentByName } from '../support/openStudent.js';
import { TUITION_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 2 (AC4 in the UI): a tuition-profile centre can make a monthly fee and
// sees a learner's plan with its ledger; the exit-refund action is a coaching-profile feature.
// Seeded: "Plan Learner" (admission TUITION-PLAN-1) has been on "Monthly tuition" for 10 days.

test.use({ storageState: TUITION_AUTH_STATES.owner });

test('a monthly fee structure can be created', async ({ page }) => {
  await page.goto('/fee/structures');
  await page.getByRole('button', { name: 'New Structure' }).click();
  const dialog = page.getByRole('dialog');
  const name = `Monthly ${Date.now()}`;
  await dialog.getByLabel('Name').fill(name);
  // The year select's <label> is not tied to it, so it cannot be found by label: it is the dialog's
  // first native select.
  await dialog.locator('select').first().selectOption({ index: 1 });
  await dialog.locator('#structure-cycle').selectOption('monthly');
  await dialog
    .getByPlaceholder(/^Label/)
    .first()
    .fill('Monthly fee');
  await dialog.getByRole('spinbutton').first().fill('1500');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).not.toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(name, { exact: true })).toBeVisible();
});

test("a learner's page shows the monthly plan and no exit-refund action", async ({ page }) => {
  await openStudentByName(page, 'Plan Learner');
  await expect(page.getByText('Monthly tuition').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('plan-state')).toBeVisible();
  await expect(page.getByTestId('exit-refund-open')).toHaveCount(0);
});
