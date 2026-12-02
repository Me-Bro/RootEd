import { test, expect } from '@playwright/test';
import { STUDY_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-011: the owner's "Set up your centre" checklist on the dashboard. The seeded centre has
// a shift, seats, members, holds, a plan, a member on it and a payment, so every step is done and
// the card is collapsed to one line. The steps and where each leads are unit-tested in
// src/utils/setupSteps.test.js; this checks what the owner sees and can do.

const card = (page) => page.getByTestId('setup-checklist');

test.describe('the owner', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  test('a finished set-up is one line, and Show steps lists every step as done', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await expect(card(page).getByRole('heading', { level: 2 })).toHaveText('Setup complete');
    await expect(card(page)).toContainText(/(\d+) of \1 steps done/);
    await expect(card(page).getByRole('listitem')).toHaveCount(0);

    await card(page).getByRole('button', { name: 'Show steps' }).click();
    const steps = card(page).getByRole('listitem');
    await expect(steps.first()).toBeVisible();
    expect(await steps.count()).toBeGreaterThanOrEqual(6);
    // Done steps are marked for screen readers and carry no "what to do" hint.
    await expect(card(page).getByText('Not done yet')).toHaveCount(0);
    await expect(card(page).getByText('Done', { exact: true }).first()).toBeAttached();

    await card(page).getByRole('button', { name: 'Hide steps' }).click();
    await expect(card(page).getByRole('listitem')).toHaveCount(0);
  });

  // Coming back to the dashboard the card may already be open, so open it only if it is shut.
  async function showSteps(page) {
    await expect(card(page).getByRole('heading', { level: 2 })).toBeVisible({ timeout: 15_000 });
    const show = card(page).getByRole('button', { name: 'Show steps' });
    if (await show.isVisible()) await show.click();
    await expect(card(page).getByRole('listitem').first()).toBeVisible();
  }

  test('a step leads to the page where it is done', async ({ page }) => {
    await page.goto('/dashboard');
    await showSteps(page);
    await card(page)
      .getByRole('link', { name: /Add seats/ })
      .click();
    await expect(page).toHaveURL(/\/academic\/seats$/);

    await page.goBack();
    await showSteps(page);
    await card(page)
      .getByRole('link', { name: /Seat Map/ })
      .click();
    await expect(page).toHaveURL(/\/academic\/seat-map$/);
  });

  test('Dismiss hides the card and it stays hidden after a reload', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await card(page).getByRole('button', { name: 'Dismiss' }).click();
    await expect(card(page)).toHaveCount(0);

    await page.reload();
    await expect(page.getByText('Inside now').first()).toBeVisible({ timeout: 15_000 });
    await expect(card(page)).toHaveCount(0);
  });
});

test.describe('the front desk', () => {
  test.use({ storageState: STUDY_AUTH_STATES.desk });

  test('never sees the set-up checklist: it is the owner’s', async ({ page }) => {
    await page.goto('/desk');
    await expect(page.getByRole('heading', { name: 'Front desk' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(card(page)).toHaveCount(0);
  });
});
