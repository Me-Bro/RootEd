import { test } from '@playwright/test';
import { checkA11y, injectAxe } from 'axe-playwright';
import { STUDY_AUTH_STATES } from '../fixtures/auth.js';

// TICKET-011: accessibility of the main study-center pages. Named a11y.spec.js, not axe.spec.js:
// the `axe` project matches that name anywhere and would run this against the testschool tenant.
//
// Every axe rule runs, as in the school audit (tests/axe.spec.js): axe-playwright reads
// `runOnly` only from inside `axeOptions`, so that spec's `runOnly` is ignored and this one does
// not repeat it. Two violations exist today; each is switched off for its own page only
// (KNOWN), so anything else, or the same thing elsewhere, still fails. Fix the page, then
// delete its entry:
//   /academic/seats  empty-table-header (minor): the actions column header has no text
//   /desk            heading-order (moderate): an h3 follows the h1 with no h2 between

async function audit(page, route, waitFor, known = []) {
  await page.goto(route);
  await waitFor(page);
  await page.waitForLoadState('networkidle');
  // axe reads the colours on screen: mid fade-in they are blended with the background, which
  // under load shows up as a contrast failure that is not there once the page has settled.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running')
  );
  await injectAxe(page);
  await checkA11y(page, null, {
    detailedReport: true,
    axeOptions: { rules: Object.fromEntries(known.map((id) => [id, { enabled: false }])) },
  });
}

const heading = (name) => (page) =>
  page.getByRole('heading', { name, exact: true }).first().waitFor({ timeout: 15_000 });

test.describe('the owner', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  for (const [name, route, waitFor, known] of [
    ['front desk', '/desk', heading('Front desk'), ['heading-order']],
    ['seats', '/academic/seats', heading('Seats'), ['empty-table-header']],
    ['seat map', '/academic/seat-map', heading('Seat map')],
    ['reports', '/academic/study-center-reports', heading('Reports')],
    ['pending fees', '/fee/pending', heading('Pending fees')],
    ['centre settings', '/tenant/centre', heading('Centre settings')],
  ]) {
    test(`${name} has no accessibility violations beyond the known ones`, async ({ page }) => {
      await audit(page, route, waitFor, known);
    });
  }
});

test.describe('a member', () => {
  test.use({ storageState: STUDY_AUTH_STATES.member1 });

  test('my seat has no accessibility violations', async ({ page }) => {
    await audit(page, '/me/seat', heading('My seat'));
  });
});
