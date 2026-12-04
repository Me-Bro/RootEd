import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { AcademicYear } from '../models/AcademicYear.js';
import { Term } from '../models/Term.js';
import { createTenant } from '../services/tenant.service.js';
import { redis } from '../config/redis.js';

let mongod;
const BYPASS = { _bypassTenantScope: true };

beforeAll(async () => {
  // A replica set: provisioning runs in a transaction (see tenantProvisioning.test.js).
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
  redis.disconnect();
});

const base = {
  plan: 'starter',
  locale: 'en',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
};

const provision = (orgType, subdomain) =>
  createTenant({
    ...base,
    orgType,
    name: subdomain,
    subdomain,
    adminEmail: `${subdomain}@test.local`,
  });

test('a new coaching_tuition_center gets an Ongoing year holding one Ongoing term', async () => {
  const tenant = await provision('coaching_tuition_center', 'prov-coaching');
  const years = await AcademicYear.find({ tenantId: tenant._id }, null, BYPASS).lean();
  expect(years).toHaveLength(1);
  expect(years[0]).toMatchObject({ name: 'Ongoing', isActive: true });
  const terms = await Term.find({ tenantId: tenant._id }, null, BYPASS).lean();
  expect(terms).toHaveLength(1);
  expect(terms[0]).toMatchObject({ name: 'Ongoing' });
  expect(String(terms[0].academicYearId)).toBe(String(years[0]._id));
});

test('a school gets neither a year nor a term', async () => {
  const tenant = await provision('school', 'prov-school');
  expect(await AcademicYear.countDocuments({ tenantId: tenant._id }, BYPASS)).toBe(0);
  expect(await Term.countDocuments({ tenantId: tenant._id }, BYPASS)).toBe(0);
});

test('a college gets neither', async () => {
  const tenant = await provision('college', 'prov-college');
  expect(await AcademicYear.countDocuments({ tenantId: tenant._id }, BYPASS)).toBe(0);
  expect(await Term.countDocuments({ tenantId: tenant._id }, BYPASS)).toBe(0);
});

test('a study center still gets its year, and no term', async () => {
  const tenant = await provision('study_center', 'prov-study');
  expect(await AcademicYear.countDocuments({ tenantId: tenant._id }, BYPASS)).toBe(1);
  expect(await Term.countDocuments({ tenantId: tenant._id }, BYPASS)).toBe(0);
});
