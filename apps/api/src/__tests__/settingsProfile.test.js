// PATCH/GET /tenant/settings for the coaching/tuition profile and registration number
// (TICKET-012 phase 1), through a mini Express app against an in-memory Mongo.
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
const { default: tenantRouter } = await import('../routes/tenant.js');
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

async function makeMember(tenant, role, label) {
  n += 1;
  const user = await User.create({
    email: `${label}${n}@centre.test`,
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

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  const coaching = await makeTenant('prof-coaching', 'coaching_tuition_center');
  const school = await makeTenant('prof-school', 'school');
  const study = await makeTenant('prof-study', 'study_center');
  tenants.coaching = coaching.tenant;
  tenants.school = school.tenant;
  tenants.study = study.tenant;
  tokens.owner = await makeMember(coaching.tenant, coaching.roles.tenant_admin, 'owner');
  tokens.teacher = await makeMember(coaching.tenant, coaching.roles.teacher, 'teacher');
  tokens.principal = await makeMember(coaching.tenant, coaching.roles.principal, 'principal');
  tokens.schoolAdmin = await makeMember(school.tenant, school.roles.tenant_admin, 'sadmin');
  tokens.studyOwner = await makeMember(study.tenant, study.roles.tenant_admin, 'sowner');

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant'] ?? 'coaching']._id).lean();
    next();
  });
  app.use('/tenant', tenantRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (method, who, body, tenant = 'coaching') => {
  const req = request(app)[method]('/tenant/settings').set('x-tenant', tenant);
  if (who) req.set('Authorization', `Bearer ${tokens[who]}`);
  return body === undefined ? req : req.send(body);
};

test('GET gives an unconfigured coaching_tuition_center the coaching default, with the raw value unset', async () => {
  const res = await call('get', 'owner');
  expect(res.status).toBe(200);
  expect(res.body.centre.profile).toBe('coaching');
  // The first-run prompt keys off the saved value, which is still absent.
  expect(res.body.settings?.centre?.profile).toBeUndefined();
});

test('tenant:admin saves a profile and a registration number, and GET reflects them', async () => {
  const saved = await call('patch', 'owner', {
    centre: { profile: 'tuition', registrationNo: 'REG/2024/17' },
  });
  expect(saved.status).toBe(200);
  expect(saved.body.settings.centre).toMatchObject({
    profile: 'tuition',
    registrationNo: 'REG/2024/17',
  });
  const got = await call('get', 'owner');
  expect(got.body.centre).toMatchObject({ profile: 'tuition', registrationNo: 'REG/2024/17' });
  expect(got.body.settings.centre.profile).toBe('tuition');
});

test('saving one key keeps the other', async () => {
  await call('patch', 'owner', { centre: { profile: 'coaching' } });
  const got = await call('get', 'owner');
  expect(got.body.centre).toMatchObject({ profile: 'coaching', registrationNo: 'REG/2024/17' });
});

test('other roles cannot save', async () => {
  expect((await call('patch', 'teacher', { centre: { profile: 'tuition' } })).status).toBe(403);
  expect((await call('patch', 'principal', { centre: { profile: 'tuition' } })).status).toBe(403);
  expect((await call('get', 'owner')).body.centre.profile).toBe('coaching');
});

test('an unknown profile or an unknown key is a 400', async () => {
  expect((await call('patch', 'owner', { centre: { profile: 'martian' } })).status).toBe(400);
  expect((await call('patch', 'owner', { centre: { discountPolicy: 'desk' } })).status).toBe(400);
  expect(
    (await call('patch', 'owner', { centre: { registrationNo: 'x'.repeat(61) } })).status
  ).toBe(400);
});

test('a school cannot set a profile', async () => {
  const res = await call('patch', 'schoolAdmin', { centre: { profile: 'coaching' } }, 'school');
  expect(res.status).toBe(400);
});

test('a study center still saves its own centre settings and cannot set a profile', async () => {
  const ok = await call('patch', 'studyOwner', { centre: { discountPolicy: 'desk' } }, 'study');
  expect(ok.status).toBe(200);
  const bad = await call('patch', 'studyOwner', { centre: { profile: 'coaching' } }, 'study');
  expect(bad.status).toBe(400);
  const got = await call('get', 'studyOwner', undefined, 'study');
  expect(got.body.centre.profile).toBeUndefined();
});

test('alert switches (absence, result, fee, progress) save one by one and GET returns them', async () => {
  const first = await call('patch', 'owner', { centre: { alerts: { absence: false } } });
  expect(first.status).toBe(200);
  await call('patch', 'owner', { centre: { alerts: { result: false, progress: true } } });
  await call('patch', 'owner', { centre: { alerts: { fee: false } } });
  const got = await call('get', 'owner');
  // saving one switch keeps the others
  expect(got.body.centre.alerts).toEqual({
    absence: false,
    result: false,
    progress: true,
    fee: false,
  });
  // and the profile is untouched by them
  expect(got.body.centre.profile).toBe('coaching');
});

test('an unknown alert switch or a non-boolean is a 400, and other roles cannot save', async () => {
  expect((await call('patch', 'owner', { centre: { alerts: { sms: true } } })).status).toBe(400);
  expect((await call('patch', 'owner', { centre: { alerts: { absence: 'no' } } })).status).toBe(
    400
  );
  expect((await call('patch', 'teacher', { centre: { alerts: { absence: true } } })).status).toBe(
    403
  );
});
