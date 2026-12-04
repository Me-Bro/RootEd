import { defineConfig, devices } from '@playwright/test';

const STUDY_CENTER_URL = 'http://127.0.0.1:5175';
const STUDY_CENTER_SPECS = /[\\/]tests[\\/]studycenter[\\/]/;
// Coaching and tuition centres (TICKET-012): one pinned Vite instance each, like the study center.
const COACHING_URL = 'http://127.0.0.1:5176';
const TUITION_URL = 'http://127.0.0.1:5177';
const COACHING_NEW_URL = 'http://127.0.0.1:5178';
const CENTRE_SPECS = /[\\/]tests[\\/](coaching|tuition|coachingnew)[\\/]/;
const STUDY_CENTER_CLOSING = /[\\/]tests[\\/]studycenter[\\/]closing[\\/].*\.spec\.js$/;

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [['html', { open: 'never' }], ['list']],

  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    // Creates storageState auth files before any e2e tests run
    {
      name: 'setup',
      testMatch: /[\\/]tests[\\/]auth\.setup\.js$/,
      use: { baseURL: 'http://127.0.0.1:5173' },
    },

    // Accessibility (existing) — against dev server
    {
      name: 'axe',
      testMatch: /axe\.spec\.js/,
      use: { baseURL: 'http://127.0.0.1:5173' },
    },

    // E2E tests — default role is super_admin; individual tests can override via test.use()
    {
      name: 'e2e',
      testMatch: /(?<!axe)(?<!auth\.setup)\.spec\.js$/,
      testIgnore: [STUDY_CENTER_SPECS, CENTRE_SPECS],
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Chrome'],
        storageState: 'tests/fixtures/.auth/super_admin.json',
      },
    },

    // Viewport-agnostic specs only, mobile viewport — catches responsive
    // overflow/layout bugs the desktop project can't see. Deliberately NOT
    // the whole suite: most feature specs under tests/academic, tests/staff,
    // etc. assert against desktop-only interactive elements (a <table> grid,
    // native <select>s) for pages that intentionally swap to a different
    // layout (cards/chips) below the md breakpoint — those already have their
    // own dedicated narrow-viewport test via page.setViewportSize() within an
    // otherwise-desktop spec (see e.g. timetable.spec.js, my-schedule.spec.js).
    // Running them under a phone-width project too just breaks on the correct
    // responsive behavior, not a real bug.
    {
      name: 'mobile',
      testMatch: [/tests[\\/]sweep[\\/].*\.spec\.js$/, /tests[\\/]admin[\\/].*\.spec\.js$/],
      dependencies: ['setup'],
      use: {
        ...devices['Pixel 7'],
        storageState: 'tests/fixtures/.auth/super_admin.json',
      },
    },

    // Study-center tenant. A second Vite instance pins the API Host to the
    // `studycenter` tenant (see webServer below), so these specs and their own
    // login setup run against port 5175 and never touch the testschool projects.
    {
      name: 'setup-studycenter',
      testMatch: /[\\/]tests[\\/]studycenter[\\/]auth\.setup\.js$/,
      use: { baseURL: STUDY_CENTER_URL },
    },
    {
      name: 'studycenter',
      testMatch: /[\\/]tests[\\/]studycenter[\\/].*\.spec\.js$/,
      testIgnore: STUDY_CENTER_CLOSING,
      dependencies: ['setup-studycenter'],
      use: { ...devices['Desktop Chrome'], baseURL: STUDY_CENTER_URL },
    },
    // Specs that act on everyone in the centre at once ("check out everyone"). They would
    // check out a learner another spec has just checked in, so they run alone, after the whole
    // studycenter project. Run both: `--project=studycenter --project=studycenter-closing`,
    // or just `--project=studycenter-closing`, which pulls the others in as dependencies.
    {
      name: 'studycenter-closing',
      testMatch: STUDY_CENTER_CLOSING,
      dependencies: ['studycenter'],
      use: { ...devices['Desktop Chrome'], baseURL: STUDY_CENTER_URL },
    },

    // Coaching centre (saved profile `coaching`). Pinned to the seeded `coaching` tenant.
    {
      name: 'setup-coaching',
      testMatch: /[\\/]tests[\\/]coaching[\\/]auth\.setup\.js$/,
      use: { baseURL: COACHING_URL },
    },
    {
      name: 'coaching',
      testMatch: /[\\/]tests[\\/]coaching[\\/].*\.spec\.js$/,
      dependencies: ['setup-coaching'],
      use: { ...devices['Desktop Chrome'], baseURL: COACHING_URL },
    },
    // Tuition centre (saved profile `tuition`).
    {
      name: 'setup-tuition',
      testMatch: /[\\/]tests[\\/]tuition[\\/]auth\.setup\.js$/,
      use: { baseURL: TUITION_URL },
    },
    {
      name: 'tuition',
      testMatch: /[\\/]tests[\\/]tuition[\\/].*\.spec\.js$/,
      dependencies: ['setup-tuition'],
      use: { ...devices['Desktop Chrome'], baseURL: TUITION_URL },
    },
    // A coaching centre with no saved profile, for the first-run prompt. The spec consumes that
    // state (choosing a profile saves it), so re-seed with `pnpm --filter api seed:test:clean`
    // before running it again.
    {
      name: 'setup-coachingnew',
      testMatch: /[\\/]tests[\\/]coachingnew[\\/]auth\.setup\.js$/,
      use: { baseURL: COACHING_NEW_URL },
    },
    {
      name: 'coachingnew',
      testMatch: /[\\/]tests[\\/]coachingnew[\\/].*\.spec\.js$/,
      dependencies: ['setup-coachingnew'],
      use: { ...devices['Desktop Chrome'], baseURL: COACHING_NEW_URL },
    },
  ],

  webServer: [
    {
      command: 'npx vite --mode test',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: true,
    },
    {
      command: 'npx vite --mode test --port 5175 --strictPort',
      url: STUDY_CENTER_URL,
      reuseExistingServer: true,
      // Process env beats .env.test, so the API client and the pinned tenant both
      // follow this instance instead of the testschool one on 5173.
      env: {
        E2E_TENANT_SUBDOMAIN: 'studycenter',
        VITE_API_URL: `${STUDY_CENTER_URL}/__api`,
      },
    },
    ...[
      ['coaching', COACHING_URL, 5176],
      ['tuition', TUITION_URL, 5177],
      ['coachingnew', COACHING_NEW_URL, 5178],
    ].map(([subdomain, url, port]) => ({
      command: `npx vite --mode test --port ${port} --strictPort`,
      url,
      reuseExistingServer: true,
      env: { E2E_TENANT_SUBDOMAIN: subdomain, VITE_API_URL: `${url}/__api` },
    })),
  ],
});
