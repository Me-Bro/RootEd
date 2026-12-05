// Migration 0014 (TICKET-012 phase 6, R48): leads:read / leads:write reach the template roles of
// every existing tenant. tenant_admin gets both, principal reads only, nobody else changes.
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { Tenant } from '../models/Tenant.js';
import { Role, DEFAULT_ROLE_TEMPLATES } from '../models/Role.js';
import { up as addLeadPermissions } from '../migrations/0014-add-lead-permissions.js';

let mongod;
const BYPASS = { _bypassTenantScope: true };

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(async () => {
  await Promise.all([Tenant, Role].map((m) => m.deleteMany({}, BYPASS)));
});

const isLead = (p) => p.startsWith('leads:');

// Roles as they were stored before the permission existed.
async function legacyTemplates(subdomain, orgType = 'coaching_tuition_center') {
  const tenant = await Tenant.create({ name: subdomain, subdomain, orgType });
  const out = {};
  for (const [key, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    out[key] = await Role.create({
      tenantId: tenant._id,
      name: key,
      templateKey: key,
      permissions: permissions.filter((p) => !isLead(p)),
    });
  }
  return { tenant, ...out };
}
const permsOf = async (role) => (await Role.findById(role._id, null, BYPASS).lean()).permissions;

test('the templates themselves carry the permissions: admin both, principal read only', () => {
  expect(DEFAULT_ROLE_TEMPLATES.tenant_admin).toEqual(
    expect.arrayContaining(['leads:read', 'leads:write'])
  );
  expect(DEFAULT_ROLE_TEMPLATES.principal).toContain('leads:read');
  expect(DEFAULT_ROLE_TEMPLATES.principal).not.toContain('leads:write');
  for (const key of ['teacher', 'accountant', 'librarian', 'front_desk', 'student']) {
    expect(DEFAULT_ROLE_TEMPLATES[key].filter(isLead)).toEqual([]);
  }
});

test('adds the permissions to every tenant, admin both and principal read, idempotently', async () => {
  const a = await legacyTemplates('m14-a');
  const b = await legacyTemplates('m14-b', 'school');
  await addLeadPermissions();
  await addLeadPermissions();

  for (const t of [a, b]) {
    const admin = await permsOf(t.tenant_admin);
    expect(admin.filter((p) => p === 'leads:read')).toHaveLength(1);
    expect(admin.filter((p) => p === 'leads:write')).toHaveLength(1);
    const principal = await permsOf(t.principal);
    expect(principal.filter((p) => p === 'leads:read')).toHaveLength(1);
    expect(principal).not.toContain('leads:write');
  }
});

test('other templates and hand-made roles are left alone', async () => {
  const a = await legacyTemplates('m14-c');
  const custom = await Role.create({
    tenantId: a.tenant._id,
    name: 'custom',
    permissions: ['students:read'],
  });
  await addLeadPermissions();
  for (const role of [a.teacher, a.accountant, a.librarian, a.front_desk, a.student, custom]) {
    expect((await permsOf(role)).filter(isLead)).toEqual([]);
  }
});
