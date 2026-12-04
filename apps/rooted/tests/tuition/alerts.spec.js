import { test, expect } from '@playwright/test';
import { TUITION_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 5: the tuition profile also gets the monthly progress switch, off until the
// owner turns it on. NOT RUN (no stack here); the toggle round trip is not asserted so a rerun
// leaves the seed as it was. The monthly job itself is the API test monthlyProgressService.

test.use({ storageState: TUITION_AUTH_STATES.owner });

test('tuition offers the monthly progress note, off by default', async ({ page }) => {
  await page.goto('/tenant/centre');
  await expect(page.getByTestId('centre-alerts')).toBeVisible({ timeout: 15_000 });
  for (const key of ['absence', 'result', 'fee']) {
    await expect(page.getByTestId(`centre-alert-${key}`)).toBeChecked();
  }
  await expect(page.getByTestId('centre-alert-progress')).not.toBeChecked();
});
