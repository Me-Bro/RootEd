import { jest } from '@jest/globals';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { TenantMembership } from '../models/TenantMembership.js';
import { StaffMember } from '../models/StaffMember.js';
import {
  provisionStaffUser,
  provisionStaffLogin,
  staffLoginState,
  staffLoginStates,
  giveStaffLogin,
  sendStaffLoginLink,
  assertStaffMemberNotLinked,
  setStaffAccessStatus,
} from '../services/staffOnboarding.service.js';

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(async () => {
  await User.deleteMany({});
  await TenantMembership.deleteMany({}, { _bypassTenantScope: true });
  await StaffMember.deleteMany({}, { _bypassTenantScope: true });
});

test('provisionStaffUser creates a new invited User + TenantMembership for an unseen email', async () => {
  const tenantId = new mongoose.Types.ObjectId();

  const userId = await provisionStaffUser({ tenantId, email: 'new.teacher@testschool.local' });

  const user = await User.findById(userId).select('+passwordHash');
  expect(user.status).toBe('invited');
  expect(user.passwordHash).toBeTruthy();

  const membership = await TenantMembership.findOne({ tenantId, userId });
  expect(membership).not.toBeNull();
  expect(membership.status).toBe('invited');
  expect(membership.roleIds).toEqual([]);
});

test('provisionStaffUser reuses an existing user and does not duplicate the membership', async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const existingUser = await User.create({
    email: 'existing@testschool.local',
    passwordHash: 'hash',
    status: 'active',
  });
  await TenantMembership.create({
    tenantId,
    userId: existingUser._id,
    roleIds: [],
    status: 'active',
  });

  const userId = await provisionStaffUser({ tenantId, email: 'existing@testschool.local' });

  expect(userId.toString()).toBe(existingUser._id.toString());
  const memberships = await TenantMembership.find({ tenantId, userId });
  expect(memberships).toHaveLength(1);
  expect(memberships[0].status).toBe('active');
});

test('assertStaffMemberNotLinked throws 409 when a StaffMember already exists for the user', async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  await StaffMember.create({ tenantId, userId, firstName: 'A', lastName: 'B' });

  await expect(assertStaffMemberNotLinked(tenantId, userId)).rejects.toMatchObject({ status: 409 });
});

test('assertStaffMemberNotLinked resolves when no StaffMember exists for the user', async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();

  await expect(assertStaffMemberNotLinked(tenantId, userId)).resolves.toBeUndefined();
});

test('setStaffAccessStatus updates the membership status', async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  await TenantMembership.create({ tenantId, userId, roleIds: [], status: 'active' });

  await setStaffAccessStatus(tenantId, userId, 'suspended');

  const membership = await TenantMembership.findOne({ tenantId, userId });
  expect(membership.status).toBe('suspended');
});

describe('provisionStaffLogin', () => {
  const tenant = { _id: new mongoose.Types.ObjectId(), name: 'Test School' };
  const roleIds = [new mongoose.Types.ObjectId()];

  test('gives someone new a claimable login with the chosen roles and mails nothing', async () => {
    const enqueue = jest.fn();

    await provisionStaffLogin({
      tenant,
      email: 'new.teacher@testschool.local',
      firstName: 'New',
      lastName: 'Teacher',
      roleIds,
      enqueue,
    });

    const user = await User.findOne({ email: 'new.teacher@testschool.local' });
    expect(user.status).toBe('pending_claim');
    const membership = await TenantMembership.findOne({ tenantId: tenant._id, userId: user._id });
    expect(membership.status).toBe('active');
    expect(membership.roleIds.map(String)).toEqual(roleIds.map(String));
    expect(enqueue).not.toHaveBeenCalled();
  });

  test('leaves an existing member and their roles alone', async () => {
    const enqueue = jest.fn();
    const user = await User.create({ email: 'old@testschool.local', passwordHash: 'h' });
    await TenantMembership.create({
      tenantId: tenant._id,
      userId: user._id,
      roleIds: [],
      status: 'active',
    });

    await provisionStaffLogin({ tenant, email: 'old@testschool.local', roleIds, enqueue });

    const membership = await TenantMembership.findOne({ tenantId: tenant._id, userId: user._id });
    expect(membership.roleIds).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  test('does nothing without roleIds', async () => {
    const enqueue = jest.fn();
    await provisionStaffLogin({ tenant, email: 'x@testschool.local', enqueue });
    expect(await User.countDocuments({})).toBe(0);
  });
});

test('staffLoginState tells a working login from one that cannot sign in', () => {
  const roles = { status: 'active', roleIds: [new mongoose.Types.ObjectId()] };
  expect(staffLoginState({ status: 'active' }, roles)).toBe('active');
  expect(staffLoginState({ status: 'pending_claim' }, roles)).toBe('pending');
  expect(staffLoginState({ status: 'invited' }, roles)).toBe('none');
  expect(staffLoginState({ status: 'active' }, { status: 'active', roleIds: [] })).toBe('none');
  expect(staffLoginState({ status: 'active' }, undefined)).toBe('none');
  expect(staffLoginState(undefined, undefined)).toBe('none');
  expect(staffLoginState({ status: 'active' }, { ...roles, status: 'suspended' })).toBe(
    'suspended'
  );
});

test('staffLoginStates marks the role-less invited stub as none and a claimable login as pending', async () => {
  const tenantId = new mongoose.Types.ObjectId();
  const stubId = await provisionStaffUser({ tenantId, email: 'stub@testschool.local' });
  await provisionStaffLogin({
    tenant: { _id: tenantId, name: 'T' },
    email: 'real@testschool.local',
    firstName: 'R',
    lastName: 'L',
    roleIds: [new mongoose.Types.ObjectId()],
    enqueue: jest.fn(),
  });
  const user = await User.findOne({ email: 'real@testschool.local' });

  const states = await staffLoginStates(tenantId, [{ userId: stubId }, { userId: user._id }, {}]);

  expect(states.get(String(stubId))).toBe('none');
  expect(states.get(String(user._id))).toBe('pending');
  expect(states.size).toBe(2);
});

describe('giveStaffLogin', () => {
  const tenant = { _id: new mongoose.Types.ObjectId(), name: 'Test School' };
  const roleIds = [new mongoose.Types.ObjectId()];

  test('gives the role-less invited stub its roles and a pending login, mailing nothing', async () => {
    const userId = await provisionStaffUser({
      tenantId: tenant._id,
      email: 'old@testschool.local',
    });

    const pending = await giveStaffLogin({ tenant, staff: { userId }, roleIds });

    expect(pending).toBe(true);
    expect((await User.findById(userId)).status).toBe('pending_claim');
    const membership = await TenantMembership.findOne({ tenantId: tenant._id, userId });
    expect(membership.status).toBe('active');
    expect(membership.roleIds.map(String)).toEqual(roleIds.map(String));
  });

  test('sendStaffLoginLink mails the set-password link to a pending login only', async () => {
    const enqueue = jest.fn();
    const userId = await provisionStaffUser({
      tenantId: tenant._id,
      email: 'later@testschool.local',
    });
    await giveStaffLogin({ tenant, staff: { userId }, roleIds });

    expect(await sendStaffLoginLink({ tenant, staff: { userId }, enqueue })).toBe(true);
    expect(enqueue).toHaveBeenCalledWith('accountClaim', [
      'later@testschool.local',
      'Test School',
      expect.stringContaining('/accept-invite?token='),
    ]);

    await User.updateOne({ _id: userId }, { $set: { status: 'active' } });
    await expect(sendStaffLoginLink({ tenant, staff: { userId }, enqueue })).rejects.toMatchObject({
      status: 409,
    });
  });

  test('gives an account that already has a password its roles, not pending', async () => {
    const userId = await provisionStaffUser({
      tenantId: tenant._id,
      email: 'known@testschool.local',
    });
    await User.updateOne({ _id: userId }, { $set: { status: 'active' } });

    expect(await giveStaffLogin({ tenant, staff: { userId }, roleIds })).toBe(false);
  });

  test('refuses someone who already has a working login', async () => {
    const userId = await provisionStaffUser({ tenantId: tenant._id, email: 'ok@testschool.local' });
    await giveStaffLogin({ tenant, staff: { userId }, roleIds, enqueue: jest.fn() });

    await expect(
      giveStaffLogin({ tenant, staff: { userId }, roleIds, enqueue: jest.fn() })
    ).rejects.toMatchObject({ status: 409 });
  });
});
