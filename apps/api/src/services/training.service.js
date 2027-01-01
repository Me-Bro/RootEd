import mongoose from 'mongoose';
import { AcademicYear } from '../models/AcademicYear.js';
import { Class } from '../models/Class.js';
import { Section } from '../models/Section.js';
import { Subject } from '../models/Subject.js';
import { Term } from '../models/Term.js';
import { Student } from '../models/Student.js';
import { Enrollment } from '../models/Enrollment.js';
import { Assignment } from '../models/Assignment.js';
import { Submission } from '../models/Submission.js';
import { AppError } from '../middleware/errorHandler.js';

/**
 * A ref in a request body is only an ObjectId: tenantScope guards queries, not
 * the validity of an id someone typed in. Without this, a trainer could attach
 * work to another college's section.
 */
const REF_MODELS = {
  classId: [Class, 'Class'],
  sectionId: [Section, 'Section'],
  subjectId: [Subject, 'Subject'],
  termId: [Term, 'Term'],
  academicYearId: [AcademicYear, 'Academic year'],
  studentId: [Student, 'Student'],
};

export const assertRefs = (tenantId, refs) => assertAllRefs(tenantId, [refs]);

/** The same check over many rows: one count per kind of id, however many rows there are. */
export async function assertAllRefs(tenantId, rows) {
  await Promise.all(
    Object.entries(REF_MODELS).map(async ([key, [Model, label]]) => {
      const ids = [
        ...new Set(
          rows
            .map((r) => r[key])
            .filter(Boolean)
            .map(String)
        ),
      ];
      if (!ids.length) return;
      // Reachable from routes whose body has no schema, where a bad id would be a CastError.
      const known = ids.every((id) => mongoose.isValidObjectId(id))
        ? await Model.countDocuments({ tenantId, _id: { $in: ids } })
        : 0;
      if (known !== ids.length) throw new AppError(`${label} not found`, 404);
    })
  );
}

/**
 * Every student in a batch with their enrolment status.
 *
 * A batch is the active students whose home section is it, plus anyone holding
 * an Enrollment row for it — both, because Student.sectionId is what college
 * students are created with, while an Enrollment row is what records batch
 * membership and the admin's completion decision. A student with no row is
 * simply `active`.
 */
export async function getBatchEnrollments(tenantId, sectionId) {
  const enrollments = await Enrollment.find({ tenantId, sectionId }).lean();
  const byStudent = new Map(enrollments.map((e) => [String(e.studentId), e]));

  const students = await Student.find(
    {
      tenantId,
      status: 'active',
      $or: [{ sectionId }, { _id: { $in: enrollments.map((e) => e.studentId) } }],
    },
    'firstName lastName admissionNo sectionId placementConsent userId'
  )
    .sort({ admissionNo: 1 })
    .lean();

  return students.map((student) => {
    const enrollment = byStudent.get(String(student._id)) ?? null;
    return { student, enrollment, status: enrollment?.status ?? 'active' };
  });
}

/** Students who are still on the batch: everyone except those who dropped out. */
export async function getBatchRoster(tenantId, sectionId) {
  const batch = await getBatchEnrollments(tenantId, sectionId);
  return batch.filter((b) => b.status !== 'dropped').map((b) => b.student);
}

export async function assertOnRoster(tenantId, sectionId, studentIds) {
  const roster = await getBatchRoster(tenantId, sectionId);
  const onRoster = new Set(roster.map((s) => String(s._id)));
  if (studentIds.some((id) => !onRoster.has(String(id)))) {
    throw new AppError('Student is not on this batch', 404);
  }
  return roster;
}

/**
 * A student hands in, or changes, their own work. Returns the row before and after.
 *
 * Reviewed work is closed. That is part of the filter, so a review landing at the same moment
 * wins: no row matches, the insert meets the unique index, and the student is told.
 */
export async function handInWork(tenantId, { studentId, sectionId, assignmentId, linkUrl, text }) {
  const assignment =
    sectionId && mongoose.isValidObjectId(assignmentId)
      ? await Assignment.exists({ _id: assignmentId, tenantId, sectionId })
      : null;
  if (!assignment) throw new AppError('Not found', 404);
  if (await Enrollment.exists({ tenantId, studentId, sectionId, status: 'dropped' })) {
    throw new AppError('You are no longer on this batch', 403);
  }

  const now = new Date();
  const content = { linkUrl, text };
  const given = Object.fromEntries(Object.entries(content).filter(([, v]) => v));
  const cleared = Object.fromEntries(
    Object.keys(content)
      .filter((k) => !given[k])
      .map((k) => [k, 1])
  );
  const key = { tenantId, assignmentId, studentId };
  const save = () =>
    Submission.findOneAndUpdate(
      { ...key, status: { $ne: 'reviewed' } },
      {
        $set: { ...given, status: 'submitted', submittedAt: now, handedInAt: now },
        ...(Object.keys(cleared).length ? { $unset: cleared } : {}),
      },
      { upsert: true, new: false, runValidators: true, setDefaultsOnInsert: true }
    ).lean();

  let before;
  try {
    before = await save();
  } catch (err) {
    if (err?.code !== 11000) throw err;
    // Either reviewed, or two first hand-ins at once: the second simply becomes a change.
    if (await Submission.exists({ ...key, status: 'reviewed' })) {
      throw new AppError('This work has been reviewed and can no longer be changed', 409);
    }
    before = await save();
  }
  return { before, after: await Submission.findOne(key).lean() };
}
