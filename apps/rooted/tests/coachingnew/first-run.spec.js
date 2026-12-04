import { test, expect } from '@playwright/test';
import { COACHING_NEW_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 1 (AC1): a tenant admin of a coaching/tuition centre with no saved profile
// is asked once to choose, the choice persists, and the prompt does not come back.
// This spec uses up the seeded state (the `coachingnew` centre starts with no saved profile),
// so it runs once per seed: `pnpm --filter api seed:test:clean` resets it.

test.use({ storageState: COACHING_NEW_AUTH_STATES.owner });

test('asks for a profile once, saves the choice, and stops asking', async ({ page }) => {
  await page.goto('/dashboard');
  const prompt = page.getByTestId('centre-profile-prompt');
  await expect(prompt).toBeVisible({ timeout: 15_000 });
  // The default is selected, so continuing without a choice would keep coaching.
  await expect(prompt.getByRole('radio', { name: /^Coaching/ })).toBeChecked();

  await prompt.getByRole('radio', { name: /^Tuition/ }).check();
  await prompt.getByRole('button', { name: 'Continue' }).click();
  await expect(prompt).toHaveCount(0, { timeout: 8_000 });

  await page.reload();
  await expect(page.locator('nav a[href="/tenant/centre"]').first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId('centre-profile-prompt')).toHaveCount(0);

  await page.goto('/tenant/centre');
  await expect(page.getByRole('radio', { name: /^Tuition/ })).toBeChecked({ timeout: 15_000 });
});
