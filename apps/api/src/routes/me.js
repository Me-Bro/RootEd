import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticate } from '../middleware/authenticate.js';
import { requirePermission, resolveContext } from '../middleware/requirePermission.js';
import { requireModuleEnabled } from '../middleware/requireModuleEnabled.js';
import { AppError } from '../middleware/errorHandler.js';
import { AttendanceRecord } from '../models/AttendanceRecord.js';
import { Grade } from '../models/Grade.js';
import { GradeLock } from '../models/GradeLock.js';
import { Timetable } from '../models/Timetable.js';
import { TimetablePublish } from '../models/TimetablePublish.js';
import { FeeAssignment } from '../models/FeeAssignment.js';
import { FeeStructure } from '../models/FeeStructure.js';
import { summarizePlan } from '../utils/planSummary.js';
import { myMonth } from '../services/studyReports.service.js';
import { resolveCentreSettings } from '../utils/centreSettings.js';
import { isModuleEnabled } from '@rooted/shared/utils';
import { FeePayment } from '../models/FeePayment.js';
import { withBalances } from '../services/fee.service.js';
import { ledgersFor } from '../services/feePlanLedger.service.js';
import { isBillingAssignment } from '../utils/billingCycle.js';
import { Class } from '../models/Class.js';
import { Section } from '../models/Section.js';
import { Student } from '../models/Student.js';
import { Subject } from '../models/Subject.js';
import { Enrollment } from '../models/Enrollment.js';
import { SeatAllocation } from '../models/SeatAllocation.js';
import { requireSeatsOrg } from '../middleware/requireSeatsOrg.js';
import { requireCoachingOrg } from '../middleware/requireCoachingOrg.js';
import { learnerSessions } from '../services/classSession.service.js';
import { learnerTests } from '../services/testSeries.service.js';
import { dayStringInTz } from '../utils/dayKey.js';
import { filterVisibleTimetableEntries } from '../utils/timetableVisibility.js';
import {
  progressQuerySchema,
  myRoadmapQuerySchema,
  roadmapProgressUpdateSchema,
  scanVisitSchema,
  handInSchema,
  ownConsentSchema,
} from '@rooted/shared/schemas';
import { scanToggle } from '../services/visit.service.js';
import { auditLog } from '../services/audit.service.js';
import { validate } from '../middleware/validate.js';
import {
  getMyRoadmaps,
  saveMyProgress,
  summariseMyRoadmaps,
  getLeaderboard,
} from '../services/roadmap.service.js';
import { setPlacementConsent } from '../services/placementConsent.service.js';
import { handInWork } from '../services/training.service.js';
import { getStudentProgress } from '../services/trainingProgress.service.js';

/**
 * Everything a person may see about *themselves*.
 *
 * These routes exist because requirePermission() is a flat allow/deny with no
 * row-level notion: every tenant-wide handler builds its filter as
 * `if (query.studentId) filter.studentId = ...`, so omitting the parameter
 * returns the whole school. Rather than teaching ~44 handlers to narrow — where
 * the one that gets missed fails open and silently — a self-scoped role holds
 * no tenant-wide permission at all and can only reach this router, which never
 * accepts an identity from the caller.
 */
const router = Router();

router.use(authenticate);

/** Resolves who the caller is in this tenant. Never trusts a request parameter. */
async function attachSubjects(req, _res, next) {
  try {
    if (!req.tenant) throw new AppError('Tenant context missing', 400);
    const { subjects } = await resolveContext(req.user.sub, req.tenant._id.toString());
    req.subjects = subjects;
    next();
  } catch (err) {
    next(err);
  }
}
router.use(attachSubjects);

function studentIdOf(req) {
  const id = req.subjects?.studentId;
  if (!id) throw new AppError('No student record is linked to this account', 404);
  return id;
}

const rangeSchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

router.get('/profile', async (req, res, next) => {
  try {
    const student = req.subjects?.studentId
      ? await Student.findOne(
          { _id: req.subjects.studentId, tenantId: req.tenant._id },
          'firstName lastName admissionNo sectionId status'
        ).lean()
      : null;

    // "Grade 5-A": the class name and section, for the student home header.
    const tenantId = req.tenant._id;
    const section = student?.sectionId
      ? await Section.findOne({ _id: student.sectionId, tenantId }).lean()
      : null;
    const klass = section ? await Class.findOne({ _id: section.classId, tenantId }).lean() : null;
    const sectionLabel = section ? [klass?.name, section.name].filter(Boolean).join('-') : null;

    res.json({
      isStudent: Boolean(req.subjects?.studentId),
      isStaff: Boolean(req.subjects?.staffId),
      student,
      sectionLabel,
    });
  } catch (err) {
    next(err);
  }
});

router.get(
  '/attendance',
  requireModuleEnabled('academic'),
  requirePermission('self:attendance:read'),
  async (req, res, next) => {
    try {
      const { from, to } = rangeSchema.parse(req.query);
      const filter = {
        tenantId: req.tenant._id,
        entityType: 'student',
        entityId: studentIdOf(req),
      };
      if (from || to) {
        filter.date = {};
        if (from) filter.date.$gte = from;
        if (to) filter.date.$lte = to;
      }

      res.json(await AttendanceRecord.find(filter).sort({ date: -1 }).limit(400).lean());
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/grades',
  requireModuleEnabled('academic'),
  requirePermission('self:grades:read'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      // Deliberately not populated: populate() replaces subjectId with the
      // Subject document, and yields null when the reference no longer
      // resolves — which would silently drop a published grade from the
      // student's view. The visibility decision is made on raw ids, and names
      // are attached afterwards.
      const grades = await Grade.find({ tenantId, studentId: studentIdOf(req) }).lean();
      if (!grades.length) return res.json([]);

      // A GradeLock is the publish record — it carries publishedAt/publishedBy.
      // Marks a teacher is still entering must not be visible to the student
      // they are about.
      const locks = await GradeLock.find(
        { tenantId },
        'sectionId subjectId termId assessmentType publishedAt'
      ).lean();
      const keyOf = (g) => `${g.sectionId}:${g.subjectId}:${g.termId}:${g.assessmentType}`;
      const publishedAt = new Map(locks.map((l) => [keyOf(l), l.publishedAt]));

      const visible = grades
        .filter((g) => publishedAt.has(keyOf(g)))
        .map((g) => ({ ...g, publishedAt: publishedAt.get(keyOf(g)) }));
      if (!visible.length) return res.json([]);

      const subjects = await Subject.find(
        { tenantId, _id: { $in: [...new Set(visible.map((g) => String(g.subjectId)))] } },
        'name code'
      ).lean();
      const byId = new Map(subjects.map((s) => [String(s._id), s]));

      res.json(visible.map((g) => ({ ...g, subject: byId.get(String(g.subjectId)) ?? null })));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/timetable',
  requireModuleEnabled('academic'),
  requirePermission('self:timetable:read'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      studentIdOf(req);
      const sectionId = req.subjects?.sectionId;
      if (!sectionId) return res.json([]);

      const [entries, publishes] = await Promise.all([
        Timetable.find({ tenantId, sectionId })
          .populate('subjectId', 'name code')
          .sort({ dayOfWeek: 1, periodNumber: 1 })
          .lean(),
        TimetablePublish.find({ tenantId }).lean(),
      ]);

      const publishedKeys = new Set(publishes.map((p) => `${p.academicYearId}:${p.sectionId}`));
      // isAdmin false, always: an unpublished timetable is a draft.
      res.json(filterVisibleTimetableEntries(entries, publishedKeys, false));
    } catch (err) {
      next(err);
    }
  }
);

// Training programme progress. Identity comes from resolveContext (never from
// the request); grades appear once published and assignment scores once
// reviewed — see services/trainingProgress.service.js.
router.get(
  '/progress',
  requireModuleEnabled('training'),
  requirePermission('self:training:read'),
  async (req, res, next) => {
    try {
      const { termId } = progressQuerySchema.parse(req.query);
      res.json(
        await getStudentProgress(req.tenant, {
          studentId: studentIdOf(req),
          sectionId: req.subjects?.sectionId ?? null,
          termId,
        })
      );
    } catch (err) {
      next(err);
    }
  }
);

// A student's own decision about sharing their details with employers.
const consentView = ({ granted = null, at = null, source = null } = {}) => ({
  granted,
  at,
  source,
});

router.get(
  '/placement-consent',
  requireModuleEnabled('training'),
  requirePermission('self:training:read'),
  async (req, res, next) => {
    try {
      const student = await Student.findOne(
        { _id: studentIdOf(req), tenantId: req.tenant._id },
        'placementConsent'
      ).lean();
      res.json(consentView(student?.placementConsent));
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  '/placement-consent',
  requireModuleEnabled('training'),
  requirePermission('self:training:write'),
  validate(ownConsentSchema),
  async (req, res, next) => {
    try {
      const saved = await setPlacementConsent(req.tenant._id, {
        studentId: studentIdOf(req),
        granted: req.body.granted,
        source: 'student',
        actorId: req.user.sub,
        ip: req.ip,
      });
      res.json(consentView(saved));
    } catch (err) {
      next(err);
    }
  }
);

// A student hands in, or changes, their own work. Closed once it has been reviewed.
router.put(
  '/assignments/:id/submission',
  requireModuleEnabled('training'),
  requirePermission('self:training:write'),
  validate(handInSchema),
  async (req, res, next) => {
    try {
      const { before, after } = await handInWork(req.tenant._id, {
        studentId: studentIdOf(req),
        sectionId: req.subjects?.sectionId ?? null,
        assignmentId: req.params.id,
        ...req.body,
      });
      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: 'me.submission.hand-in',
        target: { model: 'Submission', id: after._id },
        before: before ?? undefined,
        after,
        ip: req.ip,
      });
      const { status, linkUrl = null, text = null, handedInAt } = after;
      res.json({ status, linkUrl, text, handedInAt });
    } catch (err) {
      next(err);
    }
  }
);

// Learning roadmap. Identity and batch come from resolveContext, never from the
// request; a closed item's content is withheld (see services/roadmap.service.js).
router.get(
  '/roadmap',
  requireModuleEnabled('training'),
  requirePermission('self:training:read'),
  async (req, res, next) => {
    try {
      const { termId } = myRoadmapQuerySchema.parse(req.query);
      const roadmaps = await getMyRoadmaps(req.tenant._id, {
        studentId: studentIdOf(req),
        sectionId: req.subjects?.sectionId ?? null,
        termId,
      });
      res.json({ roadmaps, summary: summariseMyRoadmaps(roadmaps) });
    } catch (err) {
      next(err);
    }
  }
);

// Read-only: batch-mates' names and how many items they have completed, nothing
// they wrote. The batch comes from the session, never from a parameter.
router.get(
  '/roadmap/leaderboard',
  requireModuleEnabled('training'),
  requirePermission('self:training:read'),
  async (req, res, next) => {
    try {
      const leaderboard = await getLeaderboard(req.tenant._id, {
        studentId: studentIdOf(req),
        sectionId: req.subjects?.sectionId ?? null,
      });
      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  '/roadmap/items/:itemId',
  requireModuleEnabled('training'),
  requirePermission('self:training:write'),
  validate(roadmapProgressUpdateSchema),
  async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.itemId)) throw new AppError('Not found', 404);
      res.json(
        await saveMyProgress(req.tenant._id, {
          studentId: studentIdOf(req),
          sectionId: req.subjects?.sectionId ?? null,
          itemId: req.params.itemId,
          changes: req.body,
        })
      );
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/fees',
  requireModuleEnabled('fee'),
  requirePermission('self:fees:read'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const studentId = studentIdOf(req);

      const [assignments, payments] = await Promise.all([
        FeeAssignment.find({ tenantId, studentId }).sort({ dueDate: 1 }).lean(),
        // Deliberately not joining FeeDiscount: its `reason` is an internal
        // note about the family, written for staff and not for the student.
        FeePayment.find({ tenantId, studentId }, '-notes').sort({ paymentDate: -1 }).lean(),
      ]);

      res.json({
        assignments: await withBalances(tenantId, assignments, { cycles: true }),
        payments,
      });
    } catch (err) {
      next(err);
    }
  }
);

// The learner's own published test results at a coaching or tuition center. The learner is
// the token's, never a parameter; an unpublished test is withheld here, not hidden in the UI.
// Rank fields exist only under the coaching profile. A whitelist built in learnerTests().
router.get(
  '/tests',
  requireCoachingOrg,
  requireModuleEnabled('academic'),
  requirePermission('self:grades:read'),
  async (req, res, next) => {
    try {
      res.json(await learnerTests({ tenant: req.tenant, studentId: studentIdOf(req) }));
    } catch (err) {
      next(err);
    }
  }
);

// The learner's own lectures at a coaching or tuition center: what is coming up in their
// batches and what they attended. A whitelist built in learnerSessions().
router.get(
  '/sessions',
  requireCoachingOrg,
  requireModuleEnabled('academic'),
  requirePermission('self:attendance:read'),
  async (req, res, next) => {
    try {
      res.json(
        await learnerSessions({
          tenantId: req.tenant._id,
          studentId: studentIdOf(req),
          today: dayStringInTz(new Date(), req.tenant.timezone),
        })
      );
    } catch (err) {
      next(err);
    }
  }
);

// The learner's own shifts and seats at a study center. A whitelist: shift name
// and hours, seat label and zone, nothing about anyone else.
router.get(
  '/seat',
  requireSeatsOrg,
  requireModuleEnabled('academic'),
  requirePermission('self:seat:read'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const studentId = studentIdOf(req);

      const enrollments = await Enrollment.find({ tenantId, studentId, status: 'active' }).lean();
      const sectionIds = enrollments.map((e) => e.sectionId);
      const [sections, allocations] = await Promise.all([
        Section.find({ tenantId, _id: { $in: sectionIds } }, 'name startTime endTime').lean(),
        SeatAllocation.find({ tenantId, studentId, status: 'active' })
          .populate('seatId', 'label zone')
          .lean(),
      ]);
      const seatBySection = new Map(allocations.map((a) => [String(a.sectionId), a.seatId]));

      const shifts = sections
        .map((s) => {
          const seat = seatBySection.get(String(s._id));
          return {
            sectionId: s._id,
            sectionName: s.name,
            startTime: s.startTime ?? null,
            endTime: s.endTime ?? null,
            seat: seat ? { label: seat.label, zone: seat.zone ?? null } : null,
          };
        })
        .sort((a, b) => (a.startTime ?? '99:99').localeCompare(b.startTime ?? '99:99'));

      // The plan they are on and what they owe, from their own fee records only.
      let plan = null;
      let nextDue = null;
      if (isModuleEnabled(req.tenant, 'fee')) {
        const [assignments, payments] = await Promise.all([
          FeeAssignment.find({ tenantId, studentId }).lean(),
          FeePayment.find({ tenantId, studentId }, 'assignmentId amount refunded').lean(),
        ]);
        const structures = await FeeStructure.find(
          { tenantId, _id: { $in: assignments.map((a) => a.feeStructureId) } },
          'name'
        ).lean();
        const structureNames = new Map(structures.map((s) => [String(s._id), s.name]));
        // A monthly/weekly fee plan is computed from its ledger.
        const feePlan = assignments.find(isBillingAssignment);
        let billing;
        if (feePlan) {
          const ledger = (await ledgersFor({ tenant: req.tenant, assignments: [feePlan] })).get(
            String(feePlan._id)
          );
          const segments = feePlan.billing.segments;
          billing = {
            name: structureNames.get(String(feePlan.feeStructureId)) ?? null,
            cycle: segments[segments.length - 1].cycle,
            ledger,
          };
        }
        ({ plan, nextDue } = summarizePlan({ assignments, payments, structureNames, billing }));
      }

      // This month's time on seat, and when the centre is open. Counts and minutes
      // only: never another learner's visits.
      const [visits, centre] = [
        await myMonth(req.tenant, studentId),
        resolveCentreSettings(req.tenant),
      ];

      res.json({
        shifts,
        plan,
        nextDue,
        visits,
        centre: { openTime: centre.openTime, closeTime: centre.closeTime, open24h: centre.open24h },
      });
    } catch (err) {
      next(err);
    }
  }
);

// The learner scans the centre's QR code: in if outside, out if inside (see scanToggle).
router.post(
  '/visits/scan',
  requireSeatsOrg,
  requireModuleEnabled('academic'),
  requirePermission('self:seat:write'),
  validate(scanVisitSchema),
  async (req, res, next) => {
    try {
      const result = await scanToggle({
        tenant: req.tenant,
        studentId: studentIdOf(req),
        recordedBy: req.user.sub,
        ...req.body,
      });
      const { visit, distanceM } = result;
      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: result.action === 'check-in' ? 'visit.checkIn' : 'visit.checkOut',
        target: { model: 'Visit', id: visit._id },
        after: { ...(visit.toObject ? visit.toObject() : visit), distanceM: Math.round(distanceM) },
        ip: req.ip,
      });
      if (visit.outsideHours) {
        await auditLog({
          actorId: req.user.sub,
          tenantId: req.tenant._id.toString(),
          action: 'visit.outsideHours',
          target: { model: 'Visit', id: visit._id },
          after: visit.toObject ? visit.toObject() : visit,
          ip: req.ip,
        });
      }
      res.status(result.action === 'check-in' ? 201 : 200).json({
        action: result.action,
        seat: result.seat ?? null,
        warning: result.warning ?? null,
        inAt: visit.inAt,
        outAt: visit.outAt ?? null,
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
