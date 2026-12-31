import PDFDocument from 'pdfkit';
import { Student } from '../models/Student.js';
import { Tenant } from '../models/Tenant.js';
import { Section } from '../models/Section.js';
import { FeeAssignment } from '../models/FeeAssignment.js';
import { FeePayment } from '../models/FeePayment.js';
import { FeeStructure } from '../models/FeeStructure.js';
import { FeeDiscount } from '../models/FeeDiscount.js';
import { uploadBuffer } from './storage.service.js';
import { getNextSequence } from './counter.service.js';
import { env } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  calculateMandatoryTotal,
  calculateEffectiveTotal,
  calculateDiscountAmount,
  calculateRemainingDue,
  recomputeFeeStatus,
  discountAppliesTo,
} from '../utils/feeCalculations.js';
import { autoAssignSupported } from '../utils/feeAutoAssignScope.js';
import { buildReceiptView } from '../utils/receiptLines.js';
import { drawReceipt } from '../utils/receiptPdf.js';
import { loadReportCardLogo } from './reportCardLogo.service.js';
import { scheduleLateCharge } from '../workers/feeLateCharge.worker.js';
import { isBillingAssignment, settledSpan } from '../utils/billingCycle.js';
import { dayStringInTz, zonedMidnight } from '../utils/dayKey.js';
import { ledgersFor, ledgerTotals, loadBillingLedger } from './feePlanLedger.service.js';

const MAX_MUTATION_ATTEMPTS = 3;

// Fetch -> mutate -> recompute -> save, with retry on optimistic-concurrency
// conflicts (FeeAssignment has `optimisticConcurrency: true`). Shared by
// recordPayment, refundPayment, and applyDiscountToAssignment so all three
// derive `installments`/`status` from the same recomputeFeeStatus logic.
export async function applyAssignmentMutation(assignmentId, tenantId, extraMutate) {
  for (let attempt = 1; attempt <= MAX_MUTATION_ATTEMPTS; attempt++) {
    const assignment = await FeeAssignment.findOne({ _id: assignmentId, tenantId });
    if (!assignment) throw new AppError('FeeAssignment not found', 404);

    if (extraMutate) extraMutate(assignment);

    // A cycle plan has no fixed total, so a stored status would only be wrong: its
    // readers work the balance out from the ledger.
    if (!isBillingAssignment(assignment)) {
      const payments = await FeePayment.find({
        tenantId,
        assignmentId,
        refunded: { $ne: true },
      }).lean();
      const { installments, status } = recomputeFeeStatus({ assignment, payments });
      if (installments) assignment.installments = installments;
      if (assignment.status !== 'waived') assignment.status = status;
    }

    try {
      await assignment.save();
      return assignment;
    } catch (err) {
      if (err.name === 'VersionError' && attempt < MAX_MUTATION_ATTEMPTS) continue;
      throw err;
    }
  }
}

export async function assignFeesToStudents({
  studentIds,
  feeStructureId,
  tenantId,
  dueDateOverride,
}) {
  const structure = await FeeStructure.findOne({ _id: feeStructureId, tenantId }).lean();
  if (!structure) throw new Error('FeeStructure not found');
  // A cycle structure bills each learner from their own start date (feePlan.service.js),
  // never as one lump sum.
  if (structure.cycle) {
    throw new AppError("Put learners on a fee plan from each learner's page", 422);
  }

  const totalAmount = calculateMandatoryTotal(structure.components);
  const hasInstallments = Boolean(structure.installments?.length);
  const installmentsSnapshot = hasInstallments
    ? structure.installments.map((i) => ({
        label: i.label,
        amount: i.amount,
        dueDate: i.dueDate,
        status: 'unpaid',
        paidAmount: 0,
      }))
    : undefined;
  const dueDate =
    dueDateOverride ||
    (hasInstallments
      ? new Date(Math.max(...structure.installments.map((i) => new Date(i.dueDate).getTime())))
      : structure.dueDate);

  let created = 0;
  let skipped = 0;

  for (const studentId of studentIds) {
    const exists = await FeeAssignment.findOne({
      tenantId,
      studentId,
      feeStructureId: structure._id,
      academicYearId: structure.academicYearId,
    }).lean();

    if (exists) {
      skipped++;
      continue;
    }

    const assignment = await FeeAssignment.create({
      tenantId,
      studentId,
      feeStructureId: structure._id,
      academicYearId: structure.academicYearId,
      totalAmount,
      dueDate,
      ...(installmentsSnapshot ? { installments: installmentsSnapshot } : {}),
    });

    created++;

    if (structure.lateFeeEnabled && dueDate) {
      const delayMs =
        new Date(dueDate).getTime() + (structure.lateFeeGraceDays || 0) * 86400000 - Date.now();
      await scheduleLateCharge(assignment._id, delayMs);
    }
  }

  return { created, skipped };
}

export async function assignFeesToSection(sectionId, feeStructureId, tenantId, dueDateOverride) {
  const students = await Student.find({ tenantId, sectionId, status: 'active' }, '_id').lean();
  return assignFeesToStudents({
    studentIds: students.map((s) => s._id),
    feeStructureId,
    tenantId,
    dueDateOverride,
  });
}

export async function resolveStudentIdsForStructure(structure, tenantId) {
  if (!autoAssignSupported(structure.applicableTo, structure.classId)) return [];

  if (structure.applicableTo === 'all') {
    // Walk-ins buy through a sale, never through a structure's auto-assignment.
    const students = await Student.find(
      { tenantId, status: 'active', kind: { $ne: 'walk_in' } },
      '_id'
    ).lean();
    return students.map((s) => s._id);
  }

  const sections = await Section.find({ tenantId, classId: structure.classId }, '_id').lean();
  const students = await Student.find(
    {
      tenantId,
      sectionId: { $in: sections.map((s) => s._id) },
      status: 'active',
      kind: { $ne: 'walk_in' },
    },
    '_id'
  ).lean();
  return students.map((s) => s._id);
}

export async function recordPayment({
  assignmentId,
  amount,
  paymentMethod,
  transactionId,
  collectedBy,
  notes,
  tenantId,
  installmentIndex,
  receiptContext,
}) {
  const assignment = await FeeAssignment.findOne({ _id: assignmentId, tenantId }).lean();
  if (!assignment) throw new AppError('FeeAssignment not found', 404);
  if (assignment.status === 'waived') {
    throw new AppError('Cannot record a payment against a waived assignment', 400);
  }

  // The receipt names the organization that issued it; a cycle plan also needs the
  // centre's calendar to know what is due.
  const tenant = await Tenant.findById(
    tenantId,
    'name timezone profile settings.centre.registrationNo'
  ).lean();
  const billing = isBillingAssignment(assignment);

  let remaining;
  let ledgerBefore;
  if (billing) {
    if (installmentIndex !== undefined && installmentIndex !== null) {
      throw new AppError('A fee plan has no installments', 400);
    }
    // What is overdue plus what is left of the current cycle: paying before a cycle
    // closes is normal, it settles that cycle when it falls due.
    ledgerBefore = await loadBillingLedger({ tenant: { ...tenant, _id: tenantId }, assignment });
    remaining = ledgerBefore.payableNow;
  } else {
    const existingPayments = await FeePayment.find({
      tenantId,
      assignmentId,
      refunded: { $ne: true },
    }).lean();
    const totalPaid = existingPayments.reduce((sum, p) => sum + p.amount, 0);
    remaining = calculateRemainingDue({ assignment, totalPaid, installmentIndex });
  }
  if (amount > remaining) throw new AppError('Payment exceeds amount due', 400);

  const year = new Date().getFullYear();
  const seq = await getNextSequence(tenantId, `feePayment:receipt:${year}`);
  const receiptNumber = `RCP-${year}-${String(seq).padStart(5, '0')}`;

  const payment = await FeePayment.create({
    tenantId,
    assignmentId,
    studentId: assignment.studentId,
    amount,
    paymentMethod,
    transactionId,
    receiptNumber,
    collectedBy,
    notes,
    installmentIndex,
  });

  try {
    // NOTE: this still reads totalPaid (above) before this payment was
    // created, so two truly concurrent recordPayment calls on the same
    // assignment can each pass the overpayment check against the same
    // stale totalPaid. optimisticConcurrency + this retry loop fixes the
    // lost-update on installments/status, not this check-then-act race —
    // closing that fully needs a transaction, out of scope here.
    await applyAssignmentMutation(assignmentId, tenantId);
  } catch (err) {
    // Don't leave an orphaned payment behind if the assignment side
    // permanently fails after retrying — a client retry on 409 must be
    // safe, i.e. must not find a payment that was silently double-recorded.
    await FeePayment.deleteOne({ _id: payment._id, tenantId });
    if (err.name === 'VersionError') {
      throw new AppError('Concurrent payment conflict — please retry', 409);
    }
    throw err;
  }

  const student = await Student.findOne({ _id: assignment.studentId, tenantId }).lean();
  // A sale passes the plan it sold; a cycle plan names its structure and the cycles
  // this payment settled; anything else falls back to the assignment's own coverage.
  const billingContext = billing
    ? await billingReceiptContext({ tenant, tenantId, assignment, ledgerBefore })
    : {};
  const receiptPdfKey = await generateReceiptPdf({
    payment,
    student,
    receiptNumber,
    amount,
    paymentMethod,
    tenantId,
    receiptContext: {
      tenantName: tenant?.name,
      profile: tenant?.profile,
      logo: await loadReportCardLogo(tenant?.profile?.logoKey),
      timezone: tenant?.timezone,
      registrationNo: tenant?.settings?.centre?.registrationNo,
      coversFrom: assignment.coversFrom,
      coversTo: assignment.coversTo,
      ...billingContext,
      ...receiptContext,
    },
  });

  await FeePayment.findOneAndUpdate({ _id: payment._id, tenantId }, { $set: { receiptPdfKey } });
  payment.receiptPdfKey = receiptPdfKey;

  return payment;
}

// The structure the learner is on now, and the span of cycles that took money from
// this payment (none when it only adds credit).
async function billingReceiptContext({ tenant, tenantId, assignment, ledgerBefore }) {
  const structure = await FeeStructure.findOne(
    { _id: assignment.feeStructureId, tenantId },
    'name'
  ).lean();
  // The payment is stored by now, so this ledger already includes it.
  const ledgerAfter = await loadBillingLedger({ tenant: { ...tenant, _id: tenantId }, assignment });
  const span = settledSpan(ledgerBefore, ledgerAfter);
  if (!span) return { planName: structure?.name };
  const timezone = tenant?.timezone;
  return {
    planName: structure?.name,
    coversFrom: zonedMidnight(span.start, timezone),
    coversTo: new Date(zonedMidnight(span.end, timezone) - 1),
  };
}

async function generateReceiptPdf({
  payment,
  student,
  receiptNumber,
  amount,
  paymentMethod,
  tenantId,
  receiptContext = {},
}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks = [];

    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', async () => {
      const buffer = Buffer.concat(chunks);
      const key = `fees/${tenantId}/receipts/${receiptNumber}.pdf`;
      try {
        await uploadBuffer(key, buffer, 'application/pdf');
        resolve(key);
      } catch (err) {
        reject(err);
      }
    });
    doc.on('error', reject);

    const view = buildReceiptView({
      tenantName: receiptContext.tenantName,
      profile: receiptContext.profile,
      receiptNumber,
      paymentDate: payment.paymentDate || new Date(),
      student,
      amount,
      paymentMethod,
      transactionId: payment.transactionId,
      planName: receiptContext.planName,
      coversFrom: receiptContext.coversFrom,
      coversTo: receiptContext.coversTo,
      timezone: receiptContext.timezone,
      registrationNo: receiptContext.registrationNo,
    });

    drawReceipt(doc, view, receiptContext.logo);
    doc.end();
  });
}

export async function initiateOnlinePayment(assignmentId, tenantId) {
  const assignment = await FeeAssignment.findOne({ _id: assignmentId, tenantId }).lean();
  if (!assignment) throw new AppError('FeeAssignment not found', 404);

  let outstanding;
  if (isBillingAssignment(assignment)) {
    const tenant = await Tenant.findById(tenantId, 'timezone').lean();
    outstanding = (await loadBillingLedger({ tenant: { ...tenant, _id: tenantId }, assignment }))
      .payableNow;
  } else {
    const payments = await FeePayment.find({
      tenantId,
      assignmentId,
      refunded: { $ne: true },
    }).lean();
    const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);
    outstanding = calculateEffectiveTotal(assignment) - totalPaid;
  }

  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return {
      orderId: 'mock_order',
      amount: Math.round(outstanding * 100),
      currency: 'INR',
      mock: true,
    };
  }

  const Razorpay = (await import('razorpay')).default;
  const razorpay = new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  });

  const order = await razorpay.orders.create({
    amount: Math.round(outstanding * 100),
    currency: 'INR',
    receipt: assignmentId.toString(),
  });

  return {
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    key: env.RAZORPAY_KEY_ID,
  };
}

export async function applyDiscountToAssignment({ assignmentId, discountId, tenantId }) {
  const discount = await FeeDiscount.findOne({ _id: discountId, tenantId }).lean();
  if (!discount) throw new AppError('FeeDiscount not found', 404);

  const assignment = await FeeAssignment.findOne({ _id: assignmentId, tenantId }).lean();
  if (!assignment) throw new AppError('FeeAssignment not found', 404);
  // A fee plan takes only the learner's standing discount, applied to every cycle.
  if (isBillingAssignment(assignment)) {
    throw new AppError("A fee plan takes only the learner's standing discount", 422);
  }
  if (assignment.status === 'paid' || assignment.status === 'waived') {
    throw new AppError(`Cannot apply a discount to a ${assignment.status} assignment`, 400);
  }

  let studentClassId;
  if (discount.applicableTo === 'class') {
    const student = await Student.findOne({ _id: assignment.studentId, tenantId }).lean();
    const section = student?.sectionId
      ? await Section.findOne({ _id: student.sectionId, tenantId }).lean()
      : null;
    studentClassId = section?.classId;
  }

  if (!discountAppliesTo({ discount, assignment, studentClassId })) {
    throw new AppError('Discount is not applicable to this assignment', 400);
  }

  const discountAmount = calculateDiscountAmount({
    type: discount.type,
    value: discount.value,
    baseAmount: assignment.totalAmount,
  });

  return applyAssignmentMutation(assignmentId, tenantId, (doc) => {
    doc.discountAmount = discountAmount;
    doc.discountReason = discount.name;
  });
}

export async function refundPayment({ paymentId, tenantId, reason, actorId }) {
  const payment = await FeePayment.findOne({ _id: paymentId, tenantId });
  if (!payment) throw new AppError('FeePayment not found', 404);
  if (payment.refunded) throw new AppError('Payment has already been refunded', 400);

  payment.refunded = true;
  payment.refundedAt = new Date();
  payment.refundedBy = actorId;
  payment.refundReason = reason;
  await payment.save();

  // NOTE: internal ledger reversal only — does not call Razorpay's refund
  // API. If the original payment was collected online, moving money back
  // to the payer is a manual/out-of-band process.
  await applyAssignmentMutation(payment.assignmentId, tenantId);

  return payment;
}

// What each assignment has been paid so far (refunds excluded) and what is still
// owed, so a client never has to work out a balance from the assignment alone. A
// study-center fee plan has no fixed total: what it owes is what is overdue on its
// ledger, and its row carries the ledger's balances as `ledger` (plus every cycle
// when `cycles` is asked for: a learner's own view, not a tenant-wide list).
export async function withBalances(tenantId, assignments, { cycles = false } = {}) {
  if (assignments.length === 0) return assignments;
  const paid = await FeePayment.aggregate([
    {
      $match: {
        tenantId,
        assignmentId: { $in: assignments.map((a) => a._id) },
        refunded: { $ne: true },
      },
    },
    { $group: { _id: '$assignmentId', total: { $sum: '$amount' } } },
  ]);
  const paidById = new Map(paid.map((p) => [String(p._id), p.total]));
  const ledgers = await ledgersFor({ tenantId, assignments, paidById });
  return assignments.map((a) => {
    const paidAmount = paidById.get(String(a._id)) ?? 0;
    const ledger = ledgers.get(String(a._id));
    if (ledger) {
      const shown = cycles
        ? { ...ledgerTotals(ledger), cycles: ledger.cycles }
        : ledgerTotals(ledger);
      return { ...a, paidAmount, balanceDue: ledger.overdue, ledger: shown };
    }
    const balanceDue =
      a.status === 'waived' ? 0 : Math.max(calculateEffectiveTotal(a) - paidAmount, 0);
    return { ...a, paidAmount, balanceDue };
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

// Everyone who owes past a due day. A one-off fee is overdue when its own `dueDate` has
// passed and it is still unpaid or partial. A cycle plan has no `dueDate` and its stored
// status is not authoritative (TICKET-008), so it is overdue when its computed ledger has
// a closed cycle left to pay: its row carries `kind: 'plan'`, `balanceDue` = what is
// overdue and `dueDate` = the due day of the oldest overdue cycle.
export async function getDefaulters(tenantId, academicYearId) {
  const today = new Date();
  const scope = { tenantId };
  if (academicYearId) scope.academicYearId = academicYearId;
  const populate = (query) =>
    query
      .populate('studentId', 'firstName lastName admissionNo sectionId')
      .populate('feeStructureId', 'name')
      .lean();

  const [oneOffs, plans, tenant] = await Promise.all([
    populate(
      FeeAssignment.find({
        ...scope,
        status: { $in: ['unpaid', 'partial'] },
        dueDate: { $lt: today },
      })
    ),
    populate(
      FeeAssignment.find({ ...scope, billing: { $exists: true }, status: { $ne: 'waived' } })
    ),
    Tenant.findById(tenantId, 'timezone').lean(),
  ]);

  const oneOffRows = (await withBalances(tenantId, oneOffs)).map((a) => ({
    ...a,
    daysOverdue: Math.floor((today - new Date(a.dueDate)) / DAY_MS),
    overdueInstallments: (a.installments || []).filter(
      (i) => i.status !== 'paid' && new Date(i.dueDate) < today
    ).length,
  }));

  const todayDay = dayStringInTz(today, tenant?.timezone);
  const planRows = (await withBalances(tenantId, plans))
    .filter((a) => a.ledger?.overdue > 0 && a.ledger.nextDue)
    .map((a) => ({
      ...a,
      kind: 'plan',
      dueDate: new Date(`${a.ledger.nextDue.dueOn}T00:00:00Z`),
      daysOverdue: dayNumber(todayDay) - dayNumber(a.ledger.nextDue.dueOn),
      overdueInstallments: 0,
      installments: [],
    }));

  return [...oneOffRows, ...planRows];
}
