import { Student } from '../models/Student.js';
import { Section } from '../models/Section.js';
import { Class } from '../models/Class.js';
import { Enrollment } from '../models/Enrollment.js';
import { FeeAssignment } from '../models/FeeAssignment.js';
import { FeePayment } from '../models/FeePayment.js';
import { AppError } from '../middleware/errorHandler.js';
import { dayStringInTz } from '../utils/dayKey.js';
import { calculateExitRefund, allocateRefund } from '../utils/refundCalc.js';
import { applyAssignmentMutation, refundPayment } from './fee.service.js';
import { getNextSequence } from './counter.service.js';

/**
 * The pro-rata exit refund of a coaching course (TICKET-012 R14).
 *
 * How a partial refund is recorded (decision, see the TICKET-012 state file): refundPayment
 * keeps its whole-payment contract and every reader keeps summing `refunded: { $ne: true }`
 * payments. So the latest payments are refunded whole, and if the last one overshoots, the
 * overshoot is re-recorded as one new "retained" FeePayment (same date, method, collector and
 * installment as the payment it came from). The live payments then sum to exactly
 * paid - refund, with no change to any ledger, summary or report.
 */

const dayOf = (date) => new Date(date).toISOString().slice(0, 10);

// The batch (section) the learner is leaving: the one asked for, else their only active one.
async function resolveEnrollment(tenantId, student, sectionId) {
  if (sectionId) {
    const enrollment = await Enrollment.findOne({ tenantId, studentId: student._id, sectionId });
    if (!enrollment) throw new AppError('This learner is not enrolled in that batch', 404);
    return enrollment;
  }
  const active = await Enrollment.find({ tenantId, studentId: student._id, status: 'active' });
  if (active.length === 1) return active[0];
  if (active.length === 0) {
    const any = await Enrollment.findOne({ tenantId, studentId: student._id });
    if (any) throw new AppError('This learner has already left their batch', 409);
    throw new AppError('This learner is not enrolled in a batch', 422);
  }
  throw new AppError('This learner is in several batches: choose which one they are leaving', 422);
}

async function courseDates(tenantId, sectionId) {
  const section = await Section.findOne({ _id: sectionId, tenantId }, 'classId').lean();
  const cls = section && (await Class.findOne({ _id: section.classId, tenantId }).lean());
  if (!cls?.startDate || !cls?.endDate) {
    throw new AppError('Set a start and end date on the batch to work out a refund', 422);
  }
  return { cls, startDay: dayOf(cls.startDate), endDay: dayOf(cls.endDate) };
}

/** What would be refunded; writes nothing. */
export async function previewExitRefund({
  tenant,
  studentId,
  exitDay,
  sectionId,
  assignmentId,
  now = new Date(),
}) {
  const tenantId = tenant._id;
  const student = await Student.findOne({ _id: studentId, tenantId }, 'status').lean();
  if (!student) throw new AppError('Student not found', 404);

  const enrollment = await resolveEnrollment(tenantId, student, sectionId);
  const { startDay, endDay, cls } = await courseDates(tenantId, enrollment.sectionId);

  // Course fees only: a cycle plan bills by the month and refunds nothing pro-rata.
  const filter = { tenantId, studentId, status: { $ne: 'waived' }, billing: { $exists: false } };
  if (assignmentId) filter._id = assignmentId;
  const assignments = await FeeAssignment.find(filter).lean();
  if (assignmentId && !assignments.length) throw new AppError('Fee not found', 404);

  const payments = assignments.length
    ? await FeePayment.find({
        tenantId,
        assignmentId: { $in: assignments.map((a) => a._id) },
        refunded: { $ne: true },
      }).lean()
    : [];
  const paid = payments.reduce((sum, p) => sum + p.amount, 0);
  const feeTotal = assignments.reduce((sum, a) => sum + a.totalAmount - (a.discountAmount ?? 0), 0);

  const today = dayStringInTz(now, tenant.timezone);
  const exit = exitDay ?? today;
  const result = calculateExitRefund({ feeTotal, paid, startDay, endDay, exitDay: exit, today });

  return {
    enrollmentId: enrollment._id,
    sectionId: enrollment.sectionId,
    batch: cls.name,
    enrollmentStatus: enrollment.status,
    exitDay: exit,
    startDay,
    endDay,
    ...result,
    outsideWindow: !result.withinWindow,
    payments,
  };
}

/**
 * Confirm the refund: claim the enrolment (dropped) first so two requests cannot both
 * refund, refund the payments, re-record the retained part, and report what moved. A
 * failure after the claim puts the enrolment back. The caller audits `refunded`/`retained`.
 */
export async function applyExitRefund({
  tenant,
  studentId,
  exitDay,
  sectionId,
  assignmentId,
  reason,
  actorId,
  now = new Date(),
}) {
  const tenantId = tenant._id;
  const preview = await previewExitRefund({
    tenant,
    studentId,
    exitDay,
    sectionId,
    assignmentId,
    now,
  });
  if (preview.enrollmentStatus !== 'active') {
    throw new AppError('This learner has already left this batch', 409);
  }
  const plan = allocateRefund(preview.payments, preview.refundable);

  const claimed = await Enrollment.findOneAndUpdate(
    { _id: preview.enrollmentId, tenantId, status: 'active' },
    { $set: { status: 'dropped', endDate: new Date(`${preview.exitDay}T00:00:00Z`) } }
  );
  if (!claimed) throw new AppError('This learner has already left this batch', 409);

  const why = reason ?? 'Exit refund';
  const refunded = [];
  let retained = null;
  try {
    // Refund first, then re-record what is kept: a crash in between leaves the learner
    // looking under-paid (recoverable from the audit trail), never over-paid.
    for (const payment of plan.refund) {
      const done = await refundPayment({
        paymentId: payment._id,
        tenantId,
        reason: `${why} (exit ${preview.exitDay})`,
        actorId,
      });
      refunded.push(done);
    }
    if (plan.retained) {
      const source = plan.refund.find((p) => String(p._id) === String(plan.retained.fromPaymentId));
      const year = new Date(now).getFullYear();
      const seq = await getNextSequence(tenantId, `feePayment:receipt:${year}`);
      retained = await FeePayment.create({
        tenantId,
        assignmentId: source.assignmentId,
        studentId: source.studentId,
        amount: plan.retained.amount,
        paymentMethod: source.paymentMethod,
        receiptNumber: `RCP-${year}-${String(seq).padStart(5, '0')}`,
        paymentDate: source.paymentDate,
        collectedBy: source.collectedBy,
        installmentIndex: source.installmentIndex,
        notes: `Kept after exit refund of ${source.receiptNumber}`,
      });
      await applyAssignmentMutation(source.assignmentId, tenantId);
    }
  } catch (err) {
    await Enrollment.updateOne(
      { _id: preview.enrollmentId, tenantId },
      { $set: { status: 'active' }, $unset: { endDate: '' } }
    );
    throw err;
  }

  const summary = { ...preview };
  delete summary.payments;
  return { ...summary, enrollmentStatus: 'dropped', refunded, retained };
}
