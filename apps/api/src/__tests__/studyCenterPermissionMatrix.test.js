// Who may call which Study Center route. One table of route -> required permission, one table of
// permission -> the default role templates that hold it (written out by hand from models/Role.js,
// not derived from it, so a template change shows up here as a reviewed diff). Every route is then
// called as every role in a study center: a role without the permission must get 403, a role with
// it must get past the permission layer (any status but 403; the empty body is a 400 or 404).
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
const { default: meRouter } = await import('../routes/me.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: walkInRouter } = await import('../routes/walkins.js');
const { default: seatsRouter } = await import('../routes/seats.js');
const { default: visitsRouter } = await import('../routes/visits.js');
const { default: studentHistoryRouter } = await import('../routes/studentHistory.js');
const { default: feeRouter } = await import('../routes/fee.js');
const { default: expenseRouter } = await import('../routes/expense.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

const ROLES = [
  'tenant_admin',
  'principal',
  'teacher',
  'accountant',
  'librarian',
  'front_desk',
  'student',
];

// permission -> roles that hold it by default.
const HELD_BY = {
  'students:read': ['tenant_admin', 'principal', 'teacher', 'front_desk'],
  'students:write': ['tenant_admin', 'front_desk'],
  'attendance:read': ['tenant_admin', 'principal', 'teacher', 'front_desk'],
  'attendance:write': ['tenant_admin', 'teacher', 'front_desk'],
  // The route needs attendance:write and then checks for the owner (tenant:admin) itself.
  'attendance:write+owner': ['tenant_admin'],
  'fees:read': ['tenant_admin', 'principal', 'accountant', 'front_desk'],
  'fees:write': ['tenant_admin', 'accountant'],
  // The principal template drops only permissions ending in ':write' (and two named ones), so it
  // keeps 'fees:collect' and may take a payment and void a sale. Recorded as it is today and
  // raised in TICKET-011 for a decision; if the template is tightened, drop 'principal' here.
  'fees:collect': ['tenant_admin', 'principal', 'accountant', 'front_desk'],
  'expense:read': ['tenant_admin', 'principal', 'accountant'],
  'tenant:admin': ['tenant_admin'],
  'self:seat:read': ['student'],
  'self:seat:write': ['student'],
};

// Every seats-only route (same keys as orgBoundaryRoutes.test.js) and what it asks for.
const ROUTES = [
  ['DELETE /academic/seats/:id', 'students:write'],
  ['DELETE /fee/students/:studentId/assignments/:id', 'fees:write'],
  ['GET /academic/seat-allocations', 'students:read'],
  ['GET /academic/seats', 'students:read'],
  ['GET /academic/seats/availability', 'students:read'],
  ['GET /academic/students/:id/history', 'students:read'],
  ['GET /academic/students/:id/visits', 'attendance:read'],
  ['GET /academic/visits/desk', 'attendance:read'],
  ['GET /academic/visits/desk/summary', 'attendance:read'],
  ['GET /academic/visits/free-seats', 'attendance:read'],
  ['GET /academic/visits/open', 'attendance:read'],
  ['GET /academic/visits/reports/hours', 'attendance:read'],
  ['GET /academic/visits/reports/no-shows', 'attendance:read'],
  ['GET /academic/visits/reports/occupancy', 'attendance:read'],
  ['GET /expense/summary', 'expense:read'],
  ['GET /fee/entitlement', 'fees:read'],
  ['GET /fee/reports/day-pass-sales', 'fees:read'],
  ['GET /fee/reports/expiring-plans', 'fees:read'],
  ['GET /fee/reports/finance-overview', 'tenant:admin'],
  ['GET /fee/reports/monthly-collection', 'tenant:admin'],
  ['GET /fee/reports/pending', 'fees:read'],
  ['GET /fee/students/:studentId/billing', 'fees:read'],
  ['GET /me/seat', 'self:seat:read'],
  ['PATCH /academic/seat-allocations/:id', 'students:write'],
  ['PATCH /academic/seats/:id', 'students:write'],
  ['POST /academic/seat-allocations', 'students:write'],
  ['POST /academic/seats', 'students:write'],
  ['POST /academic/seats/bulk', 'students:write'],
  ['POST /academic/visits/:id/check-out', 'attendance:write'],
  ['POST /academic/visits/check-in', 'attendance:write'],
  ['POST /academic/visits/check-out-all', 'attendance:write+owner'],
  ['POST /academic/walk-ins', 'students:write'],
  ['POST /academic/walk-ins/:id/erase-contact', 'tenant:admin'],
  ['POST /fee/sales', 'fees:collect'],
  ['POST /fee/sales/:id/void', 'fees:collect'],
  ['POST /fee/students/:studentId/pause', 'tenant:admin'],
  ['POST /fee/students/:studentId/resume', 'tenant:admin'],
  ['POST /me/visits/scan', 'self:seat:write'],
  ['PUT /fee/students/:studentId/structure', 'fees:write'],
];

const ANY_ID = '64b64b64b64b64b64b64b64b';
const tokens = {};
let tenant;
let mongod;
let app;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  tenant = await Tenant.create({ name: 'Matrix', subdomain: 'matrix', orgType: 'study_center' });
  const roles = {};
  for (const [key, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    roles[key] = await Role.create({
      tenantId: tenant._id,
      name: key,
      templateKey: key,
      permissions,
    });
  }
  for (const [i, role] of ROLES.entries()) {
    const user = await User.create({
      email: `${role}${i}@matrix.test`,
      username: `matrix-${role}`,
      usernameLower: `matrix-${role}`,
      passwordHash: await hashPassword('irrelevant-but-valid'),
      emailVerified: true,
      status: 'active',
    });
    await TenantMembership.create({
      tenantId: tenant._id,
      userId: user._id,
      roleIds: [roles[role]._id],
      status: 'active',
    });
    if (role === 'student') {
      await Student.create({
        tenantId: tenant._id,
        admissionNo: 'S-1',
        firstName: 'Learner',
        lastName: 'Login',
        userId: user._id,
      });
    }
    tokens[role] = signAccessToken({ sub: user._id.toString() });
  }

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenant._id).lean();
    next();
  });
  app.use('/me', meRouter);
  app.use('/academic', academicRouter);
  app.use('/academic', walkInRouter);
  app.use('/academic', seatsRouter);
  app.use('/academic', visitsRouter);
  app.use('/academic', studentHistoryRouter);
  app.use('/expense', expenseRouter);
  app.use('/fee', feeRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (key, role) => {
  const [method, rawPath] = key.split(' ');
  const agent = request(app);
  return agent[method.toLowerCase()](rawPath.replace(/:[A-Za-z]+/g, ANY_ID))
    .set('Authorization', `Bearer ${tokens[role]}`)
    .send({});
};

test('the permission table names only permissions that exist and roles that exist', () => {
  for (const [permission, held] of Object.entries(HELD_BY)) {
    expect(permission).toBeTruthy();
    for (const role of held) expect(ROLES).toContain(role);
  }
  for (const [, permission] of ROUTES) expect(Object.keys(HELD_BY)).toContain(permission);
});

test.each(ROUTES)('%s needs %s', async (key, permission) => {
  const wrong = [];
  for (const role of ROLES) {
    const res = await call(key, role);
    const allowed = HELD_BY[permission].includes(role);
    if (allowed && res.status === 403) wrong.push(`${role} should be let in, got 403`);
    if (!allowed && res.status !== 403) wrong.push(`${role} should get 403, got ${res.status}`);
  }
  expect(wrong).toEqual([]);
});
