import { test, expect } from '@playwright/test';
import { STUDY_AUTH_STATES } from '../../fixtures/auth.js';

// Specs that act on the centre as a whole run here, alone and in order, in the
// `studycenter-closing` project (after every other study-center spec):
//   - "check out everyone" (TICKET-009 AC6) would check out a learner another spec has just
//     checked in, and
//   - the QR scan toggles a learner in and out, and needs the centre's location and QR token
//     set (and later replaced), which no other spec may see half-way.
// One file, serial, so nothing in this project interleaves. The seeded centre is open
// 00:00-23:59, so check-in works at any hour. Member Two does the scanning, Member One is the
// one the owner closes the day on.

test.describe.configure({ mode: 'serial' });

const CENTRE = { latitude: 28.6139, longitude: 77.209 };
const row = (page, name) => page.getByTestId(`learner-${name}`);
const tile = (page, label) => page.getByTestId(`desk-seat-${label}`);

async function ownerOpensSettings(browser, baseURL) {
  const context = await browser.newContext({ storageState: STUDY_AUTH_STATES.owner, baseURL });
  const page = await context.newPage();
  await page.goto('/tenant/centre');
  await expect(page.getByRole('heading', { name: 'Centre settings' })).toBeVisible({
    timeout: 15_000,
  });
  return { context, page };
}

test.describe('check out everyone (owner)', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  test('the owner closes the day and the visits are marked as closed by the owner (AC6)', async ({
    page,
  }) => {
    await page.goto('/desk');
    await expect(page.getByRole('heading', { name: 'Front desk' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('desk-summary')).toBeVisible();

    await row(page, 'Member One Study')
      .getByRole('button', { name: 'Check in', exact: true })
      .click();
    await expect(page.getByTestId('checkin-done')).toContainText('checked in');

    await page.getByRole('button', { name: 'Check out everyone' }).click();
    await page.getByRole('button', { name: 'Check everyone out' }).click();

    await expect(page.getByTestId('checkin-done')).toContainText('Checked out');
    await expect(page.getByTestId('stat-inside')).toContainText('0');
    await expect(page.getByTestId('desk-activity')).toContainText('Closed by owner');
    await expect(tile(page, 'A-1')).toHaveAttribute('data-state', 'held');
  });
});

test.describe('scan to check in (TICKET-011)', () => {
  let token;

  test.beforeAll(async ({ browser, baseURL }) => {
    // The owner sets where the centre is and prints the QR code.
    const { context, page } = await ownerOpensSettings(browser, baseURL);
    await page.getByLabel('Latitude').fill(String(CENTRE.latitude));
    await page.getByLabel('Longitude').fill(String(CENTRE.longitude));
    await page.getByLabel('Radius (metres)').fill('50');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status').first()).toContainText('Settings saved');

    const created = page.waitForResponse(
      (r) => r.url().includes('/tenant/centre/qr') && r.request().method() === 'POST'
    );
    await page.getByRole('button', { name: /Create QR code|Replace QR code/ }).click();
    token = (await (await created).json()).qrToken;
    await expect(page.getByTestId('centre-qr')).toBeVisible();
    await context.close();
    expect(token).toMatch(/^[0-9a-f]{32}$/);
  });

  // A learner's phone: Member Two, at a given position (or with location blocked).
  async function learner(browser, baseURL, { geolocation, allow = true } = {}) {
    const context = await browser.newContext({
      storageState: STUDY_AUTH_STATES.member2,
      baseURL,
      ...(geolocation ? { geolocation, permissions: allow ? ['geolocation'] : [] } : {}),
    });
    return { context, page: await context.newPage() };
  }

  test('inside the radius the scan checks in, and scanning again checks out', async ({
    browser,
    baseURL,
  }) => {
    const { context, page } = await learner(browser, baseURL, {
      geolocation: { ...CENTRE, accuracy: 10 },
    });
    await page.goto(`/me/scan?t=${token}`);
    await expect(page.getByTestId('scan-result')).toContainText('You are checked in', {
      timeout: 15_000,
    });

    await page.goto(`/me/scan?t=${token}`);
    await expect(page.getByTestId('scan-result')).toContainText('You are checked out', {
      timeout: 15_000,
    });
    await context.close();
  });

  test('too far from the centre is refused, with the distance', async ({ browser, baseURL }) => {
    const { context, page } = await learner(browser, baseURL, {
      geolocation: { latitude: CENTRE.latitude + 0.01, longitude: CENTRE.longitude, accuracy: 10 },
    });
    await page.goto(`/me/scan?t=${token}`);
    await expect(page.getByRole('alert')).toContainText(/too far from the centre/i, {
      timeout: 15_000,
    });
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await context.close();
  });

  test('a position too vague to trust is refused', async ({ browser, baseURL }) => {
    const { context, page } = await learner(browser, baseURL, {
      geolocation: { ...CENTRE, accuracy: 5000 },
    });
    await page.goto(`/me/scan?t=${token}`);
    await expect(page.getByRole('alert')).toContainText(/too vague|precise location/i, {
      timeout: 15_000,
    });
    await context.close();
  });

  test('blocked location access says how to allow it, and does not try the server', async ({
    browser,
    baseURL,
  }) => {
    const { context, page } = await learner(browser, baseURL, {
      geolocation: { ...CENTRE, accuracy: 10 },
      allow: false,
    });
    let scanned = false;
    page.on('request', (req) => {
      if (req.url().includes('/me/visits/scan')) scanned = true;
    });
    await page.goto(`/me/scan?t=${token}`);
    await expect(page.getByRole('alert')).toContainText(/Location access is blocked/, {
      timeout: 15_000,
    });
    expect(scanned).toBe(false);
    await context.close();
  });

  test('a page opened without a code says it is not a centre QR code', async ({
    browser,
    baseURL,
  }) => {
    const { context, page } = await learner(browser, baseURL, {
      geolocation: { ...CENTRE, accuracy: 10 },
    });
    await page.goto('/me/scan');
    await expect(page.getByRole('alert')).toContainText('This is not a valid centre QR code.', {
      timeout: 15_000,
    });
    await context.close();
  });

  test('replacing the QR code makes the printed one stop working', async ({ browser, baseURL }) => {
    const { context: ownerContext, page: owner } = await ownerOpensSettings(browser, baseURL);
    const replaced = owner.waitForResponse(
      (r) => r.url().includes('/tenant/centre/qr') && r.request().method() === 'POST'
    );
    await owner.getByRole('button', { name: 'Replace QR code' }).click();
    const fresh = (await (await replaced).json()).qrToken;
    expect(fresh).not.toBe(token);
    await ownerContext.close();

    const { context, page } = await learner(browser, baseURL, {
      geolocation: { ...CENTRE, accuracy: 10 },
    });
    await page.goto(`/me/scan?t=${token}`);
    await expect(page.getByRole('alert')).toContainText(/no longer valid/i, { timeout: 15_000 });
    await page.goto(`/me/scan?t=${fresh}`);
    await expect(page.getByTestId('scan-result')).toContainText('You are checked in', {
      timeout: 15_000,
    });
    // Leave the centre as it was found.
    await page.goto(`/me/scan?t=${fresh}`);
    await expect(page.getByTestId('scan-result')).toContainText('You are checked out');
    await context.close();
  });
});
