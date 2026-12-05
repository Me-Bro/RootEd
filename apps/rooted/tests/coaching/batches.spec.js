import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 1 (AC2, AC3 in the UI): a coaching batch is one tier with its own
// attributes, shows "enrolled / capacity", and a full batch refuses another learner. The
// section refusal, the migration and the race (EH1) are API tests (batchCoaching, migration0013).

test.use({ storageState: COACHING_AUTH_STATES.owner });

test.describe('the batches page', () => {
  test('is one tier: batches with capacity, and no group wording', async ({ page }) => {
    await page.goto('/academic/classes-sections');
    await expect(page.getByRole('heading', { name: 'Batches' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('JEE 2027', { exact: true })).toBeVisible();
    await expect(page.getByText('NEET 2027', { exact: true })).toBeVisible();
    // Seeded: JEE 2027 holds 5 of 10, NEET 2027 holds 3 of 3.
    await expect(page.getByText('5 / 10 enrolled')).toBeVisible();
    await expect(page.getByText('3 / 3 enrolled')).toBeVisible();
    await expect(page.getByText('JEE Main + Advanced')).toBeVisible();
    // Nothing under a batch to add: no groups.
    await expect(page.getByText(/Add Group/i)).toHaveCount(0);
    await expect(page.getByText(/Batch & Group/i)).toHaveCount(0);
  });

  test('creates a batch with dates, capacity, mode and target', async ({ page }) => {
    const name = `Foundation ${Date.now()}`;
    await page.goto('/academic/classes-sections');
    await page.getByRole('button', { name: 'New Batch' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Start date').fill('2026-07-01');
    await dialog.getByLabel('End date').fill('2027-03-31');
    await dialog.getByLabel('Capacity').fill('2');
    await dialog.getByLabel('Mode').selectOption('online');
    await dialog.getByLabel('Target (exam, board or class)').fill('Class 8 foundation');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).not.toBeVisible({ timeout: 8_000 });

    await expect(page.getByText(name, { exact: true })).toBeVisible();
    const card = page.locator('div', { has: page.getByText(name, { exact: true }) }).last();
    await expect(card.getByText('0 / 2 enrolled')).toBeVisible();
    await expect(card.getByText('Class 8 foundation')).toBeVisible();
  });
});

test.describe('capacity', () => {
  test('a full batch refuses another learner with "Batch is full"', async ({ page }) => {
    await page.goto('/academic/students');
    await page.getByRole('button', { name: 'Add Student' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('First Name').fill('Overflow');
    await dialog.getByLabel('Last Name').fill('Learner');
    await dialog.getByLabel('Batch').selectOption({ label: 'NEET 2027' });
    await dialog.getByRole('button', { name: 'Add Student' }).click();
    await expect(dialog.getByText('Batch is full')).toBeVisible({ timeout: 8_000 });
    // Still open: nothing was created.
    await expect(dialog).toBeVisible();
  });
});
