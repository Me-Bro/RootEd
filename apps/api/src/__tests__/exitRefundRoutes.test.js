// Coaching exit refund, price freeze and the cycle-billing gate, through the real fee router
// against an in-memory Mongo (Redis, BullMQ and object storage are faked).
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
  getSignedUrl: jest.fn(async (key) => `https://files.test/${key}`),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { Tenant } = await import('../models/Tenant.js');
const { Role, DEFAULT_ROLE_TEMPLATES } = await import('../models/Role.js');
const { User } = await import('../models/User.js');
const { Student } = await import('../models/Student.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { FeeStructure } = await import('../models/FeeStructure.js');
const { FeeAssignment } = await import('../models/FeeAssignment.js');
const { FeePayment } = await import('../models/FeePayment.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: feeRouter } = await import('../routes/fee.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { withBalances } = await import('../services/fee.service.js');
const { summarizeFeeCollection } = await import('../utils/feeCollectionSummary.js');
const { dayStringInTz, addDaysToDayString } = await import('../utils/dayKey.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
const ctx = {};
let n = 0;

const today = () => dayStringInTz(new Date(), 'Asia/Kolkata');
const dayOffset = (k) => addDaysToDayString(today(), k);
const date = (s) => new Date(`${s}T00:00:00Z`);

async function makeTenant(key, orgType, profile) {
  const tenant = await Tenant.create({
    name: key,
    subdomain: `exit-${key}`,
    orgType,
    ...(profile ? { settings: { centre: { profile } } } : {}),
  });
  const roles = {};
  for (const [k, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    roles[k] = await Role.create({ tenantId: tenant._id, name: k, templateKey: k, permissions });
  }
  roles.readOnly = await Role.create({
    tenantId: tenant._id,
    name: 'readOnly',
    permissions: ['fees:read'],
  });
  const year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
  tenants[key] = tenant;
  ctx[key] = { roles, year };
}

async function makeMember(key, roleKey) {
  n += 1;
  const user = await User.create({
    email: `${roleKey}${n}@exit.test`,
    username: `${roleKey}-${n}`,
    usernameLower: `${roleKey}-${n}`,
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
  await TenantMembership.create({
    tenantId: tenants[key]._id,
    userId: user._id,
    roleIds: [ctx[key].roles[roleKey]._id],
    status: 'active',
  });
  return { token: signAccessToken({ sub: user._id.toString() }), userId: user._id };
}

// A batch running from `start` to `end` with one learner enrolled and a course fee of
// `fee` split in two installments, `paid` of it already paid in `payments`.
async function makeLearner(key, { start, end, fee = 30000, payments = [], tag }) {
  const tenantId = tenants[key]._id;
  n += 1;
  const cls = await Class.create({
    tenantId,
    name: `Batch ${tag ?? n}`,
    gradeLevel: 1,
    startDate: start ? date(start) : undefined,
    endDate: end ? date(end) : undefined,
  });
  const section = await Section.create({ tenantId, classId: cls._id, name: cls.name });
  const student = await Student.create({
    tenantId,
    admissionNo: `X-${n}`,
    firstName: 'L',
    lastName: `${n}`,
    sectionId: section._id,
  });
  const enrollment = await Enrollment.create({
    tenantId,
    studentId: student._id,
    sectionId: section._id,
  });
  const structure = await FeeStructure.create({
    tenantId,
    name: `Course ${n}`,
    academicYearId: ctx[key].year._id,
    applicableTo: 'student',
    components: [{ label: 'Course', amount: fee }],
    installments: [
      { label: 'I', amount: fee / 2, dueDate: date('2026-01-10') },
      { label: 'II', amount: fee / 2, dueDate: date('2026-04-10') },
    ],
  });
  const assignment = await FeeAssignment.create({
    tenantId,
    studentId: student._id,
    feeStructureId: structure._id,
    academicYearId: ctx[key].year._id,
    totalAmount: fee,
    dueDate: date('2026-04-10'),
    installments: structure.installments.map((i) => ({
      label: i.label,
      amount: i.amount,
      dueDate: i.dueDate,
    })),
  });
  const made = [];
  for (const [i, p] of payments.entries()) {
    made.push(
      await FeePayment.create({
        tenantId,
        assignmentId: assignment._id,
        studentId: student._id,
        amount: p.amount,
        paymentMethod: 'cash',
        receiptNumber: `T-${n}-${i}`,
        paymentDate: date(p.day),
        collectedBy: ctx.coachOwner.userId,
        installmentIndex: p.installmentIndex,
      })
    );
  }
  const { applyAssignmentMutation } = await import('../services/fee.service.js');
  await applyAssignmentMutation(assignment._id, tenantId);
  return { student, section, enrollment, assignment, structure, payments: made };
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Student.syncIndexes(), FeeAssignment.syncIndexes(), FeePayment.syncIndexes()]);

  await makeTenant('coach', 'coaching_tuition_center', 'coaching');
  await makeTenant('coach2', 'coaching_tuition_center', 'coaching');
  await makeTenant('tuition', 'coaching_tuition_center', 'tuition');
  await makeTenant('study', 'study_center');
  await makeTenant('school', 'school');
  await makeTenant('college', 'college');
  ctx.coachOwner = await makeMember('coach', 'tenant_admin');
  tokens.coachOwner = ctx.coachOwner.token;
  tokens.coachAccountant = (await makeMember('coach', 'accountant')).token;
  tokens.coachReadOnly = (await makeMember('coach', 'readOnly')).token;
  tokens.coach2Owner = (await makeMember('coach2', 'tenant_admin')).token;
  tokens.tuitionOwner = (await makeMember('tuition', 'tenant_admin')).token;
  tokens.studyOwner = (await makeMember('study', 'tenant_admin')).token;
  tokens.schoolOwner = (await makeMember('school', 'tenant_admin')).token;
  tokens.collegeOwner = (await makeMember('college', 'tenant_admin')).token;

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant']]._id).lean();
    next();
  });
  app.use('/fee', feeRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (method, path, who, tenant, body) => {
  const agent = request(app);
  const req = agent[method](path)
    .set('x-tenant', tenant)
    .set('Authorization', `Bearer ${tokens[who]}`);
  return body === undefined ? req : req.send(body);
};
const livePaid = async (assignmentId) =>
  (
    await FeePayment.find({
      tenantId: tenants.coach._id,
      assignmentId,
      refunded: { $ne: true },
    }).lean()
  ).reduce((s, p) => s + p.amount, 0);

describe('exit refund preview and confirm (AC5, EH4)', () => {
  test('preview matches the calculation and writes nothing', async () => {
    // 30000 course, 6 months, paid 30000, leaves on day 60 of 181.
    const l = await makeLearner('coach', {
      start: '2026-01-01',
      end: '2026-06-30',
      payments: [
        { amount: 15000, day: '2026-01-05', installmentIndex: 0 },
        { amount: 15000, day: '2026-02-05', installmentIndex: 1 },
      ],
    });
    const before = await FeePayment.countDocuments({
      tenantId: tenants.coach._id,
      assignmentId: l.assignment._id,
    });
    const res = await call(
      'get',
      `/fee/students/${l.student._id}/exit-refund?exitDate=2026-03-01`,
      'coachAccountant',
      'coach'
    );
    expect(res.status).toBe(200);
    const consumed = Math.round((30000 * 60) / 181);
    expect(res.body).toMatchObject({
      paid: 30000,
      feeTotal: 30000,
      consumed,
      refundable: 30000 - consumed,
      exitDay: '2026-03-01',
    });
    expect(
      await FeePayment.countDocuments({
        tenantId: tenants.coach._id,
        assignmentId: l.assignment._id,
      })
    ).toBe(before);
    expect((await Enrollment.findById(l.enrollment._id)).status).toBe('active');
  });

  test('confirm refunds, drops the enrolment, audits, and the ledger nets to paid - refund (AC5)', async () => {
    const l = await makeLearner('coach', {
      start: '2026-01-01',
      end: '2026-06-30',
      payments: [
        { amount: 15000, day: '2026-01-05', installmentIndex: 0 },
        { amount: 15000, day: '2026-02-05', installmentIndex: 1 },
      ],
    });
    auditLog.mockClear();
    const res = await call(
      'post',
      `/fee/students/${l.student._id}/exit-refund`,
      'coachOwner',
      'coach',
      { exitDate: '2026-03-01', reason: 'Moved city' }
    );
    expect(res.status).toBe(200);
    const consumed = Math.round((30000 * 60) / 181);
    const refund = 30000 - consumed; // 20387
    expect(res.body).toMatchObject({ refundable: refund, enrollmentStatus: 'dropped' });

    // Enrolment dropped, ending on the exit day.
    const enrollment = await Enrollment.findById(l.enrollment._id);
    expect(enrollment.status).toBe('dropped');

    // The money: paid - refund = what is still live; refunded + live = paid.
    const all = await FeePayment.find({
      tenantId: tenants.coach._id,
      assignmentId: l.assignment._id,
    }).lean();
    const refundedSum = all.filter((p) => p.refunded).reduce((s, p) => s + p.amount, 0);
    const retained = all.find((p) => /Kept after exit refund/.test(p.notes ?? ''));
    expect(await livePaid(l.assignment._id)).toBe(30000 - refund);
    // refunded whole payments minus the re-recorded kept part is exactly what went back
    expect(refundedSum - (retained?.amount ?? 0)).toBe(refund);

    // Every reader agrees: withBalances and the collection summary count the same net.
    const [row] = await withBalances(tenants.coach._id, [
      await FeeAssignment.findById(l.assignment._id).lean(),
    ]);
    expect(row.paidAmount).toBe(30000 - refund);
    const assignment = await FeeAssignment.findById(l.assignment._id).lean();
    expect(summarizeFeeCollection([assignment], []).totalCollected).toBe(30000 - refund);
    expect(assignment.status).toBe('partial');

    // Audited: each refunded payment, the kept part, and the exit itself.
    const actions = auditLog.mock.calls.map(([e]) => e.action);
    expect(actions).toContain('student.exitRefund');
    expect(actions).toContain('feePayment.refund');
    expect(actions).toContain('feePayment.exitRetained');
    const exit = auditLog.mock.calls.find(([e]) => e.action === 'student.exitRefund')[0];
    expect(exit.after).toMatchObject({ refunded: refund, reason: 'Moved city' });
  });

  test('a second confirm is refused and moves no money', async () => {
    const l = await makeLearner('coach', {
      start: '2026-01-01',
      end: '2026-06-30',
      payments: [{ amount: 30000, day: '2026-01-05' }],
    });
    const url = `/fee/students/${l.student._id}/exit-refund`;
    expect(
      (await call('post', url, 'coachOwner', 'coach', { exitDate: '2026-02-01' })).status
    ).toBe(200);
    const live = await livePaid(l.assignment._id);
    const again = await call('post', url, 'coachOwner', 'coach', { exitDate: '2026-02-01' });
    expect(again.status).toBe(409);
    expect(await livePaid(l.assignment._id)).toBe(live);
  });

  test('after the 10-day window it still works and is flagged outsideWindow (EH4)', async () => {
    const l = await makeLearner('coach', {
      start: dayOffset(-60),
      end: dayOffset(120),
      fee: 18000,
      payments: [{ amount: 18000, day: dayOffset(-55) }],
    });
    const exitDate = dayOffset(-11);
    const preview = await call(
      'get',
      `/fee/students/${l.student._id}/exit-refund?exitDate=${exitDate}`,
      'coachOwner',
      'coach'
    );
    expect(preview.body).toMatchObject({ outsideWindow: true, withinWindow: false });
    const res = await call(
      'post',
      `/fee/students/${l.student._id}/exit-refund`,
      'coachOwner',
      'coach',
      { exitDate }
    );
    expect(res.status).toBe(200);
    expect(res.body.outsideWindow).toBe(true);
    expect(res.body.refundable).toBeGreaterThan(0);

    const fresh = await makeLearner('coach', {
      start: dayOffset(-60),
      end: dayOffset(120),
      fee: 18000,
      payments: [{ amount: 18000, day: dayOffset(-55) }],
    });
    const inWindow = await call(
      'get',
      `/fee/students/${fresh.student._id}/exit-refund?exitDate=${dayOffset(-10)}`,
      'coachOwner',
      'coach'
    );
    expect(inWindow.body).toMatchObject({ outsideWindow: false, withinWindow: true });
  });

  test('a batch without dates cannot be refunded pro rata (422)', async () => {
    const l = await makeLearner('coach', { payments: [{ amount: 100, day: '2026-01-05' }] });
    const res = await call(
      'get',
      `/fee/students/${l.student._id}/exit-refund`,
      'coachOwner',
      'coach'
    );
    expect(res.status).toBe(422);
  });

  test("another tenant's learner is a 404 (V1)", async () => {
    const l = await makeLearner('coach', {
      start: '2026-01-01',
      end: '2026-06-30',
      payments: [{ amount: 1000, day: '2026-01-05' }],
    });
    const url = `/fee/students/${l.student._id}/exit-refund`;
    expect((await call('get', url, 'coach2Owner', 'coach2')).status).toBe(404);
    expect((await call('post', url, 'coach2Owner', 'coach2', {})).status).toBe(404);
    expect(await livePaid(l.assignment._id)).toBe(1000);
  });

  test('fees:read alone previews but cannot confirm (403)', async () => {
    const l = await makeLearner('coach', {
      start: '2026-01-01',
      end: '2026-06-30',
      payments: [{ amount: 1000, day: '2026-01-05' }],
    });
    const url = `/fee/students/${l.student._id}/exit-refund`;
    expect((await call('get', url, 'coachReadOnly', 'coach')).status).toBe(200);
    const post = await call('post', url, 'coachReadOnly', 'coach', {});
    expect(post.status).toBe(403);
    expect((await Enrollment.findById(l.enrollment._id)).status).toBe('active');
  });

  test('only the coaching profile has it: tuition, study, school and college are 403', async () => {
    const tag = '64b64b64b64b64b64b64b64b';
    for (const [who, tenant] of [
      ['tuitionOwner', 'tuition'],
      ['studyOwner', 'study'],
      ['schoolOwner', 'school'],
      ['collegeOwner', 'college'],
    ]) {
      expect((await call('get', `/fee/students/${tag}/exit-refund`, who, tenant)).status).toBe(403);
      expect((await call('post', `/fee/students/${tag}/exit-refund`, who, tenant, {})).status).toBe(
        403
      );
    }
  });
});

describe('price freeze (R15, AC6)', () => {
  const body = (extra) => ({ components: [{ label: 'Course', amount: 99999 }], ...extra });

  test('coaching: changing the amount of a structure that has assignments is 409', async () => {
    const l = await makeLearner('coach', { start: '2026-01-01', end: '2026-06-30' });
    const res = await call(
      'patch',
      `/fee/structures/${l.structure._id}`,
      'coachOwner',
      'coach',
      body()
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/guidelines/);
    const fresh = await FeeStructure.findById(l.structure._id).lean();
    expect(fresh.components[0].amount).toBe(30000);
  });

  test('coaching: the same structure with no assignments may be edited, and a rename always may', async () => {
    const free = await FeeStructure.create({
      tenantId: tenants.coach._id,
      name: 'Unassigned',
      academicYearId: ctx.coach.year._id,
      components: [{ label: 'Course', amount: 1000 }],
    });
    const edit = await call('patch', `/fee/structures/${free._id}`, 'coachOwner', 'coach', body());
    expect(edit.status).toBe(200);
    const l = await makeLearner('coach', { start: '2026-01-01', end: '2026-06-30' });
    const rename = await call(
      'patch',
      `/fee/structures/${l.structure._id}`,
      'coachOwner',
      'coach',
      {
        name: 'Renamed course',
      }
    );
    expect(rename.status).toBe(200);
  });

  test('coaching: a new structure is always allowed', async () => {
    const res = await call('post', '/fee/structures', 'coachOwner', 'coach', {
      name: `New ${Date.now()}`,
      academicYearId: String(ctx.coach.year._id),
      components: [{ label: 'Course', amount: 5000 }],
    });
    expect(res.status).toBe(201);
  });

  test('owner override: needs override + reason, is audited with the reason, others get 403', async () => {
    const l = await makeLearner('coach', { start: '2026-01-01', end: '2026-06-30' });
    const url = `/fee/structures/${l.structure._id}`;

    const noReason = await call('patch', url, 'coachOwner', 'coach', body({ override: true }));
    expect(noReason.status).toBe(400);

    // The accountant holds fees:write but is not the owner.
    const notOwner = await call(
      'patch',
      url,
      'coachAccountant',
      'coach',
      body({ override: true, overrideReason: 'typo' })
    );
    expect(notOwner.status).toBe(403);

    auditLog.mockClear();
    const ok = await call(
      'patch',
      url,
      'coachOwner',
      'coach',
      body({ override: true, overrideReason: 'Typo in the printed fee' })
    );
    expect(ok.status).toBe(200);
    const fresh = await FeeStructure.findById(l.structure._id).lean();
    expect(fresh.components[0].amount).toBe(99999);
    expect(fresh.override).toBeUndefined();
    const entry = auditLog.mock.calls.find(([e]) => e.action === 'feeStructure.priceOverride')?.[0];
    expect(entry).toBeDefined();
    expect(entry.after.overrideReason).toBe('Typo in the printed fee');
  });

  test('tuition profile, study center and school are unaffected', async () => {
    for (const [who, tenant, expectedStatus] of [
      ['tuitionOwner', 'tuition', 200],
      ['studyOwner', 'study', 200],
      ['schoolOwner', 'school', 200],
    ]) {
      const structure = await FeeStructure.create({
        tenantId: tenants[tenant]._id,
        name: `Free ${tenant}`,
        academicYearId: ctx[tenant].year._id,
        components: [{ label: 'Fee', amount: 100 }],
      });
      const student = await Student.create({
        tenantId: tenants[tenant]._id,
        admissionNo: `F-${tenant}`,
        firstName: 'A',
        lastName: 'B',
      });
      await FeeAssignment.create({
        tenantId: tenants[tenant]._id,
        studentId: student._id,
        feeStructureId: structure._id,
        academicYearId: ctx[tenant].year._id,
        totalAmount: 100,
      });
      const res = await call('patch', `/fee/structures/${structure._id}`, who, tenant, body());
      expect({ tenant, status: res.status }).toEqual({ tenant, status: expectedStatus });
    }
  });
});

describe('the cycle-billing gate (R11, AC4)', () => {
  const cycleBody = (tenant) => ({
    name: `Monthly ${tenant} ${Date.now()}`,
    academicYearId: String(ctx[tenant].year._id),
    components: [{ label: 'Monthly', amount: 1500 }],
    cycle: 'monthly',
  });

  test('study center and tuition profile may create a cycle structure, forced per learner', async () => {
    for (const [who, tenant] of [
      ['studyOwner', 'study'],
      ['tuitionOwner', 'tuition'],
    ]) {
      const res = await call('post', '/fee/structures', who, tenant, cycleBody(tenant));
      expect({ tenant, status: res.status }).toEqual({ tenant, status: 201 });
      expect(res.body).toMatchObject({ cycle: 'monthly', applicableTo: 'student' });
      expect(res.body.autoAssign).toEqual({ created: 0, skipped: 0 });
    }
  });

  test('coaching profile, school and college are refused with 400', async () => {
    for (const [who, tenant] of [
      ['coachOwner', 'coach'],
      ['schoolOwner', 'school'],
      ['collegeOwner', 'college'],
    ]) {
      const res = await call('post', '/fee/structures', who, tenant, cycleBody(tenant));
      expect({ tenant, status: res.status }).toEqual({ tenant, status: 400 });
    }
  });

  test('editing a structure to add a cycle follows the same rule', async () => {
    const mk = (tenant) =>
      FeeStructure.create({
        tenantId: tenants[tenant]._id,
        name: `Edit ${tenant}`,
        academicYearId: ctx[tenant].year._id,
        components: [{ label: 'Fee', amount: 100 }],
      });
    const tuition = await mk('tuition');
    const coach = await mk('coach');
    expect(
      (
        await call('patch', `/fee/structures/${tuition._id}`, 'tuitionOwner', 'tuition', {
          cycle: 'weekly',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await call('patch', `/fee/structures/${coach._id}`, 'coachOwner', 'coach', {
          cycle: 'weekly',
        })
      ).status
    ).toBe(400);
  });

  test('a tuition learner can be put on a monthly plan; a coaching one cannot', async () => {
    const structure = await FeeStructure.create({
      tenantId: tenants.tuition._id,
      name: 'Plan monthly',
      academicYearId: ctx.tuition.year._id,
      applicableTo: 'student',
      cycle: 'monthly',
      components: [{ label: 'Monthly', amount: 1200 }],
    });
    const student = await Student.create({
      tenantId: tenants.tuition._id,
      admissionNo: 'T-PLAN',
      firstName: 'T',
      lastName: 'P',
    });
    const put = await call(
      'put',
      `/fee/students/${student._id}/structure`,
      'tuitionOwner',
      'tuition',
      {
        feeStructureId: String(structure._id),
      }
    );
    expect(put.status).toBe(201);
    expect(put.body).toMatchObject({ kind: 'plan', result: 'created' });
    const billing = await call(
      'get',
      `/fee/students/${student._id}/billing`,
      'tuitionOwner',
      'tuition'
    );
    expect(billing.status).toBe(200);
    expect(billing.body.plan.cycle).toBe('monthly');

    const denied = await call(
      'put',
      `/fee/students/${student._id}/structure`,
      'coachOwner',
      'coach',
      {
        feeStructureId: String(structure._id),
      }
    );
    expect(denied.status).toBe(403);
  });
});

describe('a part-failed exit refund (resume)', () => {
  test('the preview reports the pending plan and the next confirm finishes it', async () => {
    const l = await makeLearner('coach', {
      start: '2026-01-01',
      end: '2026-06-30',
      payments: [
        { amount: 10000, day: '2026-01-01', installmentIndex: 0 },
        { amount: 10000, day: '2026-01-02', installmentIndex: 0 },
        { amount: 10000, day: '2026-01-03', installmentIndex: 0 },
      ],
    });
    const original = FeePayment.prototype.save;
    let seen = 0;
    const spy = jest.spyOn(FeePayment.prototype, 'save').mockImplementation(function save(...a) {
      if (this.refunded === true && (seen += 1) === 2) return Promise.reject(new Error('blip'));
      return original.apply(this, a);
    });
    const body = { exitDate: '2026-03-01', reason: 'moved' };
    const failed = await call(
      'post',
      `/fee/students/${l.student._id}/exit-refund`,
      'coachOwner',
      'coach',
      body
    );
    spy.mockRestore();
    expect(failed.status).toBe(502);

    const preview = await call(
      'get',
      `/fee/students/${l.student._id}/exit-refund?exitDate=2026-03-01`,
      'coachAccountant',
      'coach'
    );
    expect(preview.status).toBe(200);
    expect(preview.body.pendingRefund).toBe(true);

    const retry = await call(
      'post',
      `/fee/students/${l.student._id}/exit-refund`,
      'coachOwner',
      'coach',
      body
    );
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ enrollmentStatus: 'dropped', refundable: 20055 });
    expect(await livePaid(l.assignment._id)).toBe(9945);
  });
});
