/**
 * Test credentials and auth helpers.
 * storageState files are created by tests/auth.setup.js before any e2e tests run.
 */
import path from 'path';

export const TEST_USERS = {
  super_admin: {
    email: 'admin@test.local',
    password: 'TestPass123!',
  },
  // Verified but belonging to no tenant — the state a self-registered account
  // starts in, and the only way to reach /onboarding. Three of them, because a
  // test that joins or creates an organization consumes the one it used.
  noOrg: {
    email: 'noorg@test.local',
    password: 'TestPass123!',
  },
  noOrg2: {
    email: 'noorg2@test.local',
    password: 'TestPass123!',
  },
  noOrg3: {
    email: 'noorg3@test.local',
    password: 'TestPass123!',
  },
  tenant_admin: {
    email: 'tadmin@testschool.local',
    password: 'TestPass123!',
  },
  teacher: {
    email: 'teacher@testschool.local',
    password: 'TestPass123!',
  },
  viewer: {
    email: 'viewer@testschool.local',
    password: 'TestPass123!',
  },
  principal: {
    email: 'principal@testschool.local',
    password: 'TestPass123!',
  },
  accountant: {
    email: 'accountant@testschool.local',
    password: 'TestPass123!',
  },
  multiTenant: {
    email: 'multi@testschool.local',
    password: 'TestPass123!',
  },
  // Linked to Student1 Test (2025-TEST-001) — holds only self:* permissions,
  // the account shape the /me/* self-service portal exists for.
  student: {
    email: 'student@testschool.local',
    password: 'TestPass123!',
  },
};

export const TEST_TENANT = {
  subdomain: 'testschool',
  name: 'Test School',
};

const AUTH_DIR = path.join(import.meta.dirname, '.auth');

// The study-center tenant ("studycenter", orgType study_center) is reached through
// a second Vite instance, so its logins live apart from the testschool ones.
export const STUDY_USERS = {
  owner: { email: 'owner@studycenter.local', password: 'TestPass123!' },
  desk: { email: 'desk@studycenter.local', password: 'TestPass123!' },
  member1: { email: 'member1@studycenter.local', password: 'TestPass123!' },
  member2: { email: 'member2@studycenter.local', password: 'TestPass123!' },
};

// The coaching / tuition centres (orgType coaching_tuition_center, TICKET-012). Each is reached
// through its own pinned Vite instance (playwright.config.js), so each has its own logins:
// `coaching` (saved profile coaching), `tuition` (saved profile tuition) and `coachingnew`
// (no saved profile: the first-run prompt).
export const COACHING_USERS = {
  owner: { email: 'owner@coaching.local', password: 'TestPass123!' },
  teacher: { email: 'teacher@coaching.local', password: 'TestPass123!' },
  learner: { email: 'learner1@coaching.local', password: 'TestPass123!' },
};
export const TUITION_USERS = {
  owner: { email: 'owner@tuition.local', password: 'TestPass123!' },
  learner: { email: 'learner1@tuition.local', password: 'TestPass123!' },
};
export const COACHING_NEW_USERS = {
  owner: { email: 'owner@coachingnew.local', password: 'TestPass123!' },
};

export const AUTH_STATES = {
  super_admin: path.join(AUTH_DIR, 'super_admin.json'),
  tenant_admin: path.join(AUTH_DIR, 'tenant_admin.json'),
  teacher: path.join(AUTH_DIR, 'teacher.json'),
  viewer: path.join(AUTH_DIR, 'viewer.json'),
  principal: path.join(AUTH_DIR, 'principal.json'),
  student: path.join(AUTH_DIR, 'student.json'),
};

export const STUDY_AUTH_STATES = Object.fromEntries(
  Object.keys(STUDY_USERS).map((role) => [role, path.join(AUTH_DIR, `study_${role}.json`)])
);

const statesFor = (prefix, users) =>
  Object.fromEntries(
    Object.keys(users).map((role) => [role, path.join(AUTH_DIR, `${prefix}_${role}.json`)])
  );
export const COACHING_AUTH_STATES = statesFor('coaching', COACHING_USERS);
export const TUITION_AUTH_STATES = statesFor('tuition', TUITION_USERS);
export const COACHING_NEW_AUTH_STATES = statesFor('coachingnew', COACHING_NEW_USERS);

/**
 * Open the login dialog on /login and submit the form in it.
 * Waits for redirect to /dashboard.
 *
 * /login renders the landing page UI (components/marketing/LandingView.jsx)
 * with sign-in behind a dialog, so the form has to be opened first — see
 * openLoginDialog below.
 */
export async function loginViaUi(page, email, password) {
  await page.goto('/login');
  const dialog = await openLoginDialog(page);
  await dialog.getByLabel('Email').fill(email);
  // exact: the password field's "Show password" toggle would otherwise match too.
  await dialog.getByLabel('Password', { exact: true }).fill(password);
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL('**/dashboard', { timeout: 15_000 });
}

/**
 * Clicks the login CTA on the landing page and returns the opened dialog
 * locator, so specs can scope form queries to it. Assumes the page is
 * already on /login.
 *
 * Located by structure rather than by accessible name, for two reasons:
 *  - **Language.** The landing copy is translated (`landing.*` in the locale
 *    files), so the label is "Log in" / "लॉग इन" / "लॉग इन / Log in"
 *    depending on the active language. Matching the English text broke all
 *    four tests in tests/i18n/language-switch.spec.js.
 *  - **Viewport.** The page renders a desktop and a mobile tree and hides one
 *    with CSS at the `md` breakpoint; the CTA lives in the desktop nav and in
 *    the mobile sticky bar respectively. `:visible` picks whichever tree is
 *    actually showing.
 *
 * In both containers the login CTA is the only `button.btn` — the adjacent
 * "Start free trial" is an `<a>`, and the language switcher has no `.btn`.
 */
export async function openLoginDialog(page) {
  // /login opens the dialog by itself (HomePage.jsx), and its overlay then blocks
  // the CTA click, so only click when nothing is open yet.
  const open = page.getByRole('dialog');
  const alreadyOpen = await open.waitFor({ state: 'visible', timeout: 2_000 }).then(
    () => true,
    () => false
  );
  if (alreadyOpen) return open;
  await page
    .locator('.lp-nav .cta button.btn:visible, .m-sticky-cta button.btn:visible')
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}
