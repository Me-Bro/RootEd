// Seats, standing allocations, shift hours and the learner's /me/seat, driven
// through a mini Express app against an in-memory Mongo. Redis and BullMQ are
// faked (the permission cache only needs get/setex/del; the academic router builds
// a Queue at import time).
import { jest } from '@jest/globals';

const auditLog = jest.fn().mockResolvedValue(undefined);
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
const { Student } = await import('../models/Student.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { Seat } = await import('../models/Seat.js');
const { Visit } = await import('../models/Visit.js');
const { FeeStructure } = await import('../models/FeeStructure.js');
const { FeeAssignment } = await import('../models/FeeAssignment.js');
const { SeatAllocation } = await import('../models/SeatAllocation.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: seatsRouter } = await import('../routes/seats.js');
const { default: meRouter } = await import('../routes/me.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
const ctx = {};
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

async function makeUser(label) {
  n += 1;
  return User.create({
    email: `${label}${n}@seats.test`,
    username: `${label}-${n}`,
    usernameLower: `${label}-${n}`,
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
}

async function makeMember(tenant, role, label) {
  const user = await makeUser(label);
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [role._id],
    status: 'active',
  });
  return { user, token: signAccessToken({ sub: user._id.toString() }) };
}

const enroll = (tenant, student, section) =>
  Enrollment.create({ tenantId: tenant._id, studentId: student._id, sectionId: section._id });

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([
    Student.syncIndexes(),
    Seat.syncIndexes(),
    SeatAllocation.syncIndexes(),
    Enrollment.syncIndexes(),
  ]);

  const study = await makeTenant('seat-study', 'study_center');
  const study2 = await makeTenant('seat-study2', 'study_center');
  const tuition = await makeTenant('seat-tuition', 'coaching_tuition_center');
  tenants.study = study.tenant;
  tenants.study2 = study2.tenant;
  tenants.tuition = tuition.tenant;

  tokens.owner = (await makeMember(study.tenant, study.roles.tenant_admin, 'owner')).token;
  tokens.desk = (await makeMember(study.tenant, study.roles.front_desk, 'desk')).token;
  tokens.teacher = (await makeMember(study.tenant, study.roles.teacher, 'teacher')).token;
  tokens.owner2 = (await makeMember(study2.tenant, study2.roles.tenant_admin, 'owner2')).token;
  tokens.tuitionOwner = (
    await makeMember(tuition.tenant, tuition.roles.tenant_admin, 'tuiown')
  ).token;

  // A study center's batch is its shift: a class with hours and one mirrored section.
  const morningBatch = await Class.create({
    tenantId: study.tenant._id,
    name: 'Morning',
    startTime: '06:00',
    endTime: '14:00',
  });
  const eveningBatch = await Class.create({
    tenantId: study.tenant._id,
    name: 'Evening',
    startTime: '14:00',
    endTime: '22:00',
  });
  ctx.morning = await Section.create({
    tenantId: study.tenant._id,
    classId: morningBatch._id,
    name: 'Morning',
    startTime: '06:00',
    endTime: '14:00',
  });
  ctx.evening = await Section.create({
    tenantId: study.tenant._id,
    classId: eveningBatch._id,
    name: 'Evening',
    startTime: '14:00',
    endTime: '22:00',
  });
  ctx.klass = morningBatch;

  // Two members with a login each, one without, one walk-in.
  const login1 = await makeMember(study.tenant, study.roles.student, 'learner1');
  const login2 = await makeMember(study.tenant, study.roles.student, 'learner2');
  tokens.learner1 = login1.token;
  tokens.learner2 = login2.token;
  const mk = (admissionNo, firstName, extra = {}) =>
    Student.create({
      tenantId: study.tenant._id,
      admissionNo,
      firstName,
      lastName: 'Study',
      ...extra,
    });
  ctx.m1 = await mk('S-1', 'Asha', { userId: login1.user._id });
  ctx.m2 = await mk('S-2', 'Ravi', { userId: login2.user._id });
  ctx.m3 = await mk('S-3', 'Meena');
  ctx.walkIn = await mk('W-1', 'Visitor', { kind: 'walk_in', phone: '9876543210' });
  await enroll(study.tenant, ctx.m1, ctx.morning);
  await enroll(study.tenant, ctx.m1, ctx.evening);
  await enroll(study.tenant, ctx.m2, ctx.morning);
  await enroll(study.tenant, ctx.m2, ctx.evening);
  await enroll(study.tenant, ctx.m3, ctx.morning);

  // A tuition-center student must stay unaffected by everything below.
  ctx.tuitionStudent = await Student.create({
    tenantId: tuition.tenant._id,
    admissionNo: 'T-1',
    firstName: 'Tina',
    lastName: 'Tuition',
  });

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.tenant = tenants[req.headers['x-tenant'] ?? 'study'];
    next();
  });
  app.use('/me', meRouter);
  app.use('/academic', academicRouter);
  app.use('/academic', seatsRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (method, path, who, body, tenant = 'study') => {
  const req = request(app)[method](path).set('x-tenant', tenant);
  if (who) req.set('Authorization', `Bearer ${tokens[who]}`);
  return body === undefined ? req : req.send(body);
};

const seatByLabel = async (label, tenant = 'study') =>
  Seat.findOne({ tenantId: tenants[tenant]._id, label }).lean();

describe('seats', () => {
  test('a run of seats is created, and adding it again skips what exists', async () => {
    const first = await call('post', '/academic/seats', 'owner', {
      prefix: 'A-',
      count: 6,
      zone: 'Hall 1',
    });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ created: 6, skipped: 0 });

    const again = await call('post', '/academic/seats', 'owner', { prefix: 'A-', count: 6 });
    expect(again.body).toEqual({ created: 0, skipped: 6 });

    await call('post', '/academic/seats', 'owner', { prefix: 'B-', count: 6, zone: 'Hall 2' });
    expect(await Seat.countDocuments({ tenantId: tenants.study._id })).toBe(12);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'seat.createMany' }));
  });

  test('a single seat can be created, a duplicate label is a 409', async () => {
    const ok = await call('post', '/academic/seats', 'desk', { label: 'C-1', zone: 'Cabins' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ label: 'C-1', zone: 'Cabins', isActive: true });
    expect((await call('post', '/academic/seats', 'desk', { label: 'C-1' })).status).toBe(409);
  });

  test('seats list in natural label order', async () => {
    await call('post', '/academic/seats', 'owner', { prefix: 'N-', count: 10 });
    const res = await call('get', '/academic/seats', 'teacher');
    const labels = res.body.map((s) => s.label).filter((l) => l.startsWith('N-'));
    expect(labels.slice(0, 3)).toEqual(['N-1', 'N-2', 'N-3']);
    expect(labels.slice(-2)).toEqual(['N-9', 'N-10']);
  });

  test('a teacher may read seats but not create them', async () => {
    expect((await call('get', '/academic/seats', 'teacher')).status).toBe(200);
    expect((await call('post', '/academic/seats', 'teacher', { label: 'Z-1' })).status).toBe(403);
  });

  test('is not available to a tuition center', async () => {
    expect(
      (await call('get', '/academic/seats', 'tuitionOwner', undefined, 'tuition')).status
    ).toBe(403);
    expect(
      (await call('post', '/academic/seats', 'tuitionOwner', { label: 'T-1' }, 'tuition')).status
    ).toBe(403);
    expect(
      (
        await call(
          'get',
          `/academic/seats/availability?sectionId=${ctx.morning._id}`,
          'tuitionOwner',
          undefined,
          'tuition'
        )
      ).status
    ).toBe(403);
  });

  test('another study center sees none of these seats and cannot edit them', async () => {
    const mine = await seatByLabel('A-1');
    const theirs = await call('get', '/academic/seats', 'owner2', undefined, 'study2');
    expect(theirs.body).toEqual([]);
    const patch = await call(
      'patch',
      `/academic/seats/${mine._id}`,
      'owner2',
      { zone: 'Stolen' },
      'study2'
    );
    expect(patch.status).toBe(404);
    expect((await seatByLabel('A-1')).zone).toBe('Hall 1');
  });

  test('a seat can be renamed, its zone cleared with an empty string', async () => {
    const seat = await seatByLabel('C-1');
    const res = await call('patch', `/academic/seats/${seat._id}`, 'owner', {
      label: 'C-1x',
      zone: '',
    });
    expect(res.status).toBe(200);
    expect(res.body.label).toBe('C-1x');
    expect(res.body.zone).toBeUndefined();
  });

  test('rejects an empty change and unknown keys', async () => {
    const seat = await seatByLabel('A-2');
    expect((await call('patch', `/academic/seats/${seat._id}`, 'owner', {})).status).toBe(400);
    expect(
      (await call('patch', `/academic/seats/${seat._id}`, 'owner', { tenantId: 'x' })).status
    ).toBe(400);
  });
});

describe('standing allocations', () => {
  const assign = (studentId, sectionId, seatId, who = 'desk') =>
    call('post', '/academic/seat-allocations', who, {
      studentId: String(studentId),
      sectionId: String(sectionId),
      seatId: String(seatId),
    });

  test('a member gets a seat in a shift (AC1)', async () => {
    const a1 = await seatByLabel('A-1');
    const res = await assign(ctx.m1._id, ctx.morning._id, a1._id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'active' });
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'seatAllocation.create' })
    );

    const b4 = await seatByLabel('B-4');
    expect((await assign(ctx.m1._id, ctx.evening._id, b4._id)).status).toBe(201);
  });

  test('the same seat is refused in the same shift and names the holder, but is free in another (AC2)', async () => {
    const a1 = await seatByLabel('A-1');
    const taken = await assign(ctx.m2._id, ctx.morning._id, a1._id);
    expect(taken.status).toBe(409);
    expect(taken.body.error).toMatch(/A-1 is held by Asha Study/);

    const evening = await assign(ctx.m2._id, ctx.evening._id, a1._id);
    expect(evening.status).toBe(201);
  });

  test('a member holds one seat per shift', async () => {
    const a2 = await seatByLabel('A-2');
    const res = await assign(ctx.m1._id, ctx.morning._id, a2._id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already has seat A-1/);
  });

  test('two desks taking the same seat at once: exactly one wins', async () => {
    const a5 = await seatByLabel('A-5');
    const results = await Promise.all([
      assign(ctx.m2._id, ctx.morning._id, a5._id),
      assign(ctx.m3._id, ctx.morning._id, a5._id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    // Put it back for the later tests.
    await SeatAllocation.deleteMany({ tenantId: tenants.study._id, seatId: a5._id });
  });

  test('a learner who is not enrolled in the shift cannot sit in it', async () => {
    const a3 = await seatByLabel('A-3');
    const res = await assign(ctx.m3._id, ctx.evening._id, a3._id);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/Enrol the learner in this shift first/);
  });

  test('a walk-in cannot hold a standing seat', async () => {
    const a3 = await seatByLabel('A-3');
    const res = await assign(ctx.walkIn._id, ctx.morning._id, a3._id);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/walk-in/i);
  });

  test('a seat that is out of use cannot be assigned', async () => {
    const a6 = await seatByLabel('A-6');
    await call('patch', `/academic/seats/${a6._id}`, 'owner', { isActive: false });
    const res = await assign(ctx.m3._id, ctx.morning._id, a6._id);
    expect(res.status).toBe(422);
    await call('patch', `/academic/seats/${a6._id}`, 'owner', { isActive: true });
  });

  test('unknown learner, shift or seat are 404, and ids must be well formed', async () => {
    const a3 = await seatByLabel('A-3');
    const ghost = new mongoose.Types.ObjectId();
    expect((await assign(ghost, ctx.morning._id, a3._id)).status).toBe(404);
    expect((await assign(ctx.m3._id, ghost, a3._id)).status).toBe(404);
    expect((await assign(ctx.m3._id, ctx.morning._id, ghost)).status).toBe(404);
    expect(
      (
        await call('post', '/academic/seat-allocations', 'desk', {
          studentId: 'nope',
          sectionId: 'x',
          seatId: 'y',
        })
      ).status
    ).toBe(400);
  });

  test('only someone who may write students can assign', async () => {
    const a3 = await seatByLabel('A-3');
    expect((await assign(ctx.m3._id, ctx.morning._id, a3._id, 'teacher')).status).toBe(403);
  });

  test('another study center cannot assign across tenants', async () => {
    const a3 = await seatByLabel('A-3');
    const res = await call(
      'post',
      '/academic/seat-allocations',
      'owner2',
      {
        studentId: String(ctx.m3._id),
        sectionId: String(ctx.morning._id),
        seatId: String(a3._id),
      },
      'study2'
    );
    expect(res.status).toBe(404);
  });

  test('availability shows holders per shift and the day-pass pool', async () => {
    const morning = await call(
      'get',
      `/academic/seats/availability?sectionId=${ctx.morning._id}`,
      'teacher'
    );
    expect(morning.status).toBe(200);
    const held = morning.body.items.filter((i) => i.heldBy);
    expect(held.map((i) => [i.label, i.heldBy.name])).toEqual([['A-1', 'Asha Study']]);

    const evening = await call(
      'get',
      `/academic/seats/availability?sectionId=${ctx.evening._id}`,
      'teacher'
    );
    expect(evening.body.items.filter((i) => i.heldBy).map((i) => i.label)).toEqual(['A-1', 'B-4']);

    // Held anywhere: A-1 (both shifts) and B-4. Active seats minus those two.
    const active = await Seat.countDocuments({ tenantId: tenants.study._id, isActive: true });
    expect(morning.body.poolSize).toBe(active - 2);
    expect(evening.body.poolSize).toBe(active - 2);
  });

  test('the allocation list is filtered and carries the seat label and shift name', async () => {
    const res = await call('get', `/academic/seat-allocations?studentId=${ctx.m1._id}`, 'desk');
    expect(res.body.map((a) => [a.sectionId.name, a.seatId.label]).sort()).toEqual([
      ['Evening', 'B-4'],
      ['Morning', 'A-1'],
    ]);
  });

  test('the seat list can include who holds each seat, in which shift', async () => {
    const plain = await call('get', '/academic/seats', 'teacher');
    expect(plain.body[0]).not.toHaveProperty('holds');

    const res = await call('get', '/academic/seats?include=holds', 'teacher');
    expect(res.status).toBe(200);
    const a1 = res.body.find((s) => s.label === 'A-1');
    expect(a1.holds.map((h) => [h.sectionName, h.name])).toContainEqual(['Morning', 'Asha Study']);
    // Earliest shift first, and each hold carries its shift's hours.
    const starts = a1.holds.map((h) => h.startTime ?? '');
    expect(starts).toEqual([...starts].sort());
    expect(a1.holds[0]).toEqual(
      expect.objectContaining({ allocationId: expect.anything(), studentId: expect.anything() })
    );
    // A seat nobody holds comes back with an empty list.
    expect(res.body.find((s) => s.label === 'A-3').holds).toEqual([]);
  });

  test('a seat that is held cannot be taken out of use, and says who holds it', async () => {
    const a1 = await seatByLabel('A-1');
    const res = await call('patch', `/academic/seats/${a1._id}`, 'owner', { isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Asha Study/);
    expect((await seatByLabel('A-1')).isActive).toBe(true);
  });

  test('a move ends the old hold and creates the new one in one request', async () => {
    const mine = await SeatAllocation.findOne({
      tenantId: tenants.study._id,
      studentId: ctx.m1._id,
      sectionId: ctx.evening._id,
      status: 'active',
    }).lean();
    const c = await seatByLabel('B-5');
    const res = await call('patch', `/academic/seat-allocations/${mine._id}`, 'desk', {
      action: 'move',
      seatId: String(c._id),
    });
    expect(res.status).toBe(200);
    expect(String(res.body.seatId)).toBe(String(c._id));

    const old = await SeatAllocation.findById(mine._id).lean();
    expect(old.status).toBe('ended');
    expect(
      await SeatAllocation.countDocuments({
        tenantId: tenants.study._id,
        studentId: ctx.m1._id,
        sectionId: ctx.evening._id,
        status: 'active',
      })
    ).toBe(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'seatAllocation.move' })
    );
  });

  test('a move onto a seat someone else holds fails and leaves the learner where they were', async () => {
    const mine = await SeatAllocation.findOne({
      tenantId: tenants.study._id,
      studentId: ctx.m1._id,
      sectionId: ctx.morning._id,
      status: 'active',
    }).lean();
    const a1Evening = await seatByLabel('A-1');
    // m2 holds A-1 in the evening; give m2 a morning seat too, then try to take it.
    const a3 = await seatByLabel('A-3');
    await assign(ctx.m2._id, ctx.morning._id, a3._id);

    const res = await call('patch', `/academic/seat-allocations/${mine._id}`, 'desk', {
      action: 'move',
      seatId: String(a3._id),
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Ravi Study/);

    const still = await SeatAllocation.findById(mine._id).lean();
    expect(still.status).toBe('active');
    expect(String(still.seatId)).toBe(String(a1Evening._id));
    await SeatAllocation.deleteMany({
      tenantId: tenants.study._id,
      studentId: ctx.m2._id,
      sectionId: ctx.morning._id,
    });
  });

  test('moving to the seat already held is a no-op', async () => {
    const mine = await SeatAllocation.findOne({
      tenantId: tenants.study._id,
      studentId: ctx.m1._id,
      sectionId: ctx.morning._id,
      status: 'active',
    }).lean();
    const res = await call('patch', `/academic/seat-allocations/${mine._id}`, 'desk', {
      action: 'move',
      seatId: String(mine.seatId),
    });
    expect(res.status).toBe(200);
  });

  test('an allocation can be ended, and the seat is free again', async () => {
    const b5 = await seatByLabel('B-5');
    const mine = await SeatAllocation.findOne({
      tenantId: tenants.study._id,
      seatId: b5._id,
      status: 'active',
    }).lean();
    const res = await call('patch', `/academic/seat-allocations/${mine._id}`, 'desk', {
      action: 'end',
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ended');
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'seatAllocation.end' })
    );

    // Ending twice is a 404, not a second end.
    expect(
      (await call('patch', `/academic/seat-allocations/${mine._id}`, 'desk', { action: 'end' }))
        .status
    ).toBe(404);

    // The seat can now be deactivated.
    const off = await call('patch', `/academic/seats/${b5._id}`, 'owner', { isActive: false });
    expect(off.status).toBe(200);
  });
});

describe('a seat cannot be held in two shifts whose hours overlap', () => {
  const shifts = {};
  let seq = 0;

  const makeShift = async (name, startTime, endTime) => {
    const hours = { ...(startTime && { startTime }), ...(endTime && { endTime }) };
    const cls = await Class.create({ tenantId: tenants.study._id, name, ...hours });
    return Section.create({
      tenantId: tenants.study._id,
      classId: cls._id,
      name,
      ...hours,
    });
  };

  // A fresh learner enrolled in the given shifts.
  const learner = async (firstName, ...sections) => {
    seq += 1;
    const student = await Student.create({
      tenantId: tenants.study._id,
      admissionNo: `OV-${seq}`,
      firstName,
      lastName: 'Overlap',
    });
    for (const section of sections) await enroll(tenants.study, student, section);
    return student;
  };

  const assign = (student, section, seat, who = 'desk') =>
    call('post', '/academic/seat-allocations', who, {
      studentId: String(student._id),
      sectionId: String(section._id),
      seatId: String(seat._id),
    });

  const activeHolds = (seat) =>
    SeatAllocation.countDocuments({
      tenantId: tenants.study._id,
      seatId: seat._id,
      status: 'active',
    });

  beforeAll(async () => {
    // Morning is 06:00-14:00 and Evening 14:00-22:00 (set up above).
    shifts.midday = await makeShift('Midday', '12:00', '18:00');
    shifts.early = await makeShift('Early', '05:00', '06:00');
    shifts.allDay = await makeShift('All day');
  });

  afterAll(async () => {
    const seats = await Seat.find({ tenantId: tenants.study._id, label: /^N-/ }, '_id').lean();
    await SeatAllocation.deleteMany({
      tenantId: tenants.study._id,
      seatId: { $in: seats.map((s) => s._id) },
    });
  });

  test('is refused, naming the holder and both shifts, and nothing is created', async () => {
    const seat = await seatByLabel('N-1');
    const holder = await learner('Holder', ctx.morning);
    const other = await learner('Other', shifts.midday);
    expect((await assign(holder, ctx.morning, seat)).status).toBe(201);

    const res = await assign(other, shifts.midday, seat);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(
      'Seat N-1 is held by Holder Overlap in Morning (06:00–14:00), which overlaps Midday (12:00–18:00)'
    );
    expect(await activeHolds(seat)).toBe(1);
  });

  test('is allowed in an adjacent shift (one ends when the next starts)', async () => {
    const seat = await seatByLabel('N-1');
    const early = await learner('Dawn', shifts.early);
    expect((await assign(early, shifts.early, seat)).status).toBe(201);
    expect(await activeHolds(seat)).toBe(2);
  });

  test('a shift with no hours is all-day: it blocks, and is blocked by, every other shift', async () => {
    const heldInMorning = await seatByLabel('N-1');
    const blocked = await assign(
      await learner('Allday1', shifts.allDay),
      shifts.allDay,
      heldInMorning
    );
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatch(/overlaps All day \(all day\)/);

    const seat = await seatByLabel('N-2');
    expect(
      (await assign(await learner('Allday2', shifts.allDay), shifts.allDay, seat)).status
    ).toBe(201);
    const res = await assign(await learner('Morner', ctx.morning), ctx.morning, seat);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/N-2 is held by Allday2 Overlap in All day \(all day\)/);
  });

  test('a shift with only one bound uses the day edge for the other', async () => {
    const lateOnly = await makeShift('Late only', '21:00'); // 21:00-24:00
    const seat = await seatByLabel('N-3');
    expect((await assign(await learner('Eve', ctx.evening), ctx.evening, seat)).status).toBe(201);
    const res = await assign(await learner('Late', lateOnly), lateOnly, seat);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/overlaps Late only \(21:00–24:00\)/);
  });

  test('moving into an overlapping shift fails and the learner keeps their seat', async () => {
    const mine = await seatByLabel('N-5');
    const theirs = await seatByLabel('N-6');
    const mover = await learner('Mover', shifts.midday);
    await assign(await learner('Squatter', ctx.morning), ctx.morning, theirs);
    const hold = (await assign(mover, shifts.midday, mine)).body;

    const res = await call('patch', `/academic/seat-allocations/${hold._id}`, 'desk', {
      action: 'move',
      seatId: String(theirs._id),
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/N-6 is held by Squatter Overlap in Morning/);

    const still = await SeatAllocation.findById(hold._id).lean();
    expect(still.status).toBe('active');
    expect(String(still.seatId)).toBe(String(mine._id));
    expect(await activeHolds(theirs)).toBe(1);
  });

  test('moving within the same shift to a clear seat still works', async () => {
    const from = await seatByLabel('N-8');
    const to = await seatByLabel('N-9');
    const member = await learner('Shifter', shifts.midday);
    const hold = (await assign(member, shifts.midday, from)).body;
    const res = await call('patch', `/academic/seat-allocations/${hold._id}`, 'desk', {
      action: 'move',
      seatId: String(to._id),
    });
    expect(res.status).toBe(200);
    expect(String(res.body.seatId)).toBe(String(to._id));
  });

  test('two desks assigning one seat in overlapping shifts at once: exactly one wins', async () => {
    const seat = await seatByLabel('N-7');
    const a = await learner('RaceA', ctx.morning);
    const b = await learner('RaceB', shifts.midday);
    const results = await Promise.all([
      assign(a, ctx.morning, seat),
      assign(b, shifts.midday, seat),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await activeHolds(seat)).toBe(1);
  });

  describe('editing a batch’s hours', () => {
    // Early (05:00-06:00) holds N-1 and Morning (06:00-14:00) holds N-1 too (set up above).
    const patchHours = (section, body) =>
      call('patch', `/academic/classes/${section.classId}`, 'owner', body);
    const hoursOf = async (section) => {
      const s = await Section.findById(section._id).lean();
      return [s.startTime, s.endTime];
    };

    test('widening into a shift that holds the same seat is refused and nothing changes', async () => {
      const res = await patchHours(shifts.early, { endTime: '08:00' });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(
        'Early would be 05:00–08:00, which overlaps seats held in other batches: N-1 (Holder Overlap in Morning, 06:00–14:00). Move or end those seats first.'
      );
      expect(await hoursOf(shifts.early)).toEqual(['05:00', '06:00']);
      expect((await Class.findById(shifts.early.classId).lean()).endTime).toBe('06:00');
    });

    test('clearing an hour makes the batch longer and is checked the same way', async () => {
      const res = await patchHours(shifts.early, { endTime: null });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/Early would be 05:00–24:00/);
      expect(await hoursOf(shifts.early)).toEqual(['05:00', '06:00']);
    });

    test('moving earlier, narrowing, or a rename is allowed', async () => {
      expect((await patchHours(shifts.early, { startTime: '04:00' })).status).toBe(200);
      expect(await hoursOf(shifts.early)).toEqual(['04:00', '06:00']);
      expect((await patchHours(shifts.early, { name: 'Early bird' })).status).toBe(200);
    });

    test('an overlap that already exists does not block an edit that does not add one', async () => {
      const legacy = await makeShift('Legacy', '06:00', '10:00');
      const seat = await seatByLabel('N-4');
      const a = await learner('LegacyA', ctx.morning);
      const b = await learner('LegacyB', legacy);
      // Older data that predates the rule: both holds written straight to the database.
      for (const [student, section] of [
        [a, ctx.morning],
        [b, legacy],
      ]) {
        await SeatAllocation.create({
          tenantId: tenants.study._id,
          seatId: seat._id,
          studentId: student._id,
          sectionId: section._id,
        });
      }
      // Shrinking it, or stretching it while it still overlaps the same shift, adds nothing new.
      expect((await patchHours(legacy, { endTime: '09:00' })).status).toBe(200);
      expect((await patchHours(legacy, { endTime: '13:00' })).status).toBe(200);
      // Stretching into Evening, which holds nothing on N-4, is fine too.
      expect((await patchHours(legacy, { endTime: '16:00' })).status).toBe(200);

      // But a hold in Evening on that seat would make stretching into it a new overlap.
      const eve = await learner('LegacyEve', ctx.evening);
      await SeatAllocation.create({
        tenantId: tenants.study._id,
        seatId: seat._id,
        studentId: eve._id,
        sectionId: ctx.evening._id,
      });
      await patchHours(legacy, { endTime: '10:00' });
      const blocked = await patchHours(legacy, { endTime: '15:00' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toMatch(/N-4 \(LegacyEve Overlap in Evening, 14:00–22:00\)/);
    });

    test('a batch that holds no seats can change hours freely', async () => {
      const free = await makeShift('Free hours', '01:00', '02:00');
      expect((await patchHours(free, { startTime: '00:00', endTime: '23:00' })).status).toBe(200);
    });
  });

  test('the seat map marks seats held in an overlapping shift as blocked', async () => {
    const availability = async (section) =>
      (await call('get', `/academic/seats/availability?sectionId=${section._id}`, 'teacher')).body
        .items;
    const find = (items, label) => items.find((i) => i.label === label);

    // N-1 is held in Morning (06:00-14:00) and Early. Midday (12:00-18:00) overlaps Morning.
    const midday = find(await availability(shifts.midday), 'N-1');
    expect(midday.heldBy).toBeNull();
    expect(midday.blockedBy).toEqual({
      name: 'Holder Overlap',
      sectionName: 'Morning',
      startTime: '06:00',
      endTime: '14:00',
    });

    // Evening only touches Morning at 14:00, so N-1 is still open there.
    expect(find(await availability(ctx.evening), 'N-1').blockedBy).toBeNull();

    // In Morning itself it is held, never blocked; an untouched seat is neither.
    const morning = await availability(ctx.morning);
    expect(find(morning, 'N-1').heldBy.name).toBe('Holder Overlap');
    expect(find(morning, 'N-1').blockedBy).toBeNull();
    expect(find(morning, 'N-8').blockedBy).toBeNull();
  });

  test('ending the hold frees the seat for the overlapping shift', async () => {
    const seat = await seatByLabel('N-10');
    const a = await learner('First', ctx.morning);
    const b = await learner('Second', shifts.midday);
    const hold = (await assign(a, ctx.morning, seat)).body;
    expect((await assign(b, shifts.midday, seat)).status).toBe(409);
    await call('patch', `/academic/seat-allocations/${hold._id}`, 'desk', { action: 'end' });
    expect((await assign(b, shifts.midday, seat)).status).toBe(201);
  });
});

describe('ending an enrollment ends the seat (AC3, R15)', () => {
  const findHold = (student, section) =>
    SeatAllocation.findOne({
      tenantId: tenants.study._id,
      studentId: student._id,
      sectionId: section._id,
    }).lean();

  test.each(['dropped', 'completed'])('an enrollment marked %s frees its seat', async (status) => {
    const learner = await Student.create({
      tenantId: tenants.study._id,
      admissionNo: `E-${status}`,
      firstName: 'Leaver',
      lastName: status,
    });
    const enrollment = await enroll(tenants.study, learner, ctx.morning);
    const seat = await seatByLabel('A-4');
    await call('post', '/academic/seat-allocations', 'desk', {
      studentId: String(learner._id),
      sectionId: String(ctx.morning._id),
      seatId: String(seat._id),
    });

    const res = await call('patch', `/academic/enrollments/${enrollment._id}`, 'desk', { status });
    expect(res.status).toBe(200);
    expect((await findHold(learner, ctx.morning)).status).toBe('ended');

    // The seat can be given to someone else straight away.
    const next = await call('post', '/academic/seat-allocations', 'desk', {
      studentId: String(ctx.m3._id),
      sectionId: String(ctx.morning._id),
      seatId: String(seat._id),
    });
    expect(next.status).toBe(201);
    await SeatAllocation.deleteMany({ tenantId: tenants.study._id, seatId: seat._id });
  });

  test('a note-only change keeps the seat, and other shifts are untouched', async () => {
    const learner = await Student.create({
      tenantId: tenants.study._id,
      admissionNo: 'E-keep',
      firstName: 'Keeper',
      lastName: 'Study',
    });
    const morning = await enroll(tenants.study, learner, ctx.morning);
    const evening = await enroll(tenants.study, learner, ctx.evening);
    const a4 = await seatByLabel('A-4');
    const b1 = await seatByLabel('B-1');
    for (const [section, seat] of [
      [ctx.morning, a4],
      [ctx.evening, b1],
    ]) {
      await call('post', '/academic/seat-allocations', 'desk', {
        studentId: String(learner._id),
        sectionId: String(section._id),
        seatId: String(seat._id),
      });
    }

    await call('patch', `/academic/enrollments/${morning._id}`, 'desk', { notes: 'just a note' });
    expect((await findHold(learner, ctx.morning)).status).toBe('active');

    await call('patch', `/academic/enrollments/${morning._id}`, 'desk', { status: 'dropped' });
    expect((await findHold(learner, ctx.morning)).status).toBe('ended');
    expect((await findHold(learner, ctx.evening)).status).toBe('active');
    void evening;
    await SeatAllocation.deleteMany({ tenantId: tenants.study._id, studentId: learner._id });
  });

  test('a tuition center enrollment change still works and touches no allocation', async () => {
    const enrollment = await Enrollment.create({
      tenantId: tenants.tuition._id,
      studentId: ctx.tuitionStudent._id,
      sectionId: new mongoose.Types.ObjectId(),
    });
    const res = await call(
      'patch',
      `/academic/enrollments/${enrollment._id}`,
      'tuitionOwner',
      { status: 'dropped' },
      'tuition'
    );
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('dropped');
  });
});

describe('a study center batch is its shift', () => {
  test('creating a batch makes one mirrored section carrying the hours', async () => {
    const res = await call('post', '/academic/classes', 'owner', {
      name: 'Night',
      startTime: '22:00',
      endTime: '23:30',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Night', startTime: '22:00', endTime: '23:30' });
    expect(res.body.section).toMatchObject({
      name: 'Night',
      startTime: '22:00',
      endTime: '23:30',
      classId: res.body._id,
    });
    const sections = await Section.find({
      tenantId: tenants.study._id,
      classId: res.body._id,
    }).lean();
    expect(sections).toHaveLength(1);
  });

  test('hours are optional, and validated as HH:mm and ordered', async () => {
    const plain = await call('post', '/academic/classes', 'owner', { name: 'Plain' });
    expect(plain.status).toBe(201);
    expect(plain.body.startTime).toBeUndefined();
    expect(plain.body.section.startTime).toBeUndefined();

    for (const bad of [
      { startTime: '25:00' },
      { startTime: '6:00' },
      { startTime: '14:00', endTime: '06:00' },
      { endTime: 'noon' },
    ]) {
      const res = await call('post', '/academic/classes', 'owner', { name: 'Bad', ...bad });
      expect(res.status).toBe(400);
    }
    expect(await Class.countDocuments({ tenantId: tenants.study._id, name: 'Bad' })).toBe(0);
  });

  test('a duplicate batch name leaves no half-made batch behind', async () => {
    const before = await Section.countDocuments({ tenantId: tenants.study._id });
    const dup = await call('post', '/academic/classes', 'owner', { name: 'Morning' });
    expect(dup.status).toBeGreaterThanOrEqual(400);
    expect(await Section.countDocuments({ tenantId: tenants.study._id })).toBe(before);
  });

  test('editing a batch carries its name and hours onto its section; null clears one', async () => {
    const made = await call('post', '/academic/classes', 'owner', {
      name: 'Late',
      startTime: '20:00',
      endTime: '22:00',
    });
    const id = made.body._id;

    const ok = await call('patch', `/academic/classes/${id}`, 'owner', {
      name: 'Late shift',
      startTime: '19:00',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: 'Late shift', startTime: '19:00', endTime: '22:00' });
    let section = await Section.findOne({ tenantId: tenants.study._id, classId: id }).lean();
    expect(section).toMatchObject({ name: 'Late shift', startTime: '19:00', endTime: '22:00' });

    const cleared = await call('patch', `/academic/classes/${id}`, 'owner', { endTime: null });
    expect(cleared.status).toBe(200);
    section = await Section.findOne({ tenantId: tenants.study._id, classId: id }).lean();
    expect(section.endTime).toBeUndefined();
    expect(section.startTime).toBe('19:00');

    const bad = await call('patch', `/academic/classes/${id}`, 'owner', {
      startTime: '23:00',
      endTime: '07:00',
    });
    expect(bad.status).toBe(400);
  });

  test('a group cannot be added, and a section cannot be renamed or re-timed on its own', async () => {
    const add = await call('post', '/academic/sections', 'owner', {
      classId: String(ctx.klass._id),
      name: 'Extra',
    });
    expect(add.status).toBe(400);
    expect(await Section.countDocuments({ classId: ctx.klass._id })).toBe(1);

    for (const body of [{ name: 'Renamed' }, { startTime: '05:00' }, { endTime: null }]) {
      const res = await call('patch', `/academic/sections/${ctx.morning._id}`, 'owner', body);
      expect(res.status).toBe(400);
    }
    const kept = await Section.findById(ctx.morning._id).lean();
    expect(kept).toMatchObject({ name: 'Morning', startTime: '06:00', endTime: '14:00' });
  });

  test('a tuition center batch is one tier too: it mirrors one section and refuses groups', async () => {
    const batch = await call(
      'post',
      '/academic/classes',
      'tuitionOwner',
      { name: 'Maths' },
      'tuition'
    );
    expect(batch.status).toBe(201);
    expect(batch.body.section).toMatchObject({ name: 'Maths' });
    const group = await call(
      'post',
      '/academic/sections',
      'tuitionOwner',
      { classId: batch.body._id, name: 'Group 1' },
      'tuition'
    );
    expect(group.status).toBe(422);
  });
});

describe('normalizeBatches (migration 0008)', () => {
  test('splits a multi-shift class into one batch per shift, keeping section ids', async () => {
    const { normalizeBatches } = await import('../services/batch.service.js');
    const tenantId = tenants.study2._id;
    const old = await Class.create({ tenantId, name: 'Batches' });
    const am = await Section.create({
      tenantId,
      classId: old._id,
      name: 'Dawn',
      startTime: '05:00',
      endTime: '09:00',
    });
    const pm = await Section.create({
      tenantId,
      classId: old._id,
      name: 'Dusk',
      startTime: '17:00',
    });

    const writes = await normalizeBatches(tenantId);
    expect(writes).toBeGreaterThan(0);

    const classes = await Class.find({ tenantId }).lean();
    const dawn = classes.find((c) => c.name === 'Dawn');
    const dusk = classes.find((c) => c.name === 'Dusk');
    expect(dawn).toMatchObject({ startTime: '05:00', endTime: '09:00' });
    expect(dusk).toMatchObject({ startTime: '17:00' });
    expect(classes.find((c) => c.name === 'Batches')).toBeUndefined();

    const sections = await Section.find({ tenantId }).lean();
    expect(String(sections.find((s) => String(s._id) === String(am._id)).classId)).toBe(
      String(dawn._id)
    );
    expect(String(sections.find((s) => String(s._id) === String(pm._id)).classId)).toBe(
      String(dusk._id)
    );

    // Already in shape: a second run writes nothing.
    expect(await normalizeBatches(tenantId)).toBe(0);
  });

  test('a class whose only section is a bare "A" keeps its own name', async () => {
    const { normalizeBatches } = await import('../services/batch.service.js');
    const tenantId = tenants.study2._id;
    const cls = await Class.create({ tenantId, name: 'Library', startTime: '08:00' });
    const sec = await Section.create({ tenantId, classId: cls._id, name: 'A' });
    await normalizeBatches(tenantId);
    expect(await Class.findById(cls._id).lean()).toMatchObject({ name: 'Library' });
    expect(await Section.findById(sec._id).lean()).toMatchObject({
      name: 'Library',
      startTime: '08:00',
    });
  });
});

describe('GET /me/seat', () => {
  test('a learner sees only their own shifts and seats, ordered by start time', async () => {
    const res = await call('get', '/me/seat', 'learner1');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['centre', 'nextDue', 'plan', 'shifts', 'visits']);
    // No plan sold yet: both are null, not an error.
    expect(res.body.plan).toBeNull();
    expect(res.body.nextDue).toBeNull();
    expect(res.body.shifts.map((s) => s.sectionName)).toEqual(['Morning', 'Evening']);
    expect(res.body.shifts[0]).toMatchObject({
      sectionName: 'Morning',
      startTime: '06:00',
      endTime: '14:00',
      seat: { label: 'A-1', zone: 'Hall 1' },
    });
    // The whitelist: nothing about anyone else, no ids of other learners.
    expect(JSON.stringify(res.body)).not.toMatch(/Ravi|S-2|learner2/);
    for (const shift of res.body.shifts) {
      expect(Object.keys(shift).sort()).toEqual(
        ['endTime', 'seat', 'sectionId', 'sectionName', 'startTime'].sort()
      );
    }
  });

  test('shows the learner’s own plan and what they owe, and nothing else about the fee', async () => {
    const structure = await FeeStructure.create({
      tenantId: tenants.study._id,
      name: 'Morning monthly',
      academicYearId: new mongoose.Types.ObjectId(),
      components: [{ label: 'Morning monthly', amount: 1200 }],
      plan: { kind: 'shift_plan', durationDays: 30 },
    });
    const day = 24 * 60 * 60 * 1000;
    await FeeAssignment.create({
      tenantId: tenants.study._id,
      studentId: ctx.m1._id,
      feeStructureId: structure._id,
      academicYearId: structure.academicYearId,
      totalAmount: 1200,
      discountAmount: 200,
      discountReason: 'Secret internal reason',
      dueDate: new Date(Date.now() - day),
      coversFrom: new Date(Date.now() - day),
      coversTo: new Date(Date.now() + 29 * day),
    });

    const res = await call('get', '/me/seat', 'learner1');
    expect(res.status).toBe(200);
    expect(res.body.plan.name).toBe('Morning monthly');
    expect(Object.keys(res.body.plan).sort()).toEqual(['coversFrom', 'coversTo', 'name']);
    // 1200 less the 200 discount, nothing paid yet.
    expect(res.body.nextDue.amount).toBe(1000);
    expect(Object.keys(res.body.nextDue).sort()).toEqual(['amount', 'dueDate']);
    expect(JSON.stringify(res.body)).not.toMatch(/Secret internal reason|discount/i);

    // Another learner never sees it.
    expect((await call('get', '/me/seat', 'learner2')).body.plan).toBeNull();
    await FeeAssignment.deleteMany({ tenantId: tenants.study._id });
  });

  test('shows this month’s visits and time on seat, and the centre’s hours, only for the caller', async () => {
    const seat = await Seat.findOne({ tenantId: tenants.study._id, label: 'A-1' }).lean();
    const recorder = await User.findOne({}).lean();
    const mk = (studentId, minutesAgo, minutes) =>
      Visit.create({
        tenantId: tenants.study._id,
        studentId,
        seatId: seat._id,
        inAt: new Date(Date.now() - minutesAgo * 60 * 1000),
        outAt: new Date(Date.now() - (minutesAgo - minutes) * 60 * 1000),
        recordedBy: recorder._id,
      });
    // Two short visits an hour or so ago (still this month unless the clock just
    // rolled over midnight on the 1st), and a visit by another learner.
    await mk(ctx.m1._id, 90, 30);
    await mk(ctx.m1._id, 50, 20);
    await mk(ctx.m2._id, 70, 40);

    const res = await call('get', '/me/seat', 'learner1');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.visits).sort()).toEqual(['count', 'minutes', 'month']);
    expect(res.body.visits.count).toBe(2);
    expect(res.body.visits.minutes).toBe(50);
    expect(res.body.visits.month).toMatch(/^\d{4}-\d{2}$/);
    expect(res.body.centre).toEqual({ openTime: '06:00', closeTime: '22:00', open24h: false });

    // The other learner's visit is not in these numbers.
    expect((await call('get', '/me/seat', 'learner2')).body.visits).toMatchObject({
      count: 1,
      minutes: 40,
    });
    await Visit.deleteMany({ tenantId: tenants.study._id });
  });

  test('a learner with no seat gets seat: null for each shift (EH2a)', async () => {
    const res = await call('get', '/me/seat', 'learner2');
    expect(res.status).toBe(200);
    const seats = res.body.shifts.map((s) => s.seat);
    // learner2 holds A-1 in the evening only (from the AC2 test above).
    expect(seats).toEqual([null, { label: 'A-1', zone: 'Hall 1' }]);
  });

  test('requires self:seat:read: staff roles are refused', async () => {
    expect((await call('get', '/me/seat', 'teacher')).status).toBe(403);
    expect((await call('get', '/me/seat', 'owner')).status).toBe(403);
  });

  test('is not available to a tuition center', async () => {
    expect((await call('get', '/me/seat', 'tuitionOwner', undefined, 'tuition')).status).toBe(403);
  });

  test('an account with no learner record is a 404, not another learner’s data', async () => {
    // The desk user holds no self: permission, so build a student-role member with no Student row.
    const role = await Role.findOne({ tenantId: tenants.study._id, templateKey: 'student' });
    const orphan = await makeMember(tenants.study, role, 'orphan');
    tokens.orphan = orphan.token;
    expect((await call('get', '/me/seat', 'orphan')).status).toBe(404);
  });
});

describe('seat bulk actions and delete', () => {
  const ids = (seats) => seats.map((s) => String(s._id));
  const bulk = (body, who = 'owner') => call('post', '/academic/seats/bulk', who, body);
  const make = async (prefix, count, zone) => {
    await call('post', '/academic/seats', 'owner', { prefix, count, ...(zone && { zone }) });
    return Promise.all(Array.from({ length: count }, (_, i) => seatByLabel(`${prefix}${i + 1}`)));
  };
  // Each hold is a fresh learner: one member holds one seat per shift.
  let holders = 0;
  const hold = async (seat, status = 'active') => {
    holders += 1;
    const student = await Student.create({
      tenantId: tenants.study._id,
      admissionNo: `BK-${holders}`,
      firstName: 'Bulk',
      lastName: `Holder${holders}`,
    });
    return SeatAllocation.create({
      tenantId: tenants.study._id,
      seatId: seat._id,
      studentId: student._id,
      sectionId: ctx.morning._id,
      status,
    });
  };

  test('takes several seats out of use and back, skipping a held one and saying so', async () => {
    const [q1, q2, q3] = await make('Q-', 3);
    await hold(q2);

    const off = await bulk({ ids: ids([q1, q2, q3]), action: 'deactivate' });
    expect(off.status).toBe(200);
    expect(off.body.updated).toBe(2);
    expect(off.body.skipped).toEqual([{ seatId: String(q2._id), label: 'Q-2', reason: 'held' }]);
    expect((await seatByLabel('Q-1')).isActive).toBe(false);
    expect((await seatByLabel('Q-2')).isActive).toBe(true);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'seat.bulkUpdate' }));

    const on = await bulk({ ids: ids([q1, q3]), action: 'activate' });
    expect(on.body).toEqual({ updated: 2, skipped: [] });
    expect((await seatByLabel('Q-3')).isActive).toBe(true);
  });

  test('sets a zone on several seats, and an empty zone clears it', async () => {
    const [r1, r2] = await make('R-', 2, 'Old');
    const set = await bulk({ ids: ids([r1, r2]), action: 'setZone', zone: 'Quiet' });
    expect(set.body.updated).toBe(2);
    expect((await seatByLabel('R-2')).zone).toBe('Quiet');

    await bulk({ ids: ids([r1]), action: 'setZone', zone: '' });
    expect((await seatByLabel('R-1')).zone).toBeUndefined();
    expect((await seatByLabel('R-2')).zone).toBe('Quiet');
  });

  test('deletes unused seats and skips ones with any history, ended or not', async () => {
    const [d1, d2, d3] = await make('D-', 3);
    await hold(d2, 'ended');
    await hold(d3);
    const res = await bulk({ ids: ids([d1, d2, d3]), action: 'delete' });
    expect(res.body.updated).toBe(1);
    expect(res.body.skipped.map((s) => [s.label, s.reason]).sort()).toEqual([
      ['D-2', 'used'],
      ['D-3', 'used'],
    ]);
    expect(await seatByLabel('D-1')).toBeNull();
    expect(await seatByLabel('D-2')).not.toBeNull();
  });

  test('a seat with a visit cannot be deleted either', async () => {
    const [v1] = await make('V-', 1);
    const recorder = await User.findOne({}).lean();
    await Visit.create({
      tenantId: tenants.study._id,
      studentId: ctx.m3._id,
      seatId: v1._id,
      inAt: new Date(Date.now() - 60 * 60 * 1000),
      outAt: new Date(Date.now() - 30 * 60 * 1000),
      recordedBy: recorder._id,
    });
    const res = await call('delete', `/academic/seats/${v1._id}`, 'owner');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/V-1 has been used/);
    await Visit.deleteMany({ tenantId: tenants.study._id });
  });

  test('a single unused seat is deleted (204) and audited; a missing one is 404', async () => {
    const [s1] = await make('X-', 1);
    const res = await call('delete', `/academic/seats/${s1._id}`, 'owner');
    expect(res.status).toBe(204);
    expect(await seatByLabel('X-1')).toBeNull();
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'seat.delete' }));
    expect((await call('delete', `/academic/seats/${s1._id}`, 'owner')).status).toBe(404);
  });

  test('ids that are not seats of this centre are reported, not touched', async () => {
    const [mine] = await make('Y-', 1);
    const other = await Seat.create({ tenantId: tenants.study2._id, label: 'Y-9' });
    const res = await bulk({ ids: [String(mine._id), String(other._id)], action: 'deactivate' });
    expect(res.body.updated).toBe(1);
    expect(res.body.skipped).toEqual([
      { seatId: String(other._id), label: null, reason: 'notFound' },
    ]);
    expect((await Seat.findById(other._id)).isActive).toBe(true);
  });

  test('is checked: zone only with setZone, at most 200 well-formed ids, and write access', async () => {
    const [z1] = await make('Z-', 1);
    const id = String(z1._id);
    expect((await bulk({ ids: [id], action: 'deactivate', zone: 'A' })).status).toBe(400);
    expect((await bulk({ ids: [id], action: 'setZone' })).status).toBe(400);
    expect((await bulk({ ids: [], action: 'activate' })).status).toBe(400);
    expect((await bulk({ ids: ['nope'], action: 'activate' })).status).toBe(400);
    expect((await bulk({ ids: [id], action: 'explode' })).status).toBe(400);
    expect((await bulk({ ids: [id], action: 'activate' }, 'teacher')).status).toBe(403);
    expect((await call('delete', `/academic/seats/${id}`, 'teacher')).status).toBe(403);
  });
});
