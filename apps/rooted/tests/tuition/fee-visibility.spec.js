import { test, expect } from '@playwright/test';
import { TUITION_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-013: a tuition centre sees who owes it money. Seeded learners:
//   "Owes Dues"    (TUITION-DUES-1)  plan since the 1st of last month, nothing paid: 1,200 overdue
//   "Prepaid Dues" (TUITION-DUES-2)  same plan, both cycles paid ahead: owes nothing
// "Class 9 Maths" holds two learners (Tara, Tej) who have no plan yet.

test.use({ storageState: TUITION_AUTH_STATES.owner });

// Each list renders twice (a mobile list and a desktop table, one of them hidden), so look
// only at what is on screen.
const learner = (page, name) => page.locator('a:visible', { hasText: name }).first();

test('Pending fees is in the sidebar and lists the learner who owes, not the one who prepaid', async ({
  page,
}) => {
  await page.goto('/dashboard');
  await page.getByRole('link', { name: 'Pending fees' }).first().click();
  await expect(page).toHaveURL(/\/fee\/pending/);

  await expect(learner(page, 'Owes Dues')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('a:visible', { hasText: 'Prepaid Dues' })).toHaveCount(0);
  await expect(page.getByTestId('pending-total')).toBeVisible();
  await expect(page.getByTestId('pending-overdue')).toContainText('₹');
});

test('the Defaulters tab lists a plan with an overdue cycle', async ({ page }) => {
  await page.goto('/fee');
  await page.getByRole('button', { name: 'Defaulters' }).click();
  await expect(learner(page, 'Owes Dues')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('a:visible', { hasText: 'Prepaid Dues' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /See pending fees/ })).toBeVisible();
});

test('the Assignments tab shows a plan by its cycle price, not an empty total', async ({
  page,
}) => {
  await page.goto('/fee');
  await page.getByRole('button', { name: 'Assignments' }).click();
  await expect(learner(page, 'Owes Dues')).toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator('td:visible', { hasText: /₹1,200(\.00)? per month/ }).first()
  ).toBeVisible();
  await expect(
    page.locator('td:visible', { hasText: /Overdue ₹1,200(\.00)?/ }).first()
  ).toBeVisible();
});

test('starting plans for a batch is idempotent', async ({ page }) => {
  await page.goto('/fee/structures');
  const card = page.locator('div', { hasText: 'Monthly tuition' }).filter({
    has: page.getByTestId('start-plans-open'),
  });
  await card.getByTestId('start-plans-open').first().click();

  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Batch').selectOption({ label: 'Class 9 Maths' });
  await expect(dialog.getByTestId('first-cycle-note')).toBeVisible();
  await dialog.getByRole('button', { name: 'Start plans for a batch' }).click();
  await expect(dialog.getByTestId('start-plans-result')).toContainText(/Started \d+ plans/, {
    timeout: 15_000,
  });
  await dialog.getByRole('button', { name: 'Close' }).first().click();

  // Again: everyone already has a plan, so nothing new starts.
  await card.getByTestId('start-plans-open').first().click();
  await dialog.getByLabel('Batch').selectOption({ label: 'Class 9 Maths' });
  await dialog.getByRole('button', { name: 'Start plans for a batch' }).click();
  await expect(dialog.getByTestId('start-plans-result')).toContainText('Started 0 plans', {
    timeout: 15_000,
  });
});

test('the admission form offers a fee structure and shows the prorated first cycle', async ({
  page,
}) => {
  await page.goto('/academic/students');
  await page.getByRole('button', { name: 'Add Student' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Fee structure').selectOption({ label: 'Monthly tuition' });
  await expect(dialog.getByTestId('first-cycle-note')).toContainText('First cycle');
});
