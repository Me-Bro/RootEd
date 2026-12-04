import { AppError } from '../middleware/errorHandler.js';
import { Enrollment } from '../models/Enrollment.js';
import { Student } from '../models/Student.js';
import { TestResult } from '../models/TestResult.js';
import { totalOf } from '../utils/testRanking.js';

function problemsFor(test, entry, name) {
  if (entry.absent) return [];
  const sectionByKey = new Map(test.sections.map((s) => [s.key, s]));
  const negative = Boolean(test.negativeMarking?.enabled);
  const problems = [];
  const seen = new Set();
  for (const m of entry.marks ?? []) {
    const section = sectionByKey.get(m.sectionKey);
    if (!section) {
      problems.push(`${name}: unknown section "${m.sectionKey}"`);
      continue;
    }
    if (seen.has(m.sectionKey)) problems.push(`${name}: ${section.name} entered twice`);
    seen.add(m.sectionKey);
    if (m.marks > section.maxMarks) {
      problems.push(`${name}: ${section.name} is out of ${section.maxMarks}, got ${m.marks}`);
    } else if (m.marks < 0 && !negative) {
      problems.push(`${name}: ${section.name} cannot be negative without negative marking`);
    } else if (m.marks < -section.maxMarks) {
      problems.push(`${name}: ${section.name} cannot go below -${section.maxMarks}`);
    }
  }
  return problems;
}

/**
 * Upserts a batch of results for a draft test (R28, EH5). Everything is validated first, so
 * a bad row writes nothing. A published test takes no marks until it is unpublished.
 * `absent` wins over any marks sent with it and stores a null total, never a zero.
 */
export async function saveResults({ tenantId, test, entries, enteredBy }) {
  if (test.status === 'published') {
    throw new AppError('This test is published. Unpublish it before changing marks.', 409);
  }

  const ids = entries.map((e) => String(e.studentId));
  if (new Set(ids).size !== ids.length) {
    throw new AppError('A learner appears more than once in this request', 422);
  }

  const [roster, students] = await Promise.all([
    Enrollment.find({ tenantId, sectionId: test.sectionId, studentId: { $in: ids } }, 'studentId')
      .lean()
      .then((rows) => new Set(rows.map((r) => String(r.studentId)))),
    Student.find({ tenantId, _id: { $in: ids } }, 'firstName lastName').lean(),
  ]);
  const nameOf = new Map(students.map((s) => [String(s._id), `${s.firstName} ${s.lastName}`]));

  const problems = [];
  for (const e of entries) {
    const name = nameOf.get(String(e.studentId)) ?? String(e.studentId);
    if (!roster.has(String(e.studentId))) {
      problems.push(`${name} is not in this batch`);
      continue;
    }
    problems.push(...problemsFor(test, e, name));
  }
  if (problems.length) {
    throw new AppError(problems.slice(0, 5).join('; '), 422);
  }

  const ops = entries.map((e) => {
    const absent = Boolean(e.absent);
    const marks = absent ? [] : (e.marks ?? []);
    return {
      updateOne: {
        filter: { tenantId, testId: test._id, studentId: e.studentId },
        update: {
          $set: {
            tenantId,
            testId: test._id,
            studentId: e.studentId,
            sectionId: test.sectionId,
            absent,
            marks,
            total: absent ? null : totalOf(marks),
            remark: e.remark ?? null,
            enteredBy,
          },
        },
        upsert: true,
      },
    };
  });
  await TestResult.bulkWrite(ops);
  return { saved: ops.length };
}
