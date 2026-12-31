// TICKET-013: coaching and tuition fee visibility. Defaulters include cycle plans (a plan
// has no dueDate, so it never matched the old filter), Pending fees opens to coaching and
// tuition, and a tuition owner starts a plan for a whole batch. Driven through a mini
// Express app against an in-memory Mongo; Redis, BullMQ and storage are faked.
import { jest } from '@jest/globals';

jest.unstable_mockModule('../services/audit.service.js', () => ({
  auditLog: jest.fn().mockResolvedValue(undefined),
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
  getSignedUrl: jest.fn(async (k) => `https://files.test/${k}`),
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
const { AcademicYear } = await import('../models/AcademicYear.js');
const { FeeStructure } = await import('../models/FeeStructure.js');
const { FeeAssignment } = await import('../models/FeeAssignment.js');
const { FeePayment } = await import('../models/FeePayment.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: feeRouter } = await import('../routes/fee.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { dayStringInTz, addDaysToDayString } = await import('../utils/dayKey.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
const ctx = {};
let n = 0;

const today = () => dayStringInTz(new Date(), 'Asia/Kolkata');
const firstOfThisMonth = () => `${today().slice(0, 8)}01`;
const lastOfLastMonth = () => addDaysToDayString(firstOfThisMonth(), -1);
const firstOfLastMonth = () => `${lastOfLastMonth().slice(0, 8)}01`;
const key = (s) => new Date(`${s}T00:00:00Z`);

async function makeTenant(subdomain, orgType, profile) {
  const tenant = await Tenant.create({
    name: subdomain,
    subdomain,
    orgType,
    ...(profile ? { settings: { centre: { profile } } } : {}),
  });
  const roles = {};
  for (const [k, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    roles[k] = await Role.create({ tenantId: tenant._id, name: k, templateKey: k, permissions });
  }
  const year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
  const monthly = await FeeStructure.create({
    tenantId: tenant._id,
    name: 'Monthly tuition',
    academicYearId: year._id,
    applicableTo: 'student',
    ...(profile === 'coaching' ? {} : { cycle: 'monthly' }),
    components: [{ label: 'Tuition', amount: 1500 }],
  });
  const owner = await makeMember(tenant, roles.tenant_admin, 'owner');
  return { tenant, roles, year, monthly, ownerToken: owner };
}

async function makeMember(tenant, role, label) {
  n += 1;
  const user = await User.create({
    email: `${label}${n}@feevis.test`,
    username: `${label}-${n}`,
    usernameLower: `${label}-${n}`,
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [role._id],
    status: 'active',
  });
  return signAccessToken({ sub: user._id.toString() });
}

const newStudent = (tenant, label, extra = {}) =>
  Student.create({
    tenantId: tenant._id,
    admissionNo: label,
    firstName: 'L',
    lastName: label,
    ...extra,
  });

// A plan from `from` (a day string), with optional pauses and end day.
async function planFor(sub, student, from, { pauses = [], endedOn } = {}) {
  return FeeAssignment.create({
    tenantId: sub.tenant._id,
    studentId: student._id,
    feeStructureId: sub.monthly._id,
    academicYearId: sub.year._id,
    totalAmount: 1500,
    billing: {
      segments: [
        { feeStructureId: sub.monthly._id, cycle: 'monthly', amount: 1500, from: key(from) },
      ],
      pauses: pauses.map((p) => ({ from: key(p.from), to: p.to ? key(p.to) : undefined })),
      ...(endedOn ? { endedOn: key(endedOn) } : {}),
    },
  });
}

const pay = (sub, assignment, amount) =>
  FeePayment.create({
    tenantId: sub.tenant._id,
    assignmentId: assignment._id,
    studentId: assignment.studentId,
    amount,
    paymentMethod: 'cash',
    receiptNumber: `R-${++n}`,
    collectedBy: new mongoose.Types.ObjectId(),
  });

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Student.syncIndexes(), FeeAssignment.syncIndexes(), FeePayment.syncIndexes()]);

  for (const [k, sub, orgType, profile] of [
    ['tuition', 'feevis-tuition', 'coaching_tuition_center', 'tuition'],
    ['tuition2', 'feevis-tuition2', 'coaching_tuition_center', 'tuition'],
    ['coaching', 'feevis-coaching', 'coaching_tuition_center', 'coaching'],
    ['school', 'feevis-school', 'school'],
  ]) {
    ctx[k] = await makeTenant(sub, orgType, profile);
    tenants[k] = ctx[k].tenant;
    tokens[k] = ctx[k].ownerToken;
  }

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant'] ?? 'tuition']._id).lean();
    next();
  });
  app.use('/fee', feeRouter);
  app.use('/academic', academicRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (method, path, who = 'tuition', tenant = who) =>
  request(app)[method](path).set('x-tenant', tenant).set('Authorization', `Bearer ${tokens[who]}`);

describe('GET /fee/defaulters with cycle plans', () => {
  const idsOf = (res) => res.body.map((d) => String(d.studentId?._id ?? d.studentId));

  test('lists an overdue plan with its overdue balance and oldest overdue day', async () => {
    const sub = ctx.tuition;
    const student = await newStudent(sub.tenant, 'D-OVER');
    await planFor(sub, student, firstOfLastMonth());

    const res = await call('get', '/fee/defaulters');
    expect(res.status).toBe(200);
    const row = res.body.find((d) => String(d.studentId._id) === String(student._id));
    expect(row).toMatchObject({ kind: 'plan', balanceDue: 1500, installments: [] });
    expect(row.dueDate.slice(0, 10)).toBe(lastOfLastMonth());
    expect(row.daysOverdue).toBeGreaterThanOrEqual(1);
  });

  test('does not list a plan that is paid ahead, paused, or not yet started', async () => {
    const sub = ctx.tuition;
    const paidAhead = await newStudent(sub.tenant, 'D-AHEAD');
    await pay(sub, await planFor(sub, paidAhead, firstOfLastMonth()), 3000);
    const paused = await newStudent(sub.tenant, 'D-PAUSED');
    await planFor(sub, paused, firstOfLastMonth(), { pauses: [{ from: firstOfLastMonth() }] });
    const later = await newStudent(sub.tenant, 'D-LATER');
    await planFor(sub, later, addDaysToDayString(today(), 5));

    const ids = idsOf(await call('get', '/fee/defaulters'));
    for (const s of [paidAhead, paused, later]) expect(ids).not.toContain(String(s._id));
  });

  test('keeps a withdrawn learner who still owes a closed cycle', async () => {
    const sub = ctx.tuition;
    const left = await newStudent(sub.tenant, 'D-LEFT', { status: 'withdrawn' });
    await planFor(sub, left, firstOfLastMonth(), { endedOn: firstOfThisMonth() });

    expect(idsOf(await call('get', '/fee/defaulters'))).toContain(String(left._id));
  });

  test('a one-off with a past due date is still listed, as before', async () => {
    const sub = ctx.tuition;
    const student = await newStudent(sub.tenant, 'D-ONEOFF');
    const oneOff = await FeeStructure.create({
      tenantId: sub.tenant._id,
      name: 'Kit',
      academicYearId: sub.year._id,
      applicableTo: 'student',
      components: [{ label: 'Kit', amount: 2000 }],
    });
    await FeeAssignment.create({
      tenantId: sub.tenant._id,
      studentId: student._id,
      feeStructureId: oneOff._id,
      academicYearId: sub.year._id,
      totalAmount: 2000,
      dueDate: key(lastOfLastMonth()),
    });

    const row = (await call('get', '/fee/defaulters')).body.find(
      (d) => String(d.studentId._id) === String(student._id)
    );
    expect(row).toMatchObject({ balanceDue: 2000 });
    expect(row.kind).toBeUndefined();
  });

  test('is scoped to the tenant', async () => {
    const res = await call('get', '/fee/defaulters', 'tuition2');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  test('collection-summary counts a plan defaulter once', async () => {
    const sub = ctx.tuition2;
    const student = await newStudent(sub.tenant, 'S-1');
    await planFor(sub, student, firstOfLastMonth());

    const res = await call('get', '/fee/collection-summary', 'tuition2');
    expect(res.body).toMatchObject({ defaulterCount: 1, overdueTotal: 1500 });
  });
});

describe('GET /fee/reports/pending', () => {
  test.each([
    ['tuition', 200],
    ['coaching', 200],
    ['school', 403],
  ])('%s owner gets %i', async (who, status) => {
    expect((await call('get', '/fee/reports/pending', who)).status).toBe(status);
  });

  test('a tuition owner sees the learner whose plan is overdue', async () => {
    const res = await call('get', '/fee/reports/pending');
    expect(res.body.learners.length).toBeGreaterThan(0);
    expect(res.body.totals.overdue).toBeGreaterThanOrEqual(1500);
  });

  test('the owner finance reports stay study-center only', async () => {
    expect((await call('get', '/fee/reports/finance-overview')).status).toBe(403);
    expect((await call('get', '/fee/reports/monthly-collection')).status).toBe(403);
  });
});

describe('POST /fee/structures/:id/start-plans', () => {
  async function batch(sub, name) {
    const cls = await Class.create({ tenantId: sub.tenant._id, name });
    const section = await Section.create({ tenantId: sub.tenant._id, classId: cls._id, name });
    return { cls, section };
  }
  const startPlans = (who, structure, body) =>
    call('post', `/fee/structures/${structure._id}/start-plans`, who).send(body);

  test('starts a plan for each active learner, skips those who have one, and is idempotent', async () => {
    const sub = ctx.tuition;
    const { cls, section } = await batch(sub, 'Maths 9');
    const other = await batch(sub, 'Science 10');
    const a = await newStudent(sub.tenant, 'SP-A', { sectionId: section._id });
    const b = await newStudent(sub.tenant, 'SP-B', { sectionId: section._id });
    const has = await newStudent(sub.tenant, 'SP-HAS', { sectionId: section._id });
    await planFor(sub, has, firstOfLastMonth());
    await newStudent(sub.tenant, 'SP-GONE', { sectionId: section._id, status: 'withdrawn' });
    await newStudent(sub.tenant, 'SP-WALK', {
      sectionId: section._id,
      kind: 'walk_in',
      phone: '9999900000',
    });
    const elsewhere = await newStudent(sub.tenant, 'SP-ELSE', { sectionId: other.section._id });

    const first = await startPlans('tuition', sub.monthly, {
      classId: String(cls._id),
      startDate: firstOfThisMonth(),
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ created: 2, skipped: 1, failed: [] });

    const planned = await FeeAssignment.find({
      tenantId: sub.tenant._id,
      studentId: { $in: [a._id, b._id] },
      billing: { $exists: true },
    }).lean();
    expect(planned).toHaveLength(2);
    expect(planned[0].billing.segments[0].from.toISOString().slice(0, 10)).toBe(firstOfThisMonth());
    expect(
      await FeeAssignment.countDocuments({ tenantId: sub.tenant._id, studentId: elsewhere._id })
    ).toBe(0);

    const again = await startPlans('tuition', sub.monthly, { classId: String(cls._id) });
    expect(again.body).toMatchObject({ created: 0, skipped: 3, failed: [] });
  });

  test('the coaching profile, a school, a non-cycle structure and a far-back start are refused', async () => {
    const sub = ctx.tuition;
    const { cls } = await batch(sub, 'Refusals');
    const body = { classId: String(cls._id) };

    expect((await startPlans('coaching', ctx.coaching.monthly, body)).status).toBe(403);
    expect((await startPlans('school', ctx.school.monthly, body)).status).toBe(403);

    const oneOff = await FeeStructure.create({
      tenantId: sub.tenant._id,
      name: 'Kit 2',
      academicYearId: sub.year._id,
      applicableTo: 'student',
      components: [{ label: 'Kit', amount: 100 }],
    });
    expect((await startPlans('tuition', oneOff, body)).status).toBe(422);

    const far = await startPlans('tuition', sub.monthly, {
      ...body,
      startDate: addDaysToDayString(today(), -40),
    });
    expect(far.status).toBe(422);
  });

  test('another tenant’s structure or batch is not found', async () => {
    const { cls } = await batch(ctx.tuition2, 'Theirs');
    const res = await startPlans('tuition', ctx.tuition.monthly, { classId: String(cls._id) });
    expect(res.status).toBe(404);
    const res2 = await startPlans('tuition', ctx.tuition2.monthly, {
      classId: String(new mongoose.Types.ObjectId()),
    });
    expect(res2.status).toBe(404);
  });

  test('a user without fees:write cannot start plans', async () => {
    const sub = ctx.tuition;
    tokens.teacher = await makeMember(sub.tenant, sub.roles.teacher, 'teacher');
    const { cls } = await batch(sub, 'NoWrite');
    const res = await call(
      'post',
      `/fee/structures/${sub.monthly._id}/start-plans`,
      'teacher',
      'tuition'
    ).send({
      classId: String(cls._id),
    });
    expect(res.status).toBe(403);
  });
});

// R18: a coaching or tuition owner picks a fee structure at admission, as a study center
// does. A one-off is assigned in full; on the tuition profile a monthly structure starts a
// plan from the chosen start day. A school still rejects the field.
describe('fee structure on create (coaching and tuition centers)', () => {
  const create = (who, body) =>
    call('post', '/academic/students', who).send({
      firstName: 'Late',
      lastName: 'Joiner',
      ...body,
    });
  const centreDay = (k = 0) => addDaysToDayString(today(), k);

  test('a coaching centre assigns the chosen one-off structure in full', async () => {
    const res = await create('coaching', { feeStructureId: String(ctx.coaching.monthly._id) });
    expect(res.status).toBe(201);
    expect(res.body.feeError).toBeUndefined();
    const rows = await FeeAssignment.find({
      tenantId: tenants.coaching._id,
      studentId: res.body._id,
    }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].totalAmount).toBe(1500);
    expect(rows[0].billing).toBeUndefined();
  });

  test('a tuition centre starts a plan from the chosen start day', async () => {
    const res = await create('tuition', {
      feeStructureId: String(ctx.tuition.monthly._id),
      feeStructureStartDate: centreDay(-3),
    });
    expect(res.status).toBe(201);
    expect(res.body.feeError).toBeUndefined();
    const plan = await FeeAssignment.findOne({
      tenantId: tenants.tuition._id,
      studentId: res.body._id,
      billing: { $exists: true },
    }).lean();
    expect(plan.billing.segments[0]).toMatchObject({ cycle: 'monthly', amount: 1500 });
    expect(plan.billing.segments[0].from.toISOString().slice(0, 10)).toBe(centreDay(-3));
  });

  test('a start more than 31 days back is refused before the learner is saved', async () => {
    const before = await Student.countDocuments({ tenantId: tenants.tuition._id });
    const res = await create('tuition', {
      feeStructureId: String(ctx.tuition.monthly._id),
      feeStructureStartDate: centreDay(-32),
    });
    expect(res.status).toBe(422);
    expect(await Student.countDocuments({ tenantId: tenants.tuition._id })).toBe(before);
  });

  test("another centre's structure is not found, and a school still rejects the field", async () => {
    const res = await create('tuition', { feeStructureId: String(ctx.tuition2.monthly._id) });
    expect(res.status).toBe(404);
    const school = await create('school', {
      admissionNo: 'SCH-1',
      feeStructureId: String(ctx.school.monthly._id),
    });
    expect(school.status).toBe(400);
  });
});
