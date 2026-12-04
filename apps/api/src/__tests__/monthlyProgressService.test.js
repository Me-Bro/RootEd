// TICKET-012 phase 5 (R40): the monthly progress run for tuition centres, against an in-memory
// Mongo. Once a month per learner, at the centre's own 09:00 on the 1st, for the month that
// just ended; off unless switched on; tuition profile only; nothing for a month with nothing
// measured; and each note holds only that learner's own figures.
import { jest } from '@jest/globals';

const sendEmail = jest.fn(async () => ({ messageId: 'm' }));
jest.unstable_mockModule('../services/email.service.js', () => ({
  sendEmail,
  queueEmail: jest.fn(),
  escapeHtml: (v) => String(v ?? ''),
}));
jest.unstable_mockModule('../services/emailLog.service.js', () => ({
  emailsLeftToday: jest.fn(async () => Infinity),
  recordSkippedEmail: jest.fn(),
  getEmailStats: jest.fn(),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { Tenant } = await import('../models/Tenant.js');
const { Student } = await import('../models/Student.js');
const { AttendanceRecord } = await import('../models/AttendanceRecord.js');
const { Test } = await import('../models/Test.js');
const { TestResult } = await import('../models/TestResult.js');
const { AlertLog } = await import('../models/AlertLog.js');
const { runMonthlyProgress } = await import('../services/alerts/monthlyProgress.service.js');

let mongod;
let n = 0;
const FIRST = new Date('2026-03-01T04:00:00Z'); // 09:30 on 1 March in Kolkata
const day = (s) => new Date(`${s}T00:00:00Z`);

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await AlertLog.syncIndexes();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(async () => {
  sendEmail.mockClear();
  // Each test sees only its own centres; the other collections are tenant-keyed.
  await Tenant.deleteMany({});
});

async function centre(centreSettings = { profile: 'tuition', alerts: { progress: true } }, extra) {
  n += 1;
  const tenant = await Tenant.create({
    name: `Tuition ${n}`,
    subdomain: `prog-${n}`,
    orgType: 'coaching_tuition_center',
    settings: { centre: centreSettings },
    ...extra,
  });
  return tenant.toObject();
}

async function learner(tenant, name, extra = {}) {
  n += 1;
  return Student.create({
    tenantId: tenant._id,
    admissionNo: `P-${n}`,
    firstName: name,
    lastName: 'L',
    parentContacts: [{ name: 'P', email: `${name.toLowerCase()}@parent.test` }],
    ...extra,
  });
}

const lecture = (tenant, student, date, status) =>
  AttendanceRecord.create({
    tenantId: tenant._id,
    date: day(date),
    entityType: 'student',
    entityId: student._id,
    markedBy: new mongoose.Types.ObjectId(),
    subjectId: new mongoose.Types.ObjectId(),
    sectionId: new mongoose.Types.ObjectId(),
    status,
  });

async function publishedTest(tenant, title, date, results) {
  const test = await Test.create({
    tenantId: tenant._id,
    sectionId: new mongoose.Types.ObjectId(),
    title,
    date: day(date),
    status: 'published',
    publishedAt: new Date(),
    sections: [{ key: 's1', name: 'All', maxMarks: 25 }],
  });
  for (const [student, total, remark] of results) {
    await TestResult.create({
      tenantId: tenant._id,
      testId: test._id,
      studentId: student._id,
      sectionId: test.sectionId,
      marks: [{ sectionKey: 's1', marks: total }],
      total,
      remark,
    });
  }
  return test;
}

test('one note per learner for the month that ended, with own attendance, latest test and remark', async () => {
  const t = await centre();
  const tara = await learner(t, 'Tara');
  const tej = await learner(t, 'Tej');
  await lecture(t, tara, '2026-02-02', 'present');
  await lecture(t, tara, '2026-02-03', 'absent');
  await lecture(t, tej, '2026-02-02', 'present');
  await publishedTest(t, 'Unit 4', '2026-02-20', [
    [tara, 18, 'Revise fractions'],
    [tej, 24, 'Excellent'],
  ]);

  const totals = await runMonthlyProgress(FIRST);
  expect(totals.sent).toBe(2);
  expect(sendEmail).toHaveBeenCalledTimes(2);
  const mail = (to) => sendEmail.mock.calls.map(([m]) => m).find((m) => m.to === to);
  const taraMail = mail('tara@parent.test');
  expect(taraMail.kind).toBe('alert-progress');
  expect(taraMail.html).toContain('2026-02');
  expect(taraMail.html).toContain('50%');
  expect(taraMail.html).toContain('18 / 25');
  expect(taraMail.html).toContain('Revise fractions');
  // nothing of Tej's reaches Tara's parents
  expect(taraMail.html).not.toContain('Tej');
  expect(taraMail.html).not.toContain('Excellent');
  expect(taraMail.html).not.toContain('24');
  expect(mail('tej@parent.test').html).toContain('100%');
});

test('running again the same month sends nothing (once a month per learner)', async () => {
  const t = await centre();
  const tara = await learner(t, 'Tara');
  await lecture(t, tara, '2026-02-02', 'present');
  expect((await runMonthlyProgress(FIRST)).sent).toBe(1);
  sendEmail.mockClear();
  expect((await runMonthlyProgress(new Date('2026-03-01T04:20:00Z'))).sent).toBe(0);
  expect(sendEmail).not.toHaveBeenCalled();
  // next month is a new note
  await lecture(t, tara, '2026-03-02', 'present');
  expect((await runMonthlyProgress(new Date('2026-04-01T04:00:00Z'))).sent).toBe(1);
});

test('off by default, and never for the coaching profile', async () => {
  const off = await centre({ profile: 'tuition' });
  await lecture(off, await learner(off, 'Off'), '2026-02-02', 'present');
  const coaching = await centre({ profile: 'coaching', alerts: { progress: true } });
  await lecture(coaching, await learner(coaching, 'Coach'), '2026-02-02', 'present');
  const switchedOff = await centre({ profile: 'tuition', alerts: { progress: false } });
  await lecture(switchedOff, await learner(switchedOff, 'Sw'), '2026-02-02', 'present');
  expect((await runMonthlyProgress(FIRST)).sent).toBe(0);
});

test('only on the 1st at 09:00 centre time', async () => {
  const t = await centre();
  await lecture(t, await learner(t, 'Tara'), '2026-02-02', 'present');
  // 10:30 Kolkata on the 1st, and 09:30 on the 2nd
  expect((await runMonthlyProgress(new Date('2026-03-01T05:00:00Z'))).sent).toBe(0);
  expect((await runMonthlyProgress(new Date('2026-03-02T04:00:00Z'))).sent).toBe(0);
  expect((await runMonthlyProgress(FIRST)).sent).toBe(1);
});

test('a month with nothing measured, an opted-out learner and a withdrawn learner get no note', async () => {
  const t = await centre();
  await learner(t, 'Quiet'); // no lectures, no tests
  const optedOut = await learner(t, 'Opt', { alertsOptOut: true });
  await lecture(t, optedOut, '2026-02-02', 'present');
  const gone = await learner(t, 'Gone', { status: 'withdrawn' });
  await lecture(t, gone, '2026-02-02', 'present');
  expect((await runMonthlyProgress(FIRST)).sent).toBe(0);
  expect(sendEmail).not.toHaveBeenCalled();
});

test('a draft test is not reported, and records of another month are ignored', async () => {
  const t = await centre();
  const tara = await learner(t, 'Tara');
  await lecture(t, tara, '2026-02-02', 'present');
  await lecture(t, tara, '2026-01-30', 'absent');
  await lecture(t, tara, '2026-03-01', 'absent');
  const draft = await publishedTest(t, 'Draft test', '2026-02-10', [[tara, 5, 'secret']]);
  await Test.updateOne({ tenantId: t._id, _id: draft._id }, { status: 'draft' });
  await runMonthlyProgress(FIRST);
  const html = sendEmail.mock.calls[0][0].html;
  expect(html).toContain('100%');
  expect(html).not.toContain('Draft test');
  expect(html).not.toContain('secret');
});

test('one centre failing does not stop the others', async () => {
  const bad = await centre(
    { profile: 'tuition', alerts: { progress: true } },
    { timezone: 'Not/AZone' }
  );
  const good = await centre();
  await lecture(good, await learner(good, 'Tara'), '2026-02-02', 'present');
  await expect(runMonthlyProgress(FIRST)).resolves.toMatchObject({ sent: 1 });
  expect(bad).toBeTruthy();
});
