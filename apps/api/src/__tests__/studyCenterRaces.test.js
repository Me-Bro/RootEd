// Races the partial unique indexes settle: the database, not the route, decides who wins, and the
// loser is told so with a 409, never a 500. The two-desks-one-seat and walk-in-phone races are in
// visitRoutes/seatRoutes/walkIn; these are the ones that suite does not cover: one learner twice,
// many desks on one seat, one learner and two seats in a shift, and concurrent check-outs.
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
const { Student } = await import('../models/Student.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Seat } = await import('../models/Seat.js');
const { SeatAllocation } = await import('../models/SeatAllocation.js');
const { Visit } = await import('../models/Visit.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: seatsRouter } = await import('../routes/seats.js');
const { default: visitsRouter } = await import('../routes/visits.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

const RACERS = 6;
let mongod;
let app;
let tenant;
let token;
let section;
let n = 0;

const call = (method, path, body) => {
  const agent = request(app);
  return agent[method](path).set('Authorization', `Bearer ${token}`).send(body);
};

const makeSeat = (label) => Seat.create({ tenantId: tenant._id, label });
const makeLearner = (name) => {
  n += 1;
  return Student.create({
    tenantId: tenant._id,
    admissionNo: `R-${n}`,
    firstName: name,
    lastName: 'Race',
  });
};
const statuses = (results) => results.map((r) => r.status).sort();

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  // The indexes are what is under test: build them before any request.
  await Promise.all([
    Visit.syncIndexes(),
    SeatAllocation.syncIndexes(),
    Seat.syncIndexes(),
    Enrollment.syncIndexes(),
  ]);

  tenant = await Tenant.create({ name: 'Races', subdomain: 'races', orgType: 'study_center' });
  let adminRole;
  for (const [key, permissions] of Object.entries(DEFAULT_ROLE_TEMPLATES)) {
    const role = await Role.create({
      tenantId: tenant._id,
      name: key,
      templateKey: key,
      permissions,
    });
    if (key === 'tenant_admin') adminRole = role;
  }
  const user = await User.create({
    email: 'owner@races.test',
    username: 'races-owner',
    usernameLower: 'races-owner',
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [adminRole._id],
    status: 'active',
  });
  token = signAccessToken({ sub: user._id.toString() });

  const klass = await Class.create({
    tenantId: tenant._id,
    name: 'Morning',
    startTime: '06:00',
    endTime: '14:00',
  });
  section = await Section.create({
    tenantId: tenant._id,
    classId: klass._id,
    name: 'Morning',
    startTime: '06:00',
    endTime: '14:00',
  });

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenant._id).lean();
    next();
  });
  app.use('/academic', academicRouter);
  app.use('/academic', seatsRouter);
  app.use('/academic', visitsRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe('check-in', () => {
  test('one learner checked in twice at the same moment is inside once', async () => {
    const learner = await makeLearner('Twice');
    const [s1, s2] = await Promise.all([makeSeat('T-1'), makeSeat('T-2')]);
    const results = await Promise.all([
      call('post', '/academic/visits/check-in', {
        studentId: String(learner._id),
        seatId: String(s1._id),
      }),
      call('post', '/academic/visits/check-in', {
        studentId: String(learner._id),
        seatId: String(s2._id),
      }),
    ]);
    expect(statuses(results)).toEqual([201, 409]);
    expect(
      await Visit.countDocuments({ tenantId: tenant._id, studentId: learner._id, isOpen: true })
    ).toBe(1);
  });

  test(`${RACERS} desks taking one seat at once: one wins, the rest are told it is taken`, async () => {
    const seat = await makeSeat('M-1');
    const learners = await Promise.all(
      Array.from({ length: RACERS }, (_, i) => makeLearner(`Many${i}`))
    );
    const results = await Promise.all(
      learners.map((l) =>
        call('post', '/academic/visits/check-in', {
          studentId: String(l._id),
          seatId: String(seat._id),
        })
      )
    );
    expect(statuses(results)).toEqual([201, ...Array(RACERS - 1).fill(409)]);
    expect(
      await Visit.countDocuments({ tenantId: tenant._id, seatId: seat._id, isOpen: true })
    ).toBe(1);
  });
});

describe('seat holds', () => {
  test('one learner given two different seats in one shift at once holds one', async () => {
    const learner = await makeLearner('TwoSeats');
    // A hold needs the learner to be enrolled in the shift.
    await Enrollment.create({
      tenantId: tenant._id,
      studentId: learner._id,
      sectionId: section._id,
    });
    const [s1, s2] = await Promise.all([makeSeat('H-1'), makeSeat('H-2')]);
    const results = await Promise.all(
      [s1, s2].map((seat) =>
        call('post', '/academic/seat-allocations', {
          studentId: String(learner._id),
          sectionId: String(section._id),
          seatId: String(seat._id),
        })
      )
    );
    expect(statuses(results)).toEqual([201, 409]);
    expect(
      await SeatAllocation.countDocuments({
        tenantId: tenant._id,
        studentId: learner._id,
        sectionId: section._id,
        status: 'active',
      })
    ).toBe(1);
  });
});

describe('check-out', () => {
  test('the same visit closed by several desks at once is closed once, with no server error', async () => {
    const learner = await makeLearner('Leaving');
    const seat = await makeSeat('C-1');
    const inRes = await call('post', '/academic/visits/check-in', {
      studentId: String(learner._id),
      seatId: String(seat._id),
    });
    expect(inRes.status).toBe(201);
    const visitId = inRes.body._id ?? inRes.body.visit?._id;
    const results = await Promise.all(
      Array.from({ length: RACERS }, () =>
        call('post', `/academic/visits/${visitId}/check-out`, {})
      )
    );
    expect(results.filter((r) => r.status >= 500)).toEqual([]);
    expect(
      results.filter((r) => r.status === 200 || r.status === 201).length
    ).toBeGreaterThanOrEqual(1);
    const visit = await Visit.findById(visitId).lean();
    // The flag is unset on close (the partial unique indexes only cover isOpen: true).
    expect(visit.isOpen).toBeFalsy();
    expect(visit.outAt).toBeInstanceOf(Date);
    // The seat is free again for the next person.
    const next = await makeLearner('Next');
    const again = await call('post', '/academic/visits/check-in', {
      studentId: String(next._id),
      seatId: String(seat._id),
    });
    expect(again.status).toBe(201);
  });
});
