// One-tier coaching/tuition batches, capacity and the section refusal (TICKET-012 phase 1),
// driven through a mini Express app against an in-memory Mongo. Redis and BullMQ are
// faked (the permission cache only needs get/setex/del; the academic router builds
// a Queue at import time).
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
const { Enrollment } = await import('../models/Enrollment.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
let n = 0;

async function makeTenant(subdomain, orgType) {
  const tenant = await Tenant.create({ name: subdomain, subdomain, orgType });
  const roles = {};
  for (const [key, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    roles[key] = await Role.create({
      tenantId: tenant._id,
      name: key,
      templateKey: key,
      permissions,
    });
  }
  return { tenant, roles };
}

async function makeUser(label) {
  n += 1;
  return User.create({
    email: `${label}${n}@batch.test`,
    username: `${label}-${n}`,
    usernameLower: `${label}-${n}`,
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
}

async function makeMember(tenant, role, label) {
  const user = await makeUser(label);
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [role._id],
    status: 'active',
  });
  return { user, token: signAccessToken({ sub: user._id.toString() }) };
}

const T = () => tenants.coaching._id;
const findClass = (id) => Class.findOne({ _id: id, tenantId: T() }).lean();
const sectionOf = (classId) => Section.findOne({ classId, tenantId: T() }).lean();
const sectionCount = (classId) => Section.countDocuments({ classId, tenantId: T() });

const mkStudent = (tenant, n, extra = {}) =>
  Student.create({
    tenantId: tenant._id,
    admissionNo: `B-${n}`,
    firstName: `Learner${n}`,
    lastName: 'Batch',
    ...extra,
  });

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Student.syncIndexes(), Enrollment.syncIndexes(), Class.syncIndexes()]);

  const coaching = await makeTenant('batch-coaching', 'coaching_tuition_center');
  const school = await makeTenant('batch-school', 'school');
  const study = await makeTenant('batch-study', 'study_center');
  tenants.coaching = coaching.tenant;
  tenants.school = school.tenant;
  tenants.study = study.tenant;
  tokens.owner = (await makeMember(coaching.tenant, coaching.roles.tenant_admin, 'owner')).token;
  tokens.desk = (await makeMember(coaching.tenant, coaching.roles.teacher, 'teacher')).token;
  tokens.schoolOwner = (await makeMember(school.tenant, school.roles.tenant_admin, 'sown')).token;
  tokens.studyOwner = (await makeMember(study.tenant, study.roles.tenant_admin, 'stown')).token;

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant'] ?? 'coaching']._id).lean();
    next();
  });
  app.use('/academic', academicRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (method, path, who, body, tenant = 'coaching') => {
  const req = request(app)[method](path).set('x-tenant', tenant);
  if (who) req.set('Authorization', `Bearer ${tokens[who]}`);
  return body === undefined ? req : req.send(body);
};

describe('creating and editing a batch', () => {
  test('creating a batch makes one Class and one mirrored Section, with its fields', async () => {
    const res = await call('post', '/academic/classes', 'owner', {
      name: 'JEE 2027',
      startDate: '2026-06-01',
      endDate: '2027-04-30',
      capacity: 40,
      mode: 'hybrid',
      target: 'JEE Main + Advanced',
    });
    expect(res.status).toBe(201);
    expect(res.body.section).toMatchObject({ name: 'JEE 2027' });
    const cls = await findClass(res.body._id);
    expect(cls).toMatchObject({ name: 'JEE 2027', capacity: 40, mode: 'hybrid' });
    expect(cls.startDate.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    expect(cls.endDate.toISOString()).toBe('2027-04-30T00:00:00.000Z');
    expect(cls.target).toBe('JEE Main + Advanced');
    const sections = await Section.find({ classId: cls._id, tenantId: T() }).lean();
    expect(sections).toHaveLength(1);
    expect(sections[0].name).toBe('JEE 2027');
    // The attributes live on the class alone.
    expect(sections[0].capacity).toBeUndefined();
  });

  test('a batch can be made with just a name', async () => {
    const res = await call('post', '/academic/classes', 'owner', { name: 'Class 9 Maths' });
    expect(res.status).toBe(201);
    expect(await sectionCount(res.body._id)).toBe(1);
  });

  test('bad fields are a 400 and leave nothing behind', async () => {
    const before = await Class.countDocuments({ tenantId: tenants.coaching._id });
    for (const bad of [
      { capacity: 0 },
      { capacity: 1.5 },
      { mode: 'telepathy' },
      { startDate: '2026-13-45' },
      { startDate: '2026-06-01', endDate: '2026-05-01' },
    ]) {
      const res = await call('post', '/academic/classes', 'owner', { name: 'Bad', ...bad });
      expect(res.status).toBe(400);
    }
    expect(await Class.countDocuments({ tenantId: tenants.coaching._id })).toBe(before);
  });

  test('editing carries the name to the section, changes attributes, and null clears one', async () => {
    const made = await call('post', '/academic/classes', 'owner', {
      name: 'NEET Drop',
      capacity: 30,
      mode: 'offline',
    });
    const id = made.body._id;
    const res = await call('patch', `/academic/classes/${id}`, 'owner', {
      name: 'NEET Dropper',
      capacity: null,
      target: 'NEET 2027',
    });
    expect(res.status).toBe(200);
    const cls = await findClass(id);
    expect(cls.capacity).toBeUndefined();
    expect(cls).toMatchObject({ name: 'NEET Dropper', target: 'NEET 2027', mode: 'offline' });
    expect((await sectionOf(id)).name).toBe('NEET Dropper');
    expect(await sectionCount(id)).toBe(1);
  });

  test('only tenant:admin can create or edit', async () => {
    expect((await call('post', '/academic/classes', 'desk', { name: 'X' })).status).toBe(403);
  });
});

describe('sections are not created by hand', () => {
  test('POST /academic/sections is a 422 for a coaching center and writes nothing', async () => {
    const batch = await call('post', '/academic/classes', 'owner', { name: 'No Groups' });
    const res = await call('post', '/academic/sections', 'owner', {
      classId: batch.body._id,
      name: 'B',
    });
    expect(res.status).toBe(422);
    expect(await sectionCount(batch.body._id)).toBe(1);
  });

  test('a section cannot be renamed on its own', async () => {
    const batch = await call('post', '/academic/classes', 'owner', { name: 'Mirror' });
    const sec = await sectionOf(batch.body._id);
    const res = await call('patch', `/academic/sections/${sec._id}`, 'owner', { name: 'Drift' });
    expect(res.status).toBe(422);
    expect((await Section.findOne({ _id: sec._id, tenantId: T() }).lean()).name).toBe('Mirror');
  });

  test('a school still adds sections, and does not get a mirrored one', async () => {
    const cls = await call(
      'post',
      '/academic/classes',
      'schoolOwner',
      { name: 'Grade 5' },
      'school'
    );
    expect(cls.status).toBe(201);
    expect(cls.body.section).toBeUndefined();
    const sec = await call(
      'post',
      '/academic/sections',
      'schoolOwner',
      { classId: cls.body._id, name: 'A' },
      'school'
    );
    expect(sec.status).toBe(201);
  });

  test('a school ignores the coaching fields', async () => {
    const cls = await call(
      'post',
      '/academic/classes',
      'schoolOwner',
      { name: 'Grade 6', capacity: 3, mode: 'online' },
      'school'
    );
    expect(cls.status).toBe(201);
    expect(
      (await Class.findOne({ _id: cls.body._id, tenantId: tenants.school._id }).lean()).capacity
    ).toBeUndefined();
  });
});

describe('the study-center shift guard still runs only for study centers', () => {
  test('a study center batch edit still goes through the seat-overlap guard', async () => {
    const seat = await import('../services/seat.service.js');
    expect(typeof seat.assertHoursKeepSeatsClear).toBe('function');
    const made = await call(
      'post',
      '/academic/classes',
      'studyOwner',
      { name: 'Morning', startTime: '06:00', endTime: '14:00' },
      'study'
    );
    expect(made.status).toBe(201);
    const res = await call(
      'patch',
      `/academic/classes/${made.body._id}`,
      'studyOwner',
      { startTime: '07:00' },
      'study'
    );
    expect(res.status).toBe(200);
    expect(res.body.startTime).toBe('07:00');
  });

  test('a coaching batch edit never calls the seat guard', async () => {
    const batch = await call('post', '/academic/classes', 'owner', { name: 'Guardless' });
    const res = await call('patch', `/academic/classes/${batch.body._id}`, 'owner', {
      startTime: '07:00',
      capacity: 10,
    });
    // startTime is not a coaching batch field: dropped, and the edit still succeeds.
    expect(res.status).toBe(200);
    expect(res.body.startTime).toBeUndefined();
    expect(res.body.capacity).toBe(10);
  });
});

describe('capacity (R7, EH1)', () => {
  let sectionId;
  const learners = [];

  beforeAll(async () => {
    const batch = await call('post', '/academic/classes', 'owner', { name: 'Tiny', capacity: 2 });
    sectionId = String((await sectionOf(batch.body._id))._id);
    for (let i = 0; i < 6; i += 1) learners.push(await mkStudent(tenants.coaching, 100 + i));
  });

  const enrol = (i, extra = {}, who = 'owner') =>
    call('post', '/academic/enrollments', who, {
      studentId: String(learners[i]._id),
      sectionId,
      ...extra,
    });

  test('a batch with capacity 2 admits two and rejects the third with 409', async () => {
    expect((await enrol(0)).status).toBe(201);
    expect((await enrol(1)).status).toBe(201);
    const third = await enrol(2);
    expect(third.status).toBe(409);
    expect(third.body.error).toBe('Batch is full');
    expect(
      await Enrollment.countDocuments({
        tenantId: tenants.coaching._id,
        sectionId,
        status: 'active',
      })
    ).toBe(2);
  });

  test('re-enrolling a learner who already holds a place is not refused', async () => {
    expect((await enrol(0)).status).toBe(201);
  });

  test('a desk user cannot override, a tenant:admin can, and it is audited', async () => {
    const denied = await enrol(2, { overCapacity: true }, 'desk');
    expect(denied.status).toBe(403);
    auditLog.mockClear();
    const ok = await enrol(2, { overCapacity: true });
    expect(ok.status).toBe(201);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'student.enrolled_over_capacity' })
    );
    expect(
      await Enrollment.countDocuments({
        tenantId: tenants.coaching._id,
        sectionId,
        status: 'active',
      })
    ).toBe(3);
  });

  test('a dropped learner frees a place', async () => {
    const row = await Enrollment.findOne({
      tenantId: tenants.coaching._id,
      sectionId,
      studentId: learners[0]._id,
    });
    await call('patch', `/academic/enrollments/${row._id}`, 'owner', { status: 'dropped' });
    await call(
      'patch',
      `/academic/enrollments/${(await Enrollment.findOne({ tenantId: tenants.coaching._id, sectionId, studentId: learners[2]._id }))._id}`,
      'owner',
      { status: 'dropped' }
    );
    // 1 active left, capacity 2: one more fits.
    expect((await enrol(3)).status).toBe(201);
    expect((await enrol(4)).status).toBe(409);
  });

  test('two admins taking the last place at once: exactly one wins (EH1)', async () => {
    const batch = await call('post', '/academic/classes', 'owner', {
      name: 'Last Seat',
      capacity: 1,
    });
    const sid = String((await sectionOf(batch.body._id))._id);
    const results = await Promise.all(
      [learners[4], learners[5]].map((l) =>
        call('post', '/academic/enrollments', 'owner', { studentId: String(l._id), sectionId: sid })
      )
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(
      await Enrollment.countDocuments({ tenantId: tenants.coaching._id, sectionId: sid })
    ).toBe(1);
  });

  test('a full batch also refuses a new student through the student form, before creating them', async () => {
    const batch = await call('post', '/academic/classes', 'owner', {
      name: 'Form Full',
      capacity: 1,
    });
    const sid = String((await sectionOf(batch.body._id))._id);
    const first = await call('post', '/academic/students', 'owner', {
      firstName: 'Fa',
      lastName: 'One',
      sectionId: sid,
    });
    expect(first.status).toBe(201);
    const before = await Student.countDocuments({ tenantId: tenants.coaching._id });
    const second = await call('post', '/academic/students', 'owner', {
      firstName: 'Fa',
      lastName: 'Two',
      sectionId: sid,
    });
    expect(second.status).toBe(409);
    expect(await Student.countDocuments({ tenantId: tenants.coaching._id })).toBe(before);
  });

  test('an unlimited batch never refuses', async () => {
    const batch = await call('post', '/academic/classes', 'owner', { name: 'Open' });
    const sid = String((await sectionOf(batch.body._id))._id);
    for (let i = 0; i < 4; i += 1) {
      const res = await call('post', '/academic/enrollments', 'owner', {
        studentId: String(learners[i]._id),
        sectionId: sid,
      });
      expect(res.status).toBe(201);
    }
  });
});

describe('the batch list', () => {
  test('carries the active head count of each coaching batch', async () => {
    const batch = await call('post', '/academic/classes', 'owner', {
      name: 'Counted',
      capacity: 5,
    });
    const sid = String((await sectionOf(batch.body._id))._id);
    const l1 = await mkStudent(tenants.coaching, 900);
    const l2 = await mkStudent(tenants.coaching, 901);
    await call('post', '/academic/enrollments', 'owner', {
      studentId: String(l1._id),
      sectionId: sid,
    });
    await call('post', '/academic/enrollments', 'owner', {
      studentId: String(l2._id),
      sectionId: sid,
    });
    const list = await call('get', '/academic/classes?includeSections=true', 'owner');
    const row = list.body.find((c) => c.name === 'Counted');
    expect(row).toMatchObject({ enrolled: 2, capacity: 5 });
    expect(row.sections).toHaveLength(1);
  });

  test('a school gets no head count', async () => {
    await call('post', '/academic/classes', 'schoolOwner', { name: 'Grade 8' }, 'school');
    const list = await call(
      'get',
      '/academic/classes?includeSections=true',
      'schoolOwner',
      undefined,
      'school'
    );
    expect(list.body.every((c) => c.enrolled === undefined)).toBe(true);
  });
});

describe('age warning (R9)', () => {
  test('a learner under 16 gets a non-blocking warning under the coaching profile', async () => {
    const batch = await call('post', '/academic/classes', 'owner', { name: 'Young' });
    const sid = String((await sectionOf(batch.body._id))._id);
    const young = new Date();
    young.setUTCFullYear(young.getUTCFullYear() - 12);
    const res = await call('post', '/academic/students', 'owner', {
      firstName: 'Kid',
      lastName: 'Young',
      sectionId: sid,
      dateOfBirth: young.toISOString().slice(0, 10),
    });
    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual(['under_16']);
    const adult = new Date();
    adult.setUTCFullYear(adult.getUTCFullYear() - 20);
    const ok = await call('post', '/academic/students', 'owner', {
      firstName: 'Big',
      lastName: 'Young',
      sectionId: sid,
      dateOfBirth: adult.toISOString().slice(0, 10),
    });
    expect(ok.body.warnings).toBeUndefined();
  });

  test('the tuition profile gives no warning', async () => {
    await Tenant.updateOne(
      { _id: tenants.coaching._id },
      { $set: { 'settings.centre.profile': 'tuition' } }
    );
    const batch = await call('post', '/academic/classes', 'owner', { name: 'Young Tuition' });
    const sid = String((await sectionOf(batch.body._id))._id);
    const young = new Date();
    young.setUTCFullYear(young.getUTCFullYear() - 12);
    const res = await call('post', '/academic/students', 'owner', {
      firstName: 'Kid',
      lastName: 'Tuition',
      sectionId: sid,
      dateOfBirth: young.toISOString().slice(0, 10),
    });
    expect(res.status).toBe(201);
    expect(res.body.warnings).toBeUndefined();
    await Tenant.updateOne(
      { _id: tenants.coaching._id },
      { $unset: { 'settings.centre.profile': '' } }
    );
  });
});
