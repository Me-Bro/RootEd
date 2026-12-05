import mongoose from 'mongoose';
import { Student } from '../models/Student.js';
import { ExitRefund } from '../models/ExitRefund.js';
import { Section } from '../models/Section.js';
import { Class } from '../models/Class.js';
import { Enrollment } from '../models/Enrollment.js';
import { FeeAssignment } from '../models/FeeAssignment.js';
import { FeePayment } from '../models/FeePayment.js';
import { AppError } from '../middleware/errorHandler.js';
import { dayStringInTz, utcDayString as dayOf } from '../utils/dayKey.js';
import { calculateExitRefund, allocateRefund } from '../utils/refundCalc.js';
import { applyAssignmentMutation, refundPayment } from './fee.service.js';
import { getNextSequence } from './counter.service.js';
import { logger } from '../utils/logger.js';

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

const restoreEnrollment = (tenantId, enrollmentId) =>
  Enrollment.updateOne(
    { _id: enrollmentId, tenantId },
    { $set: { status: 'active' }, $unset: { endDate: '' } }
  );

const isDuplicateKey = (err) => err?.code === 11000;

/**
 * The open plan of a learner's exit refund, if a previous confirm part-failed. The enrolment
 * is already `dropped` then, so the normal preview would refuse; the retry resumes this plan.
 */
export const findPendingExitRefund = (tenantId, studentId) =>
  ExitRefund.findOne({ tenantId, studentId, status: 'pending' });

// Every step is safe to repeat: a refunded payment is skipped, the retained payment has its
// _id fixed in the plan (a repeat hits the duplicate key), and closing the plan is a $set.
async function runPlan(intent, now) {
  const tenantId = intent.tenantId;
  const why = intent.reason ?? 'Exit refund';
  const refunded = [];
  for (const paymentId of intent.plan.refundPaymentIds) {
    const payment = await FeePayment.findOne({ _id: paymentId, tenantId });
    if (payment?.refunded) {
      refunded.push(payment);
      continue;
    }
    refunded.push(
      await refundPayment({
        paymentId,
        tenantId,
        reason: `${why} (exit ${intent.exitDay})`,
        actorId: intent.actorId,
      })
    );
  }

  let retained = null;
  const keep = intent.plan.retained;
  if (keep) {
    retained = await FeePayment.findOne({ _id: keep.paymentId, tenantId });
    if (!retained) {
      const source = await FeePayment.findOne({ _id: keep.fromPaymentId, tenantId });
      const year = new Date(now).getFullYear();
      const seq = await getNextSequence(tenantId, `feePayment:receipt:${year}`);
      try {
        retained = await FeePayment.create({
          _id: keep.paymentId,
          tenantId,
          assignmentId: source.assignmentId,
          studentId: source.studentId,
          amount: keep.amount,
          paymentMethod: source.paymentMethod,
          receiptNumber: `RCP-${year}-${String(seq).padStart(5, '0')}`,
          paymentDate: source.paymentDate,
          collectedBy: source.collectedBy,
          installmentIndex: source.installmentIndex,
          notes: `Kept after exit refund of ${source.receiptNumber}`,
        });
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        retained = await FeePayment.findOne({ _id: keep.paymentId, tenantId });
      }
    }
    await applyAssignmentMutation(retained.assignmentId, tenantId);
  }

  await ExitRefund.updateOne({ _id: intent._id, tenantId }, { $set: { status: 'done' } });
  return { refunded, retained };
}

/**
 * Confirm the refund. The plan (which payments are refunded, what is kept) is stored first,
 * with the enrolment claimed as `dropped`, so two requests cannot both refund and a retry
 * finishes the same plan instead of recomputing from a smaller paid amount.
 *
 * A failure before any payment moved undoes the claim (the enrolment is active again, no plan).
 * A failure after money moved leaves the plan `pending` and the enrolment `dropped`: money is
 * never rolled back, the next confirm for the learner resumes. The caller audits
 * `refunded`/`retained`.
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

  let intent = await findPendingExitRefund(tenantId, studentId);
  let claimedHere = false;
  if (!intent) {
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
    claimedHere = true;

    try {
      intent = await ExitRefund.create({
        tenantId,
        enrollmentId: preview.enrollmentId,
        studentId,
        exitDay: preview.exitDay,
        reason: reason ?? 'Exit refund',
        actorId,
        summary: { ...preview, payments: undefined },
        plan: {
          refundPaymentIds: plan.refund.map((p) => p._id),
          retained: plan.retained
            ? {
                fromPaymentId: plan.retained.fromPaymentId,
                amount: plan.retained.amount,
                paymentId: new mongoose.Types.ObjectId(),
              }
            : undefined,
        },
      });
    } catch (err) {
      await restoreEnrollment(tenantId, preview.enrollmentId);
      throw isDuplicateKey(err)
        ? new AppError('This learner has already left this batch', 409)
        : err;
    }
  }

  let done;
  try {
    done = await runPlan(intent, now);
  } catch (err) {
    const moved = await FeePayment.countDocuments({
      tenantId,
      _id: { $in: intent.plan.refundPaymentIds },
      refunded: true,
    });
    const keptRecorded = intent.plan.retained
      ? await FeePayment.exists({ _id: intent.plan.retained.paymentId, tenantId })
      : null;
    if (moved === 0 && !keptRecorded) {
      await ExitRefund.deleteOne({ _id: intent._id, tenantId });
      await restoreEnrollment(tenantId, intent.enrollmentId);
      throw err;
    }
    logger.error({ err, tenantId, studentId }, 'Exit refund part-failed; a retry will finish it');
    throw new AppError(
      'The refund was partly applied. Confirm it again to finish; nothing will be refunded twice.',
      502
    );
  }

  return {
    ...intent.summary,
    enrollmentId: intent.enrollmentId,
    exitDay: intent.exitDay,
    enrollmentStatus: 'dropped',
    refunded: done.refunded,
    retained: done.retained,
    resumed: !claimedHere,
  };
}
