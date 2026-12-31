import crypto from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { authenticate } from '../middleware/authenticate.js';
import { requirePermission, userHasPermission } from '../middleware/requirePermission.js';
import { requireSeatsOrg } from '../middleware/requireSeatsOrg.js';
import { requireCycleBilling } from '../middleware/requireCycleBilling.js';
import { requireFeeLedgerOrg } from '../middleware/requireFeeLedgerOrg.js';
import { requireCoachingOrg, requireFeature } from '../middleware/requireCoachingOrg.js';
import { validate } from '../middleware/validate.js';
import { AppError } from '../middleware/errorHandler.js';
import { FeeStructure } from '../models/FeeStructure.js';
import { FeeAssignment } from '../models/FeeAssignment.js';
import { FeePayment } from '../models/FeePayment.js';
import { FeeDiscount } from '../models/FeeDiscount.js';
import { Student } from '../models/Student.js';
import {
  assignFeesToSection,
  assignFeesToStudents,
  resolveStudentIdsForStructure,
  recordPayment,
  getDefaulters,
  withBalances,
  initiateOnlinePayment,
  applyDiscountToAssignment,
  refundPayment,
} from '../services/fee.service.js';
import { sellPlan, voidSale } from '../services/sale.service.js';
import {
  previewExitRefund,
  applyExitRefund,
  findPendingExitRefund,
} from '../services/exitRefund.service.js';
import {
  addOneOff,
  findAssignableStructure,
  findBillableLearner,
  pauseBilling,
  removeOneOff,
  resumeBilling,
  setCyclePlan,
  startBatchPlans,
} from '../services/feePlan.service.js';
import { isBillingAssignment, dayStringOf } from '../utils/billingCycle.js';
import { ledgersFor } from '../services/feePlanLedger.service.js';
import { entitlementFor } from '../services/entitlement.service.js';
import { dayPassSales, expiringPlans } from '../services/studyReports.service.js';
import {
  financeOverview,
  monthlyCollection,
  pendingFees,
  resolveMonth,
} from '../services/centreFinance.service.js';
import { resolveCentreSettings } from '../utils/centreSettings.js';
import { canApplyAdHocDiscount } from '../utils/discountPolicy.js';
import { summarizeFeeCollection } from '../utils/feeCollectionSummary.js';
import { getSignedUrl } from '../services/storage.service.js';
import { env } from '../config/env.js';
import { auditLog } from '../services/audit.service.js';
import {
  scaleComponents,
  calculateEffectiveTotal,
  canWaiveAssignment,
} from '../utils/feeCalculations.js';
import { changesPrice } from '../utils/priceFreeze.js';
import { parseFeeStructureImportRow } from '../utils/feeImportParser.js';
import {
  createFeeStructureSchema,
  updateFeeStructureSchema,
  assignFeeStructureSchema,
  setStudentFeeStructureSchema,
  startBatchPlansSchema,
  pauseBillingSchema,
  resumeBillingSchema,
  cloneFeeStructureSchema,
  createFeeDiscountSchema,
  recordFeePaymentSchema,
  applyFeeDiscountSchema,
  waiveFeeAssignmentSchema,
  refundFeePaymentSchema,
  saleSchema,
  voidSaleSchema,
  exitRefundQuerySchema,
  exitRefundSchema,
  entitlementQuerySchema,
  dayRangeQuerySchema,
  financeMonthQuerySchema,
  pendingFeesQuerySchema,
  expiringQuerySchema,
} from '@rooted/shared/schemas';
import { hasSeats, hasCycleBilling, hasFeature } from '@rooted/shared/utils';

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

router.use(authenticate);

// Who may apply a catalog discount depends on the tenant's discountPolicy (owner,
// desk or staff). A school keeps today's rule (staff = fees:write) by default.
async function mayApplyDiscount(req) {
  const [admin, feesWrite, feesCollect] = await Promise.all([
    userHasPermission(req, 'tenant:admin'),
    userHasPermission(req, 'fees:write'),
    userHasPermission(req, 'fees:collect'),
  ]);
  return canApplyAdHocDiscount(resolveCentreSettings(req.tenant).discountPolicy, {
    admin,
    feesWrite,
    feesCollect,
  });
}

async function requireDiscountRight(req, _res, next) {
  try {
    if (await mayApplyDiscount(req)) return next();
    next(new AppError('You are not allowed to apply a discount', 403));
  } catch (err) {
    next(err);
  }
}

router.post(
  '/structures',
  requirePermission('fees:write'),
  validate(createFeeStructureSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { name, academicYearId } = req.body;
      if (req.body.plan && !hasSeats(req.tenant.orgType)) {
        return res.status(400).json({ error: 'Plans are only available for study centers' });
      }
      if (req.body.cycle && !hasCycleBilling(req.tenant)) {
        return res
          .status(400)
          .json({ error: 'Billing cycles are only available for study centers' });
      }

      const existing = await FeeStructure.findOne({ tenantId, name, academicYearId });
      if (existing) {
        return res
          .status(409)
          .json({ error: 'A fee structure with this name already exists for this academic year' });
      }

      // Study centers assign a structure per learner (from the student form), never
      // to the roster: the stored scope is always 'student' there.
      // A cycle structure is per learner everywhere (the schema already forces it).
      const seats = hasSeats(req.tenant.orgType);
      const perLearner = seats || Boolean(req.body.cycle);
      const structure = await FeeStructure.create({
        tenantId,
        ...req.body,
        ...(perLearner ? { applicableTo: 'student' } : {}),
      });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeStructure.create',
        target: { model: 'FeeStructure', id: structure._id },
        after: structure.toObject(),
        ip: req.ip,
      });

      let autoAssign = { created: 0, skipped: 0 };
      if (!perLearner && (structure.applicableTo === 'all' || structure.applicableTo === 'class')) {
        const studentIds = await resolveStudentIdsForStructure(structure, tenantId);
        autoAssign = await assignFeesToStudents({
          studentIds,
          feeStructureId: structure._id,
          tenantId,
        });
      }

      res.status(201).json({ ...structure.toObject(), autoAssign });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/structures/:id',
  requirePermission('fees:write'),
  validate(updateFeeStructureSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const before = await FeeStructure.findOne({ _id: req.params.id, tenantId }).lean();
      if (!before) return res.status(404).json({ error: 'Not found' });

      const { override, overrideReason, ...update } = req.body;

      // Coaching profile: a price that already has assignments is frozen (MoE guideline:
      // no mid-course fee increase). A new structure is the way to change a price; the
      // owner may override with a reason, which is audited.
      let overridden = false;
      if (hasFeature(req.tenant, 'priceFreeze') && changesPrice(before, update)) {
        const assigned = await FeeAssignment.exists({ tenantId, feeStructureId: before._id });
        if (assigned) {
          if (!override) {
            return res.status(409).json({
              error:
                'This fee has already been assigned to learners. Under the coaching guidelines a fee is not changed mid-course: create a new fee structure instead.',
              code: 'PRICE_FROZEN',
            });
          }
          if (!(await userHasPermission(req, 'tenant:admin'))) {
            return res.status(403).json({ error: 'Only the owner may override the price freeze' });
          }
          if (!overrideReason) {
            return res.status(400).json({ error: 'A reason is required to override the freeze' });
          }
          overridden = true;
        }
      }
      if (update.plan) {
        if (!hasSeats(req.tenant.orgType)) {
          return res.status(400).json({ error: 'Plans are only available for study centers' });
        }
        // Same rules as create: a plan is per-learner and has no installments.
        update.applicableTo = 'student';
        if ((update.installments ?? before.installments)?.length) {
          return res.status(400).json({ error: 'A plan has no installments' });
        }
      }
      // Same rules as create for a billing cycle: study centers only, per learner, and
      // never together with a plan or installments.
      const cycle = update.cycle ?? before.cycle;
      if (update.cycle && !hasCycleBilling(req.tenant)) {
        return res
          .status(400)
          .json({ error: 'Billing cycles are only available for study centers' });
      }
      if (cycle && (update.plan ?? before.plan)?.kind) {
        return res.status(400).json({ error: 'A billing cycle cannot be combined with a plan' });
      }
      if (cycle && (update.installments ?? before.installments)?.length) {
        return res.status(400).json({ error: 'A billing cycle has no installments' });
      }
      if (update.cycle) update.applicableTo = 'student';

      const doc = await FeeStructure.findOneAndUpdate(
        { _id: req.params.id, tenantId },
        { $set: update },
        { new: true }
      );

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: overridden ? 'feeStructure.priceOverride' : 'feeStructure.update',
        target: { model: 'FeeStructure', id: doc._id },
        before,
        // AuditLog has no reason column: the owner's reason travels in `after`.
        after: overridden ? { ...doc.toObject(), overrideReason } : doc.toObject(),
        ip: req.ip,
      });

      res.json(doc);
    } catch (err) {
      next(err);
    }
  }
);

async function setStructureActive(req, res, next, isActive) {
  try {
    const tenantId = req.tenant._id;
    const doc = await FeeStructure.findOneAndUpdate(
      { _id: req.params.id, tenantId },
      { $set: { isActive } },
      { new: true }
    );
    if (!doc) return res.status(404).json({ error: 'Not found' });

    await auditLog({
      actorId: req.user.sub,
      tenantId: tenantId.toString(),
      action: isActive ? 'feeStructure.activate' : 'feeStructure.deactivate',
      target: { model: 'FeeStructure', id: doc._id },
      after: doc.toObject(),
      ip: req.ip,
    });

    res.json(doc);
  } catch (err) {
    next(err);
  }
}
router.patch('/structures/:id/activate', requirePermission('fees:write'), (req, res, next) =>
  setStructureActive(req, res, next, true)
);
router.patch('/structures/:id/deactivate', requirePermission('fees:write'), (req, res, next) =>
  setStructureActive(req, res, next, false)
);

router.post(
  '/structures/:id/clone',
  requirePermission('fees:write'),
  validate(cloneFeeStructureSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { targetAcademicYearId, amountAdjustmentPercent } = req.body;

      const source = await FeeStructure.findOne({ _id: req.params.id, tenantId }).lean();
      if (!source) return res.status(404).json({ error: 'Not found' });

      const existing = await FeeStructure.findOne({
        tenantId,
        name: source.name,
        academicYearId: targetAcademicYearId,
      });
      if (existing) {
        return res
          .status(409)
          .json({ error: 'A fee structure with this name already exists for this academic year' });
      }

      const scaledComponents = scaleComponents(source.components, amountAdjustmentPercent);
      const scaledInstallments = scaleComponents(
        source.installments || [],
        amountAdjustmentPercent
      );

      const clone = await FeeStructure.create({
        tenantId,
        name: source.name,
        academicYearId: targetAcademicYearId,
        components: scaledComponents,
        ...(scaledInstallments.length ? { installments: scaledInstallments } : {}),
        applicableTo: source.applicableTo,
        classId: source.classId,
        dueDate: source.dueDate,
        lateFeeEnabled: source.lateFeeEnabled,
        lateFeeType: source.lateFeeType,
        lateFeeValue: source.lateFeeValue,
        lateFeeGraceDays: source.lateFeeGraceDays,
      });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeStructure.clone',
        target: { model: 'FeeStructure', id: clone._id },
        after: clone.toObject(),
        ip: req.ip,
      });

      res.status(201).json(clone);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/structures/import',
  requirePermission('fees:write'),
  upload.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

      const records = parse(req.file.buffer, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
      });
      const tenantId = req.tenant._id;
      let saved = 0;
      const errors = [];

      for (const row of records) {
        try {
          const validated = createFeeStructureSchema.parse(parseFeeStructureImportRow(row));

          const existing = await FeeStructure.findOne({
            tenantId,
            name: validated.name,
            academicYearId: validated.academicYearId,
          });
          if (existing) {
            errors.push({ row, reason: 'Duplicate name+academicYearId' });
            continue;
          }

          await FeeStructure.create({ tenantId, ...validated });
          saved++;
        } catch (rowErr) {
          errors.push({ row, reason: rowErr.message });
        }
      }

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeStructure.import',
        target: { model: 'FeeStructure', id: null },
        after: { saved, errors: errors.length },
        ip: req.ip,
      });

      res.json({ saved, errors });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/structures', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.yearId) filter.academicYearId = req.query.yearId;

    const structures = await FeeStructure.find(filter)
      .populate('academicYearId', 'name')
      .populate('classId', 'name')
      .lean();

    res.json(structures);
  } catch (err) {
    next(err);
  }
});

router.get('/structures/:id/summary', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const structure = await FeeStructure.findOne({ _id: req.params.id, tenantId }).lean();
    if (!structure) return res.status(404).json({ error: 'Not found' });

    const assignments = await FeeAssignment.find({
      tenantId,
      feeStructureId: structure._id,
    }).lean();
    const assignmentIds = assignments.map((a) => a._id);

    const paymentAgg = await FeePayment.aggregate([
      { $match: { tenantId, assignmentId: { $in: assignmentIds }, refunded: { $ne: true } } },
      { $group: { _id: null, collectedAmount: { $sum: '$amount' } } },
    ]);
    const collectedAmount = paymentAgg[0]?.collectedAmount || 0;
    const totalOwed = assignments.reduce((sum, a) => sum + calculateEffectiveTotal(a), 0);

    res.json({
      assignedCount: assignments.length,
      collectedAmount,
      outstandingAmount: totalOwed - collectedAmount,
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/structures/:id/assign',
  requirePermission('fees:write'),
  validate(assignFeeStructureSchema),
  async (req, res, next) => {
    try {
      if (hasSeats(req.tenant.orgType)) {
        return res
          .status(400)
          .json({ error: 'Study centers assign a fee structure from the student form' });
      }
      const { sectionId, dueDate } = req.body;
      const result = await assignFeesToSection(sectionId, req.params.id, req.tenant._id, dueDate);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// Tuition profile (TICKET-013): start a cycle plan for every active learner of a batch
// that has none. Learners who already have a plan are skipped, so a repeat is harmless.
router.post(
  '/structures/:id/start-plans',
  requireCoachingOrg,
  requireFeature('cycleBilling', 'Monthly plans belong to the tuition profile'),
  requirePermission('fees:write'),
  validate(startBatchPlansSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const structure = await findAssignableStructure(tenantId, req.params.id);
      if (!structure) return res.status(404).json({ error: 'Fee structure not found' });

      const { classId, startDate } = req.body;
      const result = await startBatchPlans({
        tenant: req.tenant,
        structure,
        classId,
        startDay: startDate,
      });
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeStructure.startPlans',
        target: { model: 'FeeStructure', id: structure._id },
        after: {
          classId,
          startDate: startDate ?? null,
          created: result.created,
          skipped: result.skipped,
          failed: result.failed.length,
        },
        ip: req.ip,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

router.get('/assignments', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.studentId) filter.studentId = req.query.studentId;
    if (req.query.yearId) filter.academicYearId = req.query.yearId;
    if (req.query.status) filter.status = req.query.status;
    // Study centers: only monthly/weekly plans (the dashboard setup checklist asks whether
    // any member is on one). `limit` is applied only when passed, so existing callers still
    // get every row.
    if (req.query.hasPlan === 'true') filter.billing = { $exists: true };
    const limit = Number.parseInt(req.query.limit, 10);

    const query = FeeAssignment.find(filter);
    if (Number.isFinite(limit)) query.limit(Math.min(Math.max(limit, 1), 100));
    const assignments = await query
      .populate('studentId', 'firstName lastName admissionNo')
      .populate('feeStructureId', 'name components')
      .populate('academicYearId', 'name')
      .lean();

    res.json(await withBalances(req.tenant._id, assignments));
  } catch (err) {
    next(err);
  }
});

// Study and tuition centers: put a learner on a fee structure. A structure with a billing
// cycle sets (or changes) the learner's one fee plan from `startDate` (default today); any
// other structure is a one-off fee added alongside it. Plans sold at the desk are not
// assignable here.
router.put(
  '/students/:studentId/structure',
  requireCycleBilling,
  requirePermission('fees:write'),
  validate(setStudentFeeStructureSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { studentId } = req.params;
      const { feeStructureId, startDate } = req.body;

      await findBillableLearner(tenantId, studentId);
      const structure = await findAssignableStructure(tenantId, feeStructureId);
      if (!structure) return res.status(404).json({ error: 'Fee structure not found' });

      if (!structure.cycle) {
        const result = await addOneOff({ tenantId, studentId, structure });
        if (result.created) {
          await auditLog({
            actorId: req.user.sub,
            tenantId: tenantId.toString(),
            action: 'student.feeStructure.add',
            target: { model: 'Student', id: studentId },
            after: { feeStructureId: structure._id },
            ip: req.ip,
          });
        }
        return res.json({ kind: 'one_off', ...result });
      }

      const before = await FeeAssignment.findOne(
        { tenantId, studentId, billing: { $exists: true } },
        'billing feeStructureId'
      ).lean();
      const { result, assignment } = await setCyclePlan({
        tenant: req.tenant,
        studentId,
        structure,
        startDay: startDate,
      });
      if (result !== 'unchanged') {
        await auditLog({
          actorId: req.user.sub,
          tenantId: tenantId.toString(),
          action: 'student.feePlan.set',
          target: { model: 'FeeAssignment', id: assignment._id },
          studentId,
          before: before ? { billing: before.billing } : undefined,
          after: { billing: assignment.toObject().billing },
          ip: req.ip,
        });
      }
      res.status(result === 'created' ? 201 : 200).json({
        kind: 'plan',
        result,
        assignmentId: assignment._id,
        billing: assignment.toObject().billing,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Cycle billing (study and tuition centers): a learner's fee plan and its ledger, computed now. Days are the
// centre's calendar days (YYYY-MM-DD); `to` and `endedOn` are the first day not
// billed. `{ plan: null }` when the learner has no plan.
router.get(
  '/students/:studentId/billing',
  requireCycleBilling,
  requirePermission('fees:read'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const assignment = await FeeAssignment.findOne({
        tenantId,
        studentId: req.params.studentId,
        billing: { $exists: true },
      }).lean();
      if (!assignment) return res.json({ plan: null });

      const { segments, pauses, endedOn } = assignment.billing;
      const [ledgers, structures] = await Promise.all([
        ledgersFor({ tenant: req.tenant, assignments: [assignment] }),
        FeeStructure.find(
          { tenantId, _id: { $in: segments.map((s) => s.feeStructureId) } },
          'name'
        ).lean(),
      ]);
      const names = new Map(structures.map((s) => [String(s._id), s.name]));
      const day = (d) => (d ? dayStringOf(d) : null);

      res.json({
        plan: {
          assignmentId: assignment._id,
          feeStructureId: assignment.feeStructureId,
          name: names.get(String(assignment.feeStructureId)) ?? null,
          cycle: segments[segments.length - 1].cycle,
          segments: segments.map((s) => ({
            feeStructureId: s.feeStructureId,
            name: names.get(String(s.feeStructureId)) ?? null,
            cycle: s.cycle,
            amount: s.amount,
            from: day(s.from),
            to: day(s.to),
          })),
          pauses: pauses.map((p) => ({ from: day(p.from), to: day(p.to) })),
          endedOn: day(endedOn),
          ...ledgers.get(String(assignment._id)),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// Cycle billing, owner only: pause a learner's billing from a day (today or earlier).
// Paused days are not billed and the learner's seats are freed for others.
router.post(
  '/students/:studentId/pause',
  requireCycleBilling,
  requirePermission('tenant:admin'),
  validate(pauseBillingSchema),
  async (req, res, next) => {
    try {
      const { assignment, seatsReleased, seatError } = await pauseBilling({
        tenant: req.tenant,
        studentId: req.params.studentId,
        onDay: req.body.on,
      });
      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: 'student.feePlan.pause',
        target: { model: 'FeeAssignment', id: assignment._id },
        studentId: req.params.studentId,
        after: { on: req.body.on, seatsReleased },
        ip: req.ip,
      });
      res.json({ billing: assignment.toObject().billing, seatsReleased, seatError });
    } catch (err) {
      next(err);
    }
  }
);

// Cycle billing, owner only: resume a paused learner's billing from a day, optionally
// giving them a seat in a shift again.
router.post(
  '/students/:studentId/resume',
  requireCycleBilling,
  requirePermission('tenant:admin'),
  validate(resumeBillingSchema),
  async (req, res, next) => {
    try {
      const { assignment, seat, seatError } = await resumeBilling({
        tenant: req.tenant,
        studentId: req.params.studentId,
        onDay: req.body.on,
        seatId: req.body.seatId,
        sectionId: req.body.sectionId,
      });
      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: 'student.feePlan.resume',
        target: { model: 'FeeAssignment', id: assignment._id },
        studentId: req.params.studentId,
        after: { on: req.body.on, seatId: seat?.seatId, sectionId: seat?.sectionId },
        ip: req.ip,
      });
      res.json({ billing: assignment.toObject().billing, seat, seatError });
    } catch (err) {
      next(err);
    }
  }
);

// Cycle billing: remove a one-off fee from a learner while nothing is paid against it.
router.delete(
  '/students/:studentId/assignments/:id',
  requireCycleBilling,
  requirePermission('fees:write'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const removed = await removeOneOff({
        tenantId,
        studentId: req.params.studentId,
        assignmentId: req.params.id,
      });
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'student.feeStructure.remove',
        target: { model: 'FeeAssignment', id: removed._id },
        before: removed,
        ip: req.ip,
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/assignments/:id/discount',
  requireDiscountRight,
  validate(applyFeeDiscountSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const before = await FeeAssignment.findOne({ _id: req.params.id, tenantId }).lean();
      if (!before) return res.status(404).json({ error: 'Not found' });

      const doc = await applyDiscountToAssignment({
        assignmentId: req.params.id,
        discountId: req.body.discountId,
        tenantId,
      });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeAssignment.applyDiscount',
        target: { model: 'FeeAssignment', id: doc._id },
        before,
        after: doc.toObject(),
        ip: req.ip,
      });

      res.json(doc);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/assignments/:id/waive',
  requirePermission('tenant:admin'),
  validate(waiveFeeAssignmentSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const doc = await FeeAssignment.findOne({ _id: req.params.id, tenantId });
      if (!doc) return res.status(404).json({ error: 'Not found' });
      if (isBillingAssignment(doc)) {
        return res.status(422).json({ error: 'A fee plan cannot be waived' });
      }
      if (!canWaiveAssignment(doc.status)) {
        return res.status(400).json({ error: `Cannot waive a ${doc.status} assignment` });
      }

      const before = doc.toObject();
      doc.status = 'waived';
      doc.waivedAt = new Date();
      doc.waivedBy = req.user.sub;
      doc.waivedReason = req.body.reason;
      await doc.save();

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeAssignment.waive',
        target: { model: 'FeeAssignment', id: doc._id },
        before,
        after: doc.toObject(),
        ip: req.ip,
      });

      res.json(doc);
    } catch (err) {
      next(err);
    }
  }
);

// A payment taken, for the learner's history. Online payments carry the provider's
// payment id as the transaction id.
const auditPayment = (req, payment, extra = {}) =>
  auditLog({
    actorId: req.user.sub,
    tenantId: req.tenant._id.toString(),
    action: 'feePayment.record',
    target: { model: 'FeePayment', id: payment._id },
    after: {
      studentId: payment.studentId,
      assignmentId: payment.assignmentId,
      amount: payment.amount,
      paymentMethod: payment.paymentMethod,
      transactionId: payment.transactionId,
      receiptNumber: payment.receiptNumber,
      installmentIndex: payment.installmentIndex,
      ...extra,
    },
    ip: req.ip,
  });

router.post(
  '/payments',
  requirePermission('fees:collect'),
  validate(recordFeePaymentSchema),
  async (req, res, next) => {
    try {
      const { assignmentId, amount, paymentMethod, transactionId, notes, installmentIndex } =
        req.body;

      const payment = await recordPayment({
        assignmentId,
        amount,
        paymentMethod,
        transactionId,
        notes,
        installmentIndex,
        collectedBy: req.user.sub,
        tenantId: req.tenant._id,
      });
      await auditPayment(req, payment);

      let receiptUrl = null;
      if (payment.receiptPdfKey) {
        receiptUrl = await getSignedUrl(payment.receiptPdfKey);
      }

      res.status(201).json({ payment, receiptUrl });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/payments', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.studentId) filter.studentId = req.query.studentId;
    if (req.query.from || req.query.to) {
      filter.paymentDate = {};
      if (req.query.from) filter.paymentDate.$gte = new Date(req.query.from);
      if (req.query.to) filter.paymentDate.$lte = new Date(req.query.to);
    }

    const query = FeePayment.find(filter)
      .populate('studentId', 'firstName lastName admissionNo')
      .populate('collectedBy', 'email')
      .sort({ paymentDate: -1 });
    // Optional cap, for callers that only need to know whether any payment exists.
    const limit = Number.parseInt(req.query.limit, 10);
    if (limit > 0) query.limit(Math.min(limit, 500));

    res.json(await query.lean());
  } catch (err) {
    next(err);
  }
});

router.get('/payments/:id/receipt', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const payment = await FeePayment.findOne({
      _id: req.params.id,
      tenantId: req.tenant._id,
    }).lean();
    if (!payment) return res.status(404).json({ error: 'Not found' });
    if (!payment.receiptPdfKey) return res.status(404).json({ error: 'Receipt not generated yet' });

    const url = await getSignedUrl(payment.receiptPdfKey);
    res.json({ url });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/payments/:id/refund',
  requirePermission('tenant:admin'),
  validate(refundFeePaymentSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const payment = await refundPayment({
        paymentId: req.params.id,
        tenantId,
        reason: req.body.reason,
        actorId: req.user.sub,
      });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feePayment.refund',
        target: { model: 'FeePayment', id: payment._id },
        after: payment.toObject(),
        ip: req.ip,
      });

      res.json(payment);
    } catch (err) {
      next(err);
    }
  }
);

// -- Coaching exit refund ------------------------------------------------------

const exitRefundGate = [
  requireCoachingOrg,
  requireFeature('refunds', 'Exit refunds are available for the Coaching profile'),
];

// What a learner leaving now (or on `exitDate`) would get back, pro rata by the days of
// the batch they used. Writes nothing.
router.get(
  '/students/:studentId/exit-refund',
  ...exitRefundGate,
  requirePermission('fees:read'),
  async (req, res, next) => {
    try {
      const { exitDate, sectionId, assignmentId } = exitRefundQuerySchema.parse(req.query);
      // A confirm that part-failed left a plan behind: the dialog offers to finish it.
      const pending = await findPendingExitRefund(req.tenant._id, req.params.studentId);
      if (pending) {
        res.json({ ...pending.summary, exitDay: pending.exitDay, pendingRefund: true });
        return;
      }
      const { payments, ...preview } = await previewExitRefund({
        tenant: req.tenant,
        studentId: req.params.studentId,
        exitDay: exitDate,
        sectionId,
        assignmentId,
      });
      res.json({ ...preview, paymentCount: payments.length });
    } catch (err) {
      next(err);
    }
  }
);

// Confirm it: refunds the payments, ends the enrolment as dropped, audits. A request
// past the 10-day window still works and says `outsideWindow: true`.
router.post(
  '/students/:studentId/exit-refund',
  ...exitRefundGate,
  requirePermission('fees:write'),
  validate(exitRefundSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { studentId } = req.params;
      const { exitDate, sectionId, assignmentId, reason } = req.body;
      const result = await applyExitRefund({
        tenant: req.tenant,
        studentId,
        exitDay: exitDate,
        sectionId,
        assignmentId,
        reason,
        actorId: req.user.sub,
      });

      const audit = (action, target, after) =>
        auditLog({
          actorId: req.user.sub,
          tenantId: tenantId.toString(),
          action,
          target,
          studentId,
          after,
          ip: req.ip,
        });
      for (const payment of result.refunded) {
        await audit(
          'feePayment.refund',
          { model: 'FeePayment', id: payment._id },
          { ...payment.toObject(), exitRefund: true }
        );
      }
      if (result.retained) {
        await audit(
          'feePayment.exitRetained',
          { model: 'FeePayment', id: result.retained._id },
          result.retained.toObject()
        );
      }
      await audit(
        'student.exitRefund',
        { model: 'Enrollment', id: result.enrollmentId },
        {
          exitDay: result.exitDay,
          paid: result.paid,
          consumed: result.consumed,
          refunded: result.refundable,
          retained: result.retained?.amount ?? 0,
          outsideWindow: result.outsideWindow,
          reason,
        }
      );

      const { refunded, retained, ...summary } = result;
      res.json({
        ...summary,
        refundedPaymentIds: refunded.map((p) => p._id),
        retainedPaymentId: retained?._id ?? null,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/defaulters', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const defaulters = await getDefaulters(req.tenant._id, req.query.yearId);
    res.json(defaulters);
  } catch (err) {
    next(err);
  }
});

// School-wide rollup for the dashboard — reuses getDefaulters() rather than
// re-deriving overdue logic, so this can never drift from what the
// Defaulters list itself shows.
router.get('/collection-summary', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const { academicYearId } = req.query;
    const filter = { tenantId };
    if (academicYearId) filter.academicYearId = academicYearId;

    const [assignments, defaulters] = await Promise.all([
      FeeAssignment.find(filter).lean(),
      getDefaulters(tenantId, academicYearId),
    ]);
    const ledgers = await ledgersFor({ tenant: req.tenant, assignments });

    res.json(summarizeFeeCollection(assignments, defaulters, new Date(), ledgers));
  } catch (err) {
    next(err);
  }
});

router.post(
  '/discounts',
  requirePermission('tenant:admin'),
  validate(createFeeDiscountSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const discount = await FeeDiscount.create({ tenantId, ...req.body });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeDiscount.create',
        target: { model: 'FeeDiscount', id: discount._id },
        after: discount.toObject(),
        ip: req.ip,
      });

      res.status(201).json(discount);
    } catch (err) {
      next(err);
    }
  }
);

router.get('/discounts', requirePermission('fees:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.yearId) filter.academicYearId = req.query.yearId;
    if (req.query.studentId) filter.studentId = req.query.studentId;

    const discounts = await FeeDiscount.find(filter).lean();

    // The owner's discount page wants a learner's name beside a student-scoped
    // discount; the existing `studentId` stays an id for every other caller.
    if (req.query.withStudent === 'true') {
      const ids = discounts.map((d) => d.studentId).filter(Boolean);
      const students = await Student.find(
        { tenantId: req.tenant._id, _id: { $in: ids } },
        'firstName lastName'
      ).lean();
      const names = new Map(students.map((s) => [String(s._id), `${s.firstName} ${s.lastName}`]));
      for (const d of discounts) {
        if (d.studentId) d.studentName = names.get(String(d.studentId)) ?? null;
      }
    }
    res.json(discounts);
  } catch (err) {
    next(err);
  }
});

router.post('/payments/initiate', requirePermission('fees:collect'), async (req, res, next) => {
  try {
    const { assignmentId } = req.body;
    if (!assignmentId) throw new AppError('assignmentId required', 400);
    const result = await initiateOnlinePayment(assignmentId, req.tenant._id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/payments/verify', requirePermission('fees:collect'), async (req, res, next) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, assignmentId } = req.body;

    if (!env.RAZORPAY_KEY_SECRET) throw new AppError('Razorpay not configured', 500);

    const expected = crypto
      .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expected !== razorpay_signature) throw new AppError('Invalid payment signature', 400);

    const Razorpay = (await import('razorpay')).default;
    const razorpay = new Razorpay({
      key_id: env.RAZORPAY_KEY_ID,
      key_secret: env.RAZORPAY_KEY_SECRET,
    });
    const order = await razorpay.orders.fetch(razorpay_order_id);
    if (order.receipt !== assignmentId) {
      throw new AppError('Order/assignment mismatch', 400);
    }
    const amount = order.amount / 100; // paise -> rupees

    const payment = await recordPayment({
      assignmentId,
      amount,
      paymentMethod: 'upi',
      transactionId: razorpay_payment_id,
      notes: `Razorpay order: ${razorpay_order_id}`,
      collectedBy: req.user.sub,
      tenantId: req.tenant._id,
    });
    await auditPayment(req, payment, { online: true });

    let receiptUrl = null;
    if (payment.receiptPdfKey) {
      receiptUrl = await getSignedUrl(payment.receiptPdfKey);
    }

    res.json({ payment, receiptUrl });
  } catch (err) {
    next(err);
  }
});

router.get('/export/collection', requirePermission('fees:write'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const filter = { tenantId };

    if (req.query.from || req.query.to) {
      filter.paymentDate = {};
      if (req.query.from) filter.paymentDate.$gte = new Date(req.query.from);
      if (req.query.to) filter.paymentDate.$lte = new Date(req.query.to);
    }

    const payments = await FeePayment.find(filter)
      .populate({
        path: 'studentId',
        select: 'firstName lastName admissionNo sectionId',
        populate: {
          path: 'sectionId',
          select: 'name classId',
          populate: { path: 'classId', select: 'name' },
        },
      })
      .lean();

    const filtered = req.query.classId
      ? payments.filter(
          (p) => p.studentId?.sectionId?.classId?._id?.toString() === req.query.classId
        )
      : payments;

    const lines = ['studentName,admissionNo,class,amount,date,method'];
    for (const p of filtered) {
      const s = p.studentId;
      const name = s ? `${s.firstName} ${s.lastName}` : '';
      const admissionNo = s?.admissionNo || '';
      const className = s?.sectionId?.classId?.name || '';
      const date = p.paymentDate ? new Date(p.paymentDate).toISOString().split('T')[0] : '';
      lines.push(
        `"${name}","${admissionNo}","${className}",${p.amount},"${date}","${p.paymentMethod}"`
      );
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=fee-collection.csv');
    res.send(lines.join('\n'));
  } catch (err) {
    next(err);
  }
});

// ── Study-center sales ────────────────────────────────────────────────────────

// One desk request: sell a plan or day pass, apply a discount if allowed, take the
// payment. fees:collect is all the desk needs; it cannot create plans or discounts.
router.post(
  '/sales',
  requireSeatsOrg,
  requirePermission('fees:collect'),
  validate(saleSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { studentId, feeStructureId, paymentMethod, transactionId, discountId, startDate } =
        req.body;

      // Asked-for discounts are checked against the caller before anything is written.
      const allowAdHocDiscount = discountId ? await mayApplyDiscount(req) : false;

      const result = await sellPlan({
        tenant: req.tenant,
        studentId,
        feeStructureId,
        paymentMethod,
        transactionId,
        discountId,
        startDate,
        collectedBy: req.user.sub,
        allowAdHocDiscount,
      });

      const { assignment, payment, discount, discountAmount } = result;
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeSale.create',
        target: { model: 'FeeAssignment', id: assignment._id },
        after: { assignment, paymentId: payment?._id ?? null },
        ip: req.ip,
      });
      if (discount) {
        await auditLog({
          actorId: req.user.sub,
          tenantId: tenantId.toString(),
          action: 'feeSale.discount',
          target: { model: 'FeeAssignment', id: assignment._id },
          after: {
            discountId: discount._id,
            name: discount.name,
            amount: discountAmount,
            standing: !discountId,
          },
          ip: req.ip,
        });
      }

      const receiptUrl = payment?.receiptPdfKey ? await getSignedUrl(payment.receiptPdfKey) : null;
      res.status(201).json({ assignment, payment, receiptUrl, discountAmount });
    } catch (err) {
      next(err);
    }
  }
);

// Undo a sale made by mistake. fees:collect gets in; voidSale decides whether this
// caller may undo this sale (owner: any; desk: their own, today).
router.post(
  '/sales/:id/void',
  requireSeatsOrg,
  requirePermission('fees:collect'),
  validate(voidSaleSchema),
  async (req, res, next) => {
    try {
      if (!/^[0-9a-f]{24}$/i.test(req.params.id))
        return res.status(404).json({ error: 'Not found' });
      const tenantId = req.tenant._id;
      const { assignment, refundedPaymentIds } = await voidSale({
        tenant: req.tenant,
        assignmentId: req.params.id,
        reason: req.body.reason,
        actorId: req.user.sub,
        isAdmin: await userHasPermission(req, 'tenant:admin'),
      });
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'feeSale.void',
        target: { model: 'FeeAssignment', id: assignment._id },
        before: assignment,
        after: { reason: req.body.reason, refundedPaymentIds },
        ip: req.ip,
      });
      res.json({ voided: true, refundedPaymentIds });
    } catch (err) {
      next(err);
    }
  }
);

// Day pass sales per day and in total over a range (default: the last 30 days).
router.get(
  '/reports/day-pass-sales',
  requireSeatsOrg,
  requirePermission('fees:read'),
  async (req, res, next) => {
    try {
      const range = dayRangeQuerySchema.parse(req.query);
      res.json(await dayPassSales(req.tenant, range));
    } catch (err) {
      next(err);
    }
  }
);

// Members whose plan ends soon (or just ended) and who have not renewed.
router.get(
  '/reports/expiring-plans',
  requireSeatsOrg,
  requirePermission('fees:read'),
  async (req, res, next) => {
    try {
      res.json(await expiringPlans(req.tenant, expiringQuerySchema.parse(req.query)));
    } catch (err) {
      next(err);
    }
  }
);

// What learners still owe, per learner (default) or per month. Cycle plans are read
// from their computed ledger, so this agrees with each learner's own fee page.
router.get(
  '/reports/pending',
  requireFeeLedgerOrg,
  requirePermission('fees:read'),
  async (req, res, next) => {
    try {
      res.json(await pendingFees(req.tenant, pendingFeesQuerySchema.parse(req.query)));
    } catch (err) {
      next(err);
    }
  }
);

// The centre's own money is the owner's to see: collected, spent and what is left.
router.get(
  '/reports/monthly-collection',
  requireSeatsOrg,
  requirePermission('tenant:admin'),
  async (req, res, next) => {
    try {
      const { month } = financeMonthQuerySchema.parse(req.query);
      res.json(await monthlyCollection(req.tenant, resolveMonth(req.tenant, month)));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/reports/finance-overview',
  requireSeatsOrg,
  requirePermission('tenant:admin'),
  async (req, res, next) => {
    try {
      const { month } = financeMonthQuerySchema.parse(req.query);
      res.json(await financeOverview(req.tenant, resolveMonth(req.tenant, month)));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/entitlement',
  requireSeatsOrg,
  requirePermission('fees:read'),
  async (req, res, next) => {
    try {
      const { studentId } = entitlementQuerySchema.parse(req.query);
      const student = await Student.findOne(
        { _id: studentId, tenantId: req.tenant._id },
        '_id'
      ).lean();
      if (!student) return res.status(404).json({ error: 'Not found' });
      res.json(await entitlementFor(req.tenant._id, studentId));
    } catch (err) {
      next(err);
    }
  }
);

export default router;
