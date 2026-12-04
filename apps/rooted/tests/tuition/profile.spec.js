import { test, expect } from '@playwright/test';
import { TUITION_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 1: the seeded `tuition` centre has its profile saved, uses the same
// one-tier batches, and an unlimited batch shows a head count without a capacity. Class 9 Maths
// holds the two learners the test-series seed enrols (Tara and Tej).

test.use({ storageState: TUITION_AUTH_STATES.owner });

test('the centre page shows the saved tuition profile', async ({ page }) => {
  await page.goto('/tenant/centre');
  await expect(page.getByRole('radio', { name: /^Tuition/ })).toBeChecked({ timeout: 15_000 });
  await expect(page.getByLabel('Registration number')).toHaveValue('');
  await expect(page.getByTestId('centre-profile-prompt')).toHaveCount(0);
});

test('batches are one tier; a batch without a limit shows only its head count', async ({
  page,
}) => {
  await page.goto('/academic/classes-sections');
  await expect(page.getByRole('heading', { name: 'Batches' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Class 9 Maths', { exact: true })).toBeVisible();
  await expect(page.getByText('2 / 8 enrolled')).toBeVisible();
  await expect(page.getByText('Class 10 Science', { exact: true })).toBeVisible();
  await expect(page.getByText('0 enrolled', { exact: true })).toBeVisible();
  await expect(page.getByText(/Add Group/i)).toHaveCount(0);
});
