// Migrations 0008, 0009 and 0011 (0005-0007 are in studyCenterMigrations.test.js, 0010 in
// orgCodeMigration.test.js). Each one: does its job, is idempotent, and leaves everything it
// is not about alone, above all other org types.
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { Tenant } from '../models/Tenant.js';
import { Role, DEFAULT_ROLE_TEMPLATES } from '../models/Role.js';
import { Class } from '../models/Class.js';
import { Section } from '../models/Section.js';
import { User } from '../models/User.js';
import { up as oneTierBatches } from '../migrations/0008-study-center-one-tier-batches.js';
import { up as backfillClaimEmail } from '../migrations/0009-backfill-claim-email-sent-at.js';
import { up as addSelfSeatWrite } from '../migrations/0011-add-self-seat-write.js';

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
  await Promise.all([
    Tenant.deleteMany({}),
    Role.deleteMany({}, BYPASS),
    Class.deleteMany({}, BYPASS),
    Section.deleteMany({}, BYPASS),
    User.deleteMany({}),
  ]);
});

const tenantOf = (orgType, subdomain) => Tenant.create({ name: subdomain, subdomain, orgType });

async function classWithSections(tenant, className, sections) {
  const cls = await Class.create({ tenantId: tenant._id, name: className });
  const made = [];
  for (const s of sections) {
    made.push(await Section.create({ tenantId: tenant._id, classId: cls._id, ...s }));
  }
  return { cls, sections: made };
}

const shape = async (tenant) => {
  const classes = await Class.find({ tenantId: tenant._id }, null, BYPASS).lean();
  const sections = await Section.find({ tenantId: tenant._id }, null, BYPASS).lean();
  return {
    classes: classes.length,
    sections: sections.map((s) => String(s._id)).sort(),
    perClass: classes.map(
      (c) => sections.filter((s) => String(s.classId) === String(c._id)).length
    ),
  };
};

describe('0008 one-tier batches', () => {
  test('splits a study-center class holding several shifts into one batch each, keeping section ids', async () => {
    const study = await tenantOf('study_center', 'mig-study');
    const { sections } = await classWithSections(study, 'Batches', [
      { name: 'Morning', startTime: '06:00', endTime: '14:00' },
      { name: 'Evening', startTime: '14:00', endTime: '22:00' },
    ]);
    await oneTierBatches();
    const after = await shape(study);
    expect(after.classes).toBe(2);
    expect(after.perClass).toEqual([1, 1]);
    // Seats, enrolments, plans and visits point at section ids: they must not change.
    expect(after.sections).toEqual(sections.map((s) => String(s._id)).sort());
    const names = (await Class.find({ tenantId: study._id }, null, BYPASS).lean())
      .map((c) => c.name)
      .sort();
    expect(names).toEqual(['Evening', 'Morning']);
  });

  test('is idempotent: a second run changes nothing', async () => {
    const study = await tenantOf('study_center', 'mig-study-idem');
    await classWithSections(study, 'Batches', [
      { name: 'Morning', startTime: '06:00', endTime: '14:00' },
      { name: 'Evening', startTime: '14:00', endTime: '22:00' },
    ]);
    await oneTierBatches();
    const once = await shape(study);
    await oneTierBatches();
    expect(await shape(study)).toEqual(once);
  });

  test('never touches another org type, even with a class holding several sections', async () => {
    const school = await tenantOf('school', 'mig-school');
    const tuition = await tenantOf('coaching_tuition_center', 'mig-tuition');
    await classWithSections(school, 'Grade 1', [{ name: 'A' }, { name: 'B' }, { name: 'C' }]);
    await classWithSections(tuition, 'Batch 1', [{ name: 'Group 1' }, { name: 'Group 2' }]);
    const before = [await shape(school), await shape(tuition)];
    await oneTierBatches();
    expect([await shape(school), await shape(tuition)]).toEqual(before);
  });
});

describe('0009 claim-email backfill', () => {
  const user = (over) =>
    User.create({
      email: `${over.username}@mig.test`,
      usernameLower: over.username,
      passwordHash: 'x'.repeat(20),
      ...over,
    });

  test('marks unclaimed accounts as already mailed, and only those', async () => {
    const pending = await user({ username: 'pending', status: 'pending_claim' });
    const sent = new Date('2026-01-01T00:00:00Z');
    const alreadyMarked = await user({
      username: 'marked',
      status: 'pending_claim',
      claimEmailSentAt: sent,
    });
    const active = await user({ username: 'active', status: 'active' });
    await backfillClaimEmail();

    const reload = (u) => User.findById(u._id).lean();
    expect((await reload(pending)).claimEmailSentAt).toBeInstanceOf(Date);
    expect((await reload(alreadyMarked)).claimEmailSentAt.getTime()).toBe(sent.getTime());
    expect((await reload(active)).claimEmailSentAt).toBeUndefined();
  });

  test('is idempotent: a second run keeps the first timestamp', async () => {
    const pending = await user({ username: 'pending2', status: 'pending_claim' });
    await backfillClaimEmail();
    const first = (await User.findById(pending._id).lean()).claimEmailSentAt.getTime();
    await backfillClaimEmail();
    expect((await User.findById(pending._id).lean()).claimEmailSentAt.getTime()).toBe(first);
  });
});

describe('0011 self:seat:write', () => {
  async function templates(tenant) {
    const out = {};
    for (const [key, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
      out[key] = await Role.create({
        tenantId: tenant._id,
        name: key,
        templateKey: key,
        // As they were stored before the permission existed.
        permissions: permissions.filter((p) => p !== 'self:seat:write'),
      });
    }
    return out;
  }

  test('adds the permission to every tenant student template and to nothing else, idempotently', async () => {
    const a = await templates(await tenantOf('study_center', 'mig-a'));
    const b = await templates(await tenantOf('school', 'mig-b'));
    const custom = await Role.create({
      tenantId: a.student.tenantId,
      name: 'custom learner',
      permissions: ['self:seat:read'],
    });
    await addSelfSeatWrite();
    await addSelfSeatWrite();

    const permsOf = async (role) =>
      (await Role.findById(role._id, null, BYPASS).lean()).permissions;
    for (const student of [a.student, b.student]) {
      const perms = await permsOf(student);
      expect(perms.filter((p) => p === 'self:seat:write')).toHaveLength(1);
    }
    for (const role of [a.teacher, a.front_desk, b.tenant_admin, custom]) {
      expect(await permsOf(role)).not.toContain('self:seat:write');
    }
  });
});
