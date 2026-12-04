import { test, expect } from '@playwright/test';
import { TUITION_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-012 phase 6 (R44 labels): the enquiry funnel under the tuition profile says "Trial"
// where a coaching centre says "Demo". Seeded: three leads on the tuition tenant (Meher Kapoor
// new and due today, Vihaan Joshi overdue, Anaya Bose lost). NOT RUN (no stack here).

test.describe('owner', () => {
  test.use({ storageState: TUITION_AUTH_STATES.owner });

  test('lists the seeded enquiries and follow-ups', async ({ page }) => {
    await page.goto('/leads');
    await expect(page.getByTestId('lead-card').filter({ hasText: 'Meher Kapoor' })).toBeVisible();
    const queue = page.getByTestId('followup-panel');
    await expect(
      queue.getByTestId('followup-row').filter({ hasText: 'Vihaan Joshi' })
    ).toContainText('Overdue');
    await expect(queue).not.toContainText('Anaya Bose');
  });

  test('says Trial, never Demo', async ({ page }) => {
    await page.goto('/leads');
    await page.getByTestId('lead-card').filter({ hasText: 'Meher Kapoor' }).click();
    const detail = page.getByTestId('lead-detail');
    await expect(detail.getByTestId('lead-action-demo')).toContainText('Schedule Trial class');
    await expect(detail).not.toContainText('Demo');
    await page.goto('/leads/report');
    await expect(page.getByTestId('funnel-stages')).toContainText('Trial scheduled');
    await expect(page.getByTestId('funnel-stages')).not.toContainText('Demo');
  });
});
