/**
 * Auth setup for the coaching centre project (see playwright.config.js `setup-coaching`). Logs in through
 * the Vite instance on port 5176, which pins the API to the seeded `coaching` tenant, and saves
 * each role's storageState. Specs pick one with `test.use({ storageState: COACHING_AUTH_STATES.x })`.
 */
import { test as setup } from '@playwright/test';
import { mkdirSync } from 'fs';
import path from 'path';
import { COACHING_USERS, COACHING_AUTH_STATES, loginViaUi } from '../fixtures/auth.js';

mkdirSync(path.join(import.meta.dirname, '../fixtures/.auth'), { recursive: true });

for (const role of Object.keys(COACHING_USERS)) {
  setup(`auth setup: coaching centre ${role}`, async ({ page }) => {
    const { email, password } = COACHING_USERS[role];
    await loginViaUi(page, email, password);
    await page.context().storageState({ path: COACHING_AUTH_STATES[role] });
  });
}
