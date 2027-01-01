// TICKET-014 phase 0 (R4, R5, R14, R23): no write accepts another college's ids, no PATCH
// writes a field it should not, and a published mark cannot be changed through another section.
import { start, stop, makeCollege, call, models, dayString, id } from './catalystHarness.js';

let A;
let B;
beforeAll(async () => {
  await start();
  A = await makeCollege('ref-a');
  B = await makeCollege('ref-b');
});
afterAll(stop);

const markOf = (over = {}) => ({
  studentId: String(A.s1._id),
  sectionId: String(A.section._id),
  subjectId: String(A.subject._id),
  termId: String(A.term._id),
  academicYearId: String(A.year._id),
  assessmentType: 'baseline',
  score: 40,
  ...over,
});
const saveMarks = (...grades) => call(A, 'post', '/academic/grades', 'teacher', { grades });
const scopeOf = (over = {}) => ({
  sectionId: String(A.section._id),
  subjectId: String(A.subject._id),
  termId: String(A.term._id),
  assessmentType: 'baseline',
  ...over,
});
const countAll = () => models.Grade.countDocuments({ tenantId: A.tenant._id });

test('a section cannot be created under another college’s class, or a made-up one', async () => {
  for (const classId of [String(B.klass._id), id(), 'nope']) {
    const res = await call(A, 'post', '/academic/sections', 'tenant_admin', { classId, name: 'X' });
    expect(res.status).toBe(404);
  }
  const ok = await call(A, 'post', '/academic/sections', 'tenant_admin', {
    classId: String(A.klass._id),
    name: 'C',
  });
  expect(ok.status).toBe(201);
});

test('PATCH section and term ignore tenantId and classId but still save real fields (AC11)', async () => {
  const body = { name: 'B2', tenantId: String(B.tenant._id), classId: String(B.klass._id) };
  const url = `/academic/sections/${A.otherSection._id}`;
  expect((await call(A, 'patch', url, 'tenant_admin', body)).status).toBe(200);
  const section = await models.Section.findOne({
    _id: A.otherSection._id,
    tenantId: A.tenant._id,
  }).lean();
  expect(section.name).toBe('B2');
  expect(String(section.classId)).toBe(String(A.klass._id));

  const termUrl = `/academic/terms/${A.term._id}`;
  const res = await call(A, 'patch', termUrl, 'tenant_admin', {
    name: 'Run 1b',
    tenantId: String(B.tenant._id),
  });
  expect(res.status).toBe(200);
  const term = await models.Term.findOne({ _id: A.term._id, tenantId: A.tenant._id }).lean();
  expect(term.name).toBe('Run 1b');
  expect(term.startDate).toEqual(A.term.startDate); // a field left out is untouched
  const foreignYear = { academicYearId: String(B.year._id) };
  expect((await call(A, 'patch', termUrl, 'tenant_admin', foreignYear)).status).toBe(404);
});

test('attendance refuses a section, subject or student of another college', async () => {
  const body = (over = {}) => ({
    date: dayString(-1),
    sectionId: String(A.section._id),
    records: [{ entityId: String(A.s1._id), status: 'present' }],
    ...over,
  });
  const mark = (over) => call(A, 'post', '/academic/attendance', 'teacher', body(over));
  for (const over of [
    { sectionId: String(B.section._id) },
    { subjectId: String(B.subject._id) },
    { records: [...body().records, { entityId: String(B.s1._id), status: 'absent' }] },
  ]) {
    expect((await mark(over)).status).toBe(404);
  }
  expect(await models.AttendanceRecord.countDocuments({ tenantId: A.tenant._id })).toBe(0);
  expect((await mark()).status).toBe(200);
});

test('grades refuse every kind of foreign id, and write nothing', async () => {
  for (const over of [
    { studentId: String(B.s1._id) },
    { sectionId: String(B.section._id) },
    { subjectId: String(B.subject._id) },
    { termId: String(B.term._id) },
    { academicYearId: String(B.year._id) },
  ]) {
    expect((await saveMarks(markOf(), markOf(over))).status).toBe(404);
  }
  expect(await countAll()).toBe(0);
  const lock = await call(
    A,
    'post',
    '/academic/grades/lock',
    'teacher',
    scopeOf({ sectionId: String(B.section._id) })
  );
  expect(lock.status).toBe(404);
});

test('a grade import refuses another college’s section', async () => {
  const res = await call(A, 'post', '/academic/grades/import', 'teacher')
    .field('sectionId', String(B.section._id))
    .field('subjectId', String(A.subject._id))
    .field('termId', String(A.term._id))
    .field('academicYearId', String(A.year._id))
    .attach('file', Buffer.from(`admissionNo,score\n${A.s1.admissionNo},50\n`), 'marks.csv');
  expect(res.status).toBe(404);
  expect(await countAll()).toBe(0);
});

test('a published mark cannot be overwritten by sending another section', async () => {
  expect((await saveMarks(markOf())).status).toBe(200);
  expect((await call(A, 'post', '/academic/grades/lock', 'teacher', scopeOf())).status).toBe(200);

  expect((await saveMarks(markOf({ score: 99 }))).status).toBe(409);
  const sneaky = await saveMarks(markOf({ score: 99, sectionId: String(A.otherSection._id) }));
  expect(sneaky.status).toBe(409);
  const stored = await models.Grade.findOne({ tenantId: A.tenant._id, studentId: A.s1._id }).lean();
  expect(stored.score).toBe(40);
  expect(String(stored.sectionId)).toBe(String(A.section._id));

  // A student with no mark yet, in a section that is not published, is unaffected.
  const other = markOf({
    studentId: String(A.s2._id),
    sectionId: String(A.otherSection._id),
  });
  expect((await saveMarks(other)).status).toBe(200);
});

test('batch names are trimmed and required, and a duplicate gets a clear message', async () => {
  const add = (name) =>
    call(A, 'post', '/academic/sections', 'tenant_admin', { classId: String(A.klass._id), name });
  const made = await add('  Morning ');
  expect(made.status).toBe(201);
  expect(made.body.name).toBe('Morning');
  const again = await add('Morning');
  expect(again.status).toBe(409);
  expect(again.body.error).toMatch(/name is already in use/);
  const renamed = await call(A, 'patch', `/academic/sections/${A.section._id}`, 'tenant_admin', {
    name: 'Morning',
  });
  expect(renamed.status).toBe(409);
  expect((await add('   ')).status).toBe(400);
  expect((await add('x'.repeat(101))).status).toBe(400);
});
