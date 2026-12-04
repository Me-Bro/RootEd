// TICKET-012 phase 4 (R27-R32, EH5, EH8, AC11, V1, V2, V5): the test series through the real
// routers against an in-memory Mongo (Redis, BullMQ and the audit queue faked).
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
const { Test } = await import('../models/Test.js');
const { TestResult } = await import('../models/TestResult.js');
const { TenantMembership } = await import('../models/TenantMembership.js');
const { default: academicRouter } = await import('../routes/academic.js');
const { default: testsRouter } = await import('../routes/tests.js');
const { default: meRouter } = await import('../routes/me.js');
const { signAccessToken, hashPassword } = await import('../services/auth.service.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

let mongod;
let app;
const tenants = {};
const roleDocs = {};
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
  // Marks entry without the publish gate.
  roles.marker = await Role.create({
    tenantId: tenant._id,
    name: 'marker',
    permissions: ['grades:read', 'grades:write', 'students:read'],
  });
  return { tenant, roles };
}

async function makeMember(tenant, role, label) {
  n += 1;
  const user = await User.create({
    email: `${label}${n}@tests.test`,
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

async function makeBatch(tenant, name) {
  const klass = await Class.create({ tenantId: tenant._id, name });
  return Section.create({ tenantId: tenant._id, classId: klass._id, name });
}

async function makeLearner(tenant, batch, label, userId) {
  const student = await Student.create({
    tenantId: tenant._id,
    admissionNo: `S-${tenant.subdomain}-${label}`,
    firstName: label,
    lastName: 'Learner',
    ...(userId ? { userId } : {}),
  });
  await Enrollment.create({ tenantId: tenant._id, studentId: student._id, sectionId: batch._id });
  return student;
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Test.syncIndexes(), TestResult.syncIndexes(), Enrollment.syncIndexes()]);

  const coaching = await makeTenant('t-coaching', 'coaching_tuition_center', {
    centre: { profile: 'coaching' },
  });
  const tuition = await makeTenant('t-tuition', 'coaching_tuition_center', {
    centre: { profile: 'tuition' },
  });
  const other = await makeTenant('t-other', 'coaching_tuition_center');
  const school = await makeTenant('t-school', 'school');
  Object.assign(tenants, {
    coaching: coaching.tenant,
    tuition: tuition.tenant,
    other: other.tenant,
    school: school.tenant,
  });
  roleDocs.coachingStudent = coaching.roles.student;

  tokens.owner = (await makeMember(coaching.tenant, coaching.roles.tenant_admin, 'owner')).token;
  tokens.teacher = (await makeMember(coaching.tenant, coaching.roles.teacher, 'teacher')).token;
  tokens.marker = (await makeMember(coaching.tenant, coaching.roles.marker, 'marker')).token;
  tokens.accountant = (await makeMember(coaching.tenant, coaching.roles.accountant, 'acct')).token;
  tokens.tOwner = (await makeMember(tuition.tenant, tuition.roles.tenant_admin, 'town')).token;
  tokens.otherOwner = (await makeMember(other.tenant, other.roles.tenant_admin, 'oown')).token;
  tokens.schoolOwner = (await makeMember(school.tenant, school.roles.tenant_admin, 'sown')).token;

  ctx.jee = await makeBatch(coaching.tenant, 'JEE');
  ctx.physics = await Subject.create({
    tenantId: coaching.tenant._id,
    name: 'Physics',
    code: 'PHY',
  });

  // Two learners with logins (the leak test) plus two without.
  const la = await makeMember(coaching.tenant, coaching.roles.student, 'ann');
  const lb = await makeMember(coaching.tenant, coaching.roles.student, 'ben');
  tokens.ann = la.token;
  tokens.ben = lb.token;
  ctx.ann = await makeLearner(coaching.tenant, ctx.jee, 'Ann', la.user._id);
  ctx.ben = await makeLearner(coaching.tenant, ctx.jee, 'Ben', lb.user._id);
  ctx.cy = await makeLearner(coaching.tenant, ctx.jee, 'Cy');
  ctx.dee = await makeLearner(coaching.tenant, ctx.jee, 'Dee');

  ctx.tuitionBatch = await makeBatch(tuition.tenant, 'Class 9 Maths');
  const tl = await makeMember(tuition.tenant, tuition.roles.student, 'tina');
  tokens.tina = tl.token;
  ctx.tina = await makeLearner(tuition.tenant, ctx.tuitionBatch, 'Tina', tl.user._id);
  ctx.tom = await makeLearner(tuition.tenant, ctx.tuitionBatch, 'Tom');

  ctx.otherBatch = await makeBatch(other.tenant, 'Other batch');

  app = express();
  app.use(express.json());
  app.use(async (req, _res, next) => {
    req.tenant = await Tenant.findById(tenants[req.headers['x-tenant'] ?? 'coaching']._id).lean();
    next();
  });
  app.use('/me', meRouter);
  app.use('/academic', academicRouter);
  app.use('/academic', testsRouter);
  app.use(errorHandler);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(() => auditLog.mockClear());

const call = (method, path, who, body, tenant = 'coaching') => {
  const req = request(app)[method](path).set('x-tenant', tenant);
  if (who) req.set('Authorization', `Bearer ${tokens[who]}`);
  return body === undefined ? req : req.send(body);
};

const sectionsBody = [
  { name: 'Physics', maxMarks: 100 },
  { name: 'Chemistry', maxMarks: 50 },
];
const testBody = (o = {}) => ({
  sectionId: String(ctx.jee._id),
  title: 'Mock 1',
  date: '2026-05-10',
  sections: sectionsBody,
  ...o,
});
const entry = (student, phy, che, extra = {}) => ({
  studentId: String(student._id),
  marks: [
    { sectionKey: 's1', marks: phy },
    { sectionKey: 's2', marks: che },
  ],
  ...extra,
});

async function createTest(o = {}, who = 'teacher') {
  const res = await call('post', '/academic/tests', who, testBody(o));
  expect(res.status).toBe(201);
  return res.body;
}

// Creates, fills and (optionally) publishes a coaching test with four learners.
async function seededTest({ publish = true, title = 'Seeded', negativeMarking } = {}) {
  const t = await createTest({ title, ...(negativeMarking ? { negativeMarking } : {}) });
  const put = await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
    entries: [
      entry(ctx.ann, 80, 35, { remark: 'Strong' }),
      entry(ctx.ben, 77.25, 10, { remark: 'SECRET-BEN-REMARK' }),
      entry(ctx.cy, 30, 20),
      { studentId: String(ctx.dee._id), absent: true },
    ],
  });
  expect(put.status).toBe(200);
  if (publish) {
    const pub = await call('post', `/academic/tests/${t._id}/publish`, 'teacher');
    expect(pub.status).toBe(200);
  }
  return t;
}

describe('create and edit (R27)', () => {
  test('a teacher creates a draft; section keys are assigned', async () => {
    const t = await createTest();
    expect(t).toMatchObject({ title: 'Mock 1', status: 'draft' });
    expect(t.sections.map((s) => s.key)).toEqual(['s1', 's2']);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'test.create' }));
  });

  test('needs grades:write', async () => {
    const res = await call('post', '/academic/tests', 'accountant', testBody());
    expect(res.status).toBe(403);
  });

  test('a batch of another tenant is a 404, not a test', async () => {
    const res = await call(
      'post',
      '/academic/tests',
      'teacher',
      testBody({ sectionId: String(ctx.otherBatch._id) })
    );
    expect(res.status).toBe(404);
  });

  test('invalid bodies are 400: no sections, zero maximum, bad date', async () => {
    const bad = (o) => call('post', '/academic/tests', 'teacher', testBody(o));
    expect((await bad({ sections: [] })).status).toBe(400);
    expect((await bad({ sections: [{ name: 'X', maxMarks: 0 }] })).status).toBe(400);
    expect((await bad({ date: 'tomorrow' })).status).toBe(400);
  });

  test('negative marking is a coaching-profile feature: the tuition profile is refused', async () => {
    const body = (batch) => ({
      sectionId: String(batch._id),
      title: 'Neg',
      date: '2026-05-10',
      sections: sectionsBody,
      negativeMarking: { enabled: true, perWrong: 1, perCorrect: 4 },
    });
    const res = await call('post', '/academic/tests', 'tOwner', body(ctx.tuitionBatch), 'tuition');
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/Coaching profile/);
    const ok = await call('post', '/academic/tests', 'teacher', body(ctx.jee));
    expect(ok.status).toBe(201);
    expect(ok.body.negativeMarking).toMatchObject({ enabled: true, perWrong: 1, perCorrect: 4 });
  });

  test('a draft can be edited; a published test cannot', async () => {
    const t = await createTest();
    const edit = await call('patch', `/academic/tests/${t._id}`, 'teacher', { title: 'Renamed' });
    expect(edit.status).toBe(200);
    expect(edit.body.title).toBe('Renamed');

    await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
      entries: [entry(ctx.ann, 1, 1)],
    });
    await call('post', `/academic/tests/${t._id}/publish`, 'teacher');
    const late = await call('patch', `/academic/tests/${t._id}`, 'teacher', { title: 'Too late' });
    expect(late.status).toBe(409);
  });

  test('sections cannot change once marks exist, so no result is orphaned', async () => {
    const t = await createTest();
    await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
      entries: [entry(ctx.ann, 1, 1)],
    });
    const res = await call('patch', `/academic/tests/${t._id}`, 'teacher', {
      sections: [{ name: 'Only', maxMarks: 10 }],
    });
    expect(res.status).toBe(409);
    const fine = await call('patch', `/academic/tests/${t._id}`, 'teacher', {
      title: 'Still editable',
    });
    expect(fine.status).toBe(200);
  });
});

describe('marks entry (R28, EH5)', () => {
  test('needs grades:write; reading needs grades:read', async () => {
    const t = await createTest();
    const body = { entries: [entry(ctx.ann, 1, 1)] };
    const put = (who) => call('put', `/academic/tests/${t._id}/results`, who, body);
    expect((await put('accountant')).status).toBe(403);
    expect((await call('get', `/academic/tests/${t._id}/results`, 'accountant')).status).toBe(403);
    expect((await put('marker')).status).toBe(200);
  });

  test('re-entering a learner overwrites; the roster lists everyone, entered or not', async () => {
    const t = await createTest();
    await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
      entries: [entry(ctx.ann, 10, 10)],
    });
    await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
      entries: [entry(ctx.ann, 90, 40), { studentId: String(ctx.ben._id), absent: true }],
    });
    expect(await TestResult.countDocuments({ tenantId: tenants.coaching._id, testId: t._id })).toBe(
      2
    );

    const res = await call('get', `/academic/tests/${t._id}/results`, 'teacher');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.rows.map((r) => [r.firstName, r]));
    expect(byName.Ann).toMatchObject({ total: 130, rank: 1, entered: true, absent: false });
    expect(byName.Ben).toMatchObject({ absent: true, rank: null, entered: true });
    expect(byName.Cy).toMatchObject({ entered: false, total: null, rank: null });
    expect(res.body.rows).toHaveLength(4);
  });

  test('marks above the maximum are 422 and nothing is saved', async () => {
    const t = await createTest();
    const res = await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
      entries: [entry(ctx.cy, 5, 5), entry(ctx.ann, 101, 0)],
    });
    expect(res.status).toBe(422);
    expect(await TestResult.countDocuments({ tenantId: tenants.coaching._id, testId: t._id })).toBe(
      0
    );
  });

  test('a published test is read-only until unpublished', async () => {
    const t = await seededTest();
    const res = await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
      entries: [entry(ctx.ann, 1, 1)],
    });
    expect(res.status).toBe(409);
  });

  test('a test of another tenant is a 404', async () => {
    const t = await createTest();
    const other = (method, path, body) => call(method, path, 'otherOwner', body, 'other');
    expect((await other('get', `/academic/tests/${t._id}`)).status).toBe(404);
    expect(
      (await other('put', `/academic/tests/${t._id}/results`, { entries: [entry(ctx.ann, 1, 1)] }))
        .status
    ).toBe(404);
    expect((await other('get', `/academic/tests/${t._id}/results`)).status).toBe(404);
  });
});

describe('publish gate (R30)', () => {
  test('publishing needs grades:publish; an entry-only role is refused', async () => {
    const t = await createTest();
    await call('put', `/academic/tests/${t._id}/results`, 'teacher', {
      entries: [entry(ctx.ann, 1, 1)],
    });
    const res = await call('post', `/academic/tests/${t._id}/publish`, 'marker');
    expect(res.status).toBe(403);
    expect((await Test.findOne({ _id: t._id, tenantId: tenants.coaching._id })).status).toBe(
      'draft'
    );
  });

  test('a test with no marks cannot be published', async () => {
    const t = await createTest();
    expect((await call('post', `/academic/tests/${t._id}/publish`, 'teacher')).status).toBe(409);
  });

  test('publish and unpublish are audited and flip the status', async () => {
    const t = await seededTest({ publish: false });
    const pub = await call('post', `/academic/tests/${t._id}/publish`, 'teacher');
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ status: 'published' });
    expect(pub.body.publishedAt).toBeTruthy();
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'test.publish' }));

    const again = await call('post', `/academic/tests/${t._id}/publish`, 'teacher');
    expect(again.status).toBe(409);

    expect((await call('post', `/academic/tests/${t._id}/unpublish`, 'marker')).status).toBe(403);
    const un = await call('post', `/academic/tests/${t._id}/unpublish`, 'teacher');
    expect(un.status).toBe(200);
    expect(un.body.status).toBe('draft');
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'test.unpublish' }));
  });
});

describe('ranking (R29, R32, EH8)', () => {
  test('the coaching profile gets rank, percentile and a leaderboard', async () => {
    const t = await seededTest({ title: 'Ranked' });
    const board = await call('get', `/academic/tests/${t._id}/leaderboard`, 'teacher');
    expect(board.status).toBe(200);
    expect(board.body.rows.map((r) => [r.firstName, r.rank])).toEqual([
      ['Ann', 1],
      ['Ben', 2],
      ['Cy', 3],
    ]);
    expect(board.body.rows[0].percentile).toBeCloseTo(66.7, 1);
    expect(board.body.absent.map((a) => a.firstName)).toEqual(['Dee']);
  });

  test('the shared summary has section averages and the absent list for both profiles', async () => {
    const t = await seededTest({ title: 'Summary' });
    const res = await call('get', `/academic/tests/${t._id}/summary`, 'teacher');
    expect(res.status).toBe(200);
    expect(res.body.sectionAverages.map((s) => s.name)).toEqual(['Physics', 'Chemistry']);
    expect(res.body.sectionAverages[0].average).toBeCloseTo(62.4, 1);
    expect(res.body.absent.map((a) => a.firstName)).toEqual(['Dee']);
    expect(res.body.presentCount).toBe(3);
  });

  test('the tuition profile gets marks and remarks but no rank or percentile anywhere', async () => {
    const t = await call(
      'post',
      '/academic/tests',
      'tOwner',
      {
        sectionId: String(ctx.tuitionBatch._id),
        title: 'Unit test',
        date: '2026-05-10',
        sections: [{ name: 'Maths', maxMarks: 50 }],
      },
      'tuition'
    );
    expect(t.status).toBe(201);
    const id = t.body._id;
    const put = await call(
      'put',
      `/academic/tests/${id}/results`,
      'tOwner',
      {
        entries: [
          {
            studentId: String(ctx.tina._id),
            marks: [{ sectionKey: 's1', marks: 41 }],
            remark: 'Good',
          },
          { studentId: String(ctx.tom._id), marks: [{ sectionKey: 's1', marks: 20 }] },
        ],
      },
      'tuition'
    );
    expect(put.status).toBe(200);

    const res = await call('get', `/academic/tests/${id}/results`, 'tOwner', undefined, 'tuition');
    expect(res.status).toBe(200);
    const tina = res.body.rows.find((r) => r.firstName === 'Tina');
    expect(tina).toMatchObject({ total: 41, remark: 'Good' });
    expect(JSON.stringify(res.body)).not.toMatch(/rank|percentile/i);

    const summary = await call(
      'get',
      `/academic/tests/${id}/summary`,
      'tOwner',
      undefined,
      'tuition'
    );
    expect(summary.status).toBe(200);
    expect(JSON.stringify(summary.body)).not.toMatch(/rank|percentile/i);

    const board = await call(
      'get',
      `/academic/tests/${id}/leaderboard`,
      'tOwner',
      undefined,
      'tuition'
    );
    expect(board.status).toBe(403);
    expect(board.body.error).toBe('Ranking is available for the Coaching profile');
  });

  test('the leaderboard needs grades:read', async () => {
    const t = await seededTest({ publish: false, title: 'Perm' });
    expect((await call('get', `/academic/tests/${t._id}/leaderboard`, 'accountant')).status).toBe(
      403
    );
  });
});

describe('learner view /me/tests (R31, AC11)', () => {
  test('an unpublished test is invisible to the learner; publishing shows it; unpublishing hides it', async () => {
    const t = await seededTest({ publish: false, title: 'Gate' });
    const hidden = await call('get', '/me/tests', 'ann');
    expect(hidden.status).toBe(200);
    expect(JSON.stringify(hidden.body)).not.toContain('Gate');

    await call('post', `/academic/tests/${t._id}/publish`, 'teacher');
    const shown = await call('get', '/me/tests', 'ann');
    expect(shown.body.tests.map((x) => x.title)).toContain('Gate');

    await call('post', `/academic/tests/${t._id}/unpublish`, 'teacher');
    const gone = await call('get', '/me/tests', 'ann');
    expect(JSON.stringify(gone.body)).not.toContain('Gate');
  });

  test('a learner sees own marks, rank and percentile for a negative-marking test', async () => {
    const t = await seededTest({
      title: 'Negative mock',
      negativeMarking: { enabled: true, perWrong: 1, perCorrect: 4 },
    });
    const res = await call('get', '/me/tests', 'ann');
    expect(res.status).toBe(200);
    const mine = res.body.tests.find((x) => x.testId === t._id);
    expect(mine).toMatchObject({
      title: 'Negative mock',
      absent: false,
      total: 115,
      maxTotal: 150,
      rank: 1,
      rankedCount: 3,
      remark: 'Strong',
      weakestSection: { name: 'Chemistry' },
    });
    expect(mine.percentile).toBeCloseTo(66.7, 1);
    expect(mine.sections).toEqual([
      { key: 's1', name: 'Physics', maxMarks: 100, marks: 80 },
      { key: 's2', name: 'Chemistry', maxMarks: 50, marks: 35 },
    ]);
    expect(mine.negativeMarking).toMatchObject({ enabled: true });
    expect(res.body.trend.at(-1)).toMatchObject({ testId: t._id, pct: 76.7 });
  });

  test('two learners: neither response contains the other learner (no cross-learner leak)', async () => {
    await seededTest({ title: 'Leak check' });
    const ann = await call('get', '/me/tests', 'ann');
    const ben = await call('get', '/me/tests', 'ben');
    expect(ann.status).toBe(200);
    expect(ben.status).toBe(200);

    const annJson = JSON.stringify(ann.body);
    const benJson = JSON.stringify(ben.body);
    // Ben's marks (77.25 + 10 = 87.25), his remark, his name and ids never reach Ann.
    expect(annJson).not.toContain('SECRET-BEN-REMARK');
    expect(annJson).not.toContain('87.25');
    expect(annJson).not.toContain('77.25');
    expect(annJson).not.toContain(String(ctx.ben._id));
    expect(annJson).not.toContain('Ben');
    // And the other way round.
    expect(benJson).not.toContain('Strong');
    expect(benJson).not.toContain(String(ctx.ann._id));
    expect(benJson).not.toContain('Ann');
    // Each sees their own figures (newest test first).
    const latest = (r) => r.body.tests.find((x) => x.title === 'Leak check');
    expect(latest(ben)).toMatchObject({ total: 87.25, rank: 2 });
    expect(latest(ann)).toMatchObject({ total: 115, rank: 1 });
  });

  test('the learner is resolved from the token: a studentId parameter changes nothing', async () => {
    await seededTest({ title: 'Param check' });
    const plain = await call('get', '/me/tests', 'ann');
    const spoof = await call('get', `/me/tests?studentId=${ctx.ben._id}`, 'ann');
    expect(spoof.body).toEqual(plain.body);
    expect(JSON.stringify(spoof.body)).not.toContain('SECRET-BEN-REMARK');
  });

  test('an absent learner sees "absent", never a zero, and no rank', async () => {
    const t = await seededTest({ title: 'Absent check' });
    const login = await makeMember(tenants.coaching, roleDocs.coachingStudent, 'dee');
    await Student.updateOne(
      { _id: ctx.dee._id, tenantId: tenants.coaching._id },
      { $set: { userId: login.user._id } }
    );
    tokens.dee = login.token;
    const res = await call('get', '/me/tests', 'dee');
    expect(res.status).toBe(200);
    const mine = res.body.tests.find((x) => x.testId === t._id);
    expect(mine).toMatchObject({ absent: true, total: null, rank: null, percentile: null });
    expect(res.body.trend.find((p) => p.testId === t._id)).toBeUndefined();
  });

  test('the tuition profile learner gets marks and remark but no rank fields', async () => {
    const t = await call(
      'post',
      '/academic/tests',
      'tOwner',
      {
        sectionId: String(ctx.tuitionBatch._id),
        title: 'Tuition unit',
        date: '2026-05-11',
        sections: [{ name: 'Maths', maxMarks: 50 }],
      },
      'tuition'
    );
    await call(
      'put',
      `/academic/tests/${t.body._id}/results`,
      'tOwner',
      {
        entries: [
          {
            studentId: String(ctx.tina._id),
            marks: [{ sectionKey: 's1', marks: 41 }],
            remark: 'Good',
          },
        ],
      },
      'tuition'
    );
    await call('post', `/academic/tests/${t.body._id}/publish`, 'tOwner', undefined, 'tuition');
    const res = await call('get', '/me/tests', 'tina', undefined, 'tuition');
    expect(res.status).toBe(200);
    expect(res.body.tests[0]).toMatchObject({ total: 41, maxTotal: 50, remark: 'Good' });
    expect(JSON.stringify(res.body)).not.toMatch(/rank|percentile/i);
  });

  test('a school tenant is refused, and an account with no learner record is a 404', async () => {
    expect((await call('get', '/me/tests', 'schoolOwner', undefined, 'school')).status).toBe(403);
    const nobody = await makeMember(tenants.coaching, roleDocs.coachingStudent, 'nobody');
    tokens.nobody = nobody.token;
    expect((await call('get', '/me/tests', 'nobody')).status).toBe(404);
  });

  test('a learner cannot reach the mentor routes', async () => {
    const t = await seededTest({ title: 'Mentor only' });
    expect((await call('get', `/academic/tests/${t._id}/results`, 'ann')).status).toBe(403);
    expect((await call('get', `/academic/tests/${t._id}/leaderboard`, 'ann')).status).toBe(403);
    expect((await call('get', '/academic/tests', 'ann')).status).toBe(403);
  });
});

describe('listing and org boundary (V5)', () => {
  test("the list shows a batch's tests with counts", async () => {
    await seededTest({ title: 'Listed' });
    const res = await call('get', `/academic/tests?sectionId=${ctx.jee._id}`, 'teacher');
    expect(res.status).toBe(200);
    const listed = res.body.find((x) => x.title === 'Listed');
    expect(listed).toMatchObject({ status: 'published', enteredCount: 4, absentCount: 1 });
    expect(listed.batchName).toBe('JEE');
  });

  test('a school tenant gets 403 on every mentor route', async () => {
    const id = String(ctx.jee._id);
    for (const [method, path] of [
      ['get', '/academic/tests'],
      ['post', '/academic/tests'],
      ['get', `/academic/tests/${id}`],
      ['patch', `/academic/tests/${id}`],
      ['put', `/academic/tests/${id}/results`],
      ['get', `/academic/tests/${id}/results`],
      ['get', `/academic/tests/${id}/summary`],
      ['get', `/academic/tests/${id}/leaderboard`],
      ['post', `/academic/tests/${id}/publish`],
      ['post', `/academic/tests/${id}/unpublish`],
    ]) {
      const res = await call(method, path, 'schoolOwner', {}, 'school');
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
  });
});
