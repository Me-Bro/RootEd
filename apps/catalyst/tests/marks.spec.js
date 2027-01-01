import { test, expect } from '@playwright/test';
import { AUTH_STATES } from './fixtures/auth.js';
import { seedIds } from './fixtures/seed.js';

// A module and type no other spec reads, and every test removes what it adds.
const sheet = (subject = 1, type = 'baseline') =>
  `/marks?subject=${seedIds().subjects[subject]._id}&type=${type}`;
const row = (page, n) => page.getByTestId(`mark-2025-TEST-0${n}`);
const score = (page, n) => page.getByLabel(`Score for Student${n} Test`);
const save = (page) => page.getByRole('button', { name: 'Save marks' });

async function removeMark(page, n) {
  await page.getByRole('button', { name: `Remove the mark of Student${n} Test` }).click();
  await page.getByRole('button', { name: `Confirm removing the mark of Student${n} Test` }).click();
  await expect(score(page, n)).toHaveValue('');
}

test.describe('a trainer records marks', () => {
  test.use({ storageState: AUTH_STATES.teacher });

  test('saves only typed scores, publishes to the student, and removes (AC3)', async ({
    page,
    browser,
  }) => {
    const studentContext = await browser.newContext({ storageState: AUTH_STATES.student });
    const student = await studentContext.newPage();
    const baselineOfStudent = async () => {
      await student.goto('/me/progress');
      await expect(student.getByTestId('my-status')).toBeVisible();
      return student.getByRole('cell', { name: 'Baseline' }).count();
    };

    await page.goto(sheet());
    await expect(row(page, '01')).toBeVisible();
    await expect(save(page)).toBeDisabled();
    await score(page, 1).fill('0');
    await page.getByLabel('Remark for Student1 Test').fill('Away that day');
    await page.getByLabel('Remark for Student2 Test').fill('no score');
    await expect(row(page, '02')).toContainText('Add a score to save this remark');
    await expect(page.getByText('Save your changes before publishing')).toBeVisible();
    const sent = page.waitForRequest((r) => r.method() === 'POST' && /grades$/.test(r.url()));
    await save(page).click();
    expect((await sent).postDataJSON().grades).toHaveLength(1); // the empty one is not sent
    await expect(save(page)).toBeDisabled();
    await page.getByLabel('Remark for Student2 Test').fill('');
    await expect(score(page, 1)).toHaveValue('0');
    expect(await baselineOfStudent()).toBe(0);

    // Publishing with eight students unscored asks first.
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await page.getByRole('button', { name: 'Publish with 8 students not scored' }).click();
    await expect(page.getByTestId('marks-state')).toHaveText('Published');
    await expect(score(page, 1)).toBeDisabled();
    await expect(save(page)).toBeDisabled();
    expect(await baselineOfStudent()).toBe(1);

    await page.getByRole('button', { name: 'Unpublish' }).click();
    await expect(page.getByTestId('marks-state')).toHaveText('Not published');
    await removeMark(page, 1);
    await studentContext.close();
  });

  test('keeps what was typed when someone else has published meanwhile', async ({ page }) => {
    await page.goto(sheet());
    await score(page, 3).fill('55.5');
    await page.route('**/academic/grades', (route) =>
      route.fulfill({ status: 409, json: { error: 'locked' } })
    );
    await save(page).click();
    await expect(page.getByText('What you typed is still here')).toBeVisible();
    await expect(score(page, 3)).toHaveValue('55.5');
  });

  test('refuses a score over 100 and asks before typed marks are lost', async ({ page }) => {
    await page.goto(sheet());
    await score(page, 4).fill('101');
    let posted = false;
    page.on('request', (r) => {
      posted ||= r.method() === 'POST' && /grades$/.test(r.url());
    });
    await save(page).click();
    await expect(score(page, 4)).toHaveValue('101');
    expect(posted).toBe(false);

    const asked = [];
    page.on('dialog', (d) => {
      asked.push(d.message());
      return d.dismiss();
    });
    await page.getByLabel('Type').selectOption('final');
    await expect.poll(() => asked.length).toBe(1);
    await expect(score(page, 4)).toHaveValue('101');
  });
});

test.describe('the TPO publishes but does not edit (AC13)', () => {
  test.use({ storageState: AUTH_STATES.principal });
  test('sees scores read-only with a publish button', async ({ page }) => {
    await page.goto(sheet(0, 'mock_interview'));
    await expect(score(page, 1)).toHaveValue('75');
    await expect(score(page, 1)).toBeDisabled();
    await expect(save(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
  });
});
