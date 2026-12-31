// The org boundary, route by route. Study-center-only routes sit behind requireSeatsOrg and the
// roll-call write sits behind rejectSeatsOrg; this suite discovers every route carrying either
// gate from the real routers (by handler identity, not by a hand-kept list of paths) and proves:
//   1. the discovered set equals the reviewed lists below, so adding, moving or dropping a gate
//      fails here with the route in the diff;
//   2. every seats-only route refuses a school, college, tuition and coaching admin with 403,
//      and lets a study-center admin past the gate;
//   3. the roll-call write is refused (422) for a study center and not for the other orgs.
// Each route still has its own behavioural suite; this one only guards the boundary.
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
jest.unstable_mockModule('../services/storage.service.js', () => ({
  uploadBuffer: jest.fn(async () => undefined),
  getObjectBuffer: jest.fn(async () => null),
  getSignedUrl: jest.fn(async (key) => `https://files.test/${key}`),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { Tenant } = await import('../models/Tenant.js');
const { Role, DEFAULT_ROLE_TEMPLATES } = await import('../models/Role.js');
const { User } = await import('../models/User.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: meRouter } = await import('../routes/me.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: walkInRouter } = await import('../routes/walkins.js');
const { default: seatsRouter } = await import('../routes/seats.js');
const { default: visitsRouter } = await import('../routes/visits.js');
const { default: studentHistoryRouter } = await import('../routes/studentHistory.js');
const { default: sessionsRouter } = await import('../routes/sessions.js');
const { default: testsRouter } = await import('../routes/tests.js');
const { default: leadsRouter } = await import('../routes/leads.js');
const { default: feeRouter } = await import('../routes/fee.js');
const { default: expenseRouter } = await import('../routes/expense.js');
const { requireSeatsOrg, rejectSeatsOrg } = await import('../middleware/requireSeatsOrg.js');
const { requireCycleBilling } = await import('../middleware/requireCycleBilling.js');
const { requireCoachingOrg } = await import('../middleware/requireCoachingOrg.js');
const { requireFeeLedgerOrg } = await import('../middleware/requireFeeLedgerOrg.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

// Same mounts and order as app.js (module gating is not under test here).
const MOUNTS = [
  ['/me', meRouter],
  ['/academic', academicRouter],
  // Right after the academic router, as in app.js: gated per route, never at router level.
  ['/academic', testsRouter],
  // Before the study-center routers, as in app.js: their router-level gate answers any path
  // that reaches them.
  ['/academic', sessionsRouter],
  ['/academic', walkInRouter],
  ['/academic', seatsRouter],
  ['/academic', visitsRouter],
  ['/academic', studentHistoryRouter],
  // Its own prefix, as in app.js: every route carries the gate itself.
  ['/leads', leadsRouter],
  ['/expense', expenseRouter],
  ['/fee', feeRouter],
];

const GATE_MESSAGE = 'Not available for this organization type';
const OTHER_ORGS = ['school', 'college', 'coaching_tuition_center'];
const ANY_ID = '64b64b64b64b64b64b64b64b';

// Walks a router's own stack. A router-level `use(requireSeatsOrg)` gates every route after it.
function discover(router, prefix) {
  const found = [];
  let routerGated = false;
  for (const layer of router.stack) {
    if (!layer.route) {
      if (layer.handle === requireSeatsOrg) routerGated = true;
      continue;
    }
    const handles = layer.route.stack.map((l) => l.handle);
    const gates = [];
    if (routerGated || handles.includes(requireSeatsOrg)) gates.push('seats');
    if (handles.includes(rejectSeatsOrg)) gates.push('reject');
    if (handles.includes(requireCycleBilling)) gates.push('cycle');
    if (handles.includes(requireCoachingOrg)) gates.push('coaching');
    if (handles.includes(requireFeeLedgerOrg)) gates.push('ledger');
    for (const method of Object.keys(layer.route.methods)) {
      found.push({
        key: `${method.toUpperCase()} ${prefix}${layer.route.path === '/' ? '' : layer.route.path}`,
        gates,
      });
    }
  }
  return found;
}

const all = MOUNTS.flatMap(([prefix, router]) => discover(router, prefix));
const gatedKeys = (gate) =>
  all
    .filter((r) => r.gates.includes(gate))
    .map((r) => r.key)
    .sort();

// Reviewed lists. Changing a gate means changing this list in the same commit, on purpose.
const SEATS_ONLY_ROUTES = [
  'DELETE /academic/seats/:id',
  'GET /academic/seat-allocations',
  'GET /academic/seats',
  'GET /academic/seats/availability',
  'GET /academic/students/:id/history',
  'GET /academic/students/:id/visits',
  'GET /academic/visits/desk',
  'GET /academic/visits/desk/summary',
  'GET /academic/visits/free-seats',
  'GET /academic/visits/open',
  'GET /academic/visits/reports/hours',
  'GET /academic/visits/reports/no-shows',
  'GET /academic/visits/reports/occupancy',
  'GET /expense/summary',
  'GET /fee/entitlement',
  'GET /fee/reports/day-pass-sales',
  'GET /fee/reports/expiring-plans',
  'GET /fee/reports/finance-overview',
  'GET /fee/reports/monthly-collection',
  'GET /me/seat',
  'PATCH /academic/seat-allocations/:id',
  'PATCH /academic/seats/:id',
  'POST /academic/seat-allocations',
  'POST /academic/seats',
  'POST /academic/seats/bulk',
  'POST /academic/visits/:id/check-out',
  'POST /academic/visits/check-in',
  'POST /academic/visits/check-out-all',
  'POST /academic/walk-ins',
  'POST /academic/walk-ins/:id/erase-contact',
  'POST /fee/sales',
  'POST /fee/sales/:id/void',
  'POST /me/visits/scan',
];
// Fee ledger reports (requireFeeLedgerOrg): study centers and coaching/tuition centers.
const FEE_LEDGER_ROUTES = ['GET /fee/reports/pending'];
// Cycle billing: study centers, and coaching/tuition centers on the tuition profile.
const CYCLE_BILLING_ROUTES = [
  'DELETE /fee/students/:studentId/assignments/:id',
  'GET /fee/students/:studentId/billing',
  'POST /fee/students/:studentId/pause',
  'POST /fee/students/:studentId/resume',
  'PUT /fee/students/:studentId/structure',
];
const ROLL_CALL_ONLY_ROUTES = ['POST /academic/attendance'];
// Coaching and tuition centers only (requireCoachingOrg): sessions and per-lecture attendance
// (phase 3), the exit refund (phase 2), the test series (phase 4) and the enquiry funnel
// (phase 6, /leads). Sorted below.
const COACHING_ONLY_ROUTES = [
  'GET /leads',
  'GET /leads/:id',
  'GET /leads/followups',
  'GET /leads/report',
  'PATCH /leads/:id',
  'POST /leads',
  'POST /leads/:id/admit',
  'POST /leads/:id/demo',
  'POST /leads/:id/erase-contact',
  'POST /leads/:id/notes',
  'POST /leads/:id/stage',
  'GET /academic/tests',
  'GET /academic/tests/:id',
  'GET /academic/tests/:id/leaderboard',
  'GET /academic/tests/:id/results',
  'GET /academic/tests/:id/summary',
  'GET /me/tests',
  'PATCH /academic/tests/:id',
  'POST /academic/tests',
  'POST /academic/tests/:id/publish',
  'POST /academic/tests/:id/unpublish',
  'PUT /academic/tests/:id/results',
  'GET /academic/attendance/missed',
  'GET /academic/sessions',
  'GET /academic/sessions/:id',
  'GET /academic/sessions/workload',
  'GET /fee/students/:studentId/exit-refund',
  'GET /me/sessions',
  'PATCH /academic/sessions/:id/cancel',
  'POST /academic/sessions',
  'POST /academic/sessions/:id/attendance',
  'POST /academic/sessions/generate',
  'POST /fee/structures/:id/start-plans',
  'POST /fee/students/:studentId/exit-refund',
].sort();
const NON_COACHING_ORGS = ['school', 'college', 'study_center'];

const tenants = {};
const tokens = {};
let mongod;
let app;
let n = 0;

async function makeTenantWithAdmin(orgType) {
  const tenant = await Tenant.create({
    name: orgType,
    subdomain: `boundary-${orgType.replace('_', '-')}`,
    orgType,
  });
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
  n += 1;
  const user = await User.create({
    email: `admin${n}@boundary.test`,
    username: `admin-${n}`,
    usernameLower: `admin-${n}`,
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
  tenants[orgType] = tenant;
  tokens[orgType] = signAccessToken({ sub: user._id.toString() });
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  for (const orgType of [...OTHER_ORGS, 'study_center']) await makeTenantWithAdmin(orgType);

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.tenant = tenants[req.headers['x-org']];
    next();
  });
  for (const [prefix, router] of MOUNTS) app.use(prefix, router);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const call = (key, orgType) => {
  const [method, rawPath] = key.split(' ');
  const path = rawPath.replace(/:[A-Za-z]+/g, ANY_ID);
  const agent = request(app);
  return agent[method.toLowerCase()](path)
    .set('x-org', orgType)
    .set('Authorization', `Bearer ${tokens[orgType]}`)
    .send({});
};

describe('the gates themselves', () => {
  const run = (gate, tenant) => {
    const next = jest.fn();
    gate({ tenant }, {}, next);
    return next.mock.calls[0][0];
  };

  test('both refuse a request with no tenant, as a 400', () => {
    for (const gate of [requireSeatsOrg, rejectSeatsOrg]) {
      expect(run(gate, undefined)).toMatchObject({ status: 400 });
    }
  });

  test.each([...OTHER_ORGS, 'study_center'])(
    'for a %s, exactly one of the two gates lets it through',
    (orgType) => {
      const seatsOnly = run(requireSeatsOrg, { orgType });
      const rollCallOnly = run(rejectSeatsOrg, { orgType });
      expect([seatsOnly === undefined, rollCallOnly === undefined]).toEqual(
        orgType === 'study_center' ? [true, false] : [false, true]
      );
    }
  );
});

describe('which routes carry a gate', () => {
  test('the seats-only routes are exactly the reviewed list', () => {
    expect(gatedKeys('seats')).toEqual(SEATS_ONLY_ROUTES);
  });

  test('the cycle-billing routes are exactly the reviewed list', () => {
    expect(gatedKeys('cycle')).toEqual(CYCLE_BILLING_ROUTES);
  });

  test('the coaching-only routes are exactly the reviewed list', () => {
    expect(gatedKeys('coaching')).toEqual(COACHING_ONLY_ROUTES);
  });

  test.each([
    ['sessions', sessionsRouter],
    ['tests', testsRouter],
    ['leads', leadsRouter],
  ])(
    'every route of the %s router carries the gate on the route itself, so a new route cannot miss it',
    (_n, router) => {
      const routes = router.stack.filter((l) => l.route);
      expect(routes.length).toBeGreaterThan(0);
      // Never a router-level gate: it would answer for the study-center routers' paths.
      expect(router.stack.some((l) => !l.route && l.handle === requireCoachingOrg)).toBe(false);
      for (const layer of routes) {
        expect({
          path: layer.route.path,
          gated: layer.route.stack.some((l) => l.handle === requireCoachingOrg),
        }).toEqual({ path: layer.route.path, gated: true });
      }
    }
  );

  test('the roll-call-only routes are exactly the reviewed list', () => {
    expect(gatedKeys('reject')).toEqual(ROLL_CALL_ONLY_ROUTES);
  });

  test.each([
    ['seats', seatsRouter],
    ['visits', visitsRouter],
    ['walk-ins', walkInRouter],
  ])(
    'the %s router gates every route at router level, so a new route cannot miss it',
    (_n, router) => {
      const layers = router.stack;
      const gateAt = layers.findIndex((l) => !l.route && l.handle === requireSeatsOrg);
      const firstRoute = layers.findIndex((l) => l.route);
      expect(gateAt).toBeGreaterThanOrEqual(0);
      expect(gateAt).toBeLessThan(firstRoute);
    }
  );
});

describe('seats-only routes', () => {
  test.each(SEATS_ONLY_ROUTES.map((key) => [key]))(
    '%s is refused for every other org type',
    async (key) => {
      for (const orgType of OTHER_ORGS) {
        const res = await call(key, orgType);
        expect({ orgType, status: res.status, error: res.body.error }).toEqual({
          orgType,
          status: 403,
          error: GATE_MESSAGE,
        });
      }
    }
  );

  test.each(SEATS_ONLY_ROUTES.map((key) => [key]))(
    '%s gets past the gate for a study center',
    async (key) => {
      const res = await call(key, 'study_center');
      expect(res.body.error).not.toBe(GATE_MESSAGE);
    }
  );
});

describe('coaching-only routes', () => {
  test.each(COACHING_ONLY_ROUTES.map((key) => [key]))(
    '%s is refused for school, college and study center, open to a coaching center',
    async (key) => {
      for (const orgType of NON_COACHING_ORGS) {
        const res = await call(key, orgType);
        expect({ orgType, status: res.status, error: res.body.error }).toEqual({
          orgType,
          status: 403,
          error: GATE_MESSAGE,
        });
      }
      const centre = await call(key, 'coaching_tuition_center');
      expect(centre.body.error).not.toBe(GATE_MESSAGE);
    }
  );
});

describe('fee-ledger routes', () => {
  test('are exactly the reviewed list', () => {
    expect(gatedKeys('ledger')).toEqual(FEE_LEDGER_ROUTES);
  });

  test.each(FEE_LEDGER_ROUTES.map((key) => [key]))(
    '%s is refused for school and college, open to a study center and a coaching center',
    async (key) => {
      for (const orgType of ['school', 'college']) {
        const res = await call(key, orgType);
        expect({ orgType, status: res.status, error: res.body.error }).toEqual({
          orgType,
          status: 403,
          error: GATE_MESSAGE,
        });
      }
      for (const orgType of ['study_center', 'coaching_tuition_center']) {
        const res = await call(key, orgType);
        expect({ orgType, error: res.body.error }).not.toEqual({ orgType, error: GATE_MESSAGE });
      }
    }
  );
});

describe('cycle-billing routes', () => {
  // A default coaching center is on the coaching profile, which has no cycle billing.
  test.each(CYCLE_BILLING_ROUTES.map((key) => [key]))(
    '%s is refused for school, college and a coaching-profile center, open to a study center',
    async (key) => {
      for (const orgType of OTHER_ORGS) {
        const res = await call(key, orgType);
        expect({ orgType, status: res.status, error: res.body.error }).toEqual({
          orgType,
          status: 403,
          error: GATE_MESSAGE,
        });
      }
      const centre = await call(key, 'study_center');
      expect(centre.body.error).not.toBe(GATE_MESSAGE);
    }
  );

  test('the gate lets a tuition-profile center through and refuses every other tenant shape', () => {
    const run = (tenant) => {
      const next = jest.fn();
      requireCycleBilling({ tenant }, {}, next);
      return next.mock.calls[0][0];
    };
    const centre = (profile) => ({
      orgType: 'coaching_tuition_center',
      settings: profile ? { centre: { profile } } : {},
    });
    expect(run(undefined)).toMatchObject({ status: 400 });
    expect(run(centre('tuition'))).toBeUndefined();
    expect(run({ orgType: 'study_center' })).toBeUndefined();
    for (const tenant of [
      centre('coaching'),
      centre(),
      { orgType: 'school' },
      { orgType: 'college' },
    ]) {
      expect(run(tenant)).toMatchObject({ status: 403 });
    }
  });
});

describe('roll-call-only routes', () => {
  test.each(ROLL_CALL_ONLY_ROUTES.map((key) => [key]))(
    '%s is refused for a study center and not for the others',
    async (key) => {
      const centre = await call(key, 'study_center');
      expect(centre.status).toBe(422);
      for (const orgType of OTHER_ORGS) {
        const res = await call(key, orgType);
        expect({ orgType, status: res.status }).not.toEqual({ orgType, status: 422 });
        expect(res.body.error).not.toMatch(/check-in and check-out/);
      }
    }
  );
});
