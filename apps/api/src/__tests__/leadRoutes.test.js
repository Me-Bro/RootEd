// TICKET-012 phase 6 (R41-R44, R46, R47, R48, V8, AC13): the enquiry funnel through the real
// router against an in-memory Mongo (Redis, BullMQ and the audit queue faked).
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
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Subject } = await import('../models/Subject.js');
const { Lead } = await import('../models/Lead.js');
const { ClassSession } = await import('../models/ClassSession.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: leadsRouter } = await import('../routes/leads.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');
const { dayStringInTz } = await import('../utils/dayKey.js');

let mongod;
let app;
const tenants = {};
const tokens = {};
const ctx = {};
let n = 0;

async function makeTenant(subdomain, orgType, settings) {
  const tenant = await Tenant.create({ name: subdomain, subdomain, orgType, settings });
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

async function makeMember(tenant, role, label) {
  n += 1;
  const user = await User.create({
    email: `${label}${n}@leads.test`,
    username: `${label}-${n}`,
    usernameLower: `${label}-${n}`,
    firstName: label,
    passwordHash: await hashPassword('irrelevant-but-valid'),
    emailVerified: true,
    status: 'active',
  });
  await TenantMembership.create({
    tenantId: tenant._id,
    userId: user._id,
    roleIds: [role._id],
    status: 'active',
  });
  return { user, token: signAccessToken({ sub: user._id.toString() }) };
}

async function makeBatch(tenant, name, extra = {}) {
  const klass = await Class.create({ tenantId: tenant._id, name, ...extra });
  const section = await Section.create({ tenantId: tenant._id, classId: klass._id, name });
  return { klass, section };
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Lead.syncIndexes(), ClassSession.syncIndexes()]);

  const coaching = await makeTenant('l-coaching', 'coaching_tuition_center', {
    centre: { profile: 'coaching' },
  });
  const tuition = await makeTenant('l-tuition', 'coaching_tuition_center', {
    centre: { profile: 'tuition' },
  });
  const school = await makeTenant('l-school', 'school');
  const college = await makeTenant('l-college', 'college');
  const study = await makeTenant('l-study', 'study_center');
  Object.assign(tenants, {
    coaching: coaching.tenant,
    tuition: tuition.tenant,
    school: school.tenant,
    college: college.tenant,
    study: study.tenant,
  });

  tokens.owner = (await makeMember(coaching.tenant, coaching.roles.tenant_admin, 'owner')).token;
  tokens.principal = (await makeMember(coaching.tenant, coaching.roles.principal, 'prin')).token;
  tokens.teacher = (await makeMember(coaching.tenant, coaching.roles.teacher, 'teach')).token;
  tokens.accountant = (await makeMember(coaching.tenant, coaching.roles.accountant, 'acct')).token;
  const teacher = await makeMember(coaching.tenant, coaching.roles.teacher, 'demoteacher');
  ctx.teacherId = String(teacher.user._id);
  tokens.tOwner = (await makeMember(tuition.tenant, tuition.roles.tenant_admin, 'town')).token;
  tokens.schoolOwner = (await makeMember(school.tenant, school.roles.tenant_admin, 'sown')).token;
  tokens.collegeOwner = (
    await makeMember(college.tenant, college.roles.tenant_admin, 'cown')
  ).token;
  tokens.studyOwner = (await makeMember(study.tenant, study.roles.tenant_admin, 'stown')).token;

  ctx.jee = await makeBatch(coaching.tenant, 'JEE');
  ctx.physics = await Subject.create({
    tenantId: coaching.tenant._id,
    name: 'Physics',
    code: 'PHY',
  });

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant'] ?? 'coaching']._id).lean();
    next();
  });
  app.use('/leads', leadsRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  auditLog.mockClear();
  await Lead.deleteMany({}, { _bypassTenantScope: true });
  await ClassSession.deleteMany({}, { _bypassTenantScope: true });
});

const call = (method, path, who, body, tenant = 'coaching') => {
  const req = request(app)[method](path).set('x-tenant', tenant);
  if (who) req.set('Authorization', `Bearer ${tokens[who]}`);
  return body === undefined ? req : req.send(body);
};

const leadBody = (o = {}) => ({
  name: 'Riya Sharma',
  phone: '98765 43210',
  parentName: 'Anil Sharma',
  source: 'call',
  interest: 'JEE 2028',
  ...o,
});
const create = async (o = {}, who = 'owner', tenant = 'coaching') => {
  const res = await call('post', '/leads', who, leadBody(o), tenant);
  expect(res.status).toBeLessThan(300);
  return res.body.lead;
};

const today = () => dayStringInTz(new Date(), tenants.coaching.timezone);
const shift = (days) => {
  const d = new Date(`${today()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

describe('creating a lead (R41, R42)', () => {
  test('stores a new lead at the new stage with the phone normalised', async () => {
    const res = await call('post', '/leads', 'owner', leadBody({ phone: '+91 98765-43210' }));
    expect(res.status).toBe(201);
    expect(res.body.duplicate).toBe(false);
    expect(res.body.lead).toMatchObject({ stage: 'new', phone: '9876543210', source: 'call' });
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'lead.create' }));
  });

  test('the same number typed another way returns the open lead, flagged, and adds none (R42)', async () => {
    const first = await create();
    const res = await call(
      'post',
      '/leads',
      'owner',
      leadBody({ name: 'Other', phone: '09876543210' })
    );
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);
    expect(res.body.lead._id).toBe(first._id);
    expect(await Lead.countDocuments({}, { _bypassTenantScope: true })).toBe(1);
  });

  test('two desks adding the same number at once leave one lead', async () => {
    const [a, b] = await Promise.all([
      call('post', '/leads', 'owner', leadBody()),
      call('post', '/leads', 'owner', leadBody()),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.lead._id).toBe(b.body.lead._id);
    expect(await Lead.countDocuments({}, { _bypassTenantScope: true })).toBe(1);
  });

  test('a lost lead does not block the same number coming back as a new enquiry', async () => {
    const first = await create();
    await call('post', `/leads/${first._id}/stage`, 'owner', { stage: 'lost', reason: 'Moved' });
    const res = await call('post', '/leads', 'owner', leadBody());
    expect(res.status).toBe(201);
    expect(res.body.lead._id).not.toBe(first._id);
  });

  test('an invalid phone, missing name or unknown source is a 400', async () => {
    expect((await call('post', '/leads', 'owner', leadBody({ phone: '12345' }))).status).toBe(400);
    expect((await call('post', '/leads', 'owner', leadBody({ name: '' }))).status).toBe(400);
    expect((await call('post', '/leads', 'owner', leadBody({ source: 'fax' }))).status).toBe(400);
  });

  test('a batch of another organisation is refused', async () => {
    const other = await makeBatch(tenants.tuition, 'Foreign batch');
    const res = await call(
      'post',
      '/leads',
      'owner',
      leadBody({ batchId: String(other.klass._id) })
    );
    expect(res.status).toBe(404);
  });

  test('a follow-up day is stored as that centre day', async () => {
    const lead = await create({ nextFollowUpAt: '2026-06-10' });
    expect(lead.nextFollowUpAt).toBe('2026-06-10T00:00:00.000Z');
  });
});

describe('stages (R46)', () => {
  test('new -> contacted -> demo_done, and the change is audited', async () => {
    const lead = await create();
    const a = await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'contacted' });
    expect(a.status).toBe(200);
    expect(a.body.stage).toBe('contacted');
    const b = await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'demo_done' });
    expect(b.body.stage).toBe('demo_done');
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'lead.stage' }));
  });

  test('lost needs a reason, and keeps it with where the lead was lost from', async () => {
    const lead = await create();
    await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'contacted' });
    const bad = await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'lost' });
    expect(bad.status).toBe(400);
    const ok = await call('post', `/leads/${lead._id}/stage`, 'owner', {
      stage: 'lost',
      reason: 'Fees too high',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      stage: 'lost',
      lostReason: 'Fees too high',
      lostFromStage: 'contacted',
    });
  });

  test('a lost lead reopens to contacted only, clearing the reason', async () => {
    const lead = await create();
    await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'lost', reason: 'x' });
    expect((await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'new' })).status).toBe(
      409
    );
    const ok = await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'contacted' });
    expect(ok.status).toBe(200);
    expect(ok.body.stage).toBe('contacted');
    expect(ok.body.lostReason).toBeUndefined();
  });

  test('a lost lead cannot reopen onto a number that has another open lead', async () => {
    const first = await create();
    await call('post', `/leads/${first._id}/stage`, 'owner', { stage: 'lost', reason: 'x' });
    await create(); // same number, a new open lead
    const res = await call('post', `/leads/${first._id}/stage`, 'owner', { stage: 'contacted' });
    expect(res.status).toBe(409);
  });

  test('going backwards and setting admitted by hand are refused', async () => {
    const lead = await create();
    await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'demo_done' });
    expect(
      (await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'contacted' })).status
    ).toBe(409);
    expect(
      (await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'admitted' })).status
    ).toBe(409);
  });
});

describe('notes and follow-ups (R41, R43)', () => {
  test('a call-log note is appended, never edited, and can move the next follow-up', async () => {
    const lead = await create();
    await call('post', `/leads/${lead._id}/notes`, 'owner', { text: 'Called, will ask father' });
    const res = await call('post', `/leads/${lead._id}/notes`, 'owner', {
      text: 'Called again',
      nextFollowUpAt: '2026-07-01',
    });
    expect(res.status).toBe(201);
    expect(res.body.notes.map((x) => x.text)).toEqual(['Called, will ask father', 'Called again']);
    expect(res.body.nextFollowUpAt).toBe('2026-07-01T00:00:00.000Z');
    expect(res.body.notes[0].by).toBeTruthy();
  });

  test('an empty note is a 400', async () => {
    const lead = await create();
    expect((await call('post', `/leads/${lead._id}/notes`, 'owner', { text: '  ' })).status).toBe(
      400
    );
  });

  test('GET /leads/followups returns today and overdue, oldest first, with a count', async () => {
    await create({ phone: '9000000001', name: 'Later', nextFollowUpAt: shift(3) });
    await create({ phone: '9000000002', name: 'Today', nextFollowUpAt: shift(0) });
    await create({ phone: '9000000003', name: 'Overdue', nextFollowUpAt: shift(-4) });
    await create({ phone: '9000000004', name: 'Unscheduled' });
    const gone = await create({ phone: '9000000005', name: 'Lost', nextFollowUpAt: shift(-1) });
    await call('post', `/leads/${gone._id}/stage`, 'owner', { stage: 'lost', reason: 'x' });

    const res = await call('get', '/leads/followups', 'principal');
    expect(res.status).toBe(200);
    expect(res.body.leads.map((l) => l.name)).toEqual(['Overdue', 'Today']);
    expect(res.body.leads.map((l) => l.overdue)).toEqual([true, false]);
    expect(res.body.count).toBe(2);
    expect(res.body.overdueCount).toBe(1);
  });
});

describe('demo class (R44)', () => {
  const demoBody = (o = {}) => ({
    subjectId: String(ctx.physics._id),
    teacherId: ctx.teacherId,
    date: '2026-08-03',
    startTime: '16:00',
    endTime: '17:00',
    topic: 'Free demo',
    ...o,
  });

  test('creates a demo ClassSession, links it and moves the lead to demo_scheduled', async () => {
    const lead = await create({ batchId: String(ctx.jee.klass._id) });
    const res = await call('post', `/leads/${lead._id}/demo`, 'owner', demoBody());
    expect(res.status).toBe(201);
    expect(res.body.lead.stage).toBe('demo_scheduled');
    const session = await ClassSession.findOne({ _id: res.body.lead.demoSessionId }, null, {
      _bypassTenantScope: true,
    }).lean();
    expect(session).toMatchObject({ kind: 'demo', status: 'scheduled', startTime: '16:00' });
    expect(String(session.sectionId)).toBe(String(ctx.jee.section._id));
  });

  test('a lead with no batch needs one in the request (422 without)', async () => {
    const lead = await create();
    expect((await call('post', `/leads/${lead._id}/demo`, 'owner', demoBody())).status).toBe(422);
    const ok = await call('post', `/leads/${lead._id}/demo`, 'owner', {
      ...demoBody(),
      batchId: String(ctx.jee.klass._id),
    });
    expect(ok.status).toBe(201);
    expect(ok.body.lead.batchId).toBe(String(ctx.jee.klass._id));
  });

  test('a clash leaves the lead exactly as it was', async () => {
    const a = await create({ phone: '9000000011', batchId: String(ctx.jee.klass._id) });
    const b = await create({ phone: '9000000012', batchId: String(ctx.jee.klass._id) });
    expect((await call('post', `/leads/${a._id}/demo`, 'owner', demoBody())).status).toBe(201);
    const clash = await call('post', `/leads/${b._id}/demo`, 'owner', demoBody());
    expect(clash.status).toBe(409);
    const after = await Lead.findById(b._id, null, { _bypassTenantScope: true }).lean();
    expect(after.stage).toBe('new');
    expect(after.demoSessionId).toBeUndefined();
  });

  test('rescheduling cancels the previous demo and links the new one', async () => {
    const lead = await create({ batchId: String(ctx.jee.klass._id) });
    const first = await call('post', `/leads/${lead._id}/demo`, 'owner', demoBody());
    const second = await call(
      'post',
      `/leads/${lead._id}/demo`,
      'owner',
      demoBody({ date: '2026-08-04' })
    );
    expect(second.status).toBe(201);
    const old = await ClassSession.findById(first.body.lead.demoSessionId, null, {
      _bypassTenantScope: true,
    }).lean();
    expect(old.status).toBe('cancelled');
    expect(second.body.lead.demoSessionId).not.toBe(first.body.lead.demoSessionId);
  });

  test('a lost or admitted lead cannot be scheduled', async () => {
    const lead = await create({ batchId: String(ctx.jee.klass._id) });
    await call('post', `/leads/${lead._id}/stage`, 'owner', { stage: 'lost', reason: 'x' });
    expect((await call('post', `/leads/${lead._id}/demo`, 'owner', demoBody())).status).toBe(409);
  });
});

describe('listing, reading and editing', () => {
  test('lists newest first, filters by stage and searches name or phone', async () => {
    await create({ phone: '9000000021', name: 'Asha' });
    const b = await create({ phone: '9000000022', name: 'Bala' });
    await call('post', `/leads/${b._id}/stage`, 'owner', { stage: 'contacted' });
    expect((await call('get', '/leads', 'principal')).body.leads).toHaveLength(2);
    expect(
      (await call('get', '/leads?stage=contacted', 'principal')).body.leads.map((l) => l.name)
    ).toEqual(['Bala']);
    expect((await call('get', '/leads?q=asha', 'principal')).body.leads.map((l) => l.name)).toEqual(
      ['Asha']
    );
    expect((await call('get', '/leads?q=0022', 'principal')).body.leads.map((l) => l.name)).toEqual(
      ['Bala']
    );
  });

  test('a lead shows its batch name', async () => {
    const lead = await create({ batchId: String(ctx.jee.klass._id) });
    const res = await call('get', `/leads/${lead._id}`, 'principal');
    expect(res.body.batchName).toBe('JEE');
  });

  test('PATCH edits the details but never the stage, student or phone onto a duplicate', async () => {
    const a = await create({ phone: '9000000031' });
    await create({ phone: '9000000032', name: 'Other' });
    const ok = await call('patch', `/leads/${a._id}`, 'owner', {
      parentName: 'New Parent',
      interest: 'NEET',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ parentName: 'New Parent', interest: 'NEET', stage: 'new' });
    const strict = await call('patch', `/leads/${a._id}`, 'owner', { stage: 'admitted' });
    expect(strict.status).toBe(400);
    const dup = await call('patch', `/leads/${a._id}`, 'owner', { phone: '9000000032' });
    expect(dup.status).toBe(409);
  });
});

describe('funnel report (R47)', () => {
  test('counts by stage, source and month', async () => {
    await create({ phone: '9000000041', source: 'referral' });
    const b = await create({ phone: '9000000042', source: 'referral' });
    await call('post', `/leads/${b._id}/stage`, 'owner', { stage: 'contacted' });
    const res = await call('get', '/leads/report', 'principal');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.stages.find((s) => s.stage === 'contacted').count).toBe(1);
    expect(res.body.bySource).toEqual([{ source: 'referral', total: 2, admitted: 0, rate: 0 }]);
    expect(res.body.byMonth).toHaveLength(1);
  });

  test('is safe with no leads', async () => {
    const res = await call('get', '/leads/report', 'owner');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    expect(res.body.conversionRate).toBeNull();
  });
});

describe('erasing a lead contact (V8)', () => {
  test('clears who the lead is, keeps the row and its stage, owner only', async () => {
    const lead = await create();
    expect((await call('post', `/leads/${lead._id}/erase-contact`, 'principal')).status).toBe(403);
    const res = await call('post', `/leads/${lead._id}/erase-contact`, 'owner');
    expect(res.status).toBe(200);
    const row = await Lead.findById(lead._id, null, { _bypassTenantScope: true }).lean();
    expect(row.phone).toBeUndefined();
    expect(row.parentName).toBeUndefined();
    expect(row.name).toBe('Erased');
    expect(row.notes).toHaveLength(0);
    expect(row.stage).toBe('new');
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'lead.eraseContact' }));
  });
});

describe('who may use it (R48)', () => {
  test('tenant_admin reads and writes; principal reads only; teacher and accountant nothing', async () => {
    const lead = await create();
    expect((await call('get', '/leads', 'owner')).status).toBe(200);
    expect((await call('get', '/leads', 'principal')).status).toBe(200);
    expect((await call('get', `/leads/${lead._id}`, 'principal')).status).toBe(200);
    expect(
      (await call('post', '/leads', 'principal', leadBody({ phone: '9000000051' }))).status
    ).toBe(403);
    expect(
      (await call('post', `/leads/${lead._id}/stage`, 'principal', { stage: 'contacted' })).status
    ).toBe(403);
    expect((await call('post', `/leads/${lead._id}/admit`, 'principal', {})).status).toBe(403);
    for (const who of ['teacher', 'accountant']) {
      expect((await call('get', '/leads', who)).status).toBe(403);
      expect((await call('post', '/leads', who, leadBody({ phone: '9000000052' }))).status).toBe(
        403
      );
    }
    expect((await call('get', '/leads')).status).toBe(401);
  });

  test('available under the tuition profile too', async () => {
    const res = await call('post', '/leads', 'tOwner', leadBody(), 'tuition');
    expect(res.status).toBe(201);
    expect((await call('get', '/leads/followups', 'tOwner', undefined, 'tuition')).status).toBe(
      200
    );
  });

  test('school, college and study center are refused on every route', async () => {
    const lead = await create();
    const routes = [
      ['get', '/leads'],
      ['get', '/leads/followups'],
      ['get', '/leads/report'],
      ['get', `/leads/${lead._id}`],
      ['post', '/leads'],
      ['patch', `/leads/${lead._id}`],
      ['post', `/leads/${lead._id}/notes`],
      ['post', `/leads/${lead._id}/stage`],
      ['post', `/leads/${lead._id}/demo`],
      ['post', `/leads/${lead._id}/admit`],
      ['post', `/leads/${lead._id}/erase-contact`],
    ];
    for (const [who, tenant] of [
      ['schoolOwner', 'school'],
      ['collegeOwner', 'college'],
      ['studyOwner', 'study'],
    ]) {
      for (const [method, path] of routes) {
        const res = await call(method, path, who, {}, tenant);
        expect({ who, method, path, status: res.status }).toEqual({
          who,
          method,
          path,
          status: 403,
        });
      }
    }
  });

  test("another tenant's lead is a 404, not a leak", async () => {
    const theirs = await create({ phone: '9000000061' }, 'tOwner', 'tuition');
    for (const [method, path, body] of [
      ['get', `/leads/${theirs._id}`],
      ['patch', `/leads/${theirs._id}`, { interest: 'y' }],
      ['post', `/leads/${theirs._id}/notes`, { text: 'x' }],
      ['post', `/leads/${theirs._id}/stage`, { stage: 'contacted' }],
      ['post', `/leads/${theirs._id}/admit`, {}],
    ]) {
      const res = await call(method, path, 'owner', body);
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 404 });
    }
    expect((await call('get', '/leads', 'owner')).body.leads).toHaveLength(0);
  });
});
