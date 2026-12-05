// TICKET-012 phase 4: Test / TestResult storage and the marks-entry service (EH5, section
// maximums, negative marking), against an in-memory Mongo.
const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { Test } = await import('../models/Test.js');
const { TestResult } = await import('../models/TestResult.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Student } = await import('../models/Student.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { saveResults } = await import('../services/testResult.service.js');

let mongod;
const tenantId = new mongoose.Types.ObjectId();
const otherTenantId = new mongoose.Types.ObjectId();
const ctx = {};

const sections = [
  { key: 'phy', name: 'Physics', maxMarks: 100 },
  { key: 'che', name: 'Chemistry', maxMarks: 50 },
];

async function makeTest(extra = {}) {
  return Test.create({
    tenantId,
    sectionId: ctx.batch._id,
    title: 'Mock 1',
    date: new Date('2026-05-10'),
    sections,
    ...extra,
  });
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Test.syncIndexes(), TestResult.syncIndexes(), Enrollment.syncIndexes()]);
  const klass = await Class.create({ tenantId, name: 'JEE' });
  ctx.batch = await Section.create({ tenantId, classId: klass._id, name: 'JEE' });
  ctx.otherBatch = await Section.create({ tenantId, classId: klass._id, name: 'NEET' });
  const mk = async (label, batch = ctx.batch) => {
    const s = await Student.create({
      tenantId,
      admissionNo: `T-${label}`,
      firstName: label,
      lastName: 'L',
    });
    await Enrollment.create({ tenantId, studentId: s._id, sectionId: batch._id });
    return s;
  };
  ctx.a = await mk('a');
  ctx.b = await mk('b');
  ctx.outsider = await mk('o', ctx.otherBatch);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe('Test model', () => {
  test('is tenant scoped: a query without tenantId throws', async () => {
    await expect(Test.find({})).rejects.toThrow(/tenantId/i);
    await expect(TestResult.find({})).rejects.toThrow(/tenantId/i);
  });

  test('defaults to a draft and keeps its sections and negative marking', async () => {
    const t = await makeTest({ negativeMarking: { enabled: true, perWrong: 1, perCorrect: 4 } });
    expect(t.status).toBe('draft');
    expect(t.sections.map((s) => s.key)).toEqual(['phy', 'che']);
    expect(t.negativeMarking).toMatchObject({ enabled: true, perWrong: 1, perCorrect: 4 });
  });

  test('indexes start with tenantId', () => {
    for (const model of [Test, TestResult]) {
      for (const [spec] of model.schema.indexes()) {
        expect(Object.keys(spec)[0]).toBe('tenantId');
      }
    }
  });
});

describe('saveResults', () => {
  test('stores totals and one row per learner; re-entry overwrites, never duplicates (EH5)', async () => {
    const test = await makeTest();
    await saveResults({
      tenantId,
      test,
      entries: [
        {
          studentId: String(ctx.a._id),
          marks: [
            { sectionKey: 'phy', marks: 40 },
            { sectionKey: 'che', marks: 20 },
          ],
        },
      ],
    });
    await saveResults({
      tenantId,
      test,
      entries: [
        {
          studentId: String(ctx.a._id),
          marks: [
            { sectionKey: 'phy', marks: 70 },
            { sectionKey: 'che', marks: 30 },
          ],
          remark: 'Better',
        },
      ],
    });
    const rows = await TestResult.find({ tenantId, testId: test._id });
    expect(rows).toHaveLength(1);
    expect(rows[0].total).toBe(100);
    expect(rows[0].remark).toBe('Better');
    expect(rows[0].absent).toBe(false);
  });

  test('the unique index rejects a second row for the same learner and test', async () => {
    const test = await makeTest();
    await TestResult.create({
      tenantId,
      testId: test._id,
      studentId: ctx.a._id,
      sectionId: ctx.batch._id,
      total: 1,
    });
    await expect(
      TestResult.create({
        tenantId,
        testId: test._id,
        studentId: ctx.a._id,
        sectionId: ctx.batch._id,
        total: 2,
      })
    ).rejects.toThrow(/E11000/);
  });

  test('absent is explicit and never a zero; absent then present clears the flag', async () => {
    const test = await makeTest();
    await saveResults({
      tenantId,
      test,
      entries: [{ studentId: String(ctx.a._id), absent: true }],
    });
    let row = await TestResult.findOne({ tenantId, testId: test._id, studentId: ctx.a._id });
    expect(row).toMatchObject({ absent: true, marks: [] });
    expect(row.total).toBeNull();

    await saveResults({
      tenantId,
      test,
      entries: [{ studentId: String(ctx.a._id), marks: [{ sectionKey: 'phy', marks: 0 }] }],
    });
    row = await TestResult.findOne({ tenantId, testId: test._id, studentId: ctx.a._id });
    expect(row.absent).toBe(false);
    expect(row.total).toBe(0);
    expect(await TestResult.countDocuments({ tenantId, testId: test._id })).toBe(1);
  });

  test('marks above a section maximum are rejected and nothing is written', async () => {
    const test = await makeTest();
    await expect(
      saveResults({
        tenantId,
        test,
        entries: [
          { studentId: String(ctx.b._id), marks: [{ sectionKey: 'phy', marks: 10 }] },
          { studentId: String(ctx.a._id), marks: [{ sectionKey: 'che', marks: 51 }] },
        ],
      })
    ).rejects.toMatchObject({ status: 422 });
    expect(await TestResult.countDocuments({ tenantId, testId: test._id })).toBe(0);
  });

  test('a negative mark is refused unless negative marking is on', async () => {
    const plain = await makeTest();
    await expect(
      saveResults({
        tenantId,
        test: plain,
        entries: [{ studentId: String(ctx.a._id), marks: [{ sectionKey: 'phy', marks: -1 }] }],
      })
    ).rejects.toMatchObject({ status: 422 });

    const negative = await makeTest({ negativeMarking: { enabled: true, perWrong: 1 } });
    await saveResults({
      tenantId,
      test: negative,
      entries: [
        {
          studentId: String(ctx.a._id),
          marks: [
            { sectionKey: 'phy', marks: -3 },
            { sectionKey: 'che', marks: 1 },
          ],
        },
      ],
    });
    const row = await TestResult.findOne({ tenantId, testId: negative._id, studentId: ctx.a._id });
    expect(row.total).toBe(-2);
  });

  test('a section key the test does not have is refused', async () => {
    const test = await makeTest();
    await expect(
      saveResults({
        tenantId,
        test,
        entries: [{ studentId: String(ctx.a._id), marks: [{ sectionKey: 'ghost', marks: 1 }] }],
      })
    ).rejects.toMatchObject({ status: 422 });
  });

  test('a learner outside the test batch is refused', async () => {
    const test = await makeTest();
    await expect(
      saveResults({
        tenantId,
        test,
        entries: [
          { studentId: String(ctx.outsider._id), marks: [{ sectionKey: 'phy', marks: 1 }] },
        ],
      })
    ).rejects.toMatchObject({ status: 422 });
  });

  test('a published test takes no marks until it is unpublished', async () => {
    const test = await makeTest({ status: 'published', publishedAt: new Date() });
    await expect(
      saveResults({
        tenantId,
        test,
        entries: [{ studentId: String(ctx.a._id), marks: [{ sectionKey: 'phy', marks: 1 }] }],
      })
    ).rejects.toMatchObject({ status: 409 });
  });

  test('the same learner twice in one request is refused', async () => {
    const test = await makeTest();
    const e = { studentId: String(ctx.a._id), marks: [{ sectionKey: 'phy', marks: 1 }] };
    await expect(saveResults({ tenantId, test, entries: [e, e] })).rejects.toMatchObject({
      status: 422,
    });
  });

  test("another tenant's learner id is not on this roster", async () => {
    const test = await makeTest();
    const foreign = await Student.create({
      tenantId: otherTenantId,
      admissionNo: 'F-1',
      firstName: 'f',
      lastName: 'f',
    });
    await expect(
      saveResults({
        tenantId,
        test,
        entries: [{ studentId: String(foreign._id), marks: [{ sectionKey: 'phy', marks: 1 }] }],
      })
    ).rejects.toMatchObject({ status: 422 });
  });
});
