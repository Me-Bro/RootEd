// TICKET-012 phase 5: the hooks that raise parent alerts, driven through the real routers
// (AC12, EH6). Saving a session's attendance enqueues one absence alert per absent learner and
// a second save none; publishing a test enqueues one result alert per learner who sat it;
// switches off enqueue nothing; and a throwing queue never fails the save or the publish.
import { jest } from '@jest/globals';

const auditLog = jest.fn().mockResolvedValue(undefined);
jest.unstable_mockModule('../services/audit.service.js', () => ({
  auditLog,
  processAuditLog: jest.fn(),
}));
jest.unstable_mockModule('../config/redis.js', () => ({
  redis: {
    get: jest.fn(async () => null),
    setex: jest.fn(async () => 'OK'),
    del: jest.fn(async () => 1),
    scan: jest.fn(async () => ['0', []]),
    disconnect: jest.fn(),
  },
  connectRedis: jest.fn(async () => {}),
}));
const queueAdd = jest.fn(async () => undefined);
const workers = [];
jest.unstable_mockModule('bullmq', () => ({
  Queue: class {
    add(...args) {
      return queueAdd(...args);
    }
    on() {}
    close() {}
  },
  Worker: class {
    constructor(name, processor) {
      workers.push({ name, processor });
    }
    on() {}
  },
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { Tenant } = await import('../models/Tenant.js');
const { Role, DEFAULT_ROLE_TEMPLATES } = await import('../models/Role.js');
const { User } = await import('../models/User.js');
const { Student } = await import('../models/Student.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Subject } = await import('../models/Subject.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { AttendanceRecord } = await import('../models/AttendanceRecord.js');
const { ClassSession } = await import('../models/ClassSession.js');
const { Test } = await import('../models/Test.js');
const { TestResult } = await import('../models/TestResult.js');
const { AlertLog } = await import('../models/AlertLog.js');
const { Notification } = await import('../models/Notification.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: sessionsRouter } = await import('../routes/sessions.js');
const { default: testsRouter } = await import('../routes/tests.js');
const { alertsSettled } = await import('../services/alerts/triggers.js');
const { startBulkEmailWorker } = await import('../workers/bulkEmail.worker.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
const ctx = {};
let n = 0;

async function makeTenant(subdomain, settings) {
  const tenant = await Tenant.create({
    name: `Centre ${subdomain}`,
    subdomain,
    orgType: 'coaching_tuition_center',
    ...(settings ? { settings: { centre: settings } } : {}),
  });
  const owner = await Role.create({
    tenantId: tenant._id,
    name: 'tenant_admin',
    templateKey: 'tenant_admin',
    permissions: DEFAULT_ROLE_TEMPLATES.tenant_admin,
  });
  const year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
  n += 1;
  const user = await User.create({
    email: `owner${n}@hooks.test`,
    username: `owner-${n}`,
    usernameLower: `owner-${n}`,
    firstName: 'Owner',
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [owner._id],
    status: 'active',
  });
  tokens[subdomain] = signAccessToken({ sub: user._id.toString() });
  tenants[subdomain] = tenant;
  const klass = await Class.create({ tenantId: tenant._id, name: 'JEE' });
  const batch = await Section.create({ tenantId: tenant._id, classId: klass._id, name: 'JEE' });
  const subject = await Subject.create({ tenantId: tenant._id, name: 'Physics', code: 'PHY' });
  const learners = {};
  for (const name of ['Asha', 'Bala', 'Chitra', 'Dev', 'Esha']) {
    const student = await Student.create({
      tenantId: tenant._id,
      admissionNo: `S-${name}`,
      firstName: name,
      lastName: 'L',
      parentContacts: [
        { name: `${name} parent`, email: `${name.toLowerCase()}.parent@hooks.test` },
      ],
    });
    await Enrollment.create({ tenantId: tenant._id, studentId: student._id, sectionId: batch._id });
    learners[name] = student;
  }
  return { tenant, year, batch, subject, learners };
}

async function makeSession(c, startTime) {
  return ClassSession.create({
    tenantId: c.tenant._id,
    sectionId: c.batch._id,
    subjectId: c.subject._id,
    teacherId: new mongoose.Types.ObjectId(),
    date: new Date('2026-03-02T00:00:00Z'),
    startTime,
    endTime: '11:00',
    status: 'scheduled',
  });
}

async function makeTestWithResults(c, title) {
  const test = await Test.create({
    tenantId: c.tenant._id,
    sectionId: c.batch._id,
    title,
    date: new Date('2026-03-01T00:00:00Z'),
    sections: [{ key: 's1', name: 'Physics', subjectId: c.subject._id, maxMarks: 100 }],
  });
  const marks = { Asha: 90, Bala: 70, Chitra: 50 };
  for (const [name, total] of Object.entries(marks)) {
    await TestResult.create({
      tenantId: c.tenant._id,
      testId: test._id,
      studentId: c.learners[name]._id,
      sectionId: c.batch._id,
      marks: [{ sectionKey: 's1', marks: total }],
      total,
      remark: `${name} private remark`,
    });
  }
  await TestResult.create({
    tenantId: c.tenant._id,
    testId: test._id,
    studentId: c.learners.Dev._id,
    sectionId: c.batch._id,
    absent: true,
    total: null,
  });
  return test;
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([
    AttendanceRecord.syncIndexes(),
    ClassSession.syncIndexes(),
    Enrollment.syncIndexes(),
    Test.syncIndexes(),
    TestResult.syncIndexes(),
    AlertLog.syncIndexes(),
  ]);
  ctx.coaching = await makeTenant('hooks-coaching');
  ctx.tuition = await makeTenant('hooks-tuition', { profile: 'tuition' });
  ctx.off = await makeTenant('hooks-off', { alerts: { absence: false, result: false } });

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant']]._id).lean();
    next();
  });
  app.use('/academic', academicRouter);
  app.use('/academic', sessionsRouter);
  app.use('/academic', testsRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(() => {
  queueAdd.mockReset().mockResolvedValue(undefined);
});

const call = (method, path, tenant, body) => {
  const agent = request(app);
  const req = agent[method](path)
    .set('x-tenant', tenant)
    .set('Authorization', `Bearer ${tokens[tenant]}`);
  return body === undefined ? req : req.send(body);
};

const mark = async (tenant, session, absent) => {
  const res = await call('post', `/academic/sessions/${session._id}/attendance`, tenant, {
    exceptions: absent.map((s) => ({ entityId: String(s._id), status: 'absent' })),
  });
  await alertsSettled();
  return res;
};

const queued = () => queueAdd.mock.calls.map(([name, data]) => ({ name, ...data.args[0] }));

describe('absence alerts (AC12)', () => {
  test('3 absent learners enqueue exactly 3 alerts; saving again enqueues none', async () => {
    const c = ctx.coaching;
    const session = await makeSession(c, '10:00');
    const absent = [c.learners.Asha, c.learners.Bala, c.learners.Chitra];

    const res = await mark('hooks-coaching', session, absent);
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledTimes(3);
    const jobs = queued();
    expect(jobs.every((j) => j.name === 'parentAlert' && j.kind === 'absence')).toBe(true);
    expect(jobs.map((j) => j.studentId).sort()).toEqual(absent.map((s) => String(s._id)).sort());
    expect(jobs.every((j) => j.tenantId === String(c.tenant._id))).toBe(true);
    // the payload is the whitelist: when, what, and nothing about anybody else
    expect(Object.keys(jobs[0].payload).sort()).toEqual(['date', 'startTime', 'subjectName']);
    expect(jobs[0].payload).toMatchObject({
      date: '2026-03-02',
      startTime: '10:00',
      subjectName: 'Physics',
    });
    const text = JSON.stringify(jobs);
    expect(text).not.toContain('Dev');
    expect(text).not.toContain('Esha');
    expect(text).not.toContain('@hooks.test');

    queueAdd.mockClear();
    await mark('hooks-coaching', session, absent);
    expect(queueAdd).not.toHaveBeenCalled();

    // one more absentee on a later save: only the new one is queued
    await mark('hooks-coaching', session, [...absent, c.learners.Dev]);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect(queued()[0].studentId).toBe(String(c.learners.Dev._id));
  });

  test('another lecture of the same day alerts again (the key is the session)', async () => {
    const c = ctx.coaching;
    const second = await makeSession(c, '15:00');
    await mark('hooks-coaching', second, [c.learners.Asha]);
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  test('with the absence switch off nothing is enqueued and the claims are not spent', async () => {
    const c = ctx.off;
    const session = await makeSession(c, '10:00');
    const res = await mark('hooks-off', session, [c.learners.Asha]);
    expect(res.status).toBe(200);
    expect(queueAdd).not.toHaveBeenCalled();
    expect(await AlertLog.countDocuments({ tenantId: c.tenant._id })).toBe(0);
  });

  test('a throwing queue never fails the attendance save, and a later save can still queue (EH6)', async () => {
    const c = ctx.coaching;
    const session = await makeSession(c, '08:00');
    queueAdd.mockRejectedValue(new Error('redis down'));
    const res = await mark('hooks-coaching', session, [c.learners.Esha]);
    expect(res.status).toBe(200);
    expect(res.body.saved).toBe(5);
    expect(
      await AttendanceRecord.countDocuments({ tenantId: c.tenant._id, sessionId: session._id })
    ).toBe(5);

    queueAdd.mockReset().mockResolvedValue(undefined);
    await mark('hooks-coaching', session, [c.learners.Esha]);
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });
});

describe('result alerts', () => {
  test('publishing enqueues one alert per learner who sat the test, with own marks and rank', async () => {
    const c = ctx.coaching;
    const test = await makeTestWithResults(c, 'Weekly 1');
    const res = await call('post', `/academic/tests/${test._id}/publish`, 'hooks-coaching');
    expect(res.status).toBe(200);
    await alertsSettled();

    expect(queueAdd).toHaveBeenCalledTimes(3); // Dev was absent: nothing to report
    const byStudent = new Map(queued().map((j) => [j.studentId, j]));
    const asha = byStudent.get(String(c.learners.Asha._id));
    expect(asha.kind).toBe('result');
    expect(asha.payload).toEqual({
      title: 'Weekly 1',
      date: '2026-03-01',
      total: 90,
      maxTotal: 100,
      rank: 1,
      percentile: expect.any(Number),
    });
    expect(byStudent.get(String(c.learners.Chitra._id)).payload.rank).toBe(3);
    // nobody's job mentions another learner's marks or remark
    expect(JSON.stringify(asha)).not.toContain('private remark');
    expect(byStudent.has(String(c.learners.Dev._id))).toBe(false);
  });

  test('unpublish then publish again alerts again; publishing twice in a row cannot (409)', async () => {
    const c = ctx.coaching;
    const test = await makeTestWithResults(c, 'Weekly 2');
    await call('post', `/academic/tests/${test._id}/publish`, 'hooks-coaching');
    await alertsSettled();
    expect(queueAdd).toHaveBeenCalledTimes(3);

    queueAdd.mockClear();
    const again = await call('post', `/academic/tests/${test._id}/publish`, 'hooks-coaching');
    await alertsSettled();
    expect(again.status).toBe(409);
    expect(queueAdd).not.toHaveBeenCalled();

    await call('post', `/academic/tests/${test._id}/unpublish`, 'hooks-coaching');
    await new Promise((r) => setTimeout(r, 5)); // a new publishedAt instant
    await call('post', `/academic/tests/${test._id}/publish`, 'hooks-coaching');
    await alertsSettled();
    expect(queueAdd).toHaveBeenCalledTimes(3);
  });

  test('the tuition profile gets marks but no rank or percentile in the alert', async () => {
    const c = ctx.tuition;
    const test = await makeTestWithResults(c, 'Unit 1');
    await call('post', `/academic/tests/${test._id}/publish`, 'hooks-tuition');
    await alertsSettled();
    expect(queueAdd).toHaveBeenCalledTimes(3);
    for (const job of queued()) {
      expect(job.payload).not.toHaveProperty('rank');
      expect(job.payload).not.toHaveProperty('percentile');
      expect(job.payload.total).toEqual(expect.any(Number));
    }
  });

  test('with the result switch off nothing is enqueued', async () => {
    const c = ctx.off;
    const test = await makeTestWithResults(c, 'Off test');
    const res = await call('post', `/academic/tests/${test._id}/publish`, 'hooks-off');
    await alertsSettled();
    expect(res.status).toBe(200);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  test('a throwing queue never fails the publish (EH6)', async () => {
    const c = ctx.coaching;
    const test = await makeTestWithResults(c, 'Weekly 3');
    queueAdd.mockRejectedValue(new Error('redis down'));
    const res = await call('post', `/academic/tests/${test._id}/publish`, 'hooks-coaching');
    await alertsSettled();
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('published');
  });
});

describe('the queued job', () => {
  test('the bulk email worker runs parentAlert: an in-app notice for the learner and no throw', async () => {
    startBulkEmailWorker();
    const { processor } = workers.find((w) => w.name === 'bulk-email');
    const c = ctx.coaching;
    n += 1;
    const login = await User.create({
      email: `login${n}@hooks.test`,
      username: `login-${n}`,
      usernameLower: `login-${n}`,
      passwordHash: 'x'.repeat(20),
      emailVerified: true,
      status: 'active',
    });
    await Student.updateOne(
      { tenantId: c.tenant._id, _id: c.learners.Esha._id },
      { $set: { userId: login._id } }
    );
    const job = {
      tenantId: String(c.tenant._id),
      studentId: String(c.learners.Esha._id),
      kind: 'absence',
      payload: { date: '2026-03-02', startTime: '10:00', subjectName: 'Physics' },
    };
    await expect(
      processor({ data: { kind: 'parentAlert', args: [job] } })
    ).resolves.toBeUndefined();
    const notices = await Notification.find({ tenantId: c.tenant._id, userId: login._id });
    expect(notices).toHaveLength(1);
    expect(notices[0].body).toContain('Esha');

    // an opted-out learner is dropped at the worker
    await Student.updateOne(
      { tenantId: c.tenant._id, _id: c.learners.Esha._id },
      { $set: { alertsOptOut: true } }
    );
    await processor({ data: { kind: 'parentAlert', args: [job] } });
    expect(await Notification.countDocuments({ tenantId: c.tenant._id, userId: login._id })).toBe(
      1
    );
  });
});
