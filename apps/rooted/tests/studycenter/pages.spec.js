import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';
import { STUDY_AUTH_STATES } from '../fixtures/auth.js';
import {
  trackConsoleErrors,
  assertNoErrors,
  assertNoHorizontalOverflow,
} from '../support/pageAudit.js';

// TICKET-011: a sweep of every study-center page, for each role that opens it (the school sweep,
// tests/sweep/all-pages.spec.js, only knows the testschool tenant), and the Hindi and Hindi +
// English rendering of the main ones. Each page must load, stay where it was sent, not overflow
// sideways and raise no console or network error.

const memberOneId = () =>
  JSON.parse(readFileSync(path.join(import.meta.dirname, '../seed/.test-ids.json'), 'utf-8'))
    .studyTenant.members.studyMember1._id;

const OWNER_PAGES = [
  ['dashboard', '/dashboard'],
  ['front desk', '/desk'],
  ['seats', '/academic/seats'],
  ['seat map', '/academic/seat-map'],
  ['reports', '/academic/study-center-reports'],
  ['learners', '/academic/students'],
  ['batches', '/academic/classes-sections'],
  ['academic year', '/academic/years'],
  ['fee collection', '/fee'],
  ['fee plans', '/fee/structures'],
  ['discounts', '/fee/discounts'],
  ['pending fees', '/fee/pending'],
  ['finance', '/fee/finance'],
  ['expenses', '/expense'],
  ['centre settings', '/tenant/centre'],
  ['organization profile', '/tenant/profile'],
];

async function visit(page, route) {
  const errors = trackConsoleErrors(page);
  await page.goto(route);
  await page.waitForLoadState('networkidle');
  expect(new URL(page.url()).pathname, `${route} bounced`).toBe(route);
  await assertNoHorizontalOverflow(page);
  assertNoErrors(errors);
}

test.describe('the owner', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  for (const [name, route] of OWNER_PAGES) {
    test(`${name} (${route}) renders without overflow or errors`, async ({ page }) => {
      await visit(page, route);
    });
  }

  test('a learner’s page renders without overflow or errors', async ({ page }) => {
    await visit(page, `/academic/students/${memberOneId()}`);
  });
});

test.describe('the front desk', () => {
  test.use({ storageState: STUDY_AUTH_STATES.desk });

  for (const [name, route] of [
    ['front desk', '/desk'],
    ['seats', '/academic/seats'],
    ['pending fees', '/fee/pending'],
  ]) {
    test(`${name} (${route}) renders without overflow or errors`, async ({ page }) => {
      await visit(page, route);
    });
  }
});

test.describe('a member', () => {
  test.use({ storageState: STUDY_AUTH_STATES.member1 });

  for (const [name, route] of [
    ['my seat', '/me/seat'],
    ['my fees', '/me/fees'],
  ]) {
    test(`${name} (${route}) renders without overflow or errors`, async ({ page }) => {
      await visit(page, route);
    });
  }
});

// The language is a per-browser preference (localStorage `app-lang`).
const HEADINGS = [
  ['/desk', 'Front desk', 'फ्रंट डेस्क'],
  ['/academic/seats', 'Seats', 'सीटें'],
  ['/academic/seat-map', 'Seat map', 'सीट मैप'],
  ['/academic/study-center-reports', 'Reports', 'रिपोर्ट'],
  ['/tenant/centre', 'Centre settings', 'केंद्र की सेटिंग'],
];

// A translation key shown as text instead of its string is a missing key.
const RAW_KEY = /\b(studyCenter|centre|common|nav|fee|academic)\.[a-zA-Z]+(\.[a-zA-Z_]+)*\b/;

test.describe('language (owner)', () => {
  test.use({ storageState: STUDY_AUTH_STATES.owner });

  for (const [route, en, hi] of HEADINGS) {
    test(`${route} is in Hindi`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('app-lang', 'hi'));
      await page.goto(route);
      const h1 = page.getByRole('heading', { level: 1 });
      await expect(h1).toHaveText(hi, { timeout: 15_000 });
      await expect(h1).not.toContainText(en);
      await expect(page.locator('main')).not.toContainText(RAW_KEY);
    });

    test(`${route} shows Hindi and English together`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('app-lang', 'hi_en'));
      await page.goto(route);
      const h1 = page.getByRole('heading', { level: 1 });
      await expect(h1).toContainText(hi, { timeout: 15_000 });
      await expect(h1).toContainText(en);
      await expect(page.locator('main')).not.toContainText(RAW_KEY);
    });
  }
});
