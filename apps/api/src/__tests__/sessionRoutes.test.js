// TICKET-012 phase 3: dated class sessions, per-lecture attendance, the missed list, the
// workload report, /me/sessions and the coaching timetable guard. Driven through the real
// routers against an in-memory Mongo (Redis and BullMQ faked).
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
const { Subject } = await import('../models/Subject.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { Timetable } = await import('../models/Timetable.js');
const { AttendanceRecord } = await import('../models/AttendanceRecord.js');
const { ClassSession } = await import('../models/ClassSession.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: sessionsRouter } = await import('../routes/sessions.js');
const { default: meRouter } = await import('../routes/me.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { dayStringInTz, addDaysToDayString } = await import('../utils/dayKey.js');
const { periodNumberForStart } = await import('../utils/timeOverlap.js');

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
  const year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
  return { tenant, roles, year };
}

async function makeMember(tenant, role, label, extra = {}) {
  n += 1;
  const user = await User.create({
    email: `${label}${n}@sess.test`,
    username: `${label}-${n}`,
    usernameLower: `${label}-${n}`,
    firstName: label,
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
    ...extra,
  });
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [role._id],
    status: 'active',
  });
  return { user, token: signAccessToken({ sub: user._id.toString() }) };
}

async function makeBatch(tenant, name) {
  const klass = await Class.create({ tenantId: tenant._id, name });
  return Section.create({ tenantId: tenant._id, classId: klass._id, name });
}

async function makeLearner(tenant, section, label, extra = {}) {
  const student = await Student.create({
    tenantId: tenant._id,
    admissionNo: `S-${label}`,
    firstName: label,
    lastName: 'L',
    ...extra,
  });
  await Enrollment.create({ tenantId: tenant._id, studentId: student._id, sectionId: section._id });
  return student;
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([
    AttendanceRecord.syncIndexes(),
    ClassSession.syncIndexes(),
    Timetable.syncIndexes(),
    Enrollment.syncIndexes(),
  ]);

  const coaching = await makeTenant('sess-coaching', 'coaching_tuition_center');
  const other = await makeTenant('sess-other', 'coaching_tuition_center');
  const school = await makeTenant('sess-school', 'school');
  tenants.coaching = coaching.tenant;
  tenants.other = other.tenant;
  tenants.school = school.tenant;
  ctx.year = coaching.year;
  ctx.schoolYear = school.year;
  ctx.schoolRoles = school.roles;

  tokens.owner = (await makeMember(coaching.tenant, coaching.roles.tenant_admin, 'owner')).token;
  const t1 = await makeMember(coaching.tenant, coaching.roles.teacher, 'Meera');
  const t2 = await makeMember(coaching.tenant, coaching.roles.teacher, 'Arjun');
  ctx.t1 = t1.user;
  ctx.t2 = t2.user;
  tokens.t1 = t1.token;
  tokens.t2 = t2.token;
  tokens.otherOwner = (await makeMember(other.tenant, other.roles.tenant_admin, 'oown')).token;
  tokens.schoolOwner = (await makeMember(school.tenant, school.roles.tenant_admin, 'sown')).token;

  ctx.jee = await makeBatch(coaching.tenant, 'JEE');
  ctx.neet = await makeBatch(coaching.tenant, 'NEET');
  ctx.physics = await Subject.create({
    tenantId: coaching.tenant._id,
    name: 'Physics',
    code: 'PHY',
  });
  ctx.maths = await Subject.create({ tenantId: coaching.tenant._id, name: 'Maths', code: 'MAT' });

  ctx.a = await makeLearner(coaching.tenant, ctx.jee, 'Asha');
  ctx.b = await makeLearner(coaching.tenant, ctx.jee, 'Bala');
  ctx.c = await makeLearner(coaching.tenant, ctx.jee, 'Chitra');
  const login = await makeMember(coaching.tenant, coaching.roles.student, 'learner');
  ctx.d = await makeLearner(coaching.tenant, ctx.jee, 'Dev', { userId: login.user._id });
  tokens.learner = login.token;
  ctx.e = await makeLearner(coaching.tenant, ctx.neet, 'Esha');
  ctx.dropped = await makeLearner(coaching.tenant, ctx.jee, 'Gone');
  await Enrollment.updateOne(
    { tenantId: coaching.tenant._id, studentId: ctx.dropped._id },
    { $set: { status: 'dropped' } }
  );

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant'] ?? 'coaching']._id).lean();
    next();
  });
  app.use('/me', meRouter);
  app.use('/academic', academicRouter);
  app.use('/academic', sessionsRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (method, path, who, body, tenant = 'coaching') => {
  const req = request(app)[method](path).set('x-tenant', tenant);
  if (who) req.set('Authorization', `Bearer ${tokens[who]}`);
  return body === undefined ? req : req.send(body);
};

const C = () => tenants.coaching._id;
const slotBody = (o) => ({
  academicYearId: String(ctx.year._id),
  sectionId: String(ctx.jee._id),
  subjectId: String(ctx.physics._id),
  teacherId: String(ctx.t1._id),
  dayOfWeek: 1,
  startTime: '10:00',
  endTime: '11:00',
  ...o,
});
const addSlot = (o) => call('post', '/academic/timetable', 'owner', slotBody(o));

// 2026-05-11 is a Monday.
const WEEK = { from: '2026-05-11', to: '2026-05-17' };

describe('coaching timetable: times, not periods (R19)', () => {
  test('a slot needs no period number; the service derives it from the start time', async () => {
    const res = await addSlot({ startTime: '10:00', endTime: '11:00' });
    expect(res.status).toBe(201);
    expect(res.body.periodNumber).toBe(periodNumberForStart('10:00'));
  });

  test('a typed period number is ignored, never trusted', async () => {
    const res = await addSlot({
      dayOfWeek: 2,
      startTime: '09:00',
      endTime: '10:00',
      periodNumber: 1,
    });
    expect(res.status).toBe(201);
    expect(res.body.periodNumber).toBe(periodNumberForStart('09:00'));
  });

  test('an overlap for the same teacher in another batch is refused, naming the teacher', async () => {
    const res = await addSlot({
      sectionId: String(ctx.neet._id),
      startTime: '10:30',
      endTime: '11:30',
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/teacher/i);
  });

  test('an overlap inside one batch with another teacher is refused, naming the batch', async () => {
    const res = await addSlot({
      teacherId: String(ctx.t2._id),
      subjectId: String(ctx.maths._id),
      startTime: '10:30',
      endTime: '11:30',
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/batch|section/i);
  });

  test('the same room cannot host two overlapping lectures', async () => {
    const first = await addSlot({ dayOfWeek: 3, startTime: '08:00', endTime: '09:00', room: 'R1' });
    expect(first.status).toBe(201);
    const res = await addSlot({
      dayOfWeek: 3,
      sectionId: String(ctx.neet._id),
      teacherId: String(ctx.t2._id),
      subjectId: String(ctx.maths._id),
      startTime: '08:30',
      endTime: '09:30',
      room: 'R1',
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/room/i);
  });

  test('back-to-back lectures are fine, and one teacher can teach two batches at different times', async () => {
    const backToBack = await addSlot({ startTime: '11:00', endTime: '12:00' });
    expect(backToBack.status).toBe(201);
    const otherBatch = await addSlot({
      sectionId: String(ctx.neet._id),
      startTime: '14:00',
      endTime: '15:00',
    });
    expect(otherBatch.status).toBe(201);
    expect(otherBatch.body.periodNumber).not.toBe(backToBack.body.periodNumber);
  });

  test('editing a slot to a new time renumbers it and does not clash with itself', async () => {
    const made = await addSlot({ dayOfWeek: 5, startTime: '16:00', endTime: '17:00' });
    const put = (startTime, endTime) =>
      call(
        'put',
        `/academic/timetable/${made.body._id}`,
        'owner',
        slotBody({ dayOfWeek: 5, startTime, endTime })
      );
    const res = await put('16:30', '17:30');
    expect(res.status).toBe(200);
    expect(res.body.periodNumber).toBe(periodNumberForStart('16:30'));
    expect((await put('16:45', '17:45')).status).toBe(200);
  });

  test('a school is unchanged: the period number is still required and times may overlap', async () => {
    const section = await makeBatch(tenants.school, 'Grade 5');
    const subject = await Subject.create({
      tenantId: tenants.school._id,
      name: 'Sci',
      code: 'SCI',
    });
    const teacher1 = await makeMember(tenants.school, ctx.schoolRoles.teacher, 'steach');
    const teacher2 = await makeMember(tenants.school, ctx.schoolRoles.teacher, 'steach');
    const body = {
      academicYearId: String(ctx.schoolYear._id),
      sectionId: String(section._id),
      subjectId: String(subject._id),
      teacherId: String(teacher1.user._id),
      dayOfWeek: 1,
      startTime: '10:00',
      endTime: '11:00',
    };
    const post = (b) => call('post', '/academic/timetable', 'schoolOwner', b, 'school');
    expect((await post(body)).status).toBe(400);
    const first = await post({ ...body, periodNumber: 1 });
    expect(first.status).toBe(201);
    expect(first.body.periodNumber).toBe(1);
    const overlapping = await post({
      ...body,
      teacherId: String(teacher2.user._id),
      periodNumber: 2,
      startTime: '10:30',
      endTime: '11:30',
    });
    expect(overlapping.status).toBe(201);
  });
});

describe('generating sessions (R21, EH2)', () => {
  test('one session per timetable slot in the week; the second run changes nothing', async () => {
    const slots = await Timetable.countDocuments({ tenantId: C() });
    const first = await call('post', '/academic/sessions/generate', 'owner', WEEK);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ created: slots, existing: 0, total: slots });
    expect(await ClassSession.countDocuments({ tenantId: C() })).toBe(slots);

    const again = await call('post', '/academic/sessions/generate', 'owner', WEEK);
    expect(again.body).toMatchObject({ created: 0, existing: slots });
    expect(await ClassSession.countDocuments({ tenantId: C() })).toBe(slots);
  });

  test('a session copies the slot: date as UTC midnight of the centre day, times, teacher', async () => {
    const monday = await ClassSession.findOne({
      tenantId: C(),
      sectionId: ctx.jee._id,
      startTime: '10:00',
      date: new Date('2026-05-11'),
    }).lean();
    expect(monday).toMatchObject({
      subjectId: ctx.physics._id,
      teacherId: ctx.t1._id,
      endTime: '11:00',
      kind: 'regular',
      status: 'scheduled',
    });
    expect(monday.timetableId).toBeTruthy();
  });

  test('the range is also accepted as a query string', async () => {
    const res = await call(
      'post',
      '/academic/sessions/generate?from=2026-05-11&to=2026-05-17',
      'owner'
    );
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(0);
  });

  test('a later week adds new sessions only for that week', async () => {
    const before = await ClassSession.countDocuments({ tenantId: C() });
    const res = await call('post', '/academic/sessions/generate', 'owner', {
      from: '2026-05-18',
      to: '2026-05-24',
    });
    expect(res.body.created).toBeGreaterThan(0);
    expect(await ClassSession.countDocuments({ tenantId: C() })).toBe(before + res.body.created);
  });

  test('a bad or oversized range is a 400; only an admin may generate; another tenant gets none', async () => {
    const gen = (who, body, tenant) =>
      call('post', '/academic/sessions/generate', who, body, tenant);
    expect((await gen('owner', { from: '2026-05-17', to: '2026-05-11' })).status).toBe(400);
    expect((await gen('owner', { from: '2026-01-01', to: '2026-12-31' })).status).toBe(400);
    expect((await gen('t1', WEEK)).status).toBe(403);
    const other = await gen('otherOwner', WEEK, 'other');
    expect(other.body).toMatchObject({ created: 0, total: 0 });
  });

  test('a one-off demo is added, and the same lecture twice is a 409', async () => {
    const body = {
      sectionId: String(ctx.jee._id),
      subjectId: String(ctx.physics._id),
      teacherId: String(ctx.t1._id),
      date: '2026-05-12',
      startTime: '18:00',
      endTime: '19:00',
      kind: 'demo',
      topic: 'Demo lecture',
    };
    const res = await call('post', '/academic/sessions', 'owner', body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: 'demo', status: 'scheduled', topic: 'Demo lecture' });
    expect((await call('post', '/academic/sessions', 'owner', body)).status).toBe(409);
  });

  test('a one-off cannot reference another tenant batch', async () => {
    const res = await call(
      'post',
      '/academic/sessions',
      'otherOwner',
      {
        sectionId: String(ctx.jee._id),
        subjectId: String(ctx.physics._id),
        teacherId: String(ctx.t1._id),
        date: '2026-05-12',
        startTime: '18:00',
        endTime: '19:00',
        kind: 'makeup',
      },
      'other'
    );
    expect(res.status).toBe(404);
  });
});

describe('cancelling a session (EH3)', () => {
  let session;
  const cancel = (id, who, body, tenant) =>
    call('patch', `/academic/sessions/${id}/cancel`, who, body, tenant);

  beforeAll(async () => {
    // The Wednesday 08:00 JEE Physics lecture from the room test.
    session = await ClassSession.findOne({
      tenantId: C(),
      sectionId: ctx.jee._id,
      date: new Date('2026-05-13'),
      startTime: '08:00',
    });
  });

  test('needs a reason', async () => {
    expect((await cancel(session._id, 'owner', {})).status).toBe(400);
  });

  test('cancels with the reason, who and when', async () => {
    const res = await cancel(session._id, 'owner', { reason: 'Teacher unwell' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', cancelReason: 'Teacher unwell' });
    expect(res.body.cancelledAt).toBeTruthy();
  });

  test('marking a cancelled session is refused with a message and writes nothing', async () => {
    const res = await call('post', `/academic/sessions/${session._id}/attendance`, 'owner', {
      exceptions: [],
    });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/cancelled/i);
    expect(await AttendanceRecord.countDocuments({ tenantId: C(), sessionId: session._id })).toBe(
      0
    );
  });

  test('regenerating does not bring a cancelled session back or duplicate it', async () => {
    const before = await ClassSession.countDocuments({ tenantId: C() });
    await call('post', '/academic/sessions/generate', 'owner', WEEK);
    expect(await ClassSession.countDocuments({ tenantId: C() })).toBe(before);
    expect((await ClassSession.findById(session._id)).status).toBe('cancelled');
  });

  test('a cancelled session is not cancelled twice', async () => {
    expect((await cancel(session._id, 'owner', { reason: 'again' })).status).toBe(409);
  });

  test('another tenant sees a 404', async () => {
    const res = await cancel(session._id, 'otherOwner', { reason: 'x' }, 'other');
    expect(res.status).toBe(404);
  });
});

describe('marking a session (R22, R23, AC9, AC10)', () => {
  let morning;
  let second;
  const mark = (id, who, body, tenant) =>
    call('post', `/academic/sessions/${id}/attendance`, who, body, tenant);

  beforeAll(async () => {
    // Two Physics lectures for JEE on Monday 2026-05-11: 10:00 and 11:00.
    const find = (startTime) =>
      ClassSession.findOne({
        tenantId: C(),
        sectionId: ctx.jee._id,
        date: new Date('2026-05-11'),
        startTime,
      });
    morning = await find('10:00');
    second = await find('11:00');
  });

  test('the roster is the active learners of the batch, nobody else', async () => {
    const res = await call('get', `/academic/sessions/${morning._id}`, 't1');
    expect(res.status).toBe(200);
    expect(res.body.roster.map((r) => r.firstName).sort()).toEqual([
      'Asha',
      'Bala',
      'Chitra',
      'Dev',
    ]);
    expect(res.body.session).toMatchObject({ subjectName: 'Physics', teacherName: 'Meera' });
  });

  test('everyone defaults to present; only the exceptions are sent; one save, session held', async () => {
    const res = await mark(morning._id, 't1', {
      exceptions: [
        { entityId: String(ctx.a._id), status: 'absent' },
        { entityId: String(ctx.b._id), status: 'absent', note: 'fever' },
        { entityId: String(ctx.c._id), status: 'late' },
      ],
      topic: 'Kinematics',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      saved: 4,
      counts: { present: 1, absent: 2, late: 1, excused: 0 },
    });

    const rows = await AttendanceRecord.find({ tenantId: C(), sessionId: morning._id }).lean();
    expect(rows).toHaveLength(4);
    const statusOf = (s) => rows.find((r) => String(r.entityId) === String(s._id)).status;
    expect(statusOf(ctx.a)).toBe('absent');
    expect(statusOf(ctx.c)).toBe('late');
    expect(statusOf(ctx.d)).toBe('present');
    for (const r of rows) {
      expect(String(r.subjectId)).toBe(String(ctx.physics._id));
      expect(String(r.sectionId)).toBe(String(ctx.jee._id));
      expect(r.date.toISOString()).toBe('2026-05-11T00:00:00.000Z');
    }
    const after = await ClassSession.findById(morning._id);
    expect(after.status).toBe('held');
    expect(after.topic).toBe('Kinematics');
  });

  test('the roster now shows what was saved', async () => {
    const res = await call('get', `/academic/sessions/${morning._id}`, 't1');
    const bala = res.body.roster.find((r) => r.firstName === 'Bala');
    expect(bala).toMatchObject({ status: 'absent', note: 'fever' });
  });

  test('saving again updates the same records instead of duplicating them', async () => {
    const res = await mark(morning._id, 't1', {
      exceptions: [{ entityId: String(ctx.a._id), status: 'excused' }],
    });
    expect(res.status).toBe(200);
    expect(await AttendanceRecord.countDocuments({ tenantId: C(), sessionId: morning._id })).toBe(
      4
    );
    const row = (s) =>
      AttendanceRecord.findOne({ tenantId: C(), sessionId: morning._id, entityId: s._id });
    expect((await row(ctx.a)).status).toBe('excused');
    expect((await row(ctx.b)).status).toBe('present');
  });

  test('two lectures of one subject on one day hold separate records for the same learner (AC9)', async () => {
    const res = await mark(second._id, 't1', {
      exceptions: [{ entityId: String(ctx.d._id), status: 'absent' }],
    });
    expect(res.status).toBe(200);
    const mine = await AttendanceRecord.find({
      tenantId: C(),
      entityId: ctx.d._id,
      date: new Date('2026-05-11'),
      subjectId: ctx.physics._id,
    }).lean();
    expect(mine).toHaveLength(2);
    expect(mine.map((r) => r.status).sort()).toEqual(['absent', 'present']);
  });

  test('someone who is not on the roster is refused and nothing is saved', async () => {
    const before = await AttendanceRecord.countDocuments({ tenantId: C() });
    for (const who of [ctx.e, ctx.dropped]) {
      const res = await mark(morning._id, 't1', {
        exceptions: [{ entityId: String(who._id), status: 'absent' }],
      });
      expect(res.status).toBe(422);
    }
    expect(await AttendanceRecord.countDocuments({ tenantId: C() })).toBe(before);
  });

  test('a learner login cannot mark, and another tenant sees a 404', async () => {
    expect((await mark(morning._id, 'learner', { exceptions: [] })).status).toBe(403);
    expect((await mark(morning._id, 'otherOwner', { exceptions: [] }, 'other')).status).toBe(404);
    const read = await call(
      'get',
      `/academic/sessions/${morning._id}`,
      'otherOwner',
      undefined,
      'other'
    );
    expect(read.status).toBe(404);
  });

  test('a held session cannot be cancelled', async () => {
    const res = await call('patch', `/academic/sessions/${morning._id}/cancel`, 'owner', {
      reason: 'oops',
    });
    expect(res.status).toBe(409);
  });

  test('a 40-learner session is one request with three exceptions (AC10)', async () => {
    const big = await makeBatch(tenants.coaching, 'Big batch');
    const learners = [];
    for (let i = 0; i < 40; i += 1) {
      learners.push(await makeLearner(tenants.coaching, big, `Big${i}`));
    }
    const session = await ClassSession.create({
      tenantId: C(),
      sectionId: big._id,
      subjectId: ctx.maths._id,
      teacherId: ctx.t2._id,
      date: new Date('2026-05-12'),
      startTime: '07:00',
      endTime: '08:00',
    });
    const res = await mark(session._id, 't2', {
      exceptions: learners.slice(0, 3).map((l) => ({ entityId: String(l._id), status: 'absent' })),
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ saved: 40, counts: { present: 37, absent: 3 } });
    expect(await AttendanceRecord.countDocuments({ tenantId: C(), sessionId: session._id })).toBe(
      40
    );
  });

  test('the old roll-call write keeps its own records and never touches a session record', async () => {
    const res = await call('post', '/academic/attendance', 't1', {
      date: '2026-05-11',
      sectionId: String(ctx.jee._id),
      subjectId: String(ctx.physics._id),
      records: [{ entityId: String(ctx.a._id), status: 'present' }],
    });
    expect(res.status).toBe(200);
    const rows = await AttendanceRecord.find({
      tenantId: C(),
      entityId: ctx.a._id,
      date: new Date('2026-05-11'),
      subjectId: ctx.physics._id,
    }).lean();
    // Asha's two session records plus the one day-level record.
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => !r.sessionId)).toHaveLength(1);
    expect(rows.find((r) => String(r.sessionId) === String(morning._id)).status).toBe('excused');
  });
});

describe('listing and the missed-lectures list (R24)', () => {
  test('lists a week with names, and filters by batch, teacher and status', async () => {
    const q = (extra = '') =>
      call('get', `/academic/sessions?from=2026-05-11&to=2026-05-17${extra}`, 't1');
    const all = await q();
    expect(all.status).toBe(200);
    expect(all.body.length).toBeGreaterThan(3);
    expect(all.body[0]).toEqual(
      expect.objectContaining({
        subjectName: expect.any(String),
        batchName: expect.any(String),
        teacherName: expect.any(String),
      })
    );
    expect((await q('&status=held')).body.every((s) => s.status === 'held')).toBe(true);
    expect((await q(`&teacherId=${ctx.t2._id}`)).body.every((s) => s.teacherName === 'Arjun')).toBe(
      true
    );
    expect((await q(`&sectionId=${ctx.neet._id}`)).body.every((s) => s.batchName === 'NEET')).toBe(
      true
    );
  });

  test('a missing range is a 400', async () => {
    expect((await call('get', '/academic/sessions', 't1')).status).toBe(400);
  });

  test('lists what a learner missed with topic and teacher; present and late are not missed', async () => {
    const missed = (s, who = 't1', tenant) =>
      call('get', `/academic/attendance/missed?studentId=${s._id}`, who, undefined, tenant);
    const dev = await missed(ctx.d);
    expect(dev.status).toBe(200);
    expect(dev.body).toHaveLength(1);
    expect(dev.body[0]).toMatchObject({
      status: 'absent',
      subjectName: 'Physics',
      teacherName: 'Meera',
      startTime: '11:00',
    });
    const asha = await missed(ctx.a);
    expect(asha.body.map((m) => m.status)).toEqual(['excused']);
    expect(asha.body[0].topic).toBe('Kinematics');
    expect((await missed(ctx.c)).body).toEqual([]);
    expect((await missed(ctx.d, 'otherOwner', 'other')).body).toEqual([]);
  });

  test('the student id is required', async () => {
    expect((await call('get', '/academic/attendance/missed', 't1')).status).toBe(400);
  });
});

describe('workload (R25)', () => {
  const wl = (month, who = 'owner', tenant) =>
    call('get', `/academic/sessions/workload?month=${month}`, who, undefined, tenant);

  test('per teacher: held sessions, hours, by batch; cancelled and scheduled are ignored', async () => {
    const res = await wl('2026-05');
    expect(res.status).toBe(200);
    const meera = res.body.teachers.find((t) => t.teacherName === 'Meera');
    expect(meera).toMatchObject({ held: 2, hours: 2 });
    expect(meera.byBatch).toEqual([
      expect.objectContaining({ batchName: 'JEE', held: 2, hours: 2 }),
    ]);
    const arjun = res.body.teachers.find((t) => t.teacherName === 'Arjun');
    expect(arjun).toMatchObject({ held: 1, hours: 1 });
    expect(arjun.byBatch).toEqual([expect.objectContaining({ batchName: 'Big batch' })]);
  });

  test('a teacher who may not read staff sees only their own row', async () => {
    const res = await wl('2026-05', 't1');
    expect(res.status).toBe(200);
    expect(res.body.teachers.map((t) => t.teacherName)).toEqual(['Meera']);
  });

  test('another month and another tenant are empty; a bad month is a 400', async () => {
    expect((await wl('2026-06')).body.teachers).toEqual([]);
    expect((await wl('2026-05', 'otherOwner', 'other')).body.teachers).toEqual([]);
    expect((await wl('05-2026')).status).toBe(400);
  });

  test('leaves GET /academic/teaching-load untouched', async () => {
    const res = await call('get', `/academic/teaching-load?teacherId=${ctx.t1._id}`, 'owner');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['items', 'yearId']);
  });
});

describe('/me/sessions (R26)', () => {
  const today = () => dayStringInTz(new Date(), 'Asia/Kolkata');

  beforeAll(async () => {
    const base = {
      tenantId: C(),
      sectionId: ctx.jee._id,
      subjectId: ctx.maths._id,
      teacherId: ctx.t2._id,
      startTime: '20:00',
      endTime: '21:00',
    };
    const inDays = (d) => new Date(addDaysToDayString(today(), d));
    await ClassSession.create({ ...base, date: inDays(2), topic: 'Integrals' });
    await ClassSession.create({
      ...base,
      date: inDays(3),
      status: 'cancelled',
      cancelReason: 'Holiday',
    });
    await ClassSession.create({
      ...base,
      sectionId: ctx.neet._id,
      date: inDays(2),
      topic: 'Not my batch',
    });
  });

  test('a learner sees upcoming lectures of their own batch only, and what they attended', async () => {
    const res = await call('get', '/me/sessions', 'learner');
    expect(res.status).toBe(200);
    const topics = res.body.upcoming.map((s) => s.topic);
    expect(topics).toContain('Integrals');
    expect(topics).not.toContain('Not my batch');
    expect(res.body.upcoming.find((s) => s.status === 'cancelled')).toBeTruthy();
    // Dev was present at 10:00 on 05-11 and absent at 11:00: only the first was attended.
    expect(res.body.attended).toHaveLength(1);
    expect(res.body.attended[0]).toMatchObject({
      subjectName: 'Physics',
      startTime: '10:00',
      attendance: 'present',
    });
  });

  test('the payload is a whitelist: no teacher id, no other learner, no internal fields', async () => {
    const res = await call('get', '/me/sessions', 'learner');
    const allowed = [
      'attendance',
      'batchName',
      'cancelReason',
      'date',
      'endTime',
      'id',
      'kind',
      'mode',
      'room',
      'startTime',
      'status',
      'subjectName',
      'teacherName',
      'topic',
    ];
    for (const s of [...res.body.upcoming, ...res.body.attended]) {
      for (const k of Object.keys(s)) expect(allowed).toContain(k);
    }
    expect(JSON.stringify(res.body)).not.toMatch(/tenantId|markedBy|entityId|studentId|teacherId/);
  });

  test('staff are refused, a learner login with no record gets 404, and a school tenant is refused', async () => {
    expect((await call('get', '/me/sessions', 't1')).status).toBe(403);
    const role = await Role.findOne({ tenantId: C(), templateKey: 'student' });
    const orphan = await makeMember(tenants.coaching, role, 'orphan');
    tokens.orphan = orphan.token;
    expect((await call('get', '/me/sessions', 'orphan')).status).toBe(404);
    expect((await call('get', '/me/sessions', 'schoolOwner', undefined, 'school')).status).toBe(
      403
    );
  });
});

describe('school tenants cannot reach the session routes', () => {
  test('list, generate and workload are 403', async () => {
    const asSchool = (method, path, body) => call(method, path, 'schoolOwner', body, 'school');
    expect((await asSchool('get', '/academic/sessions?from=2026-05-11&to=2026-05-17')).status).toBe(
      403
    );
    expect((await asSchool('post', '/academic/sessions/generate', WEEK)).status).toBe(403);
    expect((await asSchool('get', '/academic/sessions/workload?month=2026-05')).status).toBe(403);
    expect(
      (await asSchool('get', `/academic/attendance/missed?studentId=${ctx.a._id}`)).status
    ).toBe(403);
  });
});
