import { test, expect } from '@playwright/test';
import { STUDY_AUTH_STATES } from '../fixtures/auth.js';
import { setTime } from '../support/timeInput.js';

// Phase 1 of TICKET-007: the study-center tenant is reachable, its nav leaves out
// what a seat business has no use for, and the owner (only) can set the centre's
// opening hours and discount policy.

test.describe('study center owner', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  test('the sidebar has no timetable, grades or report cards, but has centre settings', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    const links = page.getByRole('link');
    await expect(links.filter({ hasText: /^Centre settings$/ }).first()).toBeVisible({
      timeout: 15_000,
    });
    for (const gone of ['Timetable', 'Grades', 'Grade Report', 'Report Cards']) {
      await expect(links.filter({ hasText: new RegExp(`^${gone}$`) })).toHaveCount(0);
    }
    // Learners keep their usual name for people in a batch org.
    await expect(links.filter({ hasText: /^Learner$/ }).first()).toBeVisible();
  });

  test('saves opening hours and the discount policy, and they survive a reload', async ({
    page,
  }) => {
    await page.goto('/tenant/centre');
    await expect(page.getByRole('heading', { name: 'Centre settings' })).toBeVisible({
      timeout: 15_000,
    });

    // Near the ends of the seeded all-day hours so the specs running beside this one
    // (check-in needs the centre open) are not locked out while it is saved.
    await setTime(page, 'Opens at', '01:00');
    await setTime(page, 'Closes at', '23:30');
    await page.getByRole('radio', { name: /The front desk too/ }).check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');

    await page.reload();
    // The box shows the 12-hour text; the AM/PM select carries the rest.
    await expect(page.getByLabel('Opens at', { exact: true })).toHaveValue('01:00');
    await expect(page.getByLabel('Closes at', { exact: true })).toHaveValue('11:30');
    await expect(page.getByRole('radio', { name: /The front desk too/ })).toBeChecked();

    // Put the defaults back so other specs see the seeded state.
    await setTime(page, 'Opens at', '00:00');
    await setTime(page, 'Closes at', '23:59');
    await page.getByRole('radio', { name: /Only the owner/ }).check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
  });

  test('a closing time before the opening time is refused with a message', async ({ page }) => {
    await page.goto('/tenant/centre');
    await setTime(page, 'Opens at', '20:00');
    await setTime(page, 'Closes at', '08:00');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert')).toContainText(/later than opening/i);
  });

  test('saves the centre location and radius, and they survive a reload', async ({ page }) => {
    await page.goto('/tenant/centre');
    await expect(page.getByLabel('Latitude')).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Latitude').fill('12.971599');
    await page.getByLabel('Longitude').fill('77.594566');
    await page.getByLabel('Radius (metres)').fill('80');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status').first()).toContainText('Settings saved');

    await page.reload();
    await expect(page.getByLabel('Latitude')).toHaveValue('12.971599', { timeout: 15_000 });
    await expect(page.getByLabel('Longitude')).toHaveValue('77.594566');
    await expect(page.getByLabel('Radius (metres)')).toHaveValue('80');
  });

  test('a latitude off the map is refused with a message, and nothing is saved', async ({
    page,
  }) => {
    await page.goto('/tenant/centre');
    await expect(page.getByLabel('Latitude')).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Latitude').fill('120');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('status')).toHaveCount(0);

    await page.reload();
    await expect(page.getByLabel('Latitude')).not.toHaveValue('120', { timeout: 15_000 });
  });
});

test.describe('study center front desk', () => {
  test.use({ storageState: STUDY_AUTH_STATES.desk });

  test('has no centre settings entry and cannot open the page', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.getByRole('link').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('link').filter({ hasText: /^Centre settings$/ })).toHaveCount(0);

    await page.goto('/tenant/centre');
    await expect(page.getByRole('heading', { name: 'Centre settings' })).toHaveCount(0);
  });
});
