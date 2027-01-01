import { test, expect } from '@playwright/test';
import { AUTH_STATES, TEST_USERS } from './fixtures/auth.js';
import { authHeader, expected, seedIds } from './fixtures/seed.js';

// The seeded run is 1 April to 30 September 2025; the seed records nothing on 20 July.
const DAY = '/attendance?date=2025-07-20';
const row = (page, n) => page.getByTestId(`attendance-2025-TEST-0${n}`);
// The radio is visually hidden; people click its label.
const pick = (page, n, status) => row(page, n).getByText(status, { exact: true }).click();
const save = (page) => page.getByRole('button', { name: 'Save attendance' });

test.describe('a trainer marks attendance', () => {
  test.use({ storageState: AUTH_STATES.teacher });

  // Excused is left out of the percentage, so later specs still see the seeded figure.
  test.afterAll(async ({ playwright }) => {
    const request = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:5174' });
    const headers = await authHeader(request, TEST_USERS.teacher);
    const { csrfToken } = await (await request.get('/__api/csrf-token')).json();
    const { sectionId } = expected();
    const day = { date: '2025-07-20', sectionId };
    const saved = await (
      await request.get('/__api/academic/attendance', { headers, params: day })
    ).json();
    if (saved.length) {
      const records = saved.map((r) => ({ entityId: r.entityId, status: 'excused' }));
      await request.post('/__api/academic/attendance', {
        headers: { ...headers, 'x-csrf-token': csrfToken },
        data: { ...day, subjectId: null, records },
      });
    }
    await request.dispose();
  });

  test('marks a batch, corrects one student, and keeps one record each (AC2)', async ({ page }) => {
    await page.goto(DAY);
    await expect(page.getByTestId('unmarked-count')).toHaveText('9 of 9 not marked');
    await expect(row(page, 10)).toHaveCount(0); // left the programme
    await expect(row(page, '01').getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(save(page)).toBeDisabled();

    await pick(page, '01', 'Absent');
    await page.getByRole('button', { name: 'Mark all present' }).click();
    await expect(row(page, '01').getByRole('radio', { name: 'Absent' })).toBeChecked();
    await expect(page.getByTestId('unmarked-count')).toHaveText('0 of 9 not marked');
    await save(page).click();
    await expect(save(page)).toBeDisabled();

    await page.reload();
    await expect(row(page, '01').getByRole('radio', { name: 'Absent' })).toBeChecked();
    await pick(page, '01', 'Late');
    const sent = page.waitForRequest((r) => r.method() === 'POST' && /attendance/.test(r.url()));
    await save(page).click();
    expect((await sent).postDataJSON().records).toHaveLength(1); // only what changed
    await expect(save(page)).toBeDisabled();
    await page.reload();
    await expect(row(page, '01').getByRole('radio', { name: 'Late' })).toBeChecked();
    await expect(row(page, '02').getByRole('radio', { name: 'Present' })).toBeChecked();

    await page.getByRole('link', { name: 'Dashboard' }).click();
    const figure = page.getByTestId('metric-attendance-value');
    await expect(figure).toHaveText(/%/);
    await expect(figure).not.toHaveText(`${expected().attendancePct}%`);
  });

  test('a failed save keeps every choice on screen', async ({ page }) => {
    await page.goto('/attendance?date=2025-07-27');
    await pick(page, '01', 'Excused');
    await page.route('**/academic/attendance', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 500, json: { error: 'Server is down' } })
        : route.continue()
    );
    await save(page).click();
    await expect(page.getByRole('alert').first()).toContainText('Server is down');
    await expect(row(page, '01').getByRole('radio', { name: 'Excused' })).toBeChecked();
    await expect(save(page)).toBeEnabled();
  });

  test('asks before unsaved marks are lost, on a link, the back button and a new date', async ({
    page,
  }) => {
    await page.goto('/dashboard');
    await page.getByRole('link', { name: 'Attendance' }).click();
    await pick(page, '01', 'Present');

    const asked = [];
    let answer = 'dismiss';
    page.on('dialog', (d) => {
      asked.push(d.message());
      return d[answer]();
    });
    // Each step waits for its own question, so one dialog cannot stand in for another.
    await page.getByRole('link', { name: 'Projects' }).click();
    await expect.poll(() => asked.length).toBe(1);
    await expect(page).toHaveURL(/\/attendance/);
    await page.goBack();
    await expect.poll(() => asked.length).toBe(2);
    await expect(page).toHaveURL(/\/attendance/);
    await page.getByLabel('Date').fill('2025-07-25');
    await expect.poll(() => asked.length).toBe(3);
    await expect(page.getByLabel('Date')).not.toHaveValue('2025-07-25');
    await expect(row(page, '01').getByRole('radio', { name: 'Present' })).toBeChecked();

    answer = 'accept';
    await page.getByRole('link', { name: 'Projects' }).click();
    await expect(page).toHaveURL(/\/projects/);
  });

  test('does not take over a mark made in another batch, and notes module-wise records', async ({
    page,
  }) => {
    const { students, training } = seedIds();
    const idOf = (no) => students.find((x) => x.admissionNo === `2025-TEST-0${no}`)._id;
    const other = { entityId: idOf('01'), sectionId: 'f'.repeat(24), status: 'present' };
    const byModule = {
      entityId: idOf('02'),
      sectionId: training.expected.sectionId,
      subjectId: 'a'.repeat(24),
      status: 'late',
    };
    await page.route('**/academic/attendance?*', (route) =>
      route.fulfill({ json: [other, byModule] })
    );
    await page.goto('/attendance?date=2025-08-03');
    await expect(row(page, '01')).toContainText('Already marked in another batch');
    await expect(row(page, '01').getByRole('radio', { name: 'Absent' })).toBeDisabled();
    await expect(row(page, '02').getByRole('radio', { name: 'Absent' })).toBeEnabled();
    await expect(page.getByText('recorded module by module')).toBeVisible();
  });
});

test.describe('the TPO can look but not change (AC13)', () => {
  test.use({ storageState: AUTH_STATES.principal });
  test('sees the roll with no way to edit it', async ({ page }) => {
    await page.goto(DAY);
    await expect(row(page, '01').getByRole('radio', { name: 'Present' })).toBeDisabled();
    await expect(save(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Mark all present' })).toHaveCount(0);
  });
});
