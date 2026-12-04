/**
 * Auth setup for the tuition centre project (see playwright.config.js `setup-tuition`). Logs in through
 * the Vite instance on port 5177, which pins the API to the seeded `tuition` tenant, and saves
 * each role's storageState. Specs pick one with `test.use({ storageState: TUITION_AUTH_STATES.x })`.
 */
import { test as setup } from '@playwright/test';
import { mkdirSync } from 'fs';
import path from 'path';
import { TUITION_USERS, TUITION_AUTH_STATES, loginViaUi } from '../fixtures/auth.js';

mkdirSync(path.join(import.meta.dirname, '../fixtures/.auth'), { recursive: true });

for (const role of Object.keys(TUITION_USERS)) {
  setup(`auth setup: tuition centre ${role}`, async ({ page }) => {
    const { email, password } = TUITION_USERS[role];
    await loginViaUi(page, email, password);
    await page.context().storageState({ path: TUITION_AUTH_STATES[role] });
  });
}
