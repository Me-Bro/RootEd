// TICKET-012 phase 6 (R45, EH7, AC13): admitting a lead creates the student, the enrolment and
// optionally a fee assignment in one request, idempotently, behind the capacity rule.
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
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Student } = await import('../models/Student.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { Lead } = await import('../models/Lead.js');
const { Counter } = await import('../models/Counter.js');
const { FeeStructure } = await import('../models/FeeStructure.js');
const { FeeAssignment } = await import('../models/FeeAssignment.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: leadsRouter } = await import('../routes/leads.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

let mongod;
let app;
let tenant;
let token;
let year;
const BYPASS = { _bypassTenantScope: true };
let n = 0;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([
    Lead.syncIndexes(),
    Student.syncIndexes(),
    Enrollment.syncIndexes(),
    FeeAssignment.syncIndexes(),
  ]);
  tenant = await Tenant.create({
    name: 'Admit',
    subdomain: 'admit',
    orgType: 'coaching_tuition_center',
    settings: { centre: { profile: 'coaching' } },
  });
  const role = await Role.create({
    tenantId: tenant._id,
    name: 'tenant_admin',
    templateKey: 'tenant_admin',
    permissions: DEFAULT_ROLE_TEMPLATES.tenant_admin,
  });
  const user = await User.create({
    email: 'owner@admit.test',
    username: 'admit-owner',
    usernameLower: 'admit-owner',
    firstName: 'Owner',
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
  token = signAccessToken({ sub: user._id.toString() });
  year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2030-12-31'),
    isActive: true,
  });

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenant._id).lean();
    next();
  });
  app.use('/leads', leadsRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  auditLog.mockClear();
  jest.restoreAllMocks();
  for (const m of [Lead, Student, Enrollment, FeeAssignment, Counter]) {
    await m.deleteMany({}, BYPASS);
  }
});

const call = (method, path, body) => {
  const req = request(app)[method](path).set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
};

async function makeBatch(name, capacity) {
  n += 1;
  const klass = await Class.create({ tenantId: tenant._id, name: `${name}-${n}`, capacity });
  const section = await Section.create({
    tenantId: tenant._id,
    classId: klass._id,
    name: klass.name,
  });
  return { klass, section };
}

async function makeLead(batch, o = {}) {
  n += 1;
  const res = await call('post', '/leads', {
    name: 'Riya Sharma',
    phone: `90000${String(n).padStart(5, '0')}`,
    parentName: 'Anil Sharma',
    source: 'referral',
    ...(batch ? { batchId: String(batch.klass._id) } : {}),
    ...o,
  });
  expect(res.status).toBe(201);
  return res.body.lead;
}

const rows = async () => ({
  students: await Student.find({}, null, BYPASS).lean(),
  enrollments: await Enrollment.find({}, null, BYPASS).lean(),
});

describe('POST /leads/:id/admit', () => {
  test('creates the student (auto number, phone and parent copied), the enrolment, and links the lead', async () => {
    const batch = await makeBatch('JEE');
    const lead = await makeLead(batch);
    const res = await call('post', `/leads/${lead._id}/admit`, {});
    expect(res.status).toBe(201);

    const { students, enrollments } = await rows();
    expect(students).toHaveLength(1);
    const [s] = students;
    expect(s).toMatchObject({
      admissionNo: '1',
      firstName: 'Riya',
      lastName: 'Sharma',
      phone: lead.phone,
      status: 'active',
    });
    expect(s.parentContacts[0]).toMatchObject({ name: 'Anil Sharma', phone: lead.phone });
    expect(String(s.sectionId)).toBe(String(batch.section._id));
    expect(enrollments).toHaveLength(1);
    expect(enrollments[0]).toMatchObject({ status: 'active' });
    expect(String(enrollments[0].studentId)).toBe(String(s._id));

    const stored = await Lead.findById(lead._id, null, BYPASS).lean();
    expect(stored.stage).toBe('admitted');
    expect(String(stored.studentId)).toBe(String(s._id));
    expect(res.body.student._id).toBe(String(s._id));
    expect(res.body.lead.stage).toBe('admitted');
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'lead.admit' }));
  });

  test('the form can correct the name and pick the batch the lead did not have', async () => {
    const batch = await makeBatch('NEET');
    const lead = await makeLead(null, { name: 'Single' });
    const res = await call('post', `/leads/${lead._id}/admit`, {
      firstName: 'Sia',
      lastName: 'Rao',
      batchId: String(batch.klass._id),
    });
    expect(res.status).toBe(201);
    const { students } = await rows();
    expect(students[0]).toMatchObject({ firstName: 'Sia', lastName: 'Rao' });
  });

  test('a one-word name still makes a valid student', async () => {
    const batch = await makeBatch('JEE');
    const lead = await makeLead(batch, { name: 'Madonna' });
    expect((await call('post', `/leads/${lead._id}/admit`, {})).status).toBe(201);
    const { students } = await rows();
    expect(students[0].firstName).toBe('Madonna');
    expect(students[0].lastName).toBeTruthy();
  });

  test('a second call returns the same student with 200 and creates nothing (EH7)', async () => {
    const batch = await makeBatch('JEE');
    const lead = await makeLead(batch);
    const first = await call('post', `/leads/${lead._id}/admit`, {});
    const second = await call('post', `/leads/${lead._id}/admit`, {});
    expect(second.status).toBe(200);
    expect(second.body.student._id).toBe(first.body.student._id);
    const { students, enrollments } = await rows();
    expect(students).toHaveLength(1);
    expect(enrollments).toHaveLength(1);
  });

  test('two admits at once yield one student and one enrolment', async () => {
    const batch = await makeBatch('JEE', 5);
    const lead = await makeLead(batch);
    const [a, b] = await Promise.all([
      call('post', `/leads/${lead._id}/admit`, {}),
      call('post', `/leads/${lead._id}/admit`, {}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.student._id).toBe(b.body.student._id);
    const { students, enrollments } = await rows();
    expect(students).toHaveLength(1);
    expect(enrollments).toHaveLength(1);
  });

  test('a full batch is a 409 and leaves the lead and the roster untouched', async () => {
    const batch = await makeBatch('Tiny', 1);
    const seated = await Student.create({
      tenantId: tenant._id,
      admissionNo: 'X1',
      firstName: 'Seated',
      lastName: 'Student',
    });
    await Enrollment.create({
      tenantId: tenant._id,
      studentId: seated._id,
      sectionId: batch.section._id,
    });
    const lead = await makeLead(batch);
    const res = await call('post', `/leads/${lead._id}/admit`, {});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/full/i);
    const stored = await Lead.findById(lead._id, null, BYPASS).lean();
    expect(stored.stage).toBe('new');
    expect(stored.studentId).toBeUndefined();
    expect(await Student.countDocuments({}, BYPASS)).toBe(1);
    expect(await Enrollment.countDocuments({}, BYPASS)).toBe(1);
  });

  test('a failed enrolment leaves no student behind and the lead unchanged (failure injection)', async () => {
    const batch = await makeBatch('JEE');
    const lead = await makeLead(batch);
    jest.spyOn(Enrollment, 'updateOne').mockRejectedValueOnce(new Error('disk on fire'));
    const res = await call('post', `/leads/${lead._id}/admit`, {});
    expect(res.status).toBe(500);
    expect(await Student.countDocuments({}, BYPASS)).toBe(0);
    expect(await Enrollment.countDocuments({}, BYPASS)).toBe(0);
    const stored = await Lead.findById(lead._id, null, BYPASS).lean();
    expect(stored.stage).toBe('new');
    expect(stored.studentId).toBeUndefined();
    expect(stored.admitLockUntil).toBeUndefined();

    // The retry works: the failed attempt did not wedge the lead.
    const retry = await call('post', `/leads/${lead._id}/admit`, {});
    expect(retry.status).toBe(201);
    expect(await Student.countDocuments({}, BYPASS)).toBe(1);
    expect(await Enrollment.countDocuments({}, BYPASS)).toBe(1);
  });

  test('a lost lead cannot be admitted; reopen it first', async () => {
    const batch = await makeBatch('JEE');
    const lead = await makeLead(batch);
    await call('post', `/leads/${lead._id}/stage`, { stage: 'lost', reason: 'x' });
    expect((await call('post', `/leads/${lead._id}/admit`, {})).status).toBe(409);
    await call('post', `/leads/${lead._id}/stage`, { stage: 'contacted' });
    expect((await call('post', `/leads/${lead._id}/admit`, {})).status).toBe(201);
  });

  test('no batch anywhere is a 422 and writes nothing', async () => {
    const lead = await makeLead(null);
    const res = await call('post', `/leads/${lead._id}/admit`, {});
    expect(res.status).toBe(422);
    expect(await Student.countDocuments({}, BYPASS)).toBe(0);
  });

  test("another organisation's batch is a 404", async () => {
    const other = await Tenant.create({ name: 'o', subdomain: 'o-admit', orgType: 'school' });
    const foreign = await Class.create({ tenantId: other._id, name: 'Foreign' });
    const lead = await makeLead(null);
    const res = await call('post', `/leads/${lead._id}/admit`, { batchId: String(foreign._id) });
    expect(res.status).toBe(404);
    expect(await Student.countDocuments({}, BYPASS)).toBe(0);
  });

  test('assigns a one-off fee structure when one is chosen', async () => {
    const batch = await makeBatch('JEE');
    const structure = await FeeStructure.create({
      tenantId: tenant._id,
      academicYearId: year._id,
      name: 'Registration',
      components: [{ label: 'Registration', amount: 500, isMandatory: true }],
      dueDate: new Date('2026-12-31'),
    });
    const lead = await makeLead(batch);
    const res = await call('post', `/leads/${lead._id}/admit`, {
      feeStructureId: String(structure._id),
    });
    expect(res.status).toBe(201);
    expect(res.body.feeError).toBeUndefined();
    const assigned = await FeeAssignment.find({}, null, BYPASS).lean();
    expect(assigned).toHaveLength(1);
    expect(String(assigned[0].studentId)).toBe(res.body.student._id);
  });

  test('an unknown fee structure is a 404 before anything is written', async () => {
    const batch = await makeBatch('JEE');
    const lead = await makeLead(batch);
    const res = await call('post', `/leads/${lead._id}/admit`, {
      feeStructureId: '64b64b64b64b64b64b64b64b',
    });
    expect(res.status).toBe(404);
    expect(await Student.countDocuments({}, BYPASS)).toBe(0);
  });

  test('the next admission number follows the existing ones', async () => {
    const batch = await makeBatch('JEE');
    const a = await makeLead(batch);
    const b = await makeLead(batch);
    await call('post', `/leads/${a._id}/admit`, {});
    await call('post', `/leads/${b._id}/admit`, {});
    const { students } = await rows();
    expect(students.map((s) => s.admissionNo).sort()).toEqual(['1', '2']);
  });
});
