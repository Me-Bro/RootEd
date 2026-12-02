import { test, expect } from '@playwright/test';
import { STUDY_AUTH_STATES } from '../fixtures/auth.js';

// Phase 2 of TICKET-007: seats, per-shift standing holds, and the seat map.
// Seeded: 12 seats (A-1..A-6 in Hall 1, B-1..B-6 in Hall 2), Morning 06:00-14:00 and
// Evening 14:00-22:00, member1 holding A-1 in the Morning and B-4 in the Evening,
// member2 holding nothing. A third shift, Midday 12:00-18:00, holds no seats and overlaps
// both: a seat held in Morning or Evening is unavailable there.

async function openShift(page, name) {
  await page.getByLabel('Shift').click();
  await page.getByRole('option', { name: new RegExp(name) }).click();
}

const seat = (page, label) => page.getByTestId(`seat-${label}`);

test.describe('seat map', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  test('shows who holds each seat in a shift, and the same seat free in the other shift', async ({
    page,
  }) => {
    await page.goto('/academic/seat-map');

    await openShift(page, 'Morning');
    await expect(seat(page, 'A-1')).toContainText('Held by Member One Study', { timeout: 15_000 });
    await expect(seat(page, 'B-4')).toContainText('Free');

    await openShift(page, 'Evening');
    await expect(seat(page, 'B-4')).toContainText('Held by Member One Study');
    // A-1 is held in the Morning only, so another member could sit there now.
    await expect(seat(page, 'A-1')).toContainText('Free');
    await expect(page.getByTestId('pool-size')).toContainText(/seats are free for day passes/);
  });

  test('the owner seats a learner, then ends the seat', async ({ page }) => {
    await page.goto('/academic/seat-map');
    await openShift(page, 'Morning');
    await expect(seat(page, 'A-2')).toContainText('Free', { timeout: 15_000 });

    await page.getByLabel('Learner').click();
    await page.getByRole('option', { name: 'Member Two Study' }).click();
    await seat(page, 'A-2').getByRole('button', { name: 'Seat here' }).click();
    await expect(seat(page, 'A-2')).toContainText('Held by Member Two Study');

    await seat(page, 'A-2').getByRole('button', { name: 'End' }).click();
    await expect(seat(page, 'A-2')).toContainText('Free');
  });

  test('a seat held in an overlapping shift is unavailable, and says who holds it', async ({
    page,
  }) => {
    await page.goto('/academic/seat-map');
    await openShift(page, 'Midday');

    // A-1 is held in Morning (06:00-14:00) and B-4 in Evening (14:00-22:00); both overlap Midday.
    await expect(seat(page, 'A-1')).toHaveAttribute('data-blocked', 'true', { timeout: 15_000 });
    await expect(page.getByTestId('blocked-A-1')).toContainText(
      'Not available: held by Member One Study in Morning (06:00–14:00)'
    );
    await expect(seat(page, 'B-4')).toHaveAttribute('data-blocked', 'true');
    await expect(page.getByTestId('blocked-B-4')).toContainText(
      'held by Member One Study in Evening (14:00–22:00)'
    );

    // Not held (and not the same as "Free"): a clear seat has no blocked marker.
    await expect(seat(page, 'A-3')).toContainText('Free');
    await expect(seat(page, 'A-3')).not.toHaveAttribute('data-blocked', 'true');
  });

  test('with a learner chosen, only the clear seats offer Seat here, not the blocked ones', async ({
    page,
  }) => {
    await page.goto('/academic/seat-map');
    await openShift(page, 'Midday');
    await expect(seat(page, 'A-1')).toHaveAttribute('data-blocked', 'true', { timeout: 15_000 });

    await page.getByLabel('Learner').click();
    await page.getByRole('option', { name: 'Member Two Study' }).click();

    await expect(seat(page, 'A-3').getByRole('button', { name: 'Seat here' })).toBeVisible();
    for (const label of ['A-1', 'B-4']) {
      await expect(seat(page, label).getByRole('button', { name: 'Seat here' })).toHaveCount(0);
    }
  });

  test('shifts that only touch at the hand-over do not block each other', async ({ page }) => {
    await page.goto('/academic/seat-map');
    // Morning ends at 14:00 and Evening starts at 14:00: B-4 (Evening) is plainly free in Morning.
    await openShift(page, 'Morning');
    await expect(seat(page, 'B-4')).toContainText('Free', { timeout: 15_000 });
    await expect(seat(page, 'B-4')).not.toHaveAttribute('data-blocked', 'true');
  });

  test('a held seat has no Seat here button', async ({ page }) => {
    await page.goto('/academic/seat-map');
    await openShift(page, 'Morning');
    await expect(seat(page, 'A-1')).toContainText('Held by', { timeout: 15_000 });
    await expect(seat(page, 'A-1').getByRole('button', { name: 'Seat here' })).toHaveCount(0);
  });
});

test.describe('seat management', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  const openAdd = async (page) => {
    await page.goto('/academic/seats');
    await expect(page.getByRole('heading', { name: 'Seats', exact: true })).toBeVisible({
      timeout: 15_000,
    });
    // Closed once seats exist; the header button opens it.
    await page.getByRole('button', { name: 'Add seats' }).click();
  };

  test('adds a run of seats and takes them out of use again', async ({ page }) => {
    await openAdd(page);

    await page.getByLabel('Prefix').fill('Z-');
    await page.getByLabel('How many').fill('2');
    await expect(page.getByTestId('seat-preview')).toContainText('Adds Z-1 to Z-2 (2 seats)');
    await page.getByRole('button', { name: 'Add seats' }).click();
    await expect(page.getByRole('status')).toContainText('2 added');

    // The start continues the numbering, so the preview moves on to Z-3.
    await page.getByLabel('How many').fill('2');
    await expect(page.getByTestId('seat-preview')).toContainText('Adds Z-3 to Z-4');

    // Adding the same run again skips what exists, and nothing new means nothing to submit.
    await page.getByLabel('Start at').fill('1');
    await expect(page.getByTestId('seat-preview')).toContainText('2 already exist');
    await expect(page.getByRole('button', { name: 'Add seats' })).toBeDisabled();

    for (const label of ['Z-1', 'Z-2']) {
      const row = page.getByRole('row', { name: new RegExp(label) });
      await row.getByRole('button', { name: `Take seat ${label} out of use` }).click();
      await expect(row).toContainText('Out of use');
    }
  });

  test('adds one seat by name, then renames it and moves it to a zone', async ({ page }) => {
    await openAdd(page);
    await page.getByRole('radio', { name: 'One seat' }).click();
    await page.getByLabel('Seat label').fill('Window');
    await page.getByLabel('Zone (optional)').fill('Quiet');
    await page.getByRole('button', { name: 'Add seat', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Seat added');

    await page.getByRole('button', { name: 'Edit seat Window' }).click();
    await page.getByRole('textbox', { name: 'Seat label' }).last().fill('Window-2');
    // The zone box is bound to a datalist, so it is a combobox, not a textbox.
    await page.getByLabel('Zone', { exact: true }).last().fill('Loud');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toContainText('Seat updated');
    await expect(page.getByRole('row', { name: /Window-2/ })).toContainText('Loud');
  });

  test('the list filters by search and status', async ({ page }) => {
    await page.goto('/academic/seats');
    await expect(page.getByTestId('seat-count')).toBeVisible({ timeout: 15_000 });
    await page.getByLabel('Search seats').fill('A-1');
    await expect(page.getByRole('row', { name: /A-1/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /A-2/ })).toHaveCount(0);
    await page.getByLabel('Search seats').fill('no-such-seat');
    await expect(page.getByText('No seats match these filters.')).toBeVisible();
  });

  test('selects several seats to take out of use, skipping a held one, then deletes them', async ({
    page,
  }) => {
    await openAdd(page);
    await page.getByLabel('Prefix').fill('K-');
    await page.getByLabel('How many').fill('3');
    await page.getByRole('button', { name: 'Add seats' }).click();
    await expect(page.getByRole('status')).toContainText('3 added');

    await page.getByLabel('Select seat K-1').check();
    await page.getByLabel('Select seat K-2').check();
    await page.getByLabel('Select seat A-1').check();
    await expect(page.getByTestId('selected-count')).toContainText('3 seats selected');
    await page.getByRole('button', { name: 'Take out of use', exact: true }).click();
    await expect(page.getByRole('status')).toContainText(
      '2 seats taken out of use. Skipped because someone holds them: A-1.'
    );
    await expect(page.getByRole('row', { name: /K-1/ })).toContainText('Out of use');
    await expect(page.getByRole('row', { name: /A-1/ })).toContainText('In use');
    // The selection is cleared once the action is done.
    await expect(page.getByTestId('selected-count')).toHaveCount(0);

    for (const label of ['K-1', 'K-2', 'K-3']) {
      await page.getByLabel(`Select seat ${label}`).check();
    }
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('status')).toContainText('3 seats deleted');
    await expect(page.getByRole('row', { name: /K-1/ })).toHaveCount(0);
  });

  test('sets one zone on the selected seats', async ({ page }) => {
    await openAdd(page);
    await page.getByLabel('Prefix').fill('M-');
    await page.getByLabel('How many').fill('2');
    await page.getByRole('button', { name: 'Add seats' }).click();
    await expect(page.getByRole('status')).toContainText('2 added');

    await page.getByLabel('Select seat M-1').check();
    await page.getByLabel('Select seat M-2').check();
    await page.getByLabel('Zone for the selected').fill('Corner');
    await page.getByRole('button', { name: 'Set zone' }).click();
    await expect(page.getByRole('status')).toContainText('Zone changed on 2 seats');
    await expect(page.getByRole('row', { name: /M-2/ })).toContainText('Corner');

    // Tidy up so later specs see the seeded seats only.
    for (const label of ['M-1', 'M-2']) await page.getByLabel(`Select seat ${label}`).check();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('status')).toContainText('2 seats deleted');
  });

  test('a held seat shows who holds it, and cannot be taken out of use', async ({ page }) => {
    await page.goto('/academic/seats');
    const row = page.getByRole('row', { name: /A-1/ });
    await expect(row).toContainText('Member One Study');
    await expect(row).toContainText('Morning');
    await expect(row.getByRole('button', { name: 'Take seat A-1 out of use' })).toBeDisabled();
    await expect(row).toContainText('In use');
  });

  test('the summary counts held and free seats, and the filter and grouping follow', async ({
    page,
  }) => {
    await page.goto('/academic/seats');
    await expect(page.getByTestId('summary-held')).toBeVisible({ timeout: 15_000 });
    // A-1 and B-4 are held in the seed.
    await expect(page.getByTestId('summary-held')).toHaveText(/^[2-9]\d* held$|^\d{2,} held$/);

    await page.getByLabel('Status').click();
    await page.getByRole('option', { name: 'Held', exact: true }).click();
    await expect(page.getByRole('row', { name: /A-1/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /A-3/ })).toHaveCount(0);

    await page.getByLabel('Group by zone').check();
    await expect(page.getByRole('button', { name: /Hall 1/ })).toBeVisible();
    await page.getByRole('button', { name: /Hall 1/ }).click();
    await expect(page.getByRole('row', { name: /A-1/ })).toHaveCount(0);
  });
});

test.describe('front desk', () => {
  test.use({ storageState: STUDY_AUTH_STATES.desk });

  test('can open the seat map and the seat list', async ({ page }) => {
    await page.goto('/academic/seat-map');
    await expect(page.getByRole('heading', { name: 'Seat map' })).toBeVisible({ timeout: 15_000 });
    await page.goto('/academic/seats');
    await expect(page.getByRole('heading', { name: 'Seats', exact: true })).toBeVisible();
  });
});
