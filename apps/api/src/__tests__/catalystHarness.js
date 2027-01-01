// Shared set-up for the Catalyst Release 1 route tests (TICKET-014): two colleges with every
// role template, the real routers behind a mini Express app (app.js cannot load under Jest,
// see orgTypeModuleGating.test.js) and an in-memory Mongo. Not a test file itself.
import { jest } from '@jest/globals';

export const auditLog = jest.fn().mockResolvedValue(undefined);
export const queueAdd = jest.fn().mockResolvedValue(undefined);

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
    add(...args) {
      return queueAdd(...args);
    }
    on() {}
    close() {}
  },
  Worker: class {},
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
export const { default: mongoose } = await import('mongoose');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
export const models = await import('../models/index.js');
const { DEFAULT_ROLE_TEMPLATES } = await import('../models/Role.js');
const { signAccessToken } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { requireModuleEnabled } = await import('../middleware/requireModuleEnabled.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: trainingRouter } = await import('../routes/training.js');
const { default: meRouter } = await import('../routes/me.js');

const DAY = 86_400_000;
/** A date-only value `n` days from today, as the API stores it (UTC midnight). */
export const day = (n) => new Date(Math.floor(Date.now() / DAY) * DAY + n * DAY);
export const dayString = (n) => day(n).toISOString().slice(0, 10);
export const id = () => String(new mongoose.Types.ObjectId());

let mongod;
let app;
let n = 0;
const byKey = {};

/** `user` is null for a student who has no login. */
export async function addStudent(college, section, firstName, { user = null, ...extra } = {}) {
  n += 1;
  return models.Student.create({
    tenantId: college.tenant._id,
    admissionNo: `T-${n}`,
    firstName,
    lastName: 'Rana',
    sectionId: section._id,
    status: 'active',
    ...(user ? { userId: user._id } : {}),
    ...extra,
  });
}

export async function addUser(college, roleKey, status = 'active') {
  n += 1;
  const user = await models.User.create({
    email: `u${n}@college.test`,
    username: `user-${n}`,
    usernameLower: `user-${n}`,
    passwordHash: 'not-a-real-hash',
    emailVerified: true,
    status,
  });
  await models.TenantMembership.create({
    tenantId: college.tenant._id,
    userId: user._id,
    roleIds: [college.roles[roleKey]._id],
    status: 'active',
  });
  return user;
}

export async function makeCollege(key, orgType = 'college') {
  const tenant = await models.Tenant.create({ name: key, subdomain: key, orgType });
  const tenantId = tenant._id;
  const roles = {};
  for (const [templateKey, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    roles[templateKey] = await models.Role.create({
      tenantId,
      name: templateKey,
      templateKey,
      permissions,
    });
  }
  const college = { key, tenant, roles, users: {} };
  byKey[key] = college;
  for (const r of ['tenant_admin', 'principal', 'teacher', 'student']) {
    college.users[r] = await addUser(college, r);
  }
  college.year = await models.AcademicYear.create({
    tenantId,
    name: 'Year',
    startDate: day(-200),
    endDate: day(200),
    isActive: true,
  });
  college.term = await models.Term.create({
    tenantId,
    academicYearId: college.year._id,
    name: 'Run 1',
    startDate: day(-60),
    endDate: day(60),
  });
  college.klass = await models.Class.create({ tenantId, name: 'Career Ready' });
  const makeSection = (name) =>
    models.Section.create({ tenantId, classId: college.klass._id, name });
  college.section = await makeSection('A');
  college.otherSection = await makeSection('B');
  college.subject = await models.Subject.create({ tenantId, name: 'Git', code: 'GIT' });
  college.s1 = await addStudent(college, college.section, 'Asha', {
    user: college.users.student,
  });
  college.s2 = await addStudent(college, college.section, 'Bhavna');
  return college;
}

/** call(college, 'put', '/training/...', 'teacher', body): `who` is a role key or a User. */
export function call(college, method, url, who, body) {
  const user = typeof who === 'string' ? college.users[who] : who;
  const req = request(app)[method](url).set('x-college', college.key);
  if (user) req.set('Authorization', `Bearer ${signAccessToken({ sub: String(user._id) })}`);
  return body === undefined ? req : req.send(body);
}

export async function start() {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all(
    [models.Submission, models.Grade, models.AttendanceRecord].map((m) => m.init())
  );
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.tenant = byKey[req.headers['x-college']].tenant;
    next();
  });
  app.use('/academic', requireModuleEnabled('academic'), academicRouter);
  app.use('/training', requireModuleEnabled('training'), trainingRouter);
  app.use('/me', meRouter);
  app.use(errorHandler);
}

export async function stop() {
  await mongoose.disconnect();
  await mongod.stop();
}
