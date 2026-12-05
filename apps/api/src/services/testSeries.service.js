import { hasFeature } from '@rooted/shared/utils';
import { AppError } from '../middleware/errorHandler.js';
import { Enrollment } from '../models/Enrollment.js';
import { Section } from '../models/Section.js';
import { Student } from '../models/Student.js';
import { Test } from '../models/Test.js';
import { TestResult } from '../models/TestResult.js';
import { computeTestStats, roundTo1 } from '../utils/testRanking.js';

// Tests of a coaching/tuition batch (TICKET-012 phase 4). Rank and percentile are computed
// on read from the stored marks (utils/testRanking.js) and only for the coaching profile:
// every shape below leaves the rank fields out entirely under the tuition profile.

export const RANKING_DENIED = 'Ranking is available for the Coaching profile';

const nameOf = (s) => ({
  firstName: s.firstName,
  lastName: s.lastName,
  admissionNo: s.admissionNo,
});

// Server-assigned section keys: s1, s2... for any section sent without one.
function withKeys(sections) {
  const used = new Set(sections.map((s) => s.key).filter(Boolean));
  let next = 1;
  return sections.map((s) => {
    if (s.key) return s;
    while (used.has(`s${next}`)) next += 1;
    const key = `s${next}`;
    used.add(key);
    return { ...s, key };
  });
}

function assertNegativeMarkingAllowed(tenant, negativeMarking) {
  if (negativeMarking?.enabled && !hasFeature(tenant, 'negativeMarking')) {
    throw new AppError('Negative marking is available for the Coaching profile', 422);
  }
}

async function assertBatch(tenantId, sectionId) {
  const section = await Section.findOne({ _id: sectionId, tenantId }).lean();
  if (!section) throw new AppError('Batch not found', 404);
  return section;
}

export async function loadTest(tenantId, id) {
  const test = await Test.findOne({ _id: id, tenantId });
  if (!test) throw new AppError('Test not found', 404);
  return test;
}

export async function createTest({ tenant, input, createdBy }) {
  assertNegativeMarkingAllowed(tenant, input.negativeMarking);
  await assertBatch(tenant._id, input.sectionId);
  return Test.create({
    tenantId: tenant._id,
    sectionId: input.sectionId,
    title: input.title,
    date: new Date(input.date),
    sections: withKeys(input.sections),
    negativeMarking: input.negativeMarking,
    createdBy,
  });
}

/** A draft only; the sections are frozen once any marks exist. */
export async function updateTest({ tenant, test, input }) {
  if (test.status === 'published') {
    throw new AppError('This test is published. Unpublish it to edit.', 409);
  }
  assertNegativeMarkingAllowed(tenant, input.negativeMarking);
  if (input.sections) {
    const entered = await TestResult.exists({ tenantId: tenant._id, testId: test._id });
    if (entered) {
      throw new AppError('Marks are already entered. Sections can no longer change.', 409);
    }
    test.sections = withKeys(input.sections);
  }
  if (input.title !== undefined) test.title = input.title;
  if (input.date !== undefined) test.date = new Date(input.date);
  if (input.negativeMarking !== undefined) test.negativeMarking = input.negativeMarking;
  await test.save();
  return test;
}

export async function listTests({ tenantId, sectionId }) {
  const tests = await Test.find({ tenantId, ...(sectionId ? { sectionId } : {}) })
    .sort({ date: -1, createdAt: -1 })
    .limit(200)
    .lean();
  if (!tests.length) return [];
  const [counts, sections] = await Promise.all([
    TestResult.aggregate([
      { $match: { tenantId, testId: { $in: tests.map((t) => t._id) } } },
      {
        $group: {
          _id: '$testId',
          enteredCount: { $sum: 1 },
          absentCount: { $sum: { $cond: ['$absent', 1, 0] } },
        },
      },
    ]),
    Section.find({ tenantId, _id: { $in: tests.map((t) => t.sectionId) } }, 'name classId').lean(),
  ]);
  const countOf = new Map(counts.map((c) => [String(c._id), c]));
  const batchName = new Map(sections.map((s) => [String(s._id), s.name]));
  return tests.map((t) => ({
    ...t,
    batchName: batchName.get(String(t.sectionId)) ?? null,
    enteredCount: countOf.get(String(t._id))?.enteredCount ?? 0,
    absentCount: countOf.get(String(t._id))?.absentCount ?? 0,
  }));
}

async function loadRoster(tenantId, test, results) {
  const enrolled = await Enrollment.find(
    { tenantId, sectionId: test.sectionId, status: 'active' },
    'studentId'
  ).lean();
  const ids = new Set([
    ...enrolled.map((e) => String(e.studentId)),
    ...results.map((r) => String(r.studentId)),
  ]);
  const students = await Student.find(
    { tenantId, _id: { $in: [...ids] } },
    'firstName lastName admissionNo'
  ).lean();
  return students.sort(
    (a, b) => a.firstName.localeCompare(b.firstName) || a.lastName.localeCompare(b.lastName)
  );
}

async function loadAll(tenantId, test) {
  const results = await TestResult.find({ tenantId, testId: test._id }).lean();
  const roster = await loadRoster(tenantId, test, results);
  const stats = computeTestStats({ sections: test.sections, results });
  return { results, roster, stats, statsById: new Map(stats.rows.map((r) => [r.studentId, r])) };
}

/** R28: the entry grid's rows, the whole roster whether entered or not. */
export async function testResultsView({ tenant, test }) {
  const ranking = hasFeature(tenant, 'ranking');
  const { results, roster, statsById } = await loadAll(tenant._id, test);
  const resultById = new Map(results.map((r) => [String(r.studentId), r]));
  const rows = roster.map((student) => {
    const result = resultById.get(String(student._id));
    const stat = statsById.get(String(student._id));
    const row = {
      studentId: String(student._id),
      ...nameOf(student),
      entered: Boolean(result),
      absent: result?.absent ?? false,
      marks: result?.marks ?? [],
      total: result && !result.absent ? result.total : null,
      remark: result?.remark ?? null,
    };
    if (ranking) {
      row.rank = stat?.rank ?? null;
      row.percentile = stat?.percentile ?? null;
    }
    return row;
  });
  return { test: test.toObject ? test.toObject() : test, rows };
}

/** R32 (both profiles): averages and who missed it. No rank figures. */
export async function testSummary({ tenantId, test }) {
  const { roster, stats } = await loadAll(tenantId, test);
  const byId = new Map(roster.map((s) => [String(s._id), s]));
  return {
    testId: String(test._id),
    maxTotal: test.sections.reduce((sum, s) => sum + s.maxMarks, 0),
    presentCount: stats.rankedCount,
    average: stats.average,
    sectionAverages: stats.sectionAverages,
    absent: stats.absentIds.map((id) => ({ studentId: id, ...nameOf(byId.get(id) ?? {}) })),
  };
}

/** R32 (coaching only, the route gates it): the batch ranked, best first. */
export async function testLeaderboard({ tenantId, test }) {
  const { roster, stats } = await loadAll(tenantId, test);
  const byId = new Map(roster.map((s) => [String(s._id), s]));
  const sectionName = new Map(test.sections.map((s) => [s.key, s.name]));
  return {
    testId: String(test._id),
    rankedCount: stats.rankedCount,
    rows: stats.rows
      .filter((r) => !r.absent)
      .map((r) => ({
        studentId: r.studentId,
        ...nameOf(byId.get(r.studentId) ?? {}),
        rank: r.rank,
        percentile: r.percentile,
        total: r.total,
        weakestSection: r.weakestSectionKey
          ? { key: r.weakestSectionKey, name: sectionName.get(r.weakestSectionKey) }
          : null,
      })),
    absent: stats.absentIds.map((id) => ({ studentId: id, ...nameOf(byId.get(id) ?? {}) })),
  };
}

/** R30. A test with no marks has nothing to show, so it cannot be published. */
export async function publishTest({ tenantId, test, by }) {
  if (test.status === 'published') throw new AppError('This test is already published', 409);
  const entered = await TestResult.exists({ tenantId, testId: test._id });
  if (!entered) throw new AppError('Enter marks before publishing this test', 409);
  test.status = 'published';
  test.publishedAt = new Date();
  test.publishedBy = by;
  await test.save();
  return test;
}

export async function unpublishTest({ test }) {
  if (test.status !== 'published') throw new AppError('This test is not published', 409);
  test.status = 'draft';
  test.publishedAt = undefined;
  test.publishedBy = undefined;
  await test.save();
  return test;
}

const MAX_LEARNER_TESTS = 50;

/**
 * R31: one learner's own published results. The learner id comes from the token (the route),
 * never a parameter. Every other learner's row is read only to rank this one, and the output
 * is an explicit whitelist: no other learner's id, name, marks or remark can leave here.
 */
export async function learnerTests({ tenant, studentId }) {
  const tenantId = tenant._id;
  const ranking = hasFeature(tenant, 'ranking');
  const mine = await TestResult.find({ tenantId, studentId }).lean();
  if (!mine.length) return { tests: [], trend: [] };

  const tests = await Test.find({
    tenantId,
    _id: { $in: mine.map((r) => r.testId) },
    status: 'published',
  })
    .sort({ date: -1, createdAt: -1 })
    .limit(MAX_LEARNER_TESTS)
    .lean();
  if (!tests.length) return { tests: [], trend: [] };

  const myResult = new Map(mine.map((r) => [String(r.testId), r]));
  const resultsByTest = new Map();
  if (ranking) {
    const all = await TestResult.find({
      tenantId,
      testId: { $in: tests.map((t) => t._id) },
    }).lean();
    for (const r of all) {
      const key = String(r.testId);
      resultsByTest.set(key, [...(resultsByTest.get(key) ?? []), r]);
    }
  }

  const me = String(studentId);
  const entries = tests.map((test) => {
    const result = myResult.get(String(test._id));
    const maxTotal = test.sections.reduce((sum, s) => sum + s.maxMarks, 0);
    const marksByKey = new Map(result.marks.map((m) => [m.sectionKey, m.marks]));
    const out = {
      testId: String(test._id),
      title: test.title,
      date: test.date,
      absent: result.absent,
      total: result.absent ? null : result.total,
      maxTotal,
      remark: result.remark ?? null,
      negativeMarking: { enabled: Boolean(test.negativeMarking?.enabled) },
      sections: result.absent
        ? []
        : test.sections.map((s) => ({
            key: s.key,
            name: s.name,
            maxMarks: s.maxMarks,
            marks: marksByKey.get(s.key) ?? 0,
          })),
      weakestSection: null,
    };

    // Weakest section is the learner's own lowest share of a maximum, from their row alone.
    if (!result.absent) {
      const own = computeTestStats({
        sections: test.sections,
        results: [{ studentId: me, absent: false, marks: result.marks }],
      }).rows[0];
      const section = test.sections.find((s) => s.key === own.weakestSectionKey);
      out.weakestSection = section ? { key: section.key, name: section.name } : null;
    }

    if (ranking) {
      const stats = computeTestStats({
        sections: test.sections,
        results: resultsByTest.get(String(test._id)) ?? [],
      });
      const row = stats.rows.find((r) => r.studentId === me);
      out.rank = row?.rank ?? null;
      out.percentile = row?.percentile ?? null;
      out.rankedCount = stats.rankedCount;
    }
    return out;
  });

  // Oldest first, for a chart; an absent test is a gap, not a zero.
  const trend = [...entries]
    .reverse()
    .filter((e) => !e.absent && e.maxTotal > 0)
    .map((e) => ({
      testId: e.testId,
      title: e.title,
      date: e.date,
      total: e.total,
      maxTotal: e.maxTotal,
      pct: roundTo1((e.total / e.maxTotal) * 100),
    }));

  return { tests: entries, trend };
}
