// Drives POST /staff/members, its CSV import and the next-employee-id preview through
// a mini Express app against an in-memory Mongo and the real Redis the permission
// cache uses.
import { jest } from '@jest/globals';

jest.unstable_mockModule('../services/audit.service.js', () => ({
  auditLog: jest.fn().mockResolvedValue(undefined),
  processAuditLog: jest.fn(),
}));
jest.unstable_mockModule('../services/storage.service.js', () => ({
  uploadBuffer: jest.fn().mockResolvedValue(undefined),
  getSignedUrl: jest.fn().mockResolvedValue('https://files.test/doc.pdf'),
  deleteObject: jest.fn().mockResolvedValue(undefined),
  getObjectBuffer: jest.fn().mockResolvedValue(null),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { Tenant } = await import('../models/Tenant.js');
const { Role, DEFAULT_ROLE_TEMPLATES } = await import('../models/Role.js');
const { User } = await import('../models/User.js');
const { StaffMember } = await import('../models/StaffMember.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: staffRouter } = await import('../routes/staff.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { redis } = await import('../config/redis.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
let n = 0;

async function makeOrg(key, orgType) {
  const tenant = await Tenant.create({ name: key, subdomain: key, orgType });
  const role = await Role.create({
    tenantId: tenant._id,
    name: 'tenant_admin',
    templateKey: 'tenant_admin',
    permissions: DEFAULT_ROLE_TEMPLATES.tenant_admin,
  });
  n += 1;
  const user = await User.create({
    email: `${key}-admin${n}@org.test`,
    username: `${key}-admin-${n}`,
    usernameLower: `${key}-admin-${n}`,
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
  tenants[key] = tenant;
  tokens[key] = signAccessToken({ sub: user._id.toString() });
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await StaffMember.syncIndexes();
  await makeOrg('coaching', 'coaching_tuition_center');
  await makeOrg('study', 'study_center');
  await makeOrg('school', 'school');

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.tenant = tenants[req.headers['x-tenant']];
    next();
  });
  app.use('/staff', staffRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
  redis.disconnect();
});

const call = (method, path, org) =>
  request(app)[method](path).set('x-tenant', org).set('Authorization', `Bearer ${tokens[org]}`);

let emailSeq = 0;
const person = (extra = {}) => {
  emailSeq += 1;
  return { email: `staff${emailSeq}@org.test`, firstName: 'Meera', lastName: 'Nair', ...extra };
};
const addStaff = (org, body) => call('post', '/staff/members', org).send(body);

describe('auto employee IDs (coaching and tuition center)', () => {
  test('numbers staff 1, 2, 3 when no ID is sent, and keeps a typed one', async () => {
    const a = await addStaff('coaching', person());
    const b = await addStaff('coaching', person());
    const typed = await addStaff('coaching', person({ employeeId: 'T-77' }));
    expect(a.status).toBe(201);
    expect(a.body.employeeId).toBe('1');
    expect(b.body.employeeId).toBe('2');
    expect(typed.body.employeeId).toBe('T-77');
  });

  test('the preview skips taken numbers and does not use one up', async () => {
    await addStaff('coaching', person({ employeeId: '3' }));
    const peek = await call('get', '/staff/members/next-employee-id', 'coaching');
    expect(peek.body.employeeId).toBe('4');
    const again = await call('get', '/staff/members/next-employee-id', 'coaching');
    expect(again.body.employeeId).toBe('4');
    const next = await addStaff('coaching', person());
    expect(next.body.employeeId).toBe('4');
  });

  test('a duplicate typed ID is still refused', async () => {
    const res = await addStaff('coaching', person({ employeeId: '1' }));
    expect(res.status).toBe(409);
  });

  test('numbering is per organization', async () => {
    const res = await addStaff('study', person());
    expect(res.body.employeeId).toBe('1');
  });

  test('a CSV row with a blank employeeId column is numbered', async () => {
    const csv = [
      'firstName,lastName,email,employeeId',
      'Ravi,Iyer,ravi.csv@org.test,',
      'Sita,Das,sita.csv@org.test,CSV-1',
    ].join('\n');
    const res = await call('post', '/staff/members/import', 'coaching').attach(
      'file',
      Buffer.from(csv),
      'staff.csv'
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: 2, errors: [] });
    const ravi = await StaffMember.findOne({ firstName: 'Ravi' }, null, {
      _bypassTenantScope: true,
    }).lean();
    expect(ravi.employeeId).toMatch(/^\d+$/);
    const sita = await StaffMember.findOne({ firstName: 'Sita' }, null, {
      _bypassTenantScope: true,
    }).lean();
    expect(sita.employeeId).toBe('CSV-1');
  });
});

describe('employee IDs at a school', () => {
  test('are not numbered, and have no preview', async () => {
    const res = await addStaff('school', person());
    expect(res.status).toBe(201);
    expect(res.body.employeeId).toBeUndefined();
    const peek = await call('get', '/staff/members/next-employee-id', 'school');
    expect(peek.status).toBe(404);
  });
});
