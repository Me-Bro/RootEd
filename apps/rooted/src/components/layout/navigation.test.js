import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNavGroups, visibleNavGroups, STUDY_CENTER_HIDDEN } from './navigation.js';

// TICKET-011: the sidebar per org type and role. The lists below are the reviewed truth: adding,
// moving or hiding a nav item changes one of them in the same commit, on purpose. Nothing here
// renders React; visibleNavGroups(t, user) is a pure function (the sidebar and the org home
// shortcuts both call it).

const t = (key) => key;
const NON_CENTRE = ['school', 'college', 'coaching_tuition_center'];

const everyPermission = (orgType) => [
  ...new Set(
    getNavGroups(t, orgType)
      .flatMap((g) => g.items.map((i) => i.permission))
      .filter(Boolean)
  ),
];
const hrefs = (user) =>
  visibleNavGroups(t, user)
    .flatMap((g) => g.items.map((i) => i.to))
    .sort();
const admin = (orgType) => ({ orgType, permissions: everyPermission(orgType) });

const SCHOOL = [
  '/academic/attendance',
  '/academic/attendance/report',
  '/academic/classes-sections',
  '/academic/grades',
  '/academic/grades/report',
  '/academic/my-classes',
  '/academic/my-timetable',
  '/academic/report-cards',
  '/academic/students',
  '/academic/subjects',
  '/academic/timetable',
  '/academic/years',
  '/dashboard',
  '/expense',
  '/expense/budgets',
  '/fee',
  '/fee/structures',
  '/help',
  '/home',
  '/inventory',
  '/inventory/depreciation',
  '/me/attendance',
  '/me/fees',
  '/me/grades',
  '/me/timetable',
  '/settings/account',
  '/staff',
  '/staff/leaves',
  '/staff/salary',
  '/staff/salary-structures',
  '/tenant/close',
  '/tenant/join-policy',
  '/tenant/members',
  '/tenant/profile',
  '/tenant/report-card',
];

// Tuition and coaching centres have no expense or inventory module.
// They do get the centre page, which holds the profile switch (TICKET-012).
const TUITION = [
  ...SCHOOL.filter(
    (to) => !['/expense', '/expense/budgets', '/inventory', '/inventory/depreciation'].includes(to)
  ),
  '/tenant/centre',
  // Dated lectures, marked one by one: coaching and tuition only.
  '/academic/sessions',
  '/academic/tests',
  // The enquiry funnel: coaching and tuition only (TICKET-012 phase 6).
  '/leads',
  '/me/sessions',
  '/me/tests',
  // Pending fees reads one-off fees and cycle plans alike (TICKET-013).
  '/fee/pending',
].sort();

const STUDY_CENTER = [
  '/academic/classes-sections',
  '/academic/seat-map',
  '/academic/seats',
  '/academic/students',
  '/academic/study-center-reports',
  '/academic/years',
  '/dashboard',
  '/desk',
  '/expense',
  '/fee',
  '/fee/discounts',
  '/fee/finance',
  '/fee/pending',
  '/fee/structures',
  '/help',
  '/home',
  '/me/fees',
  '/me/seat',
  '/settings/account',
  '/staff',
  '/staff/leaves',
  '/staff/salary',
  '/staff/salary-structures',
  '/tenant/centre',
  '/tenant/close',
  '/tenant/join-policy',
  '/tenant/members',
  '/tenant/profile',
];

const DESK_PERMISSIONS = [
  'students:read',
  'students:write',
  'attendance:read',
  'attendance:write',
  'fees:read',
  'fees:collect',
];
const STUDY_CENTER_DESK = [
  '/academic/classes-sections',
  '/academic/seat-map',
  '/academic/seats',
  '/academic/students',
  '/academic/study-center-reports',
  '/academic/years',
  '/dashboard',
  '/desk',
  '/fee',
  '/fee/pending',
  '/fee/structures',
  '/help',
  '/home',
  '/settings/account',
  '/tenant/profile',
];

const STUDY_CENTER_LEARNER = [
  '/dashboard',
  '/help',
  '/home',
  '/me/seat',
  '/settings/account',
  '/tenant/profile',
];

test('a school administrator sees exactly the school sidebar', () => {
  assert.deepEqual(hrefs(admin('school')), SCHOOL);
});

test('a college has the same sidebar as a school', () => {
  assert.deepEqual(hrefs(admin('college')), SCHOOL);
});

test('a coaching / tuition centre gets the school sidebar without expense or inventory', () => {
  assert.deepEqual(hrefs(admin('coaching_tuition_center')), TUITION);
});

test('class sessions are shown to coaching and tuition centres and to no other org', () => {
  for (const orgType of ['school', 'college', 'study_center']) {
    assert.ok(!hrefs(admin(orgType)).includes('/academic/sessions'), orgType);
  }
  assert.ok(hrefs(admin('coaching_tuition_center')).includes('/academic/sessions'));
  const self = { permissions: ['self:attendance:read'] };
  assert.ok(hrefs({ ...self, orgType: 'coaching_tuition_center' }).includes('/me/sessions'));
  assert.ok(!hrefs({ ...self, orgType: 'school' }).includes('/me/sessions'));
});

test('the test series is shown to coaching and tuition centres and to no other org', () => {
  for (const orgType of ['school', 'college', 'study_center']) {
    assert.ok(!hrefs(admin(orgType)).includes('/academic/tests'), orgType);
  }
  assert.ok(hrefs(admin('coaching_tuition_center')).includes('/academic/tests'));
  const self = { permissions: ['self:grades:read'] };
  assert.ok(hrefs({ ...self, orgType: 'coaching_tuition_center' }).includes('/me/tests'));
  assert.ok(!hrefs({ ...self, orgType: 'school' }).includes('/me/tests'));
});

test('a study center owner sees exactly the study-center sidebar', () => {
  assert.deepEqual(hrefs(admin('study_center')), STUDY_CENTER);
});

test('the front desk of a study center sees only what its permissions open', () => {
  assert.deepEqual(
    hrefs({ orgType: 'study_center', permissions: DESK_PERMISSIONS }),
    STUDY_CENTER_DESK
  );
});

test('a study-center learner sees their seat and nothing else of the centre', () => {
  assert.deepEqual(
    hrefs({ orgType: 'study_center', permissions: ['self:seat:read', 'self:seat:write'] }),
    STUDY_CENTER_LEARNER
  );
});

test('a coaching / tuition centre sees the centre page but no other seats-only item', () => {
  const seatsOnly = getNavGroups(t, 'study_center')
    .flatMap((g) => g.items)
    .filter((i) => i.seatsOnly && !i.alsoCoaching)
    .map((i) => i.to);
  const shown = hrefs(admin('coaching_tuition_center'));
  assert.ok(shown.includes('/tenant/centre'));
  for (const to of seatsOnly) assert.ok(!shown.includes(to), `coaching must not show ${to}`);
  // The batches page is one tier for them, as for a study center.
  const batches = visibleNavGroups(t, admin('coaching_tuition_center'))
    .flatMap((g) => g.items)
    .find((i) => i.to === '/academic/classes-sections');
  assert.equal(batches.label, 'Batches');
});

test('no org other than a study center is ever shown a seats-only item', () => {
  const items = getNavGroups(t, 'study_center').flatMap((g) => g.items);
  const seatsOnly = items.filter((i) => i.seatsOnly).map((i) => i.to);
  const alsoCoaching = new Set(items.filter((i) => i.seatsOnly && i.alsoCoaching).map((i) => i.to));
  assert.ok(seatsOnly.length >= 8, 'the seats-only items are still marked');
  // The centre page and Pending fees are the seats-only items a coaching/tuition centre also shows.
  assert.deepEqual([...alsoCoaching].sort(), ['/fee/pending', '/tenant/centre']);
  for (const orgType of NON_CENTRE) {
    const shown = hrefs(admin(orgType));
    for (const to of seatsOnly) {
      if (orgType === 'coaching_tuition_center' && alsoCoaching.has(to)) continue;
      assert.ok(!shown.includes(to), `${orgType} must not show ${to}`);
    }
  }
});

test('every seats-only item is shown to a study center owner, except the ones deliberately hidden', () => {
  const shown = hrefs(admin('study_center'));
  for (const item of getNavGroups(t, 'study_center').flatMap((g) => g.items)) {
    // /fee/sell (day passes) is seats-only and hidden until plan sales are offered.
    if (item.seatsOnly && !STUDY_CENTER_HIDDEN.has(item.to)) {
      assert.ok(shown.includes(item.to), `owner must see ${item.to}`);
    }
  }
});

test('a study center never shows a school-only page, and a school still shows every one of them', () => {
  const centre = hrefs(admin('study_center'));
  const school = hrefs(admin('school'));
  for (const to of STUDY_CENTER_HIDDEN) {
    assert.ok(!centre.includes(to), `study center must not show ${to}`);
  }
  // The hidden set is only meaningful if a school really has those pages in its nav.
  const inSchoolNav = [...STUDY_CENTER_HIDDEN].filter((to) => school.includes(to));
  assert.ok(inSchoolNav.length >= 9, `school lost hidden-set pages: ${inSchoolNav.length}`);
  for (const to of [
    '/academic/attendance',
    '/academic/attendance/report',
    '/academic/timetable',
    '/academic/grades',
    '/academic/subjects',
  ]) {
    assert.ok(school.includes(to), `school must keep ${to}`);
  }
});

test('a super admin without an impersonated tenant sees no tenant module, whatever the org type', () => {
  for (const orgType of [...NON_CENTRE, 'study_center']) {
    const shown = hrefs({ systemRole: 'super_admin', orgType, permissions: [] });
    assert.ok(!shown.includes('/academic/students'), `${orgType}: tenant modules must be hidden`);
    assert.ok(!shown.includes('/desk'), `${orgType}: the desk must be hidden`);
  }
});
