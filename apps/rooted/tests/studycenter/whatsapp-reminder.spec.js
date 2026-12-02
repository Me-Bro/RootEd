import { test, expect } from '@playwright/test';
import { STUDY_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-011: the WhatsApp "Remind" link on Pending fees and the front desk. It opens wa.me with a
// typed message; nothing is sent by the app. Seeded: "Overdue Learner" (phone 9000000004) owes
// 4000, of which 2500 is overdue; Member Two owes nothing.

test.describe('the owner', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  test('pending fees offer a reminder that opens WhatsApp with the amounts and the centre name', async ({
    page,
  }) => {
    await page.goto('/fee/pending');
    await expect(page.getByTestId('pending-total')).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Search').fill('Overdue');
    const row = page.getByTestId('pending-row').filter({ hasText: 'Overdue Learner' });
    await expect(row).toHaveCount(1);

    const remind = row.getByTestId('whatsapp-remind');
    await expect(remind).toBeVisible();
    await expect(remind).toHaveAttribute('target', '_blank');
    await expect(remind).toHaveAttribute('rel', /noopener/);

    const href = await remind.getAttribute('href');
    expect(href).toMatch(/^https:\/\/wa\.me\/919000000004\?text=/);
    const text = decodeURIComponent(href.split('?text=')[1]);
    expect(text).toContain('Hello Overdue Learner');
    expect(text).toContain('₹4,000.00 is due at Study Center');
    expect(text).toContain('of which ₹2,500.00 is overdue');
  });

  test('clicking the reminder opens the link in a new tab and sends nothing itself', async ({
    page,
    context,
  }) => {
    await page.goto('/fee/pending');
    await page.getByLabel('Search').fill('Overdue');
    const remind = page
      .getByTestId('pending-row')
      .filter({ hasText: 'Overdue Learner' })
      .getByTestId('whatsapp-remind');
    await expect(remind).toBeVisible({ timeout: 15_000 });

    // wa.me must not be reached from a test run: note the request and stop it.
    let requested = '';
    await context.route('https://wa.me/**', (route) => {
      requested = route.request().url();
      return route.abort();
    });
    const opened = context.waitForEvent('page');
    await remind.click();
    const popup = await opened;
    await expect.poll(() => requested).toContain('wa.me/919000000004');
    // The tab the app was on is untouched: the link opened a new one.
    await expect(page).toHaveURL(/\/fee\/pending/);
    await popup.close();
  });

  test('a learner who owes nothing has no reminder anywhere on the list', async ({ page }) => {
    await page.goto('/fee/pending');
    await expect(page.getByTestId('pending-total')).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Search').fill('Member Two');
    await expect(page.getByRole('cell', { name: 'No learner owes anything.' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('whatsapp-remind')).toHaveCount(0);
  });
});
