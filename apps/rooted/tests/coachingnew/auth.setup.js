/**
 * Auth setup for the first-run coaching centre project (see playwright.config.js `setup-coachingnew`). Logs in through
 * the Vite instance on port 5178, which pins the API to the seeded `coachingnew` tenant, and saves
 * each role's storageState. Specs pick one with `test.use({ storageState: COACHING_NEW_AUTH_STATES.x })`.
 */
import { test as setup } from '@playwright/test';
import { mkdirSync } from 'fs';
import path from 'path';
import { COACHING_NEW_USERS, COACHING_NEW_AUTH_STATES, loginViaUi } from '../fixtures/auth.js';

mkdirSync(path.join(import.meta.dirname, '../fixtures/.auth'), { recursive: true });

for (const role of Object.keys(COACHING_NEW_USERS)) {
  setup(`auth setup: first-run coaching centre ${role}`, async ({ page }) => {
    const { email, password } = COACHING_NEW_USERS[role];
    await loginViaUi(page, email, password);
    await page.context().storageState({ path: COACHING_NEW_AUTH_STATES[role] });
  });
}
