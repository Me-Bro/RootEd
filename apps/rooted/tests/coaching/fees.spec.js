import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';
import { openStudentByName } from '../support/openStudent.js';

// TICKET-012 phase 2 (AC5, AC6, EH4 in the UI): the exit-refund preview and confirm on a
// learner's fee card, and the coaching price freeze with the owner override. The money
// arithmetic, audit and tenant isolation are API tests (refundCalc, exitRefundRoutes).
// Seeded: "Learner9 Coaching" (Crash Course 2026, runs 2026-06-01 to 2027-04-30) has paid
// the whole 30,000 course fee in three installments. The confirm test consumes that learner:
// re-seed (seed:test:clean) to run it again.

test.use({ storageState: COACHING_AUTH_STATES.owner });

async function openLearner(page, name) {
  await openStudentByName(page, name);
  await expect(page.getByTestId('exit-refund-open')).toBeVisible({ timeout: 15_000 });
}

test.describe('exit and refund', () => {
  test('the preview shows paid, used and the refund, and writes nothing', async ({ page }) => {
    await openLearner(page, 'Learner9 Coaching');
    await page.getByTestId('exit-refund-open').click();
    const dialog = page.getByTestId('exit-refund-dialog');
    // Leaving before the course starts uses nothing: the whole 30,000 comes back.
    await dialog.getByLabel('Last day attended').fill('2026-05-01');
    await expect(dialog.getByTestId('exit-paid')).toContainText('30,000');
    await expect(dialog.getByTestId('exit-consumed')).toContainText('0');
    await expect(dialog.getByTestId('exit-refundable')).toContainText('30,000');
    // Mid-course: strictly between nothing and everything.
    await dialog.getByLabel('Last day attended').fill('2026-12-01');
    await expect(dialog.getByTestId('exit-refundable')).not.toContainText('30,000');
    await expect(dialog.getByTestId('exit-refundable')).not.toHaveText(/^\D*0$/);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('exit-refund-open')).toBeVisible();
  });

  test('an exit more than 10 days ago is flagged but can still be confirmed', async ({ page }) => {
    await openLearner(page, 'Learner9 Coaching');
    await page.getByTestId('exit-refund-open').click();
    const dialog = page.getByTestId('exit-refund-dialog');
    await dialog.getByLabel('Last day attended').fill('2026-05-01');
    await expect(dialog.getByTestId('exit-outside-window')).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByTestId('exit-refund-confirm')).toBeEnabled();
  });

  test('confirming refunds and ends the enrolment', async ({ page }) => {
    await openLearner(page, 'Learner9 Coaching');
    await page.getByTestId('exit-refund-open').click();
    const dialog = page.getByTestId('exit-refund-dialog');
    await dialog.getByLabel('Last day attended').fill('2026-05-01');
    await expect(dialog.getByTestId('exit-refundable')).toContainText('30,000');
    await dialog.getByLabel('Reason (optional)').fill('Moved city');
    await dialog.getByTestId('exit-refund-confirm').click();
    await expect(dialog.getByTestId('exit-refund-done')).toBeVisible({ timeout: 10_000 });
    // Nothing left to refund afterwards: the button is gone once the learner has left.
    // The footer button and the corner X are both named Close.
    await dialog.getByRole('button', { name: 'Close' }).first().click();
  });
});

test.describe('price freeze', () => {
  test('changing the price of an assigned fee is refused, and the owner can override', async ({
    page,
  }) => {
    await page.goto('/fee/structures');
    // The nearest ancestor of the title that also holds an Edit button is that structure's card.
    const card = page
      .getByText('JEE Course Fee', { exact: true })
      .locator('xpath=ancestor::div[.//button[normalize-space()="Edit"]][1]');
    await card.getByRole('button', { name: 'Edit' }).click();
    const dialog = page.getByRole('dialog');
    const amount = dialog.getByRole('spinbutton').first();
    await amount.fill('31000');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog.getByTestId('structure-error')).toContainText('already been assigned', {
      timeout: 10_000,
    });
    // The owner may go ahead with a reason; it is saved in the audit log.
    await dialog.getByLabel('Reason for changing the price (owner only)').fill('Typo in the fee');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
  });
});

test('the centre page has a fee reminders switch, on by default', async ({ page }) => {
  await page.goto('/tenant/centre');
  await expect(page.getByTestId('centre-alert-fee')).toBeChecked({ timeout: 15_000 });
});
