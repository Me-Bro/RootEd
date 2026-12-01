import { test, expect } from '@playwright/test';
import { AUTH_STATES } from '../fixtures/auth.js';

// TICKET-011: the school side of the org boundary. Study Center screens, nav items and rules
// share routes and components with schools through hasSeats(); this spec fails if one of them
// reaches a school admin, or if a school screen changes for the Study Center's sake.
// Its mirror, from the study-center tenant, is tests/studycenter/org-boundary.spec.js.
// The two lists below are the same hrefs in both specs (navigation.js: `seatsOnly` items and
// STUDY_CENTER_HIDDEN); keep them in step.

const SEATS_ONLY_HREFS = [
  '/desk',
  '/academic/study-center-reports',
  '/academic/seat-map',
  '/academic/seats',
  '/me/seat',
  '/fee/sell',
  '/fee/discounts',
  '/fee/pending',
  '/fee/finance',
  '/tenant/centre',
];

const SCHOOL_HREFS = [
  '/academic/attendance',
  '/academic/attendance/report',
  '/academic/timetable',
  '/academic/grades',
  '/academic/subjects',
];

test.use({ storageState: AUTH_STATES.tenant_admin });

test.describe('a school administrator', () => {
  test('sees the school sidebar and none of the study-center entries', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.locator('a[href="/academic/students"]').first()).toBeVisible({
      timeout: 15_000,
    });
    for (const href of SCHOOL_HREFS) {
      await expect(page.locator(`nav a[href="${href}"]`).first(), href).toBeVisible();
    }
    for (const href of SEATS_ONLY_HREFS) {
      await expect(page.locator(`a[href="${href}"]`), href).toHaveCount(0);
    }
  });

  test('lands on the dashboard, with no study-center cards', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText(/Good (morning|afternoon|evening)/).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('Inside now')).toHaveCount(0);
    await expect(page.getByText('Check-ins today')).toHaveCount(0);
  });

  test('the fee page keeps the Defaulters tab', async ({ page }) => {
    await page.goto('/fee');
    // The tabs are plain buttons, not role=tab.
    await expect(page.getByRole('button', { name: /Defaulters/i })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('button', { name: /Assignments/i })).toBeVisible();
  });

  test('the attendance page is the roll call, not a refusal', async ({ page }) => {
    await page.goto('/academic/attendance');
    await expect(page.getByRole('heading', { name: /Attendance/i }).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(/check-in and check-out/i)).toHaveCount(0);
  });

  test('adding a student asks for an admission number that is typed, not assigned', async ({
    page,
  }) => {
    await page.goto('/academic/students');
    await page.getByRole('button', { name: 'Add Student' }).click();
    const dialog = page.getByRole('dialog');
    const admission = dialog.getByLabel('Admission No');
    await expect(admission).toBeVisible({ timeout: 15_000 });
    await expect(admission).not.toHaveAttribute('readonly', '');
    await expect(admission).toBeEditable();
  });

  test('the sections page still offers to add a section', async ({ page }) => {
    await page.goto('/academic/classes-sections');
    await expect(page.getByRole('button', { name: /Add a section/i }).first()).toBeVisible({
      timeout: 15_000,
    });
  });
});
