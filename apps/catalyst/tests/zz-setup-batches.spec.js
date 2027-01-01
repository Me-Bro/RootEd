// Runs last (one worker, file order): a batch cannot be deleted, and a programme with no grade
// level sorts first, which would change the default batch every other spec relies on.
import { test, expect } from '@playwright/test';
import { AUTH_STATES } from './fixtures/auth.js';

test.describe('an administrator sets up programmes and batches', () => {
  test.use({ storageState: AUTH_STATES.tenant_admin });

  test('creates both, sees a clear message for a duplicate, and renames', async ({ page }) => {
    const programme = `Zeta ${Date.now()}`;
    await page.goto('/setup');
    await page.getByLabel('Programme name').fill(`  ${programme}  `);
    await page.getByRole('button', { name: 'Add programme', exact: true }).click();
    const box = page.getByRole('region', { name: programme, exact: true });
    await expect(box).toContainText('No batches yet');

    await page.getByLabel('Programme name').fill(programme);
    await page.getByRole('button', { name: 'Add programme', exact: true }).click();
    await expect(page.getByTestId('batches-card').getByRole('alert')).toContainText(
      'This name is already in use'
    );

    const name = box.getByLabel(`Batch name in ${programme}`);
    await name.fill('Morning');
    await box.getByRole('button', { name: 'Add batch' }).click();
    await expect(box.getByRole('button', { name: 'Rename Morning' })).toBeVisible();
    await name.fill('Morning');
    await box.getByRole('button', { name: 'Add batch' }).click();
    await expect(box.getByRole('alert')).toContainText('This name is already in use');

    await box.getByRole('button', { name: 'Rename Morning' }).click();
    await box.getByLabel('New name for Morning').fill('Evening');
    await box.getByRole('button', { name: 'Save' }).click();
    await expect(box.getByRole('button', { name: 'Rename Evening' })).toBeVisible();

    // No reload: the new batch is in the picker of the next page.
    await page.getByRole('link', { name: 'Dashboard' }).click();
    await expect(
      page.getByLabel('Batch').locator('option', { hasText: `${programme} — Evening` })
    ).toHaveCount(1);
  });
});

test.describe('a trainer', () => {
  test.use({ storageState: AUTH_STATES.teacher });
  test('cannot open setup', async ({ page }) => {
    await page.goto('/setup');
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
