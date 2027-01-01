import {
  start,
  stop,
  makeCollege,
  addStudent,
  addUser,
  call,
  models,
  auditLog,
} from './catalystHarness.js';
import { PLACEMENT_CONSENT_NOTICE_VERSION as VERSION } from '@rooted/shared/constants';

let A;
let B;
let invited; // has an account, but has not set a password yet
let employer;
beforeAll(async () => {
  await start();
  A = await makeCollege('alpha');
  B = await makeCollege('beta');
  invited = await addStudent(A, A.section, 'Chitra', {
    user: await addUser(A, 'student', 'pending_claim'),
  });
  employer = await models.Employer.create({ tenantId: A.tenant._id, name: 'Acme' });
}, 60_000);
afterAll(stop);
beforeEach(async () => {
  auditLog.mockClear();
  for (const m of [models.PlacementApplication, models.Notification]) {
    await m.deleteMany({}, { _bypassTenantScope: true });
  }
  await models.Student.updateMany(
    {},
    { $unset: { placementConsent: 1 } },
    { _bypassTenantScope: true }
  );
});

const own = (body, who = 'student', college = A) =>
  call(college, 'put', '/me/placement-consent', who, body);
const agree = () => own({ granted: true, noticeVersion: VERSION });
const staffSet = (student, granted, who = 'teacher', college = A) =>
  call(college, 'put', `/training/students/${student._id}/consent`, who, { granted });
const apply = (student, role = 'Intern') =>
  call(A, 'post', '/training/placements', 'teacher', {
    studentId: String(student._id),
    employerId: String(employer._id),
    termId: String(A.term._id),
    role,
  });

test('no consent, agree, withdraw: new applications follow, old ones still move (AC8)', async () => {
  const before = await call(A, 'get', '/me/placement-consent', 'student');
  expect(before.body).toEqual({ granted: null, at: null, source: null });
  expect((await apply(A.s1)).status).toBe(409);

  expect((await agree()).body).toMatchObject({ granted: true, source: 'student' });
  const made = await apply(A.s1);
  expect(made.status).toBe(201);

  expect((await own({ granted: false })).body.granted).toBe(false);
  expect((await apply(A.s1, 'Other')).status).toBe(409);
  const moved = await call(A, 'patch', `/training/placements/${made.body._id}`, 'teacher', {
    stage: 'interviewed',
  });
  expect(moved.status).toBe(200);
  const [row] = (await call(A, 'get', '/training/placements', 'teacher')).body;
  expect(row.student.placementConsent).toEqual({ granted: false });
});

test('what is stored and audited, and who is told of a withdrawal', async () => {
  await agree();
  const stored = await models.Student.findOne({ _id: A.s1._id, tenantId: A.tenant._id }).lean();
  expect(stored.placementConsent).toMatchObject({ source: 'student', noticeVersion: VERSION });
  expect(await models.Notification.countDocuments({ tenantId: A.tenant._id })).toBe(0);

  await own({ granted: false });
  await own({ granted: false }); // already withdrawn: no second notice
  const notices = await models.Notification.find({ tenantId: A.tenant._id }).lean();
  expect(notices.map((n) => String(n.userId))).toEqual([String(A.users.tenant_admin._id)]);
  expect(auditLog).toHaveBeenCalledTimes(3);
  expect(auditLog).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      action: 'training.consent.set',
      before: expect.objectContaining({ granted: true }),
      after: expect.objectContaining({ granted: false, source: 'student' }),
    })
  );
});

test('agreeing needs the wording that is current; withdrawing never does', async () => {
  expect((await own({ granted: true })).status).toBe(400);
  expect((await own({ granted: true, noticeVersion: 'old' })).status).toBe(400);
  expect((await own({ granted: true, noticeVersion: VERSION, studentId: 'x' })).status).toBe(400);
  expect((await own({ granted: false })).status).toBe(200);
});

test('staff record consent only for a student who cannot, and may always withdraw it', async () => {
  const refused = await staffSet(A.s1, true);
  expect(refused.status).toBe(409);
  expect(refused.body.error).toMatch(/has a login/);
  expect((await staffSet(A.s2, true)).status).toBe(200); // no account
  expect((await staffSet(invited, true)).status).toBe(200); // not activated yet
  await agree();
  expect((await staffSet(A.s1, false)).status).toBe(200);

  const roster = (
    await call(A, 'get', `/training/enrollments?sectionId=${A.section._id}`, 'teacher')
  ).body;
  const of = (s) => roster.find((r) => r.student._id === String(s._id)).student;
  expect(of(A.s1)).toMatchObject({ hasLogin: true, placementConsent: { source: 'staff' } });
  expect(of(A.s2).hasLogin).toBe(false);
  expect(of(invited).hasLogin).toBe(false);
  expect(of(A.s1).userId).toBeUndefined();
});

test('nobody reaches another person’s or college’s consent (AC9)', async () => {
  expect((await staffSet(A.s2, true, 'teacher', B)).status).toBe(404);
  expect((await staffSet(A.s2, true, 'principal')).status).toBe(403);
  expect((await own({ granted: false }, 'teacher')).status).toBe(403);
  await own({ granted: true, noticeVersion: VERSION }, 'student', B);
  expect((await call(A, 'get', '/me/placement-consent', 'student')).body.granted).toBeNull();
});

test('migration 0016 marks earlier consent as recorded by staff, once', async () => {
  const { up } = await import('../migrations/0016-placement-consent-source.js');
  const set = (student, placementConsent) =>
    models.Student.updateOne(
      { _id: student._id, tenantId: A.tenant._id },
      { $set: { placementConsent } }
    );
  await set(A.s1, { granted: true, source: 'student' });
  await set(A.s2, { granted: false });
  await up();
  await up();
  const sourceOf = async (s) =>
    (await models.Student.findOne({ _id: s._id, tenantId: A.tenant._id }).lean()).placementConsent
      ?.source;
  expect(await sourceOf(A.s1)).toBe('student');
  expect(await sourceOf(A.s2)).toBe('staff');
  expect(await sourceOf(invited)).toBeUndefined();
});
