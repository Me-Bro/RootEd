// The inline hasSeats() forks in shared routes: same endpoint, different answer for a study center
// and for any other org. Each case asserts both sides, so a change made for a school cannot
// quietly alter a study center (or the reverse). Whole-route gates are in orgBoundaryRoutes.test.js.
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

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { Tenant } = await import('../models/Tenant.js');
const { Role, DEFAULT_ROLE_TEMPLATES } = await import('../models/Role.js');
const { User } = await import('../models/User.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: feeRouter } = await import('../routes/fee.js');
const { default: tenantRouter } = await import('../routes/tenant.js');
const { default: expenseRouter } = await import('../routes/expense.js');
const { resolveCentreSettings } = await import('../utils/centreSettings.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { studentCreateSchemaFor, studentUpdateSchemaFor } = await import('@rooted/shared/schemas');

const OTHER_ORGS = ['school', 'college', 'coaching_tuition_center'];
// Orgs with the school's two tiers and no centre settings. A coaching or tuition center has
// one tier (the batch) and its own profile settings since TICKET-012.
const PLAIN_ORGS = ['school', 'college'];
const ORGS = [...OTHER_ORGS, 'study_center'];

const tenants = {};
const tokens = {};
const years = {};
let mongod;
let app;
let n = 0;

async function makeTenantWithAdmin(orgType) {
  const tenant = await Tenant.create({
    name: orgType,
    subdomain: `fork-${orgType.replace('_', '-')}`,
    orgType,
  });
  let adminRole;
  for (const [key, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    const role = await Role.create({
      tenantId: tenant._id,
      name: key,
      templateKey: key,
      permissions,
    });
    if (key === 'tenant_admin') adminRole = role;
  }
  n += 1;
  const user = await User.create({
    email: `admin${n}@fork.test`,
    username: `fork-admin-${n}`,
    usernameLower: `fork-admin-${n}`,
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [adminRole._id],
    status: 'active',
  });
  years[orgType] = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Year',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
  tenants[orgType] = tenant;
  tokens[orgType] = signAccessToken({ sub: user._id.toString() });
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  for (const orgType of ORGS) await makeTenantWithAdmin(orgType);

  app = express();
  app.use(express.json());
  // Like resolveTenant: a fresh lean object per request, so a saved setting shows up next time.
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-org']]._id).lean();
    next();
  });
  app.use('/academic', academicRouter);
  app.use('/fee', feeRouter);
  app.use('/tenant', tenantRouter);
  app.use('/expense', expenseRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (method, path, orgType, body) => {
  const agent = request(app);
  const req = agent[method](path)
    .set('x-org', orgType)
    .set('Authorization', `Bearer ${tokens[orgType]}`);
  return body === undefined ? req : req.send(body);
};

const makeClass = (orgType, name = 'Grade 1') =>
  Class.create({ tenantId: tenants[orgType]._id, name, gradeLevel: 1 });

describe('batches and sections (academic.js)', () => {
  test('a class keeps its plain shape in a school or college and gains a mirrored section in a one-tier center', async () => {
    for (const orgType of PLAIN_ORGS) {
      const res = await call('post', '/academic/classes', orgType, {
        name: `Plain ${orgType}`,
        gradeLevel: 2,
      });
      expect({ orgType, status: res.status, section: res.body.section }).toEqual({
        orgType,
        status: 201,
        section: undefined,
      });
      expect(
        await Section.countDocuments({ tenantId: tenants[orgType]._id, classId: res.body._id })
      ).toBe(0);
    }
    const coaching = await call('post', '/academic/classes', 'coaching_tuition_center', {
      name: 'JEE 2027',
      capacity: 30,
    });
    expect(coaching.status).toBe(201);
    expect(coaching.body.section).toMatchObject({ name: 'JEE 2027' });
    const centre = await call('post', '/academic/classes', 'study_center', {
      name: 'Morning',
      startTime: '06:00',
      endTime: '14:00',
    });
    expect(centre.status).toBe(201);
    expect(centre.body.section).toMatchObject({ name: 'Morning', startTime: '06:00' });
  });

  test('POST /sections: a school or college creates one, a one-tier center is told to create a batch', async () => {
    for (const orgType of PLAIN_ORGS) {
      const cls = await makeClass(orgType, `For sections ${orgType}`);
      const res = await call('post', '/academic/sections', orgType, {
        classId: String(cls._id),
        name: 'A',
      });
      expect({ orgType, status: res.status }).toEqual({ orgType, status: 201 });
    }
    const coachingClass = await makeClass('coaching_tuition_center', 'Coaching class');
    const coaching = await call('post', '/academic/sections', 'coaching_tuition_center', {
      classId: String(coachingClass._id),
      name: 'A',
    });
    expect(coaching.status).toBe(422);
    const cls = await makeClass('study_center', 'Centre class');
    const res = await call('post', '/academic/sections', 'study_center', {
      classId: String(cls._id),
      name: 'A',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/own shift/);
  });

  test('PATCH /sections/:id: a school or college may rename, a one-tier center must edit the batch', async () => {
    for (const orgType of PLAIN_ORGS) {
      const cls = await makeClass(orgType, `Rename ${orgType}`);
      const section = await Section.create({
        tenantId: tenants[orgType]._id,
        classId: cls._id,
        name: 'Old',
      });
      const res = await call('patch', `/academic/sections/${section._id}`, orgType, {
        name: 'New',
      });
      expect({ orgType, status: res.status, name: res.body.name }).toEqual({
        orgType,
        status: 200,
        name: 'New',
      });
    }
    const coachingClass = await makeClass('coaching_tuition_center', 'Coaching mirror');
    const coachingSection = await Section.create({
      tenantId: tenants.coaching_tuition_center._id,
      classId: coachingClass._id,
      name: 'Coaching mirror',
    });
    const coachingRes = await call(
      'patch',
      `/academic/sections/${coachingSection._id}`,
      'coaching_tuition_center',
      { name: 'Drift' }
    );
    expect(coachingRes.status).toBe(422);
    const cls = await makeClass('study_center', 'Mirror');
    const section = await Section.create({
      tenantId: tenants.study_center._id,
      classId: cls._id,
      name: 'Mirror',
    });
    const res = await call('patch', `/academic/sections/${section._id}`, 'study_center', {
      name: 'Drift',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Edit the batch/);
  });

  test('GET /students/next-admission-no exists for study, coaching and tuition centers only', async () => {
    for (const orgType of ['school', 'college']) {
      const res = await call('get', '/academic/students/next-admission-no', orgType);
      expect({ orgType, status: res.status }).toEqual({ orgType, status: 404 });
    }
    for (const orgType of ['coaching_tuition_center', 'study_center']) {
      const res = await call('get', '/academic/students/next-admission-no', orgType);
      expect({ orgType, status: res.status }).toEqual({ orgType, status: 200 });
      expect(res.body.admissionNo).toEqual(expect.any(String));
    }
  });
});

describe('fee structures (fee.js)', () => {
  const body = (orgType, extra = {}) => ({
    name: `Fee ${Math.random().toString(36).slice(2, 8)}`,
    academicYearId: String(years[orgType]._id),
    components: [{ label: 'Seat', amount: 1500 }],
    ...extra,
  });

  test('plans and billing cycles are refused outside a study center', async () => {
    for (const orgType of OTHER_ORGS) {
      const plan = await call(
        'post',
        '/fee/structures',
        orgType,
        body(orgType, { plan: { kind: 'day_pass', durationDays: 1 } })
      );
      expect({ orgType, status: plan.status, error: plan.body.error }).toEqual({
        orgType,
        status: 400,
        error: 'Plans are only available for study centers',
      });
      const cycle = await call(
        'post',
        '/fee/structures',
        orgType,
        body(orgType, { cycle: 'monthly' })
      );
      expect({ orgType, status: cycle.status, error: cycle.body.error }).toEqual({
        orgType,
        status: 400,
        error: 'Billing cycles are only available for study centers',
      });
    }
    const ok = await call(
      'post',
      '/fee/structures',
      'study_center',
      body('study_center', { cycle: 'monthly' })
    );
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ cycle: 'monthly', applicableTo: 'student' });
  });

  test('a plain structure keeps its scope outside a study center and is forced per learner inside one', async () => {
    const school = await call(
      'post',
      '/fee/structures',
      'school',
      body('school', { applicableTo: 'all' })
    );
    expect(school.status).toBe(201);
    expect(school.body.applicableTo).toBe('all');
    const centre = await call(
      'post',
      '/fee/structures',
      'study_center',
      body('study_center', { applicableTo: 'all' })
    );
    expect(centre.status).toBe(201);
    expect(centre.body.applicableTo).toBe('student');
  });

  test('assigning a structure to a section is a study center refusal, and not one elsewhere', async () => {
    const centre = await call(
      'post',
      `/fee/structures/${years.study_center._id}/assign`,
      'study_center',
      {
        sectionId: String(years.study_center._id),
      }
    );
    expect(centre.status).toBe(400);
    expect(centre.body.error).toMatch(/from the student form/);
    for (const orgType of OTHER_ORGS) {
      const made = await call('post', '/fee/structures', orgType, body(orgType));
      const cls = await makeClass(orgType, `Assign ${orgType}`);
      const section = await Section.create({
        tenantId: tenants[orgType]._id,
        classId: cls._id,
        name: 'A',
      });
      const res = await call('post', `/fee/structures/${made.body._id}/assign`, orgType, {
        sectionId: String(section._id),
      });
      expect({ orgType, status: res.status }).toEqual({ orgType, status: 200 });
    }
  });
});

describe('tenant settings (tenant.js)', () => {
  test('GET /settings carries the centre settings only for a study center, and the profile for coaching', async () => {
    const coaching = await call('get', '/tenant/settings', 'coaching_tuition_center');
    expect(coaching.body.centre).toEqual({ profile: 'coaching' });
    for (const orgType of PLAIN_ORGS) {
      const res = await call('get', '/tenant/settings', orgType);
      expect({ orgType, status: res.status, centre: res.body.centre }).toEqual({
        orgType,
        status: 200,
        centre: undefined,
      });
    }
    const centre = await call('get', '/tenant/settings', 'study_center');
    expect(centre.status).toBe(200);
    expect(centre.body.centre).toMatchObject({
      openTime: '06:00',
      closeTime: '22:00',
      discountPolicy: 'owner',
    });
  });

  test('PATCH /settings with centre fields and POST /centre/qr are refused outside a study center', async () => {
    // A coaching center may save its profile, but not a study center's settings.
    const coachingPatch = await call('patch', '/tenant/settings', 'coaching_tuition_center', {
      centre: { discountPolicy: 'desk' },
    });
    expect(coachingPatch.status).toBe(400);
    expect((await call('post', '/tenant/centre/qr', 'coaching_tuition_center')).status).toBe(400);
    for (const orgType of PLAIN_ORGS) {
      const patch = await call('patch', '/tenant/settings', orgType, {
        centre: { discountPolicy: 'desk' },
      });
      expect({ orgType, status: patch.status, error: patch.body.error }).toEqual({
        orgType,
        status: 400,
        error: 'Centre settings are only available for study centers',
      });
      const qr = await call('post', '/tenant/centre/qr', orgType);
      expect({ orgType, status: qr.status }).toEqual({ orgType, status: 400 });
      expect((await Tenant.findById(tenants[orgType]._id).lean()).settings?.centre).toBeUndefined();
    }
    const patch = await call('patch', '/tenant/settings', 'study_center', {
      centre: { discountPolicy: 'desk' },
    });
    expect(patch.status).toBe(200);
    const qr = await call('post', '/tenant/centre/qr', 'study_center');
    expect(qr.status).toBe(200);
    expect(qr.body.qrToken).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('expenses (expense.js centreOnly fall-through)', () => {
  // A school-shaped body: invoiceDate is not a field of the strict centre schema, so a 201 can
  // only come from the school handler behind the study-center one.
  const schoolBody = {
    title: 'Chairs',
    category: 'furniture',
    amount: 1200,
    invoiceDate: '2026-12-01',
  };

  test('other orgs reach the school handler, a study center gets the centre one', async () => {
    for (const orgType of OTHER_ORGS) {
      const res = await call('post', '/expense/entries', orgType, schoolBody);
      expect({ orgType, status: res.status, title: res.body.title }).toEqual({
        orgType,
        status: 201,
        title: 'Chairs',
      });
    }
    const centre = await call('post', '/expense/entries', 'study_center', schoolBody);
    expect(centre.status).toBe(400);
    const centreOk = await call('post', '/expense/entries', 'study_center', {
      category: 'rent',
      amount: 1200,
    });
    expect(centreOk.status).toBe(201);
    expect(centreOk.body.status).toBe('approved');
  });
});

describe('pure forks', () => {
  test('the discount policy defaults to owner for a study center and to staff elsewhere', () => {
    for (const orgType of OTHER_ORGS) {
      expect({ orgType, policy: resolveCentreSettings({ orgType }).discountPolicy }).toEqual({
        orgType,
        policy: 'staff',
      });
    }
    expect(resolveCentreSettings({ orgType: 'study_center' }).discountPolicy).toBe('owner');
    // A saved value wins for every org type.
    expect(
      resolveCentreSettings({ orgType: 'school', settings: { centre: { discountPolicy: 'desk' } } })
        .discountPolicy
    ).toBe('desk');
  });

  test('an admission number is required to add a learner at a school or college only', () => {
    const person = { firstName: 'Asha', lastName: 'Rao' };
    for (const orgType of ['school', 'college']) {
      const res = studentCreateSchemaFor(orgType).safeParse(person);
      expect({ orgType, ok: res.success }).toEqual({ orgType, ok: false });
    }
    for (const orgType of ['coaching_tuition_center', 'study_center']) {
      const res = studentCreateSchemaFor(orgType).safeParse(person);
      expect({ orgType, ok: res.success }).toEqual({ orgType, ok: true });
    }
  });

  test('graduated is a student status outside a study center only', () => {
    for (const orgType of OTHER_ORGS) {
      const res = studentUpdateSchemaFor(orgType).safeParse({ status: 'graduated' });
      expect({ orgType, ok: res.success }).toEqual({ orgType, ok: true });
    }
    const centre = studentUpdateSchemaFor('study_center').safeParse({ status: 'graduated' });
    expect(centre.success).toBe(false);
    expect(studentUpdateSchemaFor('study_center').safeParse({ status: 'withdrawn' }).success).toBe(
      true
    );
  });
});
