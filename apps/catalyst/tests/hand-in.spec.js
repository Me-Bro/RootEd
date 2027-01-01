import { test, expect } from '@playwright/test';
import { AUTH_STATES, TEST_USERS } from './fixtures/auth.js';
import { authHeader, expected, seedIds } from './fixtures/seed.js';

const TITLE = 'E2E hand-in';
const CODE = 'for (i=0;i<n;i++) if (a && b) { out("<b>") }';
const NAME = 'Student1 Test';
let headers;
let api;
let assignmentId;

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext({ baseURL: 'http://127.0.0.1:5174' });
  headers = await authHeader(api, TEST_USERS.teacher);
  const { csrfToken } = await (await api.get('/__api/csrf-token')).json();
  headers['x-csrf-token'] = csrfToken;
  const created = await api.post('/__api/training/assignments', {
    headers,
    data: {
      sectionId: expected().sectionId,
      termId: seedIds().term._id,
      subjectId: seedIds().subjects[0]._id,
      title: TITLE,
      description: 'Write a loop where a < b & share it',
      dueDate: '2025-07-20',
      maxScore: 10,
    },
  });
  expect(created.status()).toBe(201);
  assignmentId = (await created.json())._id;
});
test.afterAll(async () => {
  // Later specs count the seeded assignments only.
  await api.delete(`/__api/training/assignments/${assignmentId}`, { headers });
  await api.dispose();
});

test('hand in, a stale review is refused, review, closed, reopen (AC4)', async ({ browser }) => {
  const open = async (state) => {
    const context = await browser.newContext({ storageState: state });
    return context.newPage();
  };
  const student = await open(AUTH_STATES.student);
  const trainer = await open(AUTH_STATES.teacher);
  const mine = student.getByTestId(`my-assignment-${TITLE}`);
  const openForm = () => mine.getByRole('button', { name: new RegExp(TITLE) }).click();
  const form = student.getByRole('form', { name: `Your work for ${TITLE}` });
  const submit = form.getByRole('button', { name: 'Hand in work' });
  const trainerRow = trainer.getByTestId('score-row-2025-TEST-001');

  await student.goto('/me/progress');
  await expect(mine).toContainText('Write a loop where a < b & share it');
  await openForm();
  await expect(submit).toBeDisabled();
  // A link that is not http(s) never leaves the form.
  await form.getByLabel('Link to your work').fill('ftp://example.test/x');
  await submit.click();
  await expect(form).toBeVisible();
  await form.getByLabel('Link to your work').fill('https://example.test/repo?a=1&b=2');
  await form.getByLabel('Your answer').fill(CODE);

  // Closing the form keeps the draft; leaving the page asks.
  await mine.getByRole('button', { name: `Hand in ${TITLE}` }).click();
  await openForm();
  await expect(form.getByLabel('Your answer')).toHaveValue(CODE);
  const asked = [];
  student.on('dialog', (d) => {
    asked.push(d.message());
    return d.dismiss();
  });
  await student.getByRole('link', { name: 'My roadmap' }).click();
  await expect.poll(() => asked.length).toBe(1);

  await submit.click();
  await expect(mine).toContainText('Submitted');
  await expect(mine).toContainText(CODE); // code survives, shown as text
  await expect(mine.getByText('Late', { exact: true })).toBeVisible();

  await trainer.goto('/assignments');
  await trainer.getByRole('button', { name: `Score ${TITLE}` }).click();
  await trainer.getByLabel('Awaiting review only').check();
  await expect(trainer.getByTestId(/^score-row-/)).toHaveCount(1);
  await expect(trainerRow).toContainText(CODE);
  await expect(trainerRow.getByText('Late', { exact: true })).toBeVisible();
  const link = trainerRow.getByRole('link');
  await expect(link).toHaveAttribute('href', 'https://example.test/repo?a=1&b=2');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  // The student changes it while the trainer has the old version open.
  await openForm();
  await form.getByLabel('Your answer').fill('second version');
  await submit.click();
  await expect(mine).toContainText('second version');
  const reviewAs = async (score) => {
    await trainer.getByLabel(`Status for ${NAME}`).selectOption('reviewed');
    await trainer.getByLabel(`Score for ${NAME}`).fill(score);
    await trainer.getByRole('button', { name: `Save result for ${NAME}` }).click();
  };
  await reviewAs('3');
  await expect(trainerRow).toContainText('The student changed this work');
  await trainerRow.getByRole('button', { name: 'Load the latest version' }).click();
  await expect(trainerRow).toContainText('second version');
  await trainer.getByLabel('Awaiting review only').uncheck();
  await reviewAs('9');
  await expect(trainer.getByRole('button', { name: `Save result for ${NAME}` })).toHaveText(
    'Saved'
  );

  await student.reload();
  await expect(mine).toContainText('9 / 10');
  await expect(mine).toContainText('second version');
  await expect(mine.getByRole('button')).toHaveCount(0);

  await trainer.getByLabel(`Status for ${NAME}`).selectOption('pending');
  await trainer.getByRole('button', { name: `Save result for ${NAME}` }).click();
  await expect(trainer.getByLabel(`Score for ${NAME}`)).toBeDisabled();
  await expect
    .poll(async () => {
      await student.reload();
      return mine.innerText();
    })
    .toContain('Your trainer reopened this');
  await expect(mine).toContainText('second version');
  await student.context().close();
  await trainer.context().close();
});
