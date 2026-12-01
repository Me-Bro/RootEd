// Tenant isolation for the Study Center models. Two study centers; the owner of B holds every
// permission in B and none in A, and asks for A's seat, hold, visit, learner, plan and walk-in by
// id. Each must answer as if the record did not exist (404, not 403, which would confirm it),
// and A's data must be untouched afterwards.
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
const { Student } = await import('../models/Student.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Seat } = await import('../models/Seat.js');
const { SeatAllocation } = await import('../models/SeatAllocation.js');
const { Visit } = await import('../models/Visit.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { FeeStructure } = await import('../models/FeeStructure.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: walkInRouter } = await import('../routes/walkins.js');
const { default: seatsRouter } = await import('../routes/seats.js');
const { default: visitsRouter } = await import('../routes/visits.js');
const { default: studentHistoryRouter } = await import('../routes/studentHistory.js');
const { default: feeRouter } = await import('../routes/fee.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
const a = {}; // tenant A's records
let ownB; // a cycle fee structure that does belong to B
let n = 0;
const TODAY = new Date().toISOString().slice(0, 10);

async function makeCentre(subdomain) {
  const tenant = await Tenant.create({ name: subdomain, subdomain, orgType: 'study_center' });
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
    email: `owner${n}@iso.test`,
    username: `iso-owner-${n}`,
    usernameLower: `iso-owner-${n}`,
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
  const year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
  return { tenant, user, year, token: signAccessToken({ sub: user._id.toString() }) };
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  const A = await makeCentre('iso-a');
  const B = await makeCentre('iso-b');
  tenants.a = A.tenant;
  tenants.b = B.tenant;
  tokens.a = A.token;
  tokens.b = B.token;

  const klass = await Class.create({
    tenantId: A.tenant._id,
    name: 'Morning',
    startTime: '06:00',
    endTime: '14:00',
  });
  a.section = await Section.create({
    tenantId: A.tenant._id,
    classId: klass._id,
    name: 'Morning',
    startTime: '06:00',
    endTime: '14:00',
  });
  a.seat = await Seat.create({ tenantId: A.tenant._id, label: 'A-1' });
  a.freeSeat = await Seat.create({ tenantId: A.tenant._id, label: 'A-2' });
  a.member = await Student.create({
    tenantId: A.tenant._id,
    admissionNo: 'S-1',
    firstName: 'Asha',
    lastName: 'A',
  });
  a.walkIn = await Student.create({
    tenantId: A.tenant._id,
    admissionNo: 'W-1',
    firstName: 'Visitor',
    lastName: 'A',
    kind: 'walk_in',
    phone: '9876543210',
  });
  a.hold = await SeatAllocation.create({
    tenantId: A.tenant._id,
    seatId: a.seat._id,
    studentId: a.member._id,
    sectionId: a.section._id,
  });
  a.visit = await Visit.create({
    tenantId: A.tenant._id,
    studentId: a.walkIn._id,
    seatId: a.freeSeat._id,
    inAt: new Date(),
    isOpen: true,
    recordedBy: A.user._id,
  });
  a.plan = await FeeStructure.create({
    tenantId: A.tenant._id,
    name: 'A monthly',
    academicYearId: A.year._id,
    components: [{ label: 'Seat', amount: 1500 }],
    cycle: 'monthly',
    applicableTo: 'student',
  });
  ownB = await FeeStructure.create({
    tenantId: B.tenant._id,
    name: 'B monthly',
    academicYearId: B.year._id,
    components: [{ label: 'Seat', amount: 1500 }],
    cycle: 'monthly',
    applicableTo: 'student',
  });

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant']]._id).lean();
    next();
  });
  app.use('/academic', academicRouter);
  app.use('/academic', walkInRouter);
  app.use('/academic', seatsRouter);
  app.use('/academic', visitsRouter);
  app.use('/academic', studentHistoryRouter);
  app.use('/fee', feeRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

// B's owner, against B's own tenant, holding A's ids.
const asB = (method, path, body) => {
  const agent = request(app);
  const req = agent[method](path).set('x-tenant', 'b').set('Authorization', `Bearer ${tokens.b}`);
  return body === undefined ? req : req.send(body);
};

describe("another centre's ids answer 404", () => {
  test.each([
    ['PATCH a seat', () => asB('patch', `/academic/seats/${a.seat._id}`, { label: 'Hijacked' })],
    ['DELETE a seat', () => asB('delete', `/academic/seats/${a.freeSeat._id}`)],
    [
      'PATCH a seat hold (end it)',
      () => asB('patch', `/academic/seat-allocations/${a.hold._id}`, { action: 'end' }),
    ],
    ['POST a check-out', () => asB('post', `/academic/visits/${a.visit._id}/check-out`, {})],
    ['GET a learner history', () => asB('get', `/academic/students/${a.member._id}/history`)],
    ['GET a learner visits', () => asB('get', `/academic/students/${a.member._id}/visits`)],
    [
      'POST erase a walk-in contact',
      () => asB('post', `/academic/walk-ins/${a.walkIn._id}/erase-contact`, {}),
    ],
    ['POST pause a plan', () => asB('post', `/fee/students/${a.member._id}/pause`, { on: TODAY })],
    [
      'POST resume a plan',
      () => asB('post', `/fee/students/${a.member._id}/resume`, { on: TODAY }),
    ],
    [
      'PUT a plan onto the learner',
      () =>
        asB('put', `/fee/students/${a.member._id}/structure`, {
          feeStructureId: String(ownB._id),
          startDate: TODAY,
        }),
    ],
  ])('%s', async (_label, send) => {
    const res = await send();
    expect(res.status).toBe(404);
  });

  test("a learner's billing is not readable across centres (no plan, not the other centre's one)", async () => {
    const own = await request(app)
      .put(`/fee/students/${a.member._id}/structure`)
      .set('x-tenant', 'a')
      .set('Authorization', `Bearer ${tokens.a}`)
      .send({ feeStructureId: String(a.plan._id), startDate: TODAY });
    expect(own.status).toBe(201);
    const mine = await request(app)
      .get(`/fee/students/${a.member._id}/billing`)
      .set('x-tenant', 'a')
      .set('Authorization', `Bearer ${tokens.a}`);
    expect(mine.body.plan).not.toBeNull();

    const theirs = await asB('get', `/fee/students/${a.member._id}/billing`);
    expect(theirs.status).toBe(200);
    expect(theirs.body).toEqual({ plan: null });
  });

  test('a check-in for the other centre learner finds no such learner', async () => {
    const res = await asB('post', '/academic/visits/check-in', {
      studentId: String(a.member._id),
    });
    expect(res.status).toBe(404);
  });

  test('a seat hold across centres finds neither the seat nor the learner', async () => {
    const res = await asB('post', '/academic/seat-allocations', {
      studentId: String(a.member._id),
      sectionId: String(a.section._id),
      seatId: String(a.freeSeat._id),
    });
    expect(res.status).toBe(404);
  });

  test("a bulk action on the other centre's seats changes nothing", async () => {
    await asB('post', '/academic/seats/bulk', {
      ids: [String(a.seat._id), String(a.freeSeat._id)],
      action: 'deactivate',
    });
    const seats = await Seat.find({ tenantId: tenants.a._id }).lean();
    expect(seats.map((s) => s.isActive)).toEqual([true, true]);
  });
});

describe("the other centre's records are untouched", () => {
  test('seat, hold, visit and walk-in are exactly as seeded', async () => {
    expect((await Seat.findById(a.seat._id).lean()).label).toBe('A-1');
    expect(await Seat.countDocuments({ _id: a.freeSeat._id })).toBe(1);
    expect((await SeatAllocation.findById(a.hold._id).lean()).status).toBe('active');
    const visit = await Visit.findById(a.visit._id).lean();
    expect(visit.isOpen).toBe(true);
    expect(visit.outAt).toBeUndefined();
    expect((await Student.findById(a.walkIn._id).lean()).phone).toBe('9876543210');
  });

  test('B sees none of them in its own lists', async () => {
    const seats = await asB('get', '/academic/seats');
    expect(seats.status).toBe(200);
    expect(JSON.stringify(seats.body)).not.toContain('A-1');
    const holds = await asB('get', '/academic/seat-allocations');
    expect(holds.status).toBe(200);
    expect(JSON.stringify(holds.body)).not.toContain(String(a.hold._id));
    const open = await asB('get', '/academic/visits/open');
    expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).not.toContain(String(a.visit._id));
  });

  test('a query on a tenant-scoped model without tenantId is refused, not answered across centres', async () => {
    await expect(Seat.find({ label: 'A-1' })).rejects.toThrow(/tenantId/i);
    await expect(Visit.findOne({ isOpen: true })).rejects.toThrow(/tenantId/i);
  });
});
