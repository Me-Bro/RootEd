// TICKET-014 phase 1 (R39-R43): applications belong to a programme run, batch figures count only
// their own run, and staff and student see the same assignment score.
import { start, stop, makeCollege, call, models, day, id } from './catalystHarness.js';

const { termForApplication, up } = await import('../migrations/0015-placement-application-term.js');

let A;
let B;
let run2;
let employer;
beforeAll(async () => {
  await start();
  A = await makeCollege('pt-a');
  B = await makeCollege('pt-b');
  run2 = await models.Term.create({
    tenantId: A.tenant._id,
    academicYearId: A.year._id,
    name: 'Run 2',
    startDate: day(-5),
    endDate: day(90),
  });
  employer = await models.Employer.create({ tenantId: A.tenant._id, name: 'Acme' });
  // New applications need the student's agreement (phase 5).
  await models.Student.updateMany(
    { tenantId: A.tenant._id },
    { $set: { placementConsent: { granted: true, at: new Date() } } }
  );
});
afterAll(stop);

const apply = (over = {}) =>
  call(A, 'post', '/training/placements', 'teacher', {
    studentId: String(A.s1._id),
    employerId: String(employer._id),
    termId: String(A.term._id),
    role: 'Developer',
    ...over,
  });
const figures = async (term) => {
  const q = `sectionId=${A.section._id}&termId=${term._id}`;
  const [metrics, readiness] = await Promise.all([
    call(A, 'get', `/training/metrics?${q}`, 'principal'),
    call(A, 'get', `/training/readiness?${q}`, 'principal'),
  ]);
  return {
    applied: metrics.body.metrics.placement.applied,
    rows: readiness.body.rows,
  };
};

test('an application needs a run, and the run must be the college’s own', async () => {
  expect((await apply({ termId: undefined })).status).toBe(400);
  expect((await apply({ termId: String(B.term._id) })).status).toBe(404);
  const res = await apply();
  expect(res.status).toBe(201);
  expect(res.body.termId).toBe(String(A.term._id));
});

test('a student with applications in two runs counts only in the matching one (AC7)', async () => {
  const second = await apply({ role: 'Tester', termId: String(run2._id) });
  await call(A, 'patch', `/training/placements/${second.body._id}`, 'teacher', {
    stage: 'interviewed',
  });
  await apply({ studentId: String(A.s2._id), role: 'Tester' });

  const first = await figures(A.term);
  expect(first.applied).toBe(2);
  expect(first.rows.find((r) => r.student.firstName === 'Asha').placementStage).toBe('applied');
  const other = await figures(run2);
  expect(other.applied).toBe(1);
  expect(other.rows.find((r) => r.student.firstName === 'Asha').placementStage).toBe('interviewed');
});

test('an application with no run is listed, in no report, until a trainer assigns one', async () => {
  const old = await models.PlacementApplication.create({
    tenantId: A.tenant._id,
    studentId: A.s2._id,
    employerId: employer._id,
    role: 'Legacy',
  });
  const list = await call(A, 'get', `/training/placements?sectionId=${A.section._id}`, 'principal');
  expect(list.body.find((a) => a.role === 'Legacy')).toBeDefined();
  expect((await figures(run2)).applied).toBe(1);

  const url = `/training/placements/${old._id}/term`;
  const body = { termId: String(run2._id) };
  expect((await call(A, 'put', url, 'principal', body)).status).toBe(403);
  expect((await call(B, 'put', url, 'teacher', { termId: String(B.term._id) })).status).toBe(404);
  const foreign = { termId: String(B.term._id) };
  expect((await call(A, 'put', url, 'teacher', foreign)).status).toBe(404);
  expect((await call(A, 'put', url, 'teacher', body)).status).toBe(200);
  expect((await figures(run2)).applied).toBe(2);
});

test('staff and student read the same score: 8 of 20 = 40% (AC5)', async () => {
  const make = (title, due) =>
    models.Assignment.create({
      tenantId: A.tenant._id,
      sectionId: A.section._id,
      subjectId: A.subject._id,
      termId: A.term._id,
      title,
      dueDate: day(due),
      maxScore: 10,
    });
  const reviewed = await make('reviewed', -10);
  const waiting = await make('waiting', -10);
  await make('future', 10);
  await make('missed', -10);
  const own = { tenantId: A.tenant._id, studentId: A.s1._id };
  await models.Submission.create([
    { ...own, assignmentId: reviewed._id, status: 'reviewed', score: 8 },
    { ...own, assignmentId: waiting._id, status: 'submitted', feedback: 'private draft' },
  ]);

  const { rows } = await figures(A.term);
  expect(rows.find((r) => r.student.firstName === 'Asha').assignmentsPct).toBe(40);
  const mine = await call(A, 'get', `/me/progress?termId=${A.term._id}`, 'student');
  expect(mine.body.summary.assignmentsPct).toBe(40);
  expect(JSON.stringify(mine.body)).not.toContain('private draft');
});

describe('migration 0015', () => {
  const t = (name, from, to) => ({ _id: name, startDate: new Date(from), endDate: new Date(to) });
  const spring = t('spring', '2026-01-01', '2026-04-30');
  const autumn = t('autumn', '2026-08-01', '2026-11-30');
  const pick = (when, terms) => termForApplication(new Date(when), terms, 'Asia/Kolkata')?._id;

  test('picks the latest run begun by then, even after it ended', () => {
    expect(pick('2026-02-01', [autumn, spring])).toBe('spring');
    expect(pick('2026-06-01', [autumn, spring])).toBe('spring');
    expect(pick('2026-12-20', [autumn, spring])).toBe('autumn');
  });

  test('leaves it unset before any run, with no date, or when two runs overlap', () => {
    expect(pick('2025-12-01', [spring])).toBeUndefined();
    expect(termForApplication(undefined, [spring], 'Asia/Kolkata')).toBeNull();
    const parallel = t('parallel', '2026-08-15', '2026-12-15');
    expect(pick('2026-09-01', [autumn, parallel])).toBeUndefined();
  });

  test('reads the applied day in the college’s timezone', () => {
    // 20:00 UTC on 31 July is already 1 August in India.
    expect(pick('2026-07-31T20:00:00Z', [spring, autumn])).toBe('autumn');
  });

  test('fills only applications without a run, per college, and can be repeated', async () => {
    const make = (c, appliedAt, extra = {}) =>
      models.PlacementApplication.create({
        tenantId: c.tenant._id,
        studentId: c.s2._id,
        employerId: id(),
        role: 'Migrated',
        appliedAt,
        ...extra,
      });
    const kept = await make(A, day(-30), { termId: run2._id });
    const filled = await make(A, day(-30));
    const other = await make(B, day(-30));
    const early = await make(B, day(-100));
    await up();
    await up();
    const termOf = async (doc) =>
      (await models.PlacementApplication.findOne({ _id: doc._id, tenantId: doc.tenantId }).lean())
        .termId;
    expect(String(await termOf(kept))).toBe(String(run2._id));
    expect(String(await termOf(filled))).toBe(String(A.term._id));
    expect(String(await termOf(other))).toBe(String(B.term._id));
    expect(await termOf(early)).toBeUndefined();
  });
});
