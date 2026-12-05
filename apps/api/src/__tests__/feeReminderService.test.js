// The fee reminder run against an in-memory Mongo: one reminder per assignment/kind/day,
// a rerun the same day sends nothing, the alert switch stops it, and the centre's own
// clock decides when the hourly run sends.
import { jest } from '@jest/globals';

const keys = new Map();
jest.unstable_mockModule('../config/redis.js', () => ({
  redis: {
    get: jest.fn(async () => null),
    setex: jest.fn(async () => 'OK'),
    set: jest.fn(async (key, _v, _ex, _ttl, nx) => {
      if (nx === 'NX' && keys.has(key)) return null;
      keys.set(key, '1');
      return 'OK';
    }),
    del: jest.fn(async (key) => (keys.delete(key) ? 1 : 0)),
    scan: jest.fn(async () => ['0', []]),
    disconnect: jest.fn(),
  },
  connectRedis: jest.fn(async () => {}),
}));
const sendEmail = jest.fn(async () => ({ messageId: 'm' }));
jest.unstable_mockModule('../services/email.service.js', () => ({
  sendEmail,
  queueEmail: jest.fn(), // imported by the alert seam the reminders now go through
  escapeHtml: (v) => String(v ?? ''),
}));
jest.unstable_mockModule('bullmq', () => ({
  Queue: class {
    add() {}
    on() {}
    close() {}
  },
  Worker: class {},
}));
jest.unstable_mockModule('../services/storage.service.js', () => ({
  uploadBuffer: jest.fn(async () => undefined),
  getObjectBuffer: jest.fn(async () => null),
  getSignedUrl: jest.fn(async () => 'x'),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { Tenant } = await import('../models/Tenant.js');
const { Student } = await import('../models/Student.js');
const { User } = await import('../models/User.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { FeeAssignment } = await import('../models/FeeAssignment.js');
const { FeeStructure } = await import('../models/FeeStructure.js');
const { Notification } = await import('../models/Notification.js');
const { remindTenant, runFeeReminders } = await import('../services/feeReminder.service.js');
const { dayStringInTz, addDaysToDayString } = await import('../utils/dayKey.js');

let mongod;
let n = 0;
const NOW = new Date('2026-03-10T04:00:00Z'); // 09:30 in Kolkata
const todayKolkata = dayStringInTz(NOW, 'Asia/Kolkata');
const date = (s) => new Date(`${s}T00:00:00Z`);

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(() => {
  keys.clear();
  sendEmail.mockClear();
});

async function centre({ settings, orgType = 'coaching_tuition_center', timezone } = {}) {
  n += 1;
  const tenant = await Tenant.create({
    name: `Centre ${n}`,
    subdomain: `rem-${n}`,
    orgType,
    ...(timezone ? { timezone } : {}),
    ...(settings ? { settings } : {}),
  });
  const year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
  return { tenant: tenant.toObject(), year };
}

async function learner(c, { dueInDays, email = 'parent@example.com', withLogin = false, status }) {
  n += 1;
  let userId;
  if (withLogin) {
    userId = (
      await User.create({
        email: `learner${n}@rem.test`,
        username: `rem-${n}`,
        usernameLower: `rem-${n}`,
        passwordHash: 'x'.repeat(20),
        emailVerified: true,
        status: 'active',
      })
    )._id;
  }
  const student = await Student.create({
    tenantId: c.tenant._id,
    admissionNo: `R-${n}`,
    firstName: 'Asha',
    lastName: `R${n}`,
    userId,
    ...(status ? { status } : {}),
    parentContacts: email ? [{ name: 'P', email }] : [],
  });
  const structure = await FeeStructure.create({
    tenantId: c.tenant._id,
    name: `Course ${n}`,
    academicYearId: c.year._id,
    components: [{ label: 'Course', amount: 9000 }],
  });
  const due = addDaysToDayString(todayKolkata, dueInDays);
  const assignment = await FeeAssignment.create({
    tenantId: c.tenant._id,
    studentId: student._id,
    feeStructureId: structure._id,
    academicYearId: c.year._id,
    totalAmount: 9000,
    dueDate: date(due),
    installments: [{ label: 'I', amount: 9000, dueDate: date(due) }],
  });
  return { student, assignment };
}

test('an installment due in 3 days sends one email and one notice; a rerun the same day sends none (AC7)', async () => {
  const c = await centre();
  const { student } = await learner(c, { dueInDays: 3, withLogin: true });

  const first = await remindTenant(c.tenant, { now: NOW });
  expect(first).toMatchObject({ selected: 1, sent: 1 });
  expect(sendEmail).toHaveBeenCalledTimes(2); // the parent and the learner's own login
  expect(sendEmail.mock.calls.map(([m]) => m.to).sort()).toEqual([
    expect.stringMatching(/learner\d+@rem\.test/),
    'parent@example.com',
  ]);
  expect(sendEmail.mock.calls[0][0]).toMatchObject({ kind: 'fee-reminder' });
  expect(sendEmail.mock.calls[0][0].html).toContain(c.tenant.name);
  expect(
    await Notification.countDocuments({ tenantId: c.tenant._id, userId: student.userId })
  ).toBe(1);

  sendEmail.mockClear();
  const again = await remindTenant(c.tenant, { now: NOW });
  expect(again).toMatchObject({ selected: 1, sent: 0, duplicate: 1 });
  expect(sendEmail).not.toHaveBeenCalled();
});

test('with the fee alert switched off nothing is sent', async () => {
  const c = await centre({ settings: { centre: { alerts: { fee: false } } } });
  await learner(c, { dueInDays: 3 });
  expect(await remindTenant(c.tenant, { now: NOW })).toMatchObject({ selected: 0, sent: 0 });
  expect(sendEmail).not.toHaveBeenCalled();
});

test('a school or a withdrawn learner gets nothing', async () => {
  const school = await centre({ orgType: 'school' });
  await learner(school, { dueInDays: 3 });
  expect((await remindTenant(school.tenant, { now: NOW })).sent).toBe(0);

  const c = await centre();
  await learner(c, { dueInDays: 3, status: 'withdrawn' });
  expect((await remindTenant(c.tenant, { now: NOW })).sent).toBe(0);
  expect(sendEmail).not.toHaveBeenCalled();
});

test('a learner with nobody to tell is counted, not claimed', async () => {
  const c = await centre();
  await learner(c, { dueInDays: 3, email: null });
  const counts = await remindTenant(c.tenant, { now: NOW });
  expect(counts).toMatchObject({ selected: 1, sent: 0, noRecipient: 1 });
  expect(keys.size).toBe(0);
});

test('the per-run cap leaves the rest for the next run and says so', async () => {
  const c = await centre();
  await learner(c, { dueInDays: 3 });
  await learner(c, { dueInDays: 3 });
  const counts = await remindTenant(c.tenant, { now: NOW, limit: 1 });
  expect(counts).toMatchObject({ selected: 2, sent: 1, capped: 1 });
});

test('a send that reached nobody never throws, is counted failed, and the next tick retries it', async () => {
  const c = await centre();
  await learner(c, { dueInDays: 3 });
  sendEmail.mockRejectedValueOnce(new Error('provider down'));
  await expect(remindTenant(c.tenant, { now: NOW })).resolves.toMatchObject({
    sent: 0,
    failed: 1,
  });
  // The day key was given back: the provider is up again, the same day's reminder goes out.
  await expect(remindTenant(c.tenant, { now: NOW })).resolves.toMatchObject({
    sent: 1,
    failed: 0,
    duplicate: 0,
  });
  // And once sent it is recorded: no third send.
  await expect(remindTenant(c.tenant, { now: NOW })).resolves.toMatchObject({
    sent: 0,
    duplicate: 1,
  });
});

test('a run of many reminders looks recipients up once, not once per learner', async () => {
  const c = await centre();
  for (let i = 0; i < 10; i += 1) await learner(c, { dueInDays: 3, withLogin: true });
  const byId = jest.spyOn(User, 'findById');
  const many = jest.spyOn(User, 'find');
  const out = await remindTenant(c.tenant, { now: NOW });
  expect(out).toMatchObject({ selected: 10, sent: 10 });
  expect(byId).not.toHaveBeenCalled();
  expect(many).toHaveBeenCalledTimes(2); // every login, then the bounce flags
  byId.mockRestore();
  many.mockRestore();
});

test('the hourly run sends only for centres whose own clock says 09:00', async () => {
  const kolkata = await centre({ timezone: 'Asia/Kolkata' });
  const newYork = await centre({ timezone: 'America/New_York' });
  await learner(kolkata, { dueInDays: 3 });
  await learner(newYork, { dueInDays: 3 });
  // 03:30Z is 09:00 in Kolkata, but 23:30 the day before in New York: only Kolkata sends.
  const ninthKolkata = new Date('2026-03-10T03:30:00Z');
  const first = await runFeeReminders(ninthKolkata);
  expect(first.sent).toBeGreaterThanOrEqual(1);
  const recipients = sendEmail.mock.calls.length;
  keys.clear();
  sendEmail.mockClear();
  await runFeeReminders(new Date('2026-03-10T05:00:00Z')); // 10:30 Kolkata, 01:00 New York
  expect(sendEmail).not.toHaveBeenCalled();
  expect(recipients).toBeGreaterThanOrEqual(1);
});

test('a learner whose parents opted out of alerts is counted, not claimed or mailed', async () => {
  const c = await centre();
  const { student } = await learner(c, { dueInDays: 3 });
  await Student.updateOne({ tenantId: c.tenant._id, _id: student._id }, { alertsOptOut: true });
  const counts = await remindTenant(c.tenant, { now: NOW });
  expect(counts).toMatchObject({ selected: 1, sent: 0, noRecipient: 1 });
  expect(sendEmail).not.toHaveBeenCalled();
  expect(keys.size).toBe(0);
});
