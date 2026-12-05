import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';
import { openStudentByName } from '../support/openStudent.js';

// TICKET-012 phase 5 in the UI: the parent-alert switches on /tenant/centre and the per-learner
// opt-out on the learner profile. What actually gets queued, deduped and sent (AC12, EH6, the
// daily limit) is API tests: alertHooks, sendAlert, alertRules, monthlyProgressService. Delivery
// is not asserted here: the mail provider is `console` in e2e and the queue needs the API's
// worker. NOT RUN (no stack here). UNVERIFIED selectors: the learner row click by name
// ("Learner2 Coaching" etc: last name is the first word of the centre name), and the success
// notice. Seeded: JEE learners 1-4 have a parent email, Learner5 has opted out.

test.use({ storageState: COACHING_AUTH_STATES.owner });

test.describe('alert switches', () => {
  test('coaching shows absence, result and fee switches (no monthly note), all on by default', async ({
    page,
  }) => {
    await page.goto('/tenant/centre');
    await expect(page.getByTestId('centre-alerts')).toBeVisible({ timeout: 15_000 });
    for (const key of ['absence', 'result', 'fee']) {
      await expect(page.getByTestId(`centre-alert-${key}`)).toBeChecked();
    }
    await expect(page.getByTestId('centre-alert-progress')).toHaveCount(0);
    // The provider caveat is part of the copy.
    await expect(page.getByTestId('centre-alerts')).toContainText('mail provider');
  });

  test('switching absence alerts off persists, and back on restores it', async ({ page }) => {
    await page.goto('/tenant/centre');
    const absence = page.getByTestId('centre-alert-absence');
    await expect(absence).toBeChecked({ timeout: 15_000 });
    await absence.uncheck();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('centre-alert-absence')).not.toBeChecked({ timeout: 15_000 });
    // The other switches were not touched.
    await expect(page.getByTestId('centre-alert-result')).toBeChecked();

    await page.getByTestId('centre-alert-absence').check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('centre-alert-absence')).toBeChecked({ timeout: 15_000 });
  });
});

test.describe('learner opt-out', () => {
  test('a learner with a parent email has alerts on; the seeded opt-out has them off', async ({
    page,
  }) => {
    await openStudentByName(page, 'Learner2 Coaching');
    await expect(page.getByTestId('student-parent-alerts')).toBeChecked({ timeout: 15_000 });

    await openStudentByName(page, 'Learner5 Coaching');
    await expect(page.getByTestId('student-parent-alerts')).not.toBeChecked({ timeout: 15_000 });
  });

  test('the toggle saves: off, reload, still off, then back on', async ({ page }) => {
    await openStudentByName(page, 'Learner3 Coaching');
    const toggle = page.getByTestId('student-parent-alerts');
    await expect(toggle).toBeChecked({ timeout: 15_000 });
    // The box follows the saved value, so it flips after the request, not on the click.
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await page.reload();
    await expect(page.getByTestId('student-parent-alerts')).not.toBeChecked({ timeout: 15_000 });
    await page.getByTestId('student-parent-alerts').click();
    await expect(page.getByTestId('student-parent-alerts')).toBeChecked();
    await page.reload();
    await expect(page.getByTestId('student-parent-alerts')).toBeChecked({ timeout: 15_000 });
  });
});
