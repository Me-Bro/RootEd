import { test, expect } from '@playwright/test';
import { COACHING_AUTH_STATES } from '../fixtures/auth.js';
import { setTime } from '../support/timeInput.js';

// TICKET-012 phase 6 (AC13 in the UI): the enquiry funnel. A lead is added, shows in the
// follow-up queue, gets a demo class, is admitted into a batch (student + enrolment), and a
// second admit changes nothing. Seeded: six leads on the coaching tenant (Aarav Mehta new and
// due today, Diya Nair overdue, Kabir Singh with a demo booked, Ishita Rao demo done, Rohan Das
// lost, Sneha Pillai not due yet). API rules (stages, duplicate phone, capacity 409,
// concurrency, permissions, org boundary) are API tests: leadRoutes, leadAdmit, orgBoundaryRoutes.
// NOT RUN (no stack here). UNVERIFIED selectors: the "Batch"/"Subject"/"Teacher" select trigger
// labels and their option names, the date/time inputs (DateInput/TimeInput are custom, so fill
// may need support/timeInput.js), and the "Out of" style labels of the Input component.
// The add-to-admit test uses a unique name and phone per run, so reruns do not collide.

test.describe('owner', () => {
  test.use({ storageState: COACHING_AUTH_STATES.owner });

  test('seeded follow-ups show overdue and due today, and the dashboard card counts them', async ({
    page,
  }) => {
    await page.goto('/leads');
    const panel = page.getByTestId('followup-panel');
    await expect(panel.getByTestId('followup-row').filter({ hasText: 'Diya Nair' })).toContainText(
      'Overdue'
    );
    await expect(
      panel.getByTestId('followup-row').filter({ hasText: 'Aarav Mehta' })
    ).toContainText('Today');
    // Sneha is due in two days, Rohan is lost: neither is in the queue.
    await expect(panel).not.toContainText('Sneha Pillai');
    await expect(panel).not.toContainText('Rohan Das');

    await page.goto('/dashboard');
    await expect(page.getByTestId('lead-followup-card')).toBeVisible();
    await expect(page.getByTestId('lead-followup-count')).not.toHaveText('0');
  });

  test('adds a lead, books a demo, admits into a batch, and a second admit adds nothing', async ({
    page,
  }) => {
    const stamp = String(Date.now()).slice(-7);
    const name = `Funnel Learner ${stamp}`;
    const phone = `98${stamp}0`.slice(0, 10);

    await page.goto('/leads');
    await page.getByTestId('new-lead').click();
    const add = page.getByRole('dialog');
    await add.getByTestId('lead-name').fill(name);
    await add.getByTestId('lead-phone').fill(phone);
    await add.getByRole('button', { name: 'Add enquiry' }).click();

    const card = page.getByTestId('lead-card').filter({ hasText: name });
    await expect(card).toBeVisible();
    await expect(page.getByTestId('lead-column-new')).toContainText(name);

    // A second enquiry from the same number is flagged, not added.
    await page.getByTestId('new-lead').click();
    const again = page.getByRole('dialog');
    await again.getByTestId('lead-name').fill('Someone Else');
    await again.getByTestId('lead-phone').fill(phone);
    await again.getByRole('button', { name: 'Add enquiry' }).click();
    await expect(again.getByTestId('lead-duplicate')).toContainText(name);
    await again.getByRole('button', { name: 'Cancel' }).click();

    await card.click();
    const detail = page.getByTestId('lead-detail');
    await detail.getByTestId('lead-note-text').fill('Called, father will visit on Sunday');
    await detail.getByTestId('lead-note-save').click();
    await expect(detail.getByTestId('lead-notes')).toContainText('father will visit');

    await detail.getByTestId('lead-action-contacted').click();
    await expect(detail).toContainText('Contacted');

    // Book the demo class: subject, teacher, a time.
    await detail.getByTestId('lead-action-demo').click();
    const demo = page.getByRole('dialog').last();
    await demo.getByLabel('Batch').click();
    await page.getByRole('option', { name: 'JEE 2027' }).click();
    await demo.getByLabel('Subject').click();
    await page.getByRole('option', { name: 'Physics' }).click();
    await demo.getByLabel('Teacher').click();
    await page.getByRole('option', { name: 'Priya Verma' }).click();
    await setTime(demo, 'Start Time', '18:00');
    await setTime(demo, 'End Time', '19:00');
    await demo.getByRole('button', { name: 'Schedule Demo' }).click();
    await expect(detail).toContainText('Demo scheduled');

    // Admit: the dialog is prefilled from the enquiry.
    await detail.getByTestId('lead-action-admit').click();
    const admit = page.getByRole('dialog').last();
    await expect(admit.getByTestId('admit-first-name')).toHaveValue('Funnel');
    await admit.getByTestId('admit-submit').click();
    await expect(detail.getByTestId('lead-admitted')).toContainText('Admitted');
    await expect(detail.getByTestId('lead-student-link')).toBeVisible();

    // The student exists with an enrolment in the batch; a second admit is not offered, and
    // the roster shows exactly one of them.
    await expect(detail.getByTestId('lead-action-admit')).toHaveCount(0);
    await page.goto('/academic/students');
    await page
      .getByPlaceholder(/search/i)
      .first()
      .fill('Funnel');
    await expect(page.getByText(name)).toHaveCount(1);
  });

  test('a lost enquiry needs a reason and can be reopened', async ({ page }) => {
    await page.goto('/leads');
    await page.getByTestId('lead-card').filter({ hasText: 'Sneha Pillai' }).click();
    await page.getByTestId('lead-action-lost').click();
    const dialog = page.getByRole('dialog').last();
    await expect(dialog.getByRole('button', { name: 'Mark lost' })).toBeDisabled();
    await dialog.getByTestId('lost-reason').fill('Moved to another city');
    await dialog.getByRole('button', { name: 'Mark lost' }).click();
    await expect(page.getByTestId('lead-detail')).toContainText('Moved to another city');
    await page.getByTestId('lead-action-reopen').click();
    await expect(page.getByTestId('lead-detail')).toContainText('Contacted');
  });

  test('the funnel report shows stage, source and month tables', async ({ page }) => {
    await page.goto('/leads/report');
    await expect(page.getByTestId('funnel-summary')).toBeVisible();
    await expect(page.getByTestId('funnel-stages')).toContainText('Demo scheduled');
    await expect(page.getByTestId('funnel-sources')).toContainText('Phone call');
    await expect(page.getByTestId('funnel-months')).toBeVisible();
  });
});

test.describe('teacher', () => {
  test.use({ storageState: COACHING_AUTH_STATES.teacher });

  test('has no enquiries page', async ({ page }) => {
    await page.goto('/leads');
    await expect(page.getByTestId('lead-board')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Enquiries' })).toHaveCount(0);
  });
});
