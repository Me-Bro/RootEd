import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 1 (AC1): the saved profile and registration number of the seeded `coaching`
// centre show and persist, and the centre page is in the owner's nav but not a teacher's.
// The first-run prompt (no saved profile) is tests/coachingnew/first-run.spec.js.

test.describe('the owner', () => {
  test.use({ storageState: COACHING_AUTH_STATES.owner });

  test('sees the centre page in the nav and the registration number on the dashboard', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await expect(page.locator('nav a[href="/tenant/centre"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('centre-registration-no')).toContainText('REG/COACH/2026/001');
    // No first-run prompt: a profile is already saved.
    await expect(page.getByTestId('centre-profile-prompt')).toHaveCount(0);
  });

  test('saves a profile switch and the registration number, and they survive a reload', async ({
    page,
  }) => {
    await page.goto('/tenant/centre');
    const coaching = page.getByRole('radio', { name: /^Coaching/ });
    const tuition = page.getByRole('radio', { name: /^Tuition/ });
    await expect(coaching).toBeChecked({ timeout: 15_000 });
    await expect(page.getByLabel('Registration number')).toHaveValue('REG/COACH/2026/001');

    try {
      await tuition.check();
      await page.getByLabel('Registration number').fill('REG/COACH/2026/002');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Settings saved.');

      await page.reload();
      await expect(tuition).toBeChecked({ timeout: 15_000 });
      await expect(page.getByLabel('Registration number')).toHaveValue('REG/COACH/2026/002');
    } finally {
      // Put the seeded values back so the other specs of this project see them.
      await page.goto('/tenant/centre');
      await page.getByRole('radio', { name: /^Coaching/ }).check();
      await page.getByLabel('Registration number').fill('REG/COACH/2026/001');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Settings saved.');
    }
  });
});

test.describe('a teacher', () => {
  test.use({ storageState: COACHING_AUTH_STATES.teacher });

  test('has no centre settings in the nav', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.locator('nav a[href="/academic/students"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('a[href="/tenant/centre"]')).toHaveCount(0);
    await expect(page.getByTestId('centre-profile-prompt')).toHaveCount(0);
  });
});
