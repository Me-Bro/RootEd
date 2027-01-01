import {
  start,
  stop,
  makeCollege,
  addStudent,
  call,
  models,
  auditLog,
  id,
} from './catalystHarness.js';

let A;
let B;
beforeAll(async () => {
  await start();
  A = await makeCollege('alpha');
  B = await makeCollege('beta');
}, 60_000);
afterAll(stop);
beforeEach(async () => {
  auditLog.mockClear();
  await models.Grade.deleteMany({}, { _bypassTenantScope: true });
  await models.GradeLock.deleteMany({}, { _bypassTenantScope: true });
});

const scope = (over = {}) => ({
  sectionId: String(A.section._id),
  subjectId: String(A.subject._id),
  termId: String(A.term._id),
  assessmentType: 'final',
  ...over,
});
async function mark(student = A.s1) {
  const res = await call(A, 'post', '/academic/grades', 'teacher', {
    grades: [
      {
        ...scope(),
        studentId: String(student._id),
        academicYearId: String(A.year._id),
        score: 40,
      },
    ],
  });
  expect(res.status).toBe(200);
  return models.Grade.findOne({ tenantId: A.tenant._id, studentId: student._id }).lean();
}
const remove = (gradeId, who = 'teacher', college = A) =>
  call(college, 'delete', `/academic/grades/${gradeId}`, who);

test('a mark can be removed, and the removal is audited', async () => {
  const grade = await mark();
  expect((await remove(grade._id)).status).toBe(204);
  expect(await models.Grade.countDocuments({ tenantId: A.tenant._id })).toBe(0);
  expect(auditLog).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: 'grades.delete',
      before: expect.objectContaining({ score: 40 }),
    })
  );
  expect((await remove(grade._id)).status).toBe(404);
});

test('a published mark is not removed, even after the student moved batch', async () => {
  const mover = await addStudent(A, A.section, 'Mover');
  const grade = await mark(mover);
  await call(A, 'post', '/academic/grades/lock', 'teacher', scope());
  await models.Student.updateOne(
    { _id: mover._id, tenantId: A.tenant._id },
    { $set: { sectionId: A.otherSection._id } }
  );
  expect((await remove(grade._id)).status).toBe(409);
  await call(A, 'post', '/academic/grades/unlock', 'teacher', scope());
  expect((await remove(grade._id)).status).toBe(204);
});

test('another college, a bad id and a role that only reads are refused', async () => {
  const grade = await mark();
  expect((await remove(grade._id, 'teacher', B)).status).toBe(404);
  expect((await remove(id())).status).toBe(404);
  expect((await remove('not-an-id')).status).toBe(404);
  expect((await remove(grade._id, 'principal')).status).toBe(403);
  expect((await remove(grade._id, 'student')).status).toBe(403);
  expect(await models.Grade.countDocuments({ tenantId: A.tenant._id })).toBe(1);
});

test('a student sees a mark only while it is published (AC3)', async () => {
  await mark();
  const seen = async () => (await call(A, 'get', '/me/progress', 'student')).body.grades.length;
  expect(await seen()).toBe(0);
  await call(A, 'post', '/academic/grades/lock', 'principal', scope());
  expect(await seen()).toBe(1);
  await call(A, 'post', '/academic/grades/unlock', 'principal', scope());
  expect(await seen()).toBe(0);
});
