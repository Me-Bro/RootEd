import { test, expect } from '@playwright/test';
import { TEST_USERS, openLoginDialog, loginViaUi } from '../fixtures/auth.js';

// Login tests run without any pre-loaded storageState
test.use({ storageState: { cookies: [], origins: [] } });

// /login renders the approved landing page UI with sign-in in a dialog (see
// pages/marketing/HomePage.jsx), so each test opens that dialog first and
// scopes its form queries to it.
test.describe('Login', () => {
  let dialog;

  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    dialog = await openLoginDialog(page);
  });

  test('renders login form', async () => {
    await expect(dialog.getByLabel('Email')).toBeVisible();
    await expect(dialog.getByLabel('Password', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  });

  test('valid credentials → redirect to /dashboard', async ({ page }) => {
    await dialog.getByLabel('Email').fill(TEST_USERS.super_admin.email);
    await dialog.getByLabel('Password', { exact: true }).fill(TEST_USERS.super_admin.password);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test('invalid password → shows error', async () => {
    await dialog.getByLabel('Email').fill(TEST_USERS.super_admin.email);
    await dialog.getByLabel('Password', { exact: true }).fill('WrongPassword999!');
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(dialog.getByText(/invalid credentials/i)).toBeVisible({ timeout: 8_000 });
  });

  test('wrong email → shows error', async () => {
    await dialog.getByLabel('Email').fill('nobody@nowhere.invalid');
    await dialog.getByLabel('Password', { exact: true }).fill('SomePassword123!');
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(dialog.getByText(/invalid credentials/i)).toBeVisible({ timeout: 8_000 });
  });

  test('empty form → HTML5 required validation prevents submit', async ({ page }) => {
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    // Still on /login with the dialog open — no redirect
    await expect(page).toHaveURL(/\/login/);
    await expect(dialog).toBeVisible();
  });

  test('tenant_admin login → redirect to /dashboard', async ({ page }) => {
    await dialog.getByLabel('Email').fill(TEST_USERS.tenant_admin.email);
    await dialog.getByLabel('Password', { exact: true }).fill(TEST_USERS.tenant_admin.password);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    await expect(page).toHaveURL(/\/dashboard/);
  });
});

test.describe('Authenticated redirect', () => {
  // Use tenant_admin state to verify already-authenticated users skip login
  test.use({ storageState: 'tests/fixtures/.auth/tenant_admin.json' });

  test('visiting /login while authed shows Dashboard and Log out, without a redirect', async ({
    page,
  }) => {
    // The landing page never auto-redirects (HomePage.jsx): a signed-in visitor sees
    // "Dashboard"/"Log out" in place of "Log in"/"Get started free", and /login does not
    // open the sign-in dialog for them.
    await page.goto('/login');
    const nav = page.locator('.lp-nav');
    await expect(nav.getByRole('button', { name: 'Dashboard' })).toBeVisible({ timeout: 15_000 });
    await expect(nav.getByRole('button', { name: 'Log out' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/login/);

    await nav.getByRole('button', { name: 'Dashboard' }).click();
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    await expect(page).toHaveURL(/\/dashboard/);
  });
});

test.describe('Logout', () => {
  // Deliberately NOT the shared tenant_admin storageState. POST /auth/logout
  // blocklists the refresh token carried in the cookie — and that cookie *is*
  // the shared credential, so logging out here revoked it in Redis for seven
  // days and every other tenant_admin test in the run lost its session and got
  // bounced to the landing page. Sign in fresh so this test can only destroy
  // its own token.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('logout clears session and redirects to /login', async ({ page }) => {
    await loginViaUi(page, TEST_USERS.tenant_admin.email, TEST_USERS.tenant_admin.password);

    await page.getByRole('button', { name: 'Logout' }).click();

    await page.waitForURL('**/login', { timeout: 10_000 });
    await expect(page).toHaveURL(/\/login/);
  });
});
