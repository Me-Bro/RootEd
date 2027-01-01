// Runs last (one worker, file order): a batch cannot be deleted, and a programme with no grade
// level sorts first, which would change the default batch every other spec relies on.
import { test, expect } from '@playwright/test';
import { AUTH_STATES, TEST_USERS, loginViaUi } from './fixtures/auth.js';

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

test('an empty college is set up using Catalyst only (AC1)', async ({ page }) => {
  await loginViaUi(page, TEST_USERS.newCollegeOwner);
  await page.goto('/setup');

  // The first run needs an academic year, asked for on the same card.
  const addRun = page.getByRole('button', { name: 'Add programme run' });
  const createYear = page.getByRole('button', { name: /academic year/i });
  const runCard = page.locator('form', { has: createYear });
  await runCard.getByLabel('Name').fill('2026-27');
  await runCard.getByLabel('Starts').fill('2026-06-01');
  await runCard.getByLabel('Ends').fill('2027-05-31');
  await createYear.click();
  const runForm = page.locator('form', { has: addRun });
  await runForm.getByLabel('Name').fill('Career Ready 2026');
  await runForm.getByLabel('Starts').fill('2026-07-01');
  await runForm.getByLabel('Ends').fill('2026-12-31');
  await addRun.click();
  await expect(page.getByRole('cell', { name: 'Career Ready 2026' })).toBeVisible();

  const moduleForm = page.locator('form', {
    has: page.getByRole('button', { name: 'Add module' }),
  });
  await moduleForm.getByLabel('Name').fill('Git');
  await moduleForm.getByLabel('Code').fill('GIT');
  await moduleForm.getByRole('button', { name: 'Add module' }).click();
  await expect(page.getByRole('cell', { name: 'GIT', exact: true })).toBeVisible();

  await page.getByLabel('Programme name').fill('BCA');
  await page.getByRole('button', { name: 'Add programme', exact: true }).click();
  const programme = page.getByRole('region', { name: 'BCA', exact: true });
  await programme.getByLabel('Batch name in BCA').fill('A');
  await programme.getByRole('button', { name: 'Add batch' }).click();
  await expect(programme.getByRole('button', { name: 'Rename A' })).toBeVisible();

  await page.getByRole('link', { name: 'Team' }).click();
  await page.getByRole('button', { name: 'Add person' }).click();
  const person = page.getByRole('form', { name: 'Add a team member' });
  await person.getByLabel('First name').fill('Meera');
  await person.getByLabel('Last name').fill('Nair');
  await person.getByLabel('Email').fill('trainer@newcollege.local');
  await person.getByLabel('Role').selectOption({ label: 'teacher' });
  await person.getByRole('button', { name: 'Add person' }).click();
  await expect(page.getByTestId('person-row-trainer@newcollege.local')).toBeVisible();

  await page.getByRole('link', { name: 'Students' }).click();
  await page.getByRole('button', { name: 'Add student' }).click();
  const student = page.getByRole('form', { name: 'Add a student' });
  await student.getByLabel('Admission no.').fill('NC-1');
  await student.getByLabel('First name').fill('Eva');
  await student.getByLabel('Last name').fill('Rao');
  await student.getByLabel(/^Batch/).selectOption({ label: 'BCA — A' });
  await student.getByRole('button', { name: 'Add student' }).click();
  await expect(page.getByTestId('student-row-NC-1')).toBeVisible();

  // The new batch can be marked at once.
  await page.getByRole('link', { name: 'Attendance' }).click();
  await expect(page.getByTestId('attendance-NC-1')).toBeVisible();
});
