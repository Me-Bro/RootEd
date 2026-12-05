// TICKET-012 phase 5: the alert seam. Email and in-app both written, a failing channel or a
// failing queue never throws (EH6), the daily email limit records `skipped` instead of
// dropping silently (R39), and one dedupe key sends once. Against an in-memory Mongo with the
// mail provider and the queue faked.
import { jest } from '@jest/globals';

const sendEmail = jest.fn(async () => ({ messageId: 'm' }));
const queueEmail = jest.fn(async () => undefined);
jest.unstable_mockModule('../services/email.service.js', () => ({
  sendEmail,
  queueEmail,
  escapeHtml: (v) => String(v ?? ''),
}));
const emailsLeftToday = jest.fn(async () => Infinity);
const recordSkippedEmail = jest.fn();
jest.unstable_mockModule('../services/emailLog.service.js', () => ({
  emailsLeftToday,
  recordSkippedEmail,
  getEmailStats: jest.fn(),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { Tenant } = await import('../models/Tenant.js');
const { Student } = await import('../models/Student.js');
const { User } = await import('../models/User.js');
const { Notification } = await import('../models/Notification.js');
const { AlertLog } = await import('../models/AlertLog.js');
const { sendAlert, enqueueAlert, prefetchRecipients } = await import('../services/alerts/index.js');

let mongod;
let n = 0;
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await AlertLog.syncIndexes();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(() => {
  sendEmail.mockReset().mockResolvedValue({ messageId: 'm' });
  queueEmail.mockReset().mockResolvedValue(undefined);
  emailsLeftToday.mockReset().mockResolvedValue(Infinity);
  recordSkippedEmail.mockReset();
});

async function centre(settings) {
  n += 1;
  const tenant = await Tenant.create({
    name: `Alert Centre ${n}`,
    subdomain: `alert-${n}`,
    orgType: 'coaching_tuition_center',
    ...(settings ? { settings: { centre: settings } } : {}),
  });
  return tenant.toObject();
}

async function learner(tenant, { emails = ['mum@example.com'], withLogin = true, ...extra } = {}) {
  n += 1;
  let userId;
  if (withLogin) {
    userId = (
      await User.create({
        email: `learner${n}@alert.test`,
        username: `alert-${n}`,
        usernameLower: `alert-${n}`,
        passwordHash: 'x'.repeat(20),
        emailVerified: true,
        status: 'active',
      })
    )._id;
  }
  return Student.create({
    tenantId: tenant._id,
    admissionNo: `A-${n}`,
    firstName: 'Asha',
    lastName: `L${n}`,
    userId,
    parentContacts: emails.map((email) => ({ name: 'P', email })),
    ...extra,
  });
}

const absence = (extra = {}) => ({
  kind: 'absence',
  payload: { date: '2026-03-02', startTime: '10:00', subjectName: 'Physics' },
  ...extra,
});

describe('sendAlert', () => {
  test('writes the email and the in-app notice', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const out = await sendAlert({ tenant, student, ...absence() });
    expect(out.status).toBe('sent');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({
      kind: 'alert-absence',
      to: 'mum@example.com',
    });
    expect(sendEmail.mock.calls[0][0].html).toContain(tenant.name);
    const notices = await Notification.find({ tenantId: tenant._id, userId: student.userId });
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe('Absent from class');
  });

  test('loads the tenant and learner when only ids are given (the queue path)', async () => {
    const tenant = await centre();
    const student = await learner(tenant, { withLogin: false });
    const out = await sendAlert({ tenantId: tenant._id, studentId: student._id, ...absence() });
    expect(out.status).toBe('sent');
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  test('a channel that throws never fails the call and the other channel still runs (EH6)', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const ran = jest.fn();
    const adapters = [
      {
        name: 'broken',
        deliver: async () => {
          throw new Error('provider down');
        },
      },
      { name: 'other', deliver: async () => ran() },
    ];
    await expect(sendAlert({ tenant, student, ...absence() }, { adapters })).resolves.toMatchObject(
      { status: 'sent' }
    );
    expect(ran).toHaveBeenCalledTimes(1);
  });

  test('a failing mail provider never throws', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    sendEmail.mockRejectedValue(new Error('smtp down'));
    await expect(sendAlert({ tenant, student, ...absence() })).resolves.toMatchObject({
      status: 'sent',
      email: { sent: 0, failed: 1, skipped: 0 },
    });
    // the in-app notice still landed
    expect(await Notification.countDocuments({ tenantId: tenant._id })).toBeGreaterThanOrEqual(1);
  });

  test('over the daily limit nothing is sent and each address is recorded skipped (R39)', async () => {
    const tenant = await centre();
    const student = await learner(tenant, { emails: ['a@example.com', 'b@example.com'] });
    emailsLeftToday.mockResolvedValue(0);
    const out = await sendAlert({ tenant, student, ...absence() });
    expect(out.email).toEqual({ sent: 0, failed: 0, skipped: 2 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(recordSkippedEmail).toHaveBeenCalledTimes(2);
    expect(recordSkippedEmail.mock.calls[0][0]).toMatchObject({
      kind: 'alert-absence',
      to: 'a@example.com',
      reason: 'daily_limit',
    });
  });

  test('the limit can run out half way through a learner', async () => {
    const tenant = await centre();
    const student = await learner(tenant, { emails: ['a@example.com', 'b@example.com'] });
    emailsLeftToday.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const out = await sendAlert({ tenant, student, ...absence() });
    expect(out.email).toEqual({ sent: 1, failed: 0, skipped: 1 });
  });

  test('a limit we cannot read is not a reason to drop the alert', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    emailsLeftToday.mockRejectedValue(new Error('monitoring db down'));
    const out = await sendAlert({ tenant, student, ...absence() });
    expect(out.email.sent).toBe(1);
  });

  test('one dedupe key sends once; the second call sends nothing', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const args = { tenant, student, ...absence(), dedupeKey: `absence:s1:${student._id}` };
    expect((await sendAlert(args)).status).toBe('sent');
    sendEmail.mockClear();
    expect((await sendAlert(args)).status).toBe('duplicate');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  test('the same key in two tenants is two alerts', async () => {
    const a = await centre();
    const b = await centre();
    const sa = await learner(a);
    const sb = await learner(b);
    expect((await sendAlert({ tenant: a, student: sa, ...absence(), dedupeKey: 'k' })).status).toBe(
      'sent'
    );
    expect((await sendAlert({ tenant: b, student: sb, ...absence(), dedupeKey: 'k' })).status).toBe(
      'sent'
    );
  });

  test('a custom claim (the fee reminder Redis key) replaces the database claim', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const claim = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const args = { tenant, student, ...absence(), dedupeKey: 'fee-reminder:x', claim };
    expect((await sendAlert(args)).status).toBe('sent');
    expect((await sendAlert(args)).status).toBe('duplicate');
    expect(claim).toHaveBeenCalledWith('fee-reminder:x');
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  test('claim: false skips dedupe (the queue already claimed)', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const args = { tenant, student, ...absence(), dedupeKey: 'k2', claim: false };
    expect((await sendAlert(args)).status).toBe('sent');
    expect((await sendAlert(args)).status).toBe('sent');
  });

  test('the switch off, an opted-out learner or nobody to tell sends nothing and claims nothing', async () => {
    const off = await centre({ alerts: { absence: false } });
    const offStudent = await learner(off);
    expect(
      (await sendAlert({ tenant: off, student: offStudent, ...absence(), dedupeKey: 'o1' })).status
    ).toBe('disabled');

    const tenant = await centre();
    const optedOut = await learner(tenant, { alertsOptOut: true });
    expect(
      (await sendAlert({ tenant, student: optedOut, ...absence(), dedupeKey: 'o2' })).status
    ).toBe('opted_out');
    const nobody = await learner(tenant, { emails: [], withLogin: false });
    expect(
      (await sendAlert({ tenant, student: nobody, ...absence(), dedupeKey: 'o3' })).status
    ).toBe('no_recipient');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await AlertLog.countDocuments({ tenantId: { $in: [off._id, tenant._id] } })).toBe(0);
  });

  test('a bounced address is not mailed', async () => {
    const tenant = await centre();
    await User.create({
      email: 'dead@example.com',
      username: 'dead-mailbox',
      usernameLower: 'dead-mailbox',
      passwordHash: 'x'.repeat(20),
      emailVerified: true,
      status: 'active',
      emailBouncedAt: new Date(),
    });
    const student = await learner(tenant, { emails: ['dead@example.com', 'ok@example.com'] });
    await sendAlert({ tenant, student, ...absence() });
    expect(sendEmail.mock.calls.map(([m]) => m.to)).toEqual(['ok@example.com']);
  });

  test('a student of another tenant is never alerted through this one', async () => {
    const a = await centre();
    const b = await centre();
    const foreign = await learner(b);
    const out = await sendAlert({ tenantId: a._id, studentId: foreign._id, ...absence() });
    expect(out.status).toBe('not_found');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test('a payload that cannot be rendered is a failed alert, not a thrown error', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const out = await sendAlert({ tenant, student, kind: 'fee', payload: { feeKind: 'bogus' } });
    expect(out.status).toBe('failed');
  });
});

describe('sendAlert when nothing could be delivered', () => {
  const broken = {
    name: 'broken',
    deliver: async () => {
      throw new Error('provider down');
    },
  };

  test('every channel down: failed and retryable, and the claim is released so a retry sends', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const args = { tenant, student, ...absence(), dedupeKey: `absence:down:${student._id}` };
    const first = await sendAlert(args, { adapters: [broken] });
    expect(first).toMatchObject({ status: 'failed', retryable: true });
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(0);
    expect((await sendAlert(args)).status).toBe('sent');
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  test('a learner with no login whose email fails is a failed alert, not a sent one', async () => {
    const tenant = await centre();
    const student = await learner(tenant, { withLogin: false });
    sendEmail.mockRejectedValue(new Error('smtp down'));
    const args = { tenant, student, ...absence(), dedupeKey: `absence:nologin:${student._id}` };
    expect(await sendAlert(args)).toMatchObject({ status: 'failed', retryable: true });
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  test('one channel delivering keeps the claim and is not retried', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    sendEmail.mockRejectedValue(new Error('smtp down'));
    const args = { tenant, student, ...absence(), dedupeKey: `absence:half:${student._id}` };
    const out = await sendAlert(args); // the in-app notice lands
    expect(out.status).toBe('sent');
    expect(out.retryable).toBeUndefined();
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  test('the daily limit is a skip, not a failure: the claim stays and nothing loops', async () => {
    const tenant = await centre();
    const student = await learner(tenant, { withLogin: false });
    emailsLeftToday.mockResolvedValue(0);
    const args = { tenant, student, ...absence(), dedupeKey: `absence:limit:${student._id}` };
    const out = await sendAlert(args);
    expect(out.status).toBe('sent');
    expect(out.retryable).toBeUndefined();
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(1);
  });

  test('a custom claim is released through the release the caller passes', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const claim = jest.fn().mockResolvedValue(true);
    const release = jest.fn().mockResolvedValue(undefined);
    const args = { tenant, student, ...absence(), dedupeKey: 'fee-reminder:y', claim, release };
    expect(await sendAlert(args, { adapters: [broken] })).toMatchObject({ status: 'failed' });
    expect(release).toHaveBeenCalledWith('fee-reminder:y');
  });

  test('claim: false (the queued job) is failed and retryable but never releases the key itself', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const key = `absence:queued:${student._id}`;
    await AlertLog.create({ tenantId: tenant._id, key, kind: 'absence' });
    const out = await sendAlert(
      { tenant, student, ...absence(), dedupeKey: key, claim: false },
      { adapters: [broken] }
    );
    expect(out).toMatchObject({ status: 'failed', retryable: true });
    expect(await AlertLog.countDocuments({ tenantId: tenant._id, key })).toBe(1);
  });
});

describe('prefetched recipients and a shared email budget', () => {
  test('prefetched lookups give the same recipients as the per-learner lookups, bounces included', async () => {
    const tenant = await centre();
    const bounced = await learner(tenant, {
      emails: ['dead-prefetch@example.com', 'ok@example.com'],
      withLogin: false,
    });
    await User.create({
      email: 'dead-prefetch@example.com',
      username: 'dead-prefetch-parent',
      usernameLower: 'dead-prefetch-parent',
      passwordHash: 'x'.repeat(20),
      emailVerified: true,
      status: 'active',
      emailBouncedAt: new Date(),
      emailBounceReason: 'hard',
    });
    const withLogin = await learner(tenant, { emails: ['ok2@example.com'] });
    await User.updateOne(
      { _id: withLogin.userId },
      { $set: { emailBouncedAt: new Date(), emailBounceReason: 'hard' } }
    );
    const kind = { kind: 'fee', payload: { feeKind: 'due_soon', amount: 1, dueDay: '2026-03-02' } };

    const plain = [];
    for (const student of [bounced, withLogin]) {
      sendEmail.mockClear();
      await sendAlert({ tenant, student, ...kind });
      plain.push(sendEmail.mock.calls.map(([m]) => m.to).sort());
    }

    const prefetched = await prefetchRecipients([bounced, withLogin]);
    const fast = [];
    for (const student of [bounced, withLogin]) {
      sendEmail.mockClear();
      await sendAlert({ tenant, student, ...kind }, { prefetched });
      fast.push(sendEmail.mock.calls.map(([m]) => m.to).sort());
    }
    expect(plain[0]).toEqual(['ok@example.com']); // the bounced parent address is dropped
    expect(fast).toEqual(plain);
  });

  test('prefetching reads logins and bounces once, however many learners', async () => {
    const tenant = await centre();
    const students = [];
    for (let i = 0; i < 12; i += 1) students.push(await learner(tenant));
    const byId = jest.spyOn(User, 'findById');
    const many = jest.spyOn(User, 'find');
    const prefetched = await prefetchRecipients(students);
    expect(many).toHaveBeenCalledTimes(2); // logins, then bounces
    for (const student of students) {
      await sendAlert({ tenant, student, ...absence() }, { prefetched });
    }
    expect(byId).not.toHaveBeenCalled();
    expect(many).toHaveBeenCalledTimes(2);
    byId.mockRestore();
    many.mockRestore();
  });

  test('one budget is read once and counted down across learners', async () => {
    const tenant = await centre();
    const a = await learner(tenant, {
      emails: ['a1@example.com', 'a2@example.com'],
      withLogin: false,
    });
    const b = await learner(tenant, { emails: ['b1@example.com'], withLogin: false });
    emailsLeftToday.mockResolvedValue(2);
    const budget = {};
    await sendAlert({ tenant, student: a, ...absence() }, { budget });
    await sendAlert({ tenant, student: b, ...absence() }, { budget });
    expect(emailsLeftToday).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledTimes(2); // a's two; b hit the limit
    expect(recordSkippedEmail).toHaveBeenCalledTimes(1);
  });
});

describe('enqueueAlert', () => {
  test('claims the key and queues one job; a second call queues nothing (AC12)', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const args = {
      tenant,
      studentId: student._id,
      ...absence(),
      dedupeKey: `absence:s9:${student._id}`,
    };
    expect((await enqueueAlert(args)).status).toBe('queued');
    expect(queueEmail).toHaveBeenCalledTimes(1);
    const [name, jobArgs] = queueEmail.mock.calls[0];
    expect(name).toBe('parentAlert');
    expect(jobArgs[0]).toMatchObject({
      tenantId: String(tenant._id),
      studentId: String(student._id),
      kind: 'absence',
    });
    expect(jobArgs[0].dedupeKey).toBe(args.dedupeKey);
    expect(queueEmail.mock.calls[0][2]).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential' },
    });
    expect((await enqueueAlert(args)).status).toBe('duplicate');
    expect(queueEmail).toHaveBeenCalledTimes(1);
  });

  test('the switch off queues nothing and claims nothing', async () => {
    const tenant = await centre({ alerts: { absence: false } });
    const student = await learner(tenant);
    const out = await enqueueAlert({
      tenant,
      studentId: student._id,
      ...absence(),
      dedupeKey: 'off-1',
    });
    expect(out.status).toBe('disabled');
    expect(queueEmail).not.toHaveBeenCalled();
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(0);
  });

  test('a queue that throws never throws, and the claim is released so a retry can queue (EH6)', async () => {
    const tenant = await centre();
    const student = await learner(tenant);
    const args = { tenant, studentId: student._id, ...absence(), dedupeKey: 'q-fail' };
    queueEmail.mockRejectedValueOnce(new Error('redis down'));
    await expect(enqueueAlert(args)).resolves.toMatchObject({ status: 'failed' });
    expect(await AlertLog.countDocuments({ tenantId: tenant._id })).toBe(0);
    expect((await enqueueAlert(args)).status).toBe('queued');
  });
});
