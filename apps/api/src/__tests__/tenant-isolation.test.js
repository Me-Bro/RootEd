import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { TenantMembership } from '../models/TenantMembership.js';
import { Role } from '../models/Role.js';
import { Assignment } from '../models/Assignment.js';
import { Submission } from '../models/Submission.js';
import { Project } from '../models/Project.js';
import { Employer } from '../models/Employer.js';
import { PlacementApplication } from '../models/PlacementApplication.js';
import { ClassSession } from '../models/ClassSession.js';
import { Test } from '../models/Test.js';
import { TestResult } from '../models/TestResult.js';
import { Lead } from '../models/Lead.js';
import { AlertLog } from '../models/AlertLog.js';

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

test('TenantMembership.find without tenantId throws isolation error', async () => {
  await expect(TenantMembership.find({}).exec()).rejects.toThrow('tenantId missing from query');
});

test('TenantMembership.find with tenantId succeeds and returns empty array', async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const result = await TenantMembership.find({ tenantId });
  expect(Array.isArray(result)).toBe(true);
  expect(result).toHaveLength(0);
});

test('new Role without tenantId throws on save', async () => {
  const role = new Role({ name: 'test', permissions: [] });
  await expect(role.save()).rejects.toThrow(/tenantId/);
});

test.each([
  ['Assignment', Assignment],
  ['Submission', Submission],
  ['Project', Project],
  ['Employer', Employer],
  ['PlacementApplication', PlacementApplication],
  ['ClassSession', ClassSession],
  ['Test', Test],
  ['TestResult', TestResult],
  ['Lead', Lead],
  ['AlertLog', AlertLog],
])('%s.find without tenantId throws isolation error', async (_name, Model) => {
  await expect(Model.find({}).exec()).rejects.toThrow('tenantId missing from query');
});

test.each([
  ['Assignment', Assignment],
  ['Submission', Submission],
  ['Project', Project],
  ['Employer', Employer],
  ['PlacementApplication', PlacementApplication],
  ['ClassSession', ClassSession],
  ['Test', Test],
  ['TestResult', TestResult],
  ['Lead', Lead],
  ['AlertLog', AlertLog],
])('new %s without tenantId throws on save', async (_name, Model) => {
  await expect(new Model({}).save()).rejects.toThrow(/tenantId/);
});

test('Role.find with _bypassTenantScope succeeds without tenantId', async () => {
  const result = await Role.find({}, null, { _bypassTenantScope: true });
  expect(Array.isArray(result)).toBe(true);
});

// TICKET-012: the coaching models hold learners' marks and enquirers' phone numbers, so a read
// scoped to one tenant must never return another tenant's row, and the alert-dedupe key is per
// tenant (the same key in two tenants is two claims, not a collision).
test('Lead, AlertLog and TestResult reads are scoped to the tenant asked for', async () => {
  const a = new mongoose.Types.ObjectId();
  const b = new mongoose.Types.ObjectId();
  const ref = () => new mongoose.Types.ObjectId();
  await Lead.create({ tenantId: a, name: 'Asha', phone: '9876543210' });
  await Lead.create({ tenantId: b, name: 'Bala', phone: '9876543210' });
  await AlertLog.create({ tenantId: a, key: 'absence:s:1', kind: 'absence', studentId: ref() });
  await AlertLog.create({ tenantId: b, key: 'absence:s:1', kind: 'absence', studentId: ref() });
  const testId = ref();
  await TestResult.create({
    tenantId: a,
    testId,
    studentId: ref(),
    sectionId: ref(),
    marks: [{ sectionKey: 's1', marks: 10 }],
  });

  expect((await Lead.find({ tenantId: a })).map((l) => l.name)).toEqual(['Asha']);
  expect((await Lead.find({ tenantId: b })).map((l) => l.name)).toEqual(['Bala']);
  expect(await AlertLog.countDocuments({ tenantId: a })).toBe(1);
  expect(await AlertLog.countDocuments({ tenantId: b })).toBe(1);
  expect(await TestResult.find({ tenantId: b, testId })).toHaveLength(0);
  expect(await TestResult.find({ tenantId: a, testId })).toHaveLength(1);
});
