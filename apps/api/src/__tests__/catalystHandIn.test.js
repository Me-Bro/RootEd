import {
  start,
  stop,
  makeCollege,
  addStudent,
  addUser,
  call,
  models,
  auditLog,
  day,
  id,
} from './catalystHarness.js';
import { currentTerm } from '@rooted/shared/utils';
import { jest } from '@jest/globals';

// jsdom cannot load under Jest, so a stand-in cuts text at `<`, as DOMPurify does to code. The
// real one is covered by the Catalyst e2e spec hand-in.spec.js.
jest.unstable_mockModule('jsdom', () => ({ JSDOM: class {} }));
jest.unstable_mockModule('dompurify', () => ({
  default: () => ({ sanitize: (s) => s.split('<')[0] }),
}));
const { sanitizeBody } = await import('../utils/sanitize.js');

let A;
let B;
let classmate; // another student of the same batch, with a login
beforeAll(async () => {
  await start();
  A = await makeCollege('alpha');
  B = await makeCollege('beta');
  classmate = await addUser(A, 'student');
  await addStudent(A, A.section, 'Chitra', { user: classmate });
}, 60_000);
afterAll(stop);
beforeEach(async () => {
  auditLog.mockClear();
  for (const m of [models.Assignment, models.Submission, models.Enrollment]) {
    await m.deleteMany({}, { _bypassTenantScope: true });
  }
});

const assign = (college = A, over = {}) =>
  models.Assignment.create({
    tenantId: college.tenant._id,
    sectionId: college.section._id,
    subjectId: college.subject._id,
    termId: college.term._id,
    title: 'Git basics',
    description: 'Push a branch',
    dueDate: day(5),
    maxScore: 10,
    createdBy: college.users.teacher._id,
    ...over,
  });
const handIn = (a, body, who = 'student', college = A) =>
  call(college, 'put', `/me/assignments/${a._id ?? a}/submission`, who, body);
const review = (a, body, studentId = A.s1._id) =>
  call(A, 'put', `/training/assignments/${a._id}/submissions/${studentId}`, 'teacher', {
    status: 'reviewed',
    score: 8,
    ...body,
  });
const mine = async (who = 'student') =>
  (await call(A, 'get', '/me/progress', who)).body.assignments[0];
const link = { linkUrl: 'https://github.com/asha/repo?a=1&b=2' };

test('hand in, change, review, closed, reopen, hand in again (AC4)', async () => {
  const a = await assign();
  const first = await handIn(a, link);
  expect(first.status).toBe(200);
  expect(first.body).toMatchObject({ status: 'submitted', ...link, text: null });
  expect(auditLog).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'me.submission.hand-in' })
  );

  // The whole hand-in is replaced, so a link taken out is gone.
  const second = await handIn(a, { text: 'for (i=0;i<n;i++) a && b' });
  expect(second.body).toMatchObject({ linkUrl: null, text: 'for (i=0;i<n;i++) a && b' });

  expect((await review(a, { handedInAt: second.body.handedInAt })).status).toBe(200);
  expect(await mine()).toMatchObject({
    status: 'reviewed',
    score: 8,
    description: 'Push a branch',
  });
  expect((await handIn(a, link)).status).toBe(409);

  const reopened = await review(a, {
    status: 'pending',
    score: undefined,
    handedInAt: second.body.handedInAt,
  });
  expect(reopened.status).toBe(200);
  expect(await mine()).toMatchObject({ status: 'pending', score: null, text: second.body.text });
  expect((await handIn(a, link)).status).toBe(200);
});

test('a review never lands on work the trainer has not seen', async () => {
  const a = await assign();
  // Opened before anything was handed in, then the student hands in.
  const { body: seen } = await handIn(a, link);
  expect((await review(a)).status).toBe(409);
  // Opened with the first version, then the student changes it.
  const { body: latest } = await handIn(a, { text: 'better' });
  expect((await review(a, { handedInAt: seen.handedInAt })).status).toBe(409);
  expect(await mine()).toMatchObject({ status: 'submitted', text: 'better' });
  expect((await review(a, { handedInAt: latest.handedInAt })).status).toBe(200);
});

test('review and change at the same moment: exactly one wins', async () => {
  for (let i = 0; i < 8; i += 1) {
    const a = await assign(A, { title: `race ${i}` });
    const { body: seen } = await handIn(a, link);
    const [changed, reviewed] = await Promise.all([
      handIn(a, { text: 'changed' }),
      review(a, { handedInAt: seen.handedInAt }),
    ]);
    expect([changed.status, reviewed.status].sort()).toEqual([200, 409]);
    const row = await models.Submission.findOne({
      tenantId: A.tenant._id,
      assignmentId: a._id,
    }).lean();
    expect(row.status === 'reviewed' ? row.text : row.score).toBeFalsy();
  }
});

test('two first hand-ins at once leave one row', async () => {
  const a = await assign();
  const all = await Promise.all([handIn(a, link), handIn(a, { text: 'x' })]);
  expect(all.map((r) => r.status)).toEqual([200, 200]);
  expect(await models.Submission.countDocuments({ tenantId: A.tenant._id })).toBe(1);
});

test('another batch, another college, a dropped student and staff are refused (AC9)', async () => {
  const elsewhere = await assign(A, { sectionId: A.otherSection._id });
  const foreign = await assign(B);
  for (const a of [elsewhere, foreign, id(), 'not-an-id']) {
    expect((await handIn(a, link)).status).toBe(404);
  }
  const own = await assign();
  expect((await handIn(own, link, 'teacher')).status).toBe(403);
  expect((await handIn(own, { ...link, studentId: String(A.s2._id) })).status).toBe(400);

  // A classmate's hand-in is their own row: neither can see or change the other's.
  await handIn(own, { text: 'mine' });
  expect((await mine(classmate)).text).toBeNull();
  await handIn(own, { text: 'theirs' }, classmate);
  expect((await mine()).text).toBe('mine');

  await models.Enrollment.create({
    tenantId: A.tenant._id,
    studentId: A.s1._id,
    sectionId: A.section._id,
    status: 'dropped',
    enrolledBy: A.users.teacher._id,
  });
  expect((await handIn(own, link)).status).toBe(403);
});

test('bad content is refused', async () => {
  const a = await assign();
  for (const body of [
    {},
    { text: '   ' },
    { linkUrl: 'javascript:alert(1)' },
    { linkUrl: 'not a link' },
    { linkUrl: `https://x.test/${'a'.repeat(2000)}` },
    { text: 'a'.repeat(5001) },
  ]) {
    expect((await handIn(a, body)).status).toBe(400);
  }
});

test('late is the student’s own hand-in after the due day, for both sides', async () => {
  const a = await assign(A, { dueDate: day(-3) });
  await handIn(a, link);
  // Recorded by the trainer for offline work: not late.
  await review(a, {}, A.s2._id);
  expect((await mine()).late).toBe(true);
  const grid = (await call(A, 'get', `/training/assignments/${a._id}/submissions`, 'teacher')).body;
  const lateOf = (s) => grid.find((r) => r.student._id === String(s._id)).late;
  expect([lateOf(A.s1), lateOf(A.s2)]).toEqual([true, false]);
});

test('reopened work is not scored as missing', async () => {
  const a = await assign(A, { dueDate: day(-3) });
  const pct = async () =>
    (await call(A, 'get', '/me/progress', 'student')).body.summary.assignmentsPct;
  expect(await pct()).toBe(0);
  const { body } = await handIn(a, link);
  expect(await pct()).toBeNull();
  await review(a, body.handedInAt ? { handedInAt: body.handedInAt } : {});
  expect(await pct()).toBe(80);
  await review(a, { status: 'pending', score: undefined, handedInAt: body.handedInAt });
  expect(await pct()).toBeNull();
});

test('only a hand-in keeps its text as typed; everything else is still sanitised', () => {
  const clean = (path, body) => {
    const req = { path, body };
    sanitizeBody(req, {}, () => {});
    return req.body;
  };
  const code = 'if (a<b) { x() }';
  expect(clean('/me/assignments/1/submission', { text: code, linkUrl: code })).toEqual({
    text: code,
    linkUrl: 'if (a',
  });
  expect(clean('/me/roadmap/items/1', { text: code }).text).toBe('if (a');
});

test('currentTerm: in progress, else latest started, else next', () => {
  const t = (name, startDate, endDate) => ({ name, startDate, endDate });
  const past = t('past', '2026-01-01', '2026-03-31');
  const now = t('now', '2026-04-01', '2026-06-30');
  const next = t('next', '2026-08-01', '2026-10-31');
  const pick = (terms, today) => currentTerm(terms, today)?.name;
  expect(pick([next, now, past], '2026-06-30')).toBe('now');
  expect(pick([next, now, past], '2026-07-15')).toBe('now');
  expect(pick([next, past], '2026-07-15')).toBe('past');
  expect(pick([next], '2026-07-15')).toBe('next');
  expect(pick([], '2026-07-15')).toBeUndefined();
});
