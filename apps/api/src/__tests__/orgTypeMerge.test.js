// Migration 0012 (tuition + coaching -> coaching_tuition_center) and the input alias that
// keeps an older client sending the retired keys working.
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { Tenant } from '../models/Tenant.js';
import { up as mergeOrgTypes } from '../migrations/0012-merge-tuition-coaching-org-types.js';
import { createOrganizationSchema, orgTypeInputSchema } from '@rooted/shared/schemas';
import { ORG_TYPES } from '@rooted/shared/constants';

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(() => Tenant.deleteMany({}));

// The old keys are no longer valid enum values, so insert past Mongoose validation,
// the way an existing database row looks.
const legacyTenant = (orgType, subdomain) =>
  Tenant.collection.insertOne({ name: subdomain, subdomain, orgType });

describe('migration 0012', () => {
  test('moves tuition and coaching tenants to the merged type and leaves the rest', async () => {
    await legacyTenant('tuition_center', 'tui');
    await legacyTenant('coaching_center', 'coa');
    await Tenant.create({ name: 'sch', subdomain: 'sch', orgType: 'school' });
    await Tenant.create({ name: 'stu', subdomain: 'stu', orgType: 'study_center' });

    await mergeOrgTypes();

    const types = Object.fromEntries(
      (await Tenant.find({}).lean()).map((t) => [t.subdomain, t.orgType])
    );
    expect(types).toEqual({
      tui: 'coaching_tuition_center',
      coa: 'coaching_tuition_center',
      sch: 'school',
      stu: 'study_center',
    });
  });

  test('is idempotent and keeps per-tenant module overrides', async () => {
    await Tenant.collection.insertOne({
      name: 'o',
      subdomain: 'o',
      orgType: 'coaching_center',
      enabledModules: ['academic', 'fee'],
    });
    await mergeOrgTypes();
    await mergeOrgTypes();
    const t = await Tenant.findOne({ subdomain: 'o' }).lean();
    expect(t.orgType).toBe('coaching_tuition_center');
    expect(t.enabledModules).toEqual(['academic', 'fee']);
  });
});

describe('orgType input alias', () => {
  test('the retired keys are no longer org types', () => {
    expect(ORG_TYPES).toContain('coaching_tuition_center');
    expect(ORG_TYPES).not.toContain('tuition_center');
    expect(ORG_TYPES).not.toContain('coaching_center');
  });

  test.each(['tuition_center', 'coaching_center', 'coaching_tuition_center'])(
    '%s is accepted and resolves to the merged type',
    (key) => {
      expect(orgTypeInputSchema.parse(key)).toBe('coaching_tuition_center');
      expect(createOrganizationSchema.parse({ name: 'Acme', orgType: key }).orgType).toBe(
        'coaching_tuition_center'
      );
    }
  );

  test('an unknown type is still rejected', () => {
    expect(orgTypeInputSchema.safeParse('nonsense').success).toBe(false);
  });
});
