import { test, expect } from '@playwright/test';
import { STUDY_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-011: the study-center side of the org boundary. Mirror of
// tests/org/other-org-unaffected.spec.js (same hrefs; navigation.js `seatsOnly` items and
// STUDY_CENTER_HIDDEN): school-only entries never reach a study center, its own always do.

const SCHOOL_ONLY_HREFS = [
  '/academic/timetable',
  '/academic/grades',
  '/academic/grades/report',
  '/academic/report-cards',
  '/tenant/report-card',
  '/academic/subjects',
  '/academic/attendance',
  '/academic/attendance/report',
  '/fee/sell',
  '/expense/budgets',
];

const CENTRE_HREFS = [
  '/desk',
  '/academic/study-center-reports',
  '/academic/seat-map',
  '/academic/seats',
  '/fee/discounts',
  '/fee/pending',
  '/fee/finance',
  '/tenant/centre',
];

test.describe('the owner', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  test('sees every study-center entry and no school-only one', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page.locator('a[href="/desk"]').first()).toBeVisible({ timeout: 15_000 });
    for (const href of CENTRE_HREFS) {
      await expect(page.locator(`nav a[href="${href}"]`).first(), href).toBeVisible();
    }
    for (const href of SCHOOL_ONLY_HREFS) {
      await expect(page.locator(`a[href="${href}"]`), href).toHaveCount(0);
    }
  });

  test('the fee page has no Defaulters tab', async ({ page }) => {
    await page.goto('/fee');
    // The tabs are plain buttons, not role=tab.
    await expect(page.getByRole('button', { name: /Assignments/i })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('button', { name: /Defaulters/i })).toHaveCount(0);
  });

  test('the admission number of a new learner is assigned, not typed', async ({ page }) => {
    await page.goto('/academic/students');
    await page.getByRole('button', { name: 'Add Student' }).click();
    const admission = page.getByRole('dialog').getByLabel('Admission No');
    await expect(admission).toHaveAttribute('readonly', '', { timeout: 15_000 });
  });

  test('the batches page has no school "Add a section" button', async ({ page }) => {
    await page.goto('/academic/classes-sections');
    await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: /Add a section/i })).toHaveCount(0);
  });
});

test.describe('the front desk', () => {
  test.use({ storageState: STUDY_AUTH_STATES.desk });

  test('lands on the front desk and has no school-only entry', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/desk/, { timeout: 15_000 });
    for (const href of SCHOOL_ONLY_HREFS) {
      await expect(page.locator(`a[href="${href}"]`), href).toHaveCount(0);
    }
  });
});
