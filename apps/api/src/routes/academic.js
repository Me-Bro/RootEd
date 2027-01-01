import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import multer from 'multer';
import { parse } from 'csv-parse/sync';
import { Queue } from 'bullmq';
import { rateLimit } from 'express-rate-limit';
import {
  batchNameSchema,
  markAttendanceSchema,
  attendanceQuerySchema,
  attendanceReportQuerySchema,
  attendanceTrendQuerySchema,
  saveGradesSchema,
  gradesQuerySchema,
  gradesReportQuerySchema,
  gradesSummaryQuerySchema,
  gradeLockSchema,
  timetableEntrySchema,
  coachingTimetableEntrySchema,
  timetableQuerySchema,
  copyTimetableSchema,
  timetablePublishSchema,
  reportCardGenerateSchema,
  reportCardHistoryQuerySchema,
  reportCardPreviewSchema,
  studentAccountSchema,
  sendStudentLoginsSchema,
  createSubjectSchema,
  updateSubjectSchema,
  subjectTeacherSchema,
  subjectTeacherQuerySchema,
  teachingLoadQuerySchema,
  DOCUMENT_KINDS,
  studentCreateSchemaFor,
  studentUpdateSchemaFor,
  sectionTimesSchema,
  coachingBatchFieldsSchema,
} from '@rooted/shared/schemas';
import {
  scoreToLetter,
  isBatchOrgType,
  isModuleEnabled,
  hasSeats,
  hasCycleBilling,
  hasAutoNumbers,
  hasCoachingOrg,
  resolveCentreProfile,
} from '@rooted/shared/utils';
import { REPORT_CARD_EXCLUDED_ASSESSMENT_TYPES } from '@rooted/shared/constants';
import { authenticate } from '../middleware/authenticate.js';
import {
  requirePermission,
  resolvePermissions,
  effectivePermissionsFor,
  userHasPermission,
} from '../middleware/requirePermission.js';
import { rejectSeatsOrg } from '../middleware/requireSeatsOrg.js';
import { rejectSectionWrite } from '../middleware/requireCoachingOrg.js';
import { AppError } from '../middleware/errorHandler.js';
import { validate } from '../middleware/validate.js';
import { redis } from '../config/redis.js';
import { withCache, invalidateCache } from '../utils/cache.js';
import { AcademicYear } from '../models/AcademicYear.js';
import { Term } from '../models/Term.js';
import { Class } from '../models/Class.js';
import { Section } from '../models/Section.js';
import { Subject } from '../models/Subject.js';
import { env } from '../config/env.js';
import { Student } from '../models/Student.js';
import { createStudentNumbered, peekAdmissionNo } from '../services/counter.service.js';
import { Enrollment } from '../models/Enrollment.js';
import { assignFeesToStudents } from '../services/fee.service.js';
import {
  checkNewPlanStartDay,
  endBilling,
  findAssignableStructure,
  reopenBilling,
  setCyclePlan,
} from '../services/feePlan.service.js';
import { dayStringInTz } from '../utils/dayKey.js';
import { Role } from '../models/Role.js';
import { User } from '../models/User.js';
import { TenantMembership } from '../models/TenantMembership.js';
import { provisionStudentAccount, sendClaimEmail } from '../services/identity.service.js';
import { StaffMember } from '../models/StaffMember.js';
import { Timetable } from '../models/Timetable.js';
import { Assignment } from '../models/Assignment.js';
import { SubjectTeacher } from '../models/SubjectTeacher.js';
import { assertAllRefs, assertRefs } from '../services/training.service.js';
import { assertTeacher, ensureAssignments } from '../services/subjectTeacher.service.js';
import { logger } from '../utils/logger.js';
import { encryptField, decryptField } from '../utils/fieldEncryption.js';
import { mapImportRow } from '../utils/studentImport.js';
import { loadTeachingLoad } from '../services/teachingLoad.service.js';
import { endAllocationsFor, endAllAllocationsFor } from '../services/seat.service.js';
import { createBatch, updateBatch } from '../services/batch.service.js';
import {
  withBatchRoom,
  ensureEnrollment,
  assertBatchHasRoom,
} from '../services/enrollment.service.js';
import { enrolmentWarnings } from '../utils/ageWarning.js';
import { TimetablePublish } from '../models/TimetablePublish.js';
import { AttendanceRecord } from '../models/AttendanceRecord.js';
import { Grade } from '../models/Grade.js';
import { GradeLock } from '../models/GradeLock.js';
import { ReportCardBatch } from '../models/ReportCardBatch.js';
import { buildStudentFilter } from '../utils/studentFilter.js';
import { computeAttendanceStats } from '../utils/attendanceStats.js';
import { computeGradeStats } from '../utils/gradeStats.js';
import { bucketAttendanceTrend } from '../utils/attendanceTrend.js';
import { findMatchingJob } from '../utils/reportCardJobs.js';
import { resolveReportCardConfig } from '../utils/reportCardConfig.js';
import { renderReportCardPdf } from '../utils/reportCardLayouts.js';
import { buildPreviewInput } from '../utils/reportCardPreview.js';
import { loadReportCardLogo } from '../services/reportCardLogo.service.js';
import { filterVisibleTimetableEntries } from '../utils/timetableVisibility.js';
import { findSlotOverlap, OVERLAP_MESSAGES, periodNumberForStart } from '../utils/timeOverlap.js';
import { auditLog } from '../services/audit.service.js';
import { changedFields, redactFields } from '../utils/auditDiff.js';
import { getSignedUrl, uploadBuffer } from '../services/storage.service.js';

const DEFAULTER_THRESHOLD_PCT = 75;
const DEFAULT_REPORT_RANGE_DAYS = 30;

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });
const uploadImage = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => cb(null, file.mimetype.startsWith('image/')),
});
const reportCardQueue = new Queue('report-card', { connection: redis });

router.use(authenticate);

// ── Academic Years ────────────────────────────────────────────────────────────

router.post('/years', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const { name, startDate, endDate } = req.body;
    const tenantId = req.tenant._id;

    await AcademicYear.updateMany({ tenantId }, { $set: { isActive: false } });

    const year = await AcademicYear.create({ tenantId, name, startDate, endDate, isActive: true });
    await invalidateCache(`years:${tenantId}`);
    res.status(201).json(year);
  } catch (err) {
    next(err);
  }
});

router.get('/years', requirePermission('students:read'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const years = await withCache(`years:${tenantId}`, 300, () =>
      AcademicYear.find({ tenantId }).sort({ startDate: -1 }).lean()
    );
    res.json(years);
  } catch (err) {
    next(err);
  }
});

router.get('/years/:id', requirePermission('students:read'), async (req, res, next) => {
  try {
    const year = await AcademicYear.findOne({
      _id: req.params.id,
      tenantId: req.tenant._id,
    }).lean();
    if (!year) return res.status(404).json({ error: 'Not found' });
    res.json(year);
  } catch (err) {
    next(err);
  }
});

router.patch('/years/:id/activate', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    await AcademicYear.updateMany({ tenantId }, { $set: { isActive: false } });
    const year = await AcademicYear.findOneAndUpdate(
      { _id: req.params.id, tenantId },
      { $set: { isActive: true } },
      { new: true }
    );
    if (!year) return res.status(404).json({ error: 'Not found' });
    await invalidateCache(`years:${tenantId}`);
    res.json(year);
  } catch (err) {
    next(err);
  }
});

// ── Terms ─────────────────────────────────────────────────────────────────────

router.post('/terms', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const { academicYearId, name, startDate, endDate } = req.body;
    const term = await Term.create({
      tenantId: req.tenant._id,
      academicYearId,
      name,
      startDate,
      endDate,
    });
    res.status(201).json(term);
  } catch (err) {
    next(err);
  }
});

router.get('/terms', requirePermission('students:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.yearId) filter.academicYearId = req.query.yearId;
    const terms = await Term.find(filter).sort({ startDate: 1 }).lean();
    res.json(terms);
  } catch (err) {
    next(err);
  }
});

router.patch('/terms/:id', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    // Named fields only: the whole body would let a caller write tenantId.
    const { name, startDate, endDate, academicYearId } = req.body;
    await assertRefs(req.tenant._id, { academicYearId });
    const term = await Term.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenant._id },
      { $set: { name, startDate, endDate, academicYearId } },
      { new: true }
    );
    if (!term) return res.status(404).json({ error: 'Not found' });
    res.json(term);
  } catch (err) {
    next(err);
  }
});

// ── Classes ───────────────────────────────────────────────────────────────────

// The coaching batch fields present in a request body (a key left out is untouched, a null
// clears it); anything else in the body is not a batch field and is dropped.
const BATCH_FIELD_KEYS = ['startDate', 'endDate', 'capacity', 'mode', 'target'];
// Left to the error handler, a section clash names its index's first field: classId.
const nameTaken = (err) =>
  err?.code === 11000 && err.keyPattern?.name
    ? new AppError('This name is already in use. Choose another.', 409)
    : err;
const pickBatchFields = (body) =>
  Object.fromEntries(BATCH_FIELD_KEYS.filter((k) => k in body).map((k) => [k, body[k]]));

router.post('/classes', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const { name, gradeLevel } = req.body;
    if (hasSeats(req.tenant.orgType)) {
      // A study center's batch is its shift: it carries the hours and owns one section.
      const times = sectionTimesSchema.parse({
        startTime: req.body.startTime,
        endTime: req.body.endTime,
      });
      const { cls, section } = await createBatch(req.tenant._id, { name, ...times });
      return res.status(201).json({ ...cls.toObject(), section });
    }
    if (hasCoachingOrg(req.tenant.orgType)) {
      // A coaching or tuition batch carries dates, a capacity, a mode and a target.
      const attributes = coachingBatchFieldsSchema.parse(pickBatchFields(req.body));
      const { cls, section } = await createBatch(req.tenant._id, { name, ...attributes });
      return res.status(201).json({ ...cls.toObject(), section });
    }
    const cls = await Class.create({
      tenantId: req.tenant._id,
      name: batchNameSchema.parse(name),
      gradeLevel,
    });
    res.status(201).json(cls);
  } catch (err) {
    next(nameTaken(err));
  }
});

router.get('/classes', requirePermission('students:read'), async (req, res, next) => {
  try {
    const classes = await Class.find({ tenantId: req.tenant._id }).sort({ gradeLevel: 1 }).lean();

    if (req.query.includeSections === 'true') {
      const sections = await Section.find({ tenantId: req.tenant._id }).lean();
      const sectionsByClass = {};
      for (const s of sections) {
        const key = s.classId.toString();
        if (!sectionsByClass[key]) sectionsByClass[key] = [];
        sectionsByClass[key].push(s);
      }
      // A coaching batch shows "enrolled / capacity", so it carries its active head count.
      const enrolledBySection = new Map();
      if (hasCoachingOrg(req.tenant.orgType)) {
        const counts = await Enrollment.aggregate([
          { $match: { tenantId: req.tenant._id, status: 'active' } },
          { $group: { _id: '$sectionId', n: { $sum: 1 } } },
        ]);
        for (const { _id, n } of counts) enrolledBySection.set(String(_id), n);
      }
      const result = classes.map((c) => {
        const own = sectionsByClass[c._id.toString()] || [];
        const row = { ...c, sections: own };
        if (hasCoachingOrg(req.tenant.orgType)) {
          row.enrolled = own.reduce(
            (sum, sec) => sum + (enrolledBySection.get(String(sec._id)) ?? 0),
            0
          );
        }
        return row;
      });
      return res.json(result);
    }

    res.json(classes);
  } catch (err) {
    next(err);
  }
});

router.patch('/classes/:id', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const { name, gradeLevel } = req.body;
    if (hasSeats(req.tenant.orgType)) {
      const times = sectionTimesSchema.parse({
        startTime: req.body.startTime,
        endTime: req.body.endTime,
      });
      const patch = { name };
      // A null clears an hour; a key left out is untouched.
      for (const key of ['startTime', 'endTime']) if (key in req.body) patch[key] = times[key];
      const batch = await updateBatch(req.tenant._id, req.params.id, patch, {
        orgType: req.tenant.orgType,
      });
      if (!batch) return res.status(404).json({ error: 'Not found' });
      return res.json(batch);
    }
    if (hasCoachingOrg(req.tenant.orgType)) {
      const attributes = coachingBatchFieldsSchema.parse(pickBatchFields(req.body));
      const patch = { ...attributes };
      if (name !== undefined) patch.name = name;
      const batch = await updateBatch(req.tenant._id, req.params.id, patch, {
        orgType: req.tenant.orgType,
      });
      if (!batch) return res.status(404).json({ error: 'Not found' });
      return res.json(batch);
    }
    const cls = await Class.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenant._id },
      { $set: { name: batchNameSchema.optional().parse(name), gradeLevel } },
      { new: true }
    );
    if (!cls) return res.status(404).json({ error: 'Not found' });
    res.json(cls);
  } catch (err) {
    next(nameTaken(err));
  }
});

// ── Sections ──────────────────────────────────────────────────────────────────

router.post(
  '/sections',
  requirePermission('tenant:admin'),
  rejectSectionWrite,
  async (req, res, next) => {
    try {
      const { classId, name, classTeacherId } = req.body;
      if (hasSeats(req.tenant.orgType)) {
        return res
          .status(400)
          .json({ error: 'A batch is its own shift. Create a batch instead of a group.' });
      }
      const times = sectionTimesSchema.parse({
        startTime: req.body.startTime,
        endTime: req.body.endTime,
      });
      if (classId) await assertRefs(req.tenant._id, { classId });
      const section = await Section.create({
        tenantId: req.tenant._id,
        classId,
        name: batchNameSchema.parse(name),
        classTeacherId,
        ...times,
      });
      res.status(201).json(section);
    } catch (err) {
      next(nameTaken(err));
    }
  }
);

router.get('/sections', requirePermission('students:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.classId) filter.classId = req.query.classId;
    const sections = await Section.find(filter).sort({ name: 1 }).lean();
    res.json(sections);
  } catch (err) {
    next(err);
  }
});

router.patch('/sections/:id', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    // Only these may change: the whole body would let a caller write tenantId or classId.
    const body = Object.fromEntries(
      ['name', 'classTeacherId', 'startTime', 'endTime']
        .filter((k) => k in req.body)
        .map((k) => [k, req.body[k]])
    );
    if (
      hasCoachingOrg(req.tenant.orgType) &&
      ['name', 'startTime', 'endTime'].some((k) => k in body)
    ) {
      // Same as a study center: the section mirrors its batch.
      return res.status(422).json({ error: 'Edit the batch to change its name.' });
    }
    if (hasSeats(req.tenant.orgType) && ['name', 'startTime', 'endTime'].some((k) => k in body)) {
      // The section mirrors its batch; renaming or re-timing it here would let them drift.
      return res.status(400).json({ error: 'Edit the batch to change its name or hours.' });
    }
    if ('name' in body) body.name = batchNameSchema.parse(body.name);
    // A null clears a shift hour.
    if ('startTime' in body || 'endTime' in body) {
      const times = sectionTimesSchema.parse({ startTime: body.startTime, endTime: body.endTime });
      for (const key of ['startTime', 'endTime']) {
        if (key in body) body[key] = times[key];
      }
    }
    const update = { $set: {}, $unset: {} };
    for (const [key, value] of Object.entries(body)) {
      if (value === null && (key === 'startTime' || key === 'endTime')) update.$unset[key] = '';
      else update.$set[key] = value;
    }
    if (!Object.keys(update.$unset).length) delete update.$unset;
    const section = await Section.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenant._id },
      update,
      { new: true }
    );
    if (!section) return res.status(404).json({ error: 'Not found' });
    res.json(section);
  } catch (err) {
    next(nameTaken(err));
  }
});

// ── Subjects ──────────────────────────────────────────────────────────────────

// A subject's class is optional, but when given it must be this tenant's own. Without
// the check a client could link a subject to another tenant's class, which then
// shows as a bare id in this tenant's forms.
const classBelongs = async (tenantId, classId) =>
  !classId || Boolean(await Class.findOne({ _id: classId, tenantId }, '_id').lean());

router.post(
  '/subjects',
  requirePermission('tenant:admin'),
  validate(createSubjectSchema),
  async (req, res, next) => {
    try {
      if (!(await classBelongs(req.tenant._id, req.body.classId))) {
        return res.status(404).json({ error: 'Class not found' });
      }
      const subject = await Subject.create({ tenantId: req.tenant._id, ...req.body });
      res.status(201).json(subject);
    } catch (err) {
      next(err);
    }
  }
);

router.get('/subjects', requirePermission('students:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.classId) filter.classId = req.query.classId;
    const subjects = await Subject.find(filter).sort({ name: 1 }).lean();
    res.json(subjects);
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/subjects/:id',
  requirePermission('tenant:admin'),
  validate(updateSubjectSchema),
  async (req, res, next) => {
    try {
      if (!(await classBelongs(req.tenant._id, req.body.classId))) {
        return res.status(404).json({ error: 'Class not found' });
      }
      const subject = await Subject.findOneAndUpdate(
        { _id: req.params.id, tenantId: req.tenant._id },
        { $set: req.body },
        { new: true }
      );
      if (!subject) return res.status(404).json({ error: 'Not found' });
      res.json(subject);
    } catch (err) {
      next(err);
    }
  }
);

// Grades, attendance and the like point at a subject by id, so deleting one that
// is in use would orphan them. Unused subjects (a typo, a trial) can go.
router.delete('/subjects/:id', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const subjectId = req.params.id;
    const used = await Promise.all(
      [Grade, GradeLock, AttendanceRecord, Timetable, Assignment, SubjectTeacher].map((m) =>
        m.exists({ tenantId, subjectId })
      )
    );
    if (used.some(Boolean)) {
      return res.status(409).json({ error: 'This module is in use and cannot be deleted' });
    }
    const subject = await Subject.findOneAndDelete({ _id: subjectId, tenantId });
    if (!subject) return res.status(404).json({ error: 'Not found' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ── Subject teachers ──────────────────────────────────────────────────────────

router.get('/subject-teachers', requirePermission('students:read'), async (req, res, next) => {
  try {
    const query = subjectTeacherQuerySchema.parse(req.query);
    const rows = await SubjectTeacher.find({ tenantId: req.tenant._id, ...query })
      .populate('teacherId', 'firstName lastName email')
      .lean();
    res.json(
      rows.map(({ teacherId, ...row }) => ({
        ...row,
        teacherId: teacherId?._id ?? null,
        teacher: teacherId ?? null,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// The sections and subjects a teacher covers this academic year. Your own needs only
// students:read; someone else's needs staff:read (or being an admin), since it shows
// where they are timetabled.
router.get('/teaching-load', requirePermission('students:read'), async (req, res, next) => {
  try {
    const { teacherId = req.user.sub } = teachingLoadQuerySchema.parse(req.query);
    if (
      String(teacherId) !== String(req.user.sub) &&
      !(await userHasPermission(req, 'staff:read')) &&
      !(await userHasPermission(req, 'tenant:admin'))
    ) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    res.json(await loadTeachingLoad({ tenantId: req.tenant._id, teacherId }));
  } catch (err) {
    next(err);
  }
});

// One teacher per module, batch and run: assigning again replaces the old one.
router.put(
  '/subject-teachers',
  requirePermission('tenant:admin'),
  validate(subjectTeacherSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { subjectId, sectionId, termId, teacherId } = req.body;
      await assertRefs(tenantId, { subjectId, sectionId, termId });
      await assertTeacher(tenantId, teacherId);

      const row = await SubjectTeacher.findOneAndUpdate(
        { tenantId, subjectId, sectionId, termId },
        { $set: { teacherId } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'subject_teacher.assign',
        target: { model: 'SubjectTeacher', id: row._id },
        after: { subjectId, sectionId, termId, teacherId },
        ip: req.ip,
      });
      res.json(row);
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  '/subject-teachers/:id',
  requirePermission('tenant:admin'),
  async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id))
        return res.status(404).json({ error: 'Not found' });
      const tenantId = req.tenant._id;
      const row = await SubjectTeacher.findOneAndDelete({ _id: req.params.id, tenantId });
      if (!row) return res.status(404).json({ error: 'Not found' });
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'subject_teacher.remove',
        target: { model: 'SubjectTeacher', id: row._id },
        before: { subjectId: row.subjectId, sectionId: row.sectionId, termId: row.termId },
        ip: req.ip,
      });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

// ── Students ──────────────────────────────────────────────────────────────────

// Batch rosters (coaching/tuition/study-center) read Enrollment rows, not
// Student.sectionId, so every student placed in a section needs a matching active row
// (ensureEnrollment, services/enrollment.service.js, which also holds a batch's capacity).

// Validates a student body against the schema for this tenant's org type (so a
// school cannot write a coaching center's fields). The 400 carries the first
// issue's text, which is what a form shows.
function parseStudentBody(schemaFor, req, res) {
  const result = schemaFor(req.tenant.orgType).safeParse(req.body);
  if (result.success) return result.data;
  res.status(400).json({
    error: result.error.issues[0].message,
    details: result.error.flatten().fieldErrors,
  });
  return null;
}

const sectionExists = (tenantId, sectionId) =>
  Section.findOne({ _id: sectionId, tenantId }, '_id').lean();

// One learner-scoped audit entry; the learner is found from the target.
const auditStudent = (req, action, studentId, extra = {}) =>
  auditLog({
    actorId: req.user.sub,
    tenantId: req.tenant._id.toString(),
    action,
    target: { model: 'Student', id: studentId },
    ip: req.ip,
    ...extra,
  });

// The Aadhaar number has its own entries (set, cleared, revealed) that never carry
// the value, so it stays out of every snapshot and diff.
const STUDENT_AUDIT_SECRETS = ['aadhaarEnc', 'aadhaarLast4'];

// Both steps do nothing when there is nothing to do (billing already ended, or never
// ended), so the route runs them on every status write. That makes a retry heal a
// request that saved the status but failed before billing caught up.
async function syncBillingWithStatus({ tenant, studentId, to, actorId, ip }) {
  const today = dayStringInTz(new Date(), tenant.timezone);
  let plan = null;
  if (to === 'withdrawn') {
    plan = await endBilling({ tenant, studentId, onDay: today });
    await endAllAllocationsFor(tenant._id, studentId);
  } else if (to === 'active') {
    plan = await reopenBilling({ tenant, studentId, onDay: today });
  }
  if (plan) {
    await auditLog({
      actorId,
      tenantId: tenant._id.toString(),
      action: to === 'withdrawn' ? 'student.feePlan.end' : 'student.feePlan.reopen',
      target: { model: 'FeeAssignment', id: plan._id },
      studentId,
      after: { on: today },
      ip,
    });
  }
}

router.post('/students', requirePermission('students:write'), async (req, res, next) => {
  try {
    const body = parseStudentBody(studentCreateSchemaFor, req, res);
    if (!body) return;
    const tenantId = req.tenant._id;
    const { email, aadhaar, feeStructureId, feeStructureStartDate, ...fields } = body;

    // Checked before the student exists, so a bad id or start date never leaves a
    // half-made record. Plans are sold at the desk (POST /fee/sales), never assigned
    // this way.
    let structure = null;
    if (feeStructureId) {
      structure = await findAssignableStructure(tenantId, feeStructureId);
      if (!structure) return res.status(404).json({ error: 'Fee structure not found' });
      if (structure.cycle && feeStructureStartDate) {
        checkNewPlanStartDay({ tenant: req.tenant, startDay: feeStructureStartDate });
      }
    }

    // Study, coaching and tuition centers may omit it (the schema refuses a blank
    // elsewhere); the server then assigns the next free number.
    const autoNumber = !fields.admissionNo;
    if (!autoNumber) {
      const existing = await Student.findOne({ tenantId, admissionNo: fields.admissionNo });
      if (existing) return res.status(409).json({ error: 'Admission number already exists' });
    }

    // Without this a caller could point a student at another tenant's section.
    if (fields.sectionId && !(await sectionExists(tenantId, fields.sectionId))) {
      return res.status(404).json({ error: 'Section not found' });
    }
    if (aadhaar) {
      fields.aadhaarEnc = encryptField(aadhaar, tenantId);
      fields.aadhaarLast4 = aadhaar.slice(-4);
    }

    // Refused before the student exists, so a full batch never leaves a student with no place.
    if (fields.sectionId) await assertBatchHasRoom(tenantId, fields.sectionId);

    const student = await createStudentNumbered(tenantId, fields, autoNumber);
    await ensureEnrollment(tenantId, student);

    await auditStudent(req, 'student.create', student._id, {
      after: redactFields(student.toObject(), STUDENT_AUDIT_SECRETS),
    });

    if (aadhaar) {
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'student.aadhaar_set',
        target: { model: 'Student', id: student._id },
        ip: req.ip,
      });
    }

    const out = student.toObject();
    delete out.aadhaarEnc;
    const warnings = enrolmentWarnings({
      dateOfBirth: student.dateOfBirth,
      coaching: Boolean(student.sectionId) && resolveCentreProfile(req.tenant) === 'coaching',
    });
    if (warnings.length) out.warnings = warnings;

    // Like the login below, a failed assignment must not lose the saved student.
    if (structure) {
      try {
        if (structure.cycle) {
          await setCyclePlan({
            tenant: req.tenant,
            studentId: student._id,
            structure,
            startDay: feeStructureStartDate,
          });
        } else {
          await assignFeesToStudents({ studentIds: [student._id], feeStructureId, tenantId });
        }
      } catch (err) {
        logger.warn({ err, studentId: student._id }, 'fee structure could not be assigned');
        out.feeError = 'the fee structure could not be assigned';
      }
    }

    // A login is a nicety, never a reason to lose the student just saved: if it
    // cannot be made, say why next to the created record.
    if (email) {
      try {
        const studentRole = await Role.findOne({ tenantId, templateKey: 'student' }, '_id').lean();
        if (!studentRole) {
          out.loginError = 'No student role in this organization';
        } else {
          const { user, reason } = await provisionStudentAccount({
            tenant: req.tenant,
            student,
            email,
            studentRoleId: studentRole._id,
          });
          if (user) out.account = { email, status: user.status };
          else out.loginError = reason;
        }
      } catch (err) {
        logger.warn({ err, studentId: student._id }, 'student login could not be created');
        out.loginError = 'the login could not be created';
      }
    }
    res.status(201).json(out);
  } catch (err) {
    next(err);
  }
});

// userId -> { email, status } where status is pending_claim | active | suspended
// (a suspended membership wins over the account's own state).
async function accountsFor(tenantId, students) {
  const userIds = students.map((s) => s.userId).filter(Boolean);
  if (!userIds.length) return new Map();
  const [users, memberships] = await Promise.all([
    User.find({ _id: { $in: userIds } }, 'email status emailBouncedAt claimEmailSentAt').lean(),
    TenantMembership.find({ tenantId, userId: { $in: userIds } }, 'userId status').lean(),
  ]);
  const suspended = new Set(
    memberships.filter((m) => m.status === 'suspended').map((m) => String(m.userId))
  );
  return new Map(
    users.map((u) => [
      String(u._id),
      {
        email: u.email,
        emailBouncedAt: u.emailBouncedAt ?? null,
        claimEmailSentAt: u.claimEmailSentAt ?? null,
        status: suspended.has(String(u._id)) ? 'suspended' : u.status,
        membershipId: memberships.find((m) => String(m.userId) === String(u._id))?._id ?? null,
      },
    ])
  );
}

router.get('/students', requirePermission('students:read'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 20);
    const tenantId = req.tenant._id;

    let enrolledStudentIds;
    if (req.query.sectionId && isBatchOrgType(req.tenant.orgType)) {
      const enrollments = await Enrollment.find(
        { tenantId, sectionId: req.query.sectionId, status: 'active' },
        'studentId'
      ).lean();
      enrolledStudentIds = enrollments.map((e) => e.studentId);
    }

    const filter = buildStudentFilter(tenantId, req.query, {
      orgType: req.tenant.orgType,
      enrolledStudentIds,
    });

    const [students, total] = await Promise.all([
      Student.find(filter)
        .sort({ lastName: 1, firstName: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Student.countDocuments(filter),
    ]);

    // Logins are only shown to those who may give them: an address is not
    // something every reader of the roster needs.
    if (await userHasPermission(req, 'students:write')) {
      const accounts = await accountsFor(tenantId, students);
      for (const student of students)
        student.account = accounts.get(String(student.userId)) ?? null;
    } else {
      // The last four Aadhaar digits go to those who may edit the student too.
      for (const student of students) delete student.aadhaarLast4;
    }

    res.json({ students, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

// What the next auto-assigned admission number will be (study, coaching and
// tuition centers). Not reserved: the number is drawn again at save time.
router.get(
  '/students/next-admission-no',
  requirePermission('students:write'),
  async (req, res, next) => {
    try {
      if (!hasAutoNumbers(req.tenant.orgType)) {
        return res.status(404).json({ error: 'Admission numbers are typed for this organization' });
      }
      res.json({ admissionNo: await peekAdmissionNo(req.tenant._id) });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/students/:id', requirePermission('students:read'), async (req, res, next) => {
  try {
    const student = await Student.findOne({ _id: req.params.id, tenantId: req.tenant._id }).lean();
    if (!student) return res.status(404).json({ error: 'Not found' });
    if (await userHasPermission(req, 'students:write')) {
      const accounts = await accountsFor(req.tenant._id, [student]);
      student.account = accounts.get(String(student.userId)) ?? null;
    } else {
      delete student.aadhaarLast4;
    }
    res.json(student);
  } catch (err) {
    next(err);
  }
});

// The full Aadhaar number. Everything else shows only the last four digits, so
// this is the one place it is decrypted: it needs students:write, every read is
// audited (who and which student, never the number), and the response is not
// cached anywhere.
router.get('/students/:id/aadhaar', requirePermission('students:write'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const student = await Student.findOne({ _id: req.params.id, tenantId })
      .select('+aadhaarEnc')
      .lean();
    if (!student?.aadhaarEnc) return res.status(404).json({ error: 'No Aadhaar saved' });

    await auditLog({
      actorId: req.user.sub,
      tenantId: tenantId.toString(),
      action: 'student.aadhaar_revealed',
      target: { model: 'Student', id: student._id },
      ip: req.ip,
    });
    res.set('Cache-Control', 'no-store');
    res.json({ aadhaar: decryptField(student.aadhaarEnc, tenantId) });
  } catch (err) {
    next(err);
  }
});

router.patch('/students/:id', requirePermission('students:write'), async (req, res, next) => {
  try {
    // The schema is a whitelist: identity and ownership (admissionNo, userId,
    // tenantId, kind) and fields with their own route (placementConsent) are
    // not in it, so they cannot be written here, dotted paths included.
    const body = parseStudentBody(studentUpdateSchemaFor, req, res);
    if (!body) return;
    const tenantId = req.tenant._id;

    // The whole record: what the patch changes is diffed against it for the audit log.
    const current = await Student.findOne({ _id: req.params.id, tenantId }).lean();
    if (!current) return res.status(404).json({ error: 'Not found' });

    // The schema cannot see what is already stored, so the flag is checked here
    // against the record as it will be after this patch.
    const phoneAfter = 'phone' in body ? body.phone : current.phone;
    const sameAfter =
      'whatsappSameAsPhone' in body ? body.whatsappSameAsPhone : current.whatsappSameAsPhone;
    if (sameAfter && !phoneAfter)
      return res.status(400).json({ error: 'Add a phone number first' });

    const { aadhaar, statusReason, ...rest } = body;
    if (rest.sectionId && !(await sectionExists(tenantId, rest.sectionId))) {
      return res.status(404).json({ error: 'Section not found' });
    }
    if (rest.sectionId && String(rest.sectionId) !== String(current.sectionId)) {
      await assertBatchHasRoom(tenantId, rest.sectionId, current._id);
    }

    // A blank clears the field; anything else sets it.
    const set = {};
    const unset = {};
    for (const [key, value] of Object.entries(rest)) {
      if (value === '') unset[key] = '';
      else set[key] = value;
    }

    if (aadhaar === '') {
      unset.aadhaarEnc = '';
      unset.aadhaarLast4 = '';
    } else if (aadhaar) {
      set.aadhaarEnc = encryptField(aadhaar, tenantId);
      set.aadhaarLast4 = aadhaar.slice(-4);
    }

    // The date moves only on a real change, and a reason belongs to a non-active
    // status: it is dropped on return to active, or when the status changes and
    // no new reason comes with it.
    const statusChanged = Boolean(body.status) && body.status !== current.status;
    if (statusChanged) set.statusChangedAt = new Date();
    if ((body.status ?? current.status) === 'active') unset.statusReason = '';
    else if (statusReason) set.statusReason = statusReason;
    else if (statusChanged || statusReason === '') unset.statusReason = '';

    const update = {};
    if (Object.keys(set).length) update.$set = set;
    if (Object.keys(unset).length) update.$unset = unset;

    const student = await Student.findOneAndUpdate({ _id: req.params.id, tenantId }, update, {
      new: true,
    });
    if (!student) return res.status(404).json({ error: 'Not found' });
    if (set.sectionId) await ensureEnrollment(tenantId, student);

    // Cycle billing (study and tuition centers): a learner who withdraws stops being billed from today and gives
    // up their seats; one who comes back is billed again from today, never for the
    // days away.
    if (body.status && hasCycleBilling(req.tenant)) {
      await syncBillingWithStatus({
        tenant: req.tenant,
        studentId: student._id,
        to: body.status,
        actorId: req.user.sub,
        ip: req.ip,
      });
    }

    // What changed, field by field. A status change is its own entry so the
    // timeline can say "withdrawn" rather than "edited".
    const touched = [...Object.keys(set), ...Object.keys(unset)].filter(
      (k) => !STUDENT_AUDIT_SECRETS.includes(k) && k !== 'statusChangedAt'
    );
    const after = student.toObject();
    const pick = (doc, keys) => Object.fromEntries(keys.map((k) => [k, doc[k]]));
    const statusKeys = statusChanged
      ? touched.filter((k) => k === 'status' || k === 'statusReason')
      : [];
    const otherKeys = touched.filter((k) => !statusKeys.includes(k));
    const statusDiff = changedFields(pick(current, statusKeys), pick(after, statusKeys));
    if (statusDiff) await auditStudent(req, 'student.status_change', student._id, statusDiff);
    const updateDiff = changedFields(pick(current, otherKeys), pick(after, otherKeys));
    if (updateDiff) await auditStudent(req, 'student.update', student._id, updateDiff);

    // Setting or clearing the number is recorded too (never its value).
    if (aadhaar !== undefined) {
      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: aadhaar ? 'student.aadhaar_set' : 'student.aadhaar_cleared',
        target: { model: 'Student', id: student._id },
        ip: req.ip,
      });
    }
    res.json(student);
  } catch (err) {
    next(err);
  }
});

// One student's login. The existing import only reaches students it creates, so
// this is how a student added without an address (or imported before logins
// existed) gets one.
router.post(
  '/students/:id/account',
  requirePermission('students:write'),
  validate(studentAccountSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const student = await Student.findOne({ _id: req.params.id, tenantId });
      if (!student) return res.status(404).json({ error: 'Not found' });
      if (student.userId) {
        return res.status(409).json({ error: 'This student already has a login' });
      }

      const studentRole = await Role.findOne({ tenantId, templateKey: 'student' }, '_id').lean();
      if (!studentRole) {
        return res.status(409).json({ error: 'No student role in this organization' });
      }

      const { user, reason } = await provisionStudentAccount({
        tenant: req.tenant,
        student,
        email: req.body.email,
        studentRoleId: studentRole._id,
      });
      if (!user) return res.status(409).json({ error: `Could not give a login: ${reason}` });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'student.account_created',
        target: { model: 'Student', id: student._id },
        after: { email: req.body.email },
        ip: req.ip,
      });

      res.status(201).json({ userId: user._id, email: req.body.email });
    } catch (err) {
      next(err);
    }
  }
);

// Sends the login (claim) email to many students at once. Creating or importing
// students mails nobody; this is the deliberate step. Either an explicit list or
// `pendingOnly: true` (every student whose login was created but never mailed).
router.post(
  '/students/send-logins',
  requirePermission('students:write'),
  validate(sendStudentLoginsSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { studentIds } = req.body;
      const filter = { tenantId, userId: { $ne: null } };
      if (studentIds) filter._id = { $in: studentIds };
      const students = await Student.find(filter, 'userId').lean();
      const users = await User.find(
        { _id: { $in: students.map((s) => s.userId) }, status: 'pending_claim' },
        'email status claimEmailSentAt'
      ).lean();

      let sent = 0;
      let skipped = studentIds ? studentIds.length - students.length : 0;
      for (const user of users) {
        // The bulk "send to everyone" never re-mails someone already invited;
        // an explicit list does (that is the resend).
        if (!studentIds && user.claimEmailSentAt) continue;
        if (await sendClaimEmail({ tenant: req.tenant, user, email: user.email })) sent += 1;
      }
      skipped += students.length - sent;

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'student.claim_bulk_sent',
        target: { model: 'Tenant', id: tenantId },
        after: { sent, requested: studentIds?.length ?? null },
        ip: req.ip,
      });

      res.json({ sent, skipped });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/students/:id/account/resend',
  requirePermission('students:write'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const student = await Student.findOne({ _id: req.params.id, tenantId }, 'userId').lean();
      if (!student) return res.status(404).json({ error: 'Not found' });
      if (!student.userId) return res.status(409).json({ error: 'This student has no login yet' });

      const user = await User.findById(student.userId, 'email status').lean();
      const sent = user && (await sendClaimEmail({ tenant: req.tenant, user, email: user.email }));
      if (!sent) return res.status(409).json({ error: 'This student has already set a password' });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'student.claim_resent',
        target: { model: 'Student', id: student._id },
        ip: req.ip,
      });

      res.json({ message: 'Link sent' });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/students/:id/photo',
  requirePermission('students:write'),
  uploadImage.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Only image files are allowed' });
      const tenantId = req.tenant._id;
      const student = await Student.findOne({ _id: req.params.id, tenantId });
      if (!student) return res.status(404).json({ error: 'Not found' });

      const key = `students/${tenantId}/${student._id}/photo/${Date.now()}-${req.file.originalname}`;
      await uploadBuffer(key, req.file.buffer, req.file.mimetype);

      const previousKey = student.photoKey;
      student.photoKey = key;
      await student.save();

      await auditStudent(req, 'student.photo_set', student._id, {
        before: previousKey ? { photoKey: previousKey } : undefined,
        after: { photoKey: key },
      });

      res.json({ photoKey: key });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/students/:id/photo', requirePermission('students:read'), async (req, res, next) => {
  try {
    const student = await Student.findOne({
      _id: req.params.id,
      tenantId: req.tenant._id,
    }).lean();
    if (!student) return res.status(404).json({ error: 'Not found' });
    if (!student.photoKey) return res.status(404).json({ error: 'No photo' });

    const url = await getSignedUrl(student.photoKey, 3600);
    res.json({ url });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/students/:id/documents',
  requirePermission('students:write'),
  upload.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const kind = z
        .enum(DOCUMENT_KINDS)
        .default('other')
        .safeParse(req.body?.kind || undefined);
      if (!kind.success) return res.status(400).json({ error: 'Unknown document type' });
      const tenantId = req.tenant._id;
      const student = await Student.findOne({ _id: req.params.id, tenantId });
      if (!student) return res.status(404).json({ error: 'Not found' });

      const key = `students/${tenantId}/${student._id}/docs/${Date.now()}-${req.file.originalname}`;
      await uploadBuffer(key, req.file.buffer, req.file.mimetype);

      student.documents.push({
        name: req.body.name || req.file.originalname,
        key,
        kind: kind.data,
        uploadedAt: new Date(),
      });
      await student.save();

      const document = student.documents[student.documents.length - 1];
      await auditStudent(req, 'student.document_add', student._id, {
        after: { name: document.name, kind: document.kind },
      });

      res.json({ document });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/students/:id/documents/:index/download',
  requirePermission('students:read'),
  async (req, res, next) => {
    try {
      const student = await Student.findOne({
        _id: req.params.id,
        tenantId: req.tenant._id,
      }).lean();
      if (!student) return res.status(404).json({ error: 'Not found' });

      const doc = student.documents?.[Number(req.params.index)];
      if (!doc?.key) return res.status(404).json({ error: 'Document not found' });

      const url = await getSignedUrl(doc.key, 3600);
      await auditStudent(req, 'student.document_download', student._id, {
        after: { name: doc.name, kind: doc.kind },
      });
      res.json({ url });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/students/import',
  requirePermission('students:write'),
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

      // A batch picked in the form lands every row without its own section in it.
      // Section names repeat across classes, so a name column can be ambiguous;
      // an id cannot.
      let defaultSectionId;
      if (req.body?.sectionId) {
        if (!/^[a-f\d]{24}$/i.test(req.body.sectionId)) {
          return res.status(400).json({ error: 'Invalid batch' });
        }
        const picked = await Section.findOne({ _id: req.body.sectionId, tenantId }, '_id').lean();
        if (!picked) return res.status(404).json({ error: 'Batch not found' });
        defaultSectionId = picked._id;
      }

      let created = 0;
      let skipped = 0;
      let accountsProvisioned = 0;
      const errors = [];

      // Resolved once: an 'email' column provisions a claimable login for the
      // student, which needs the tenant's student role.
      const studentRole = await Role.findOne({ tenantId, templateKey: 'student' }, '_id').lean();

      for (const row of records) {
        try {
          // Validated by the same schema as the Add Student form (see mapImportRow).
          const mapped = mapImportRow(row, req.tenant.orgType);
          if (!mapped.ok) {
            errors.push({ row, reason: mapped.reason });
            continue;
          }
          const { fields, email, sectionName } = mapped;

          // A blank admissionNo only gets here on an auto-numbered org (the schema
          // refuses it elsewhere); it is numbered below and cannot be a duplicate.
          const autoNumber = !fields.admissionNo;
          if (!autoNumber) {
            const existing = await Student.findOne({ tenantId, admissionNo: fields.admissionNo });
            if (existing) {
              skipped++;
              continue;
            }
          }

          let resolvedSectionId = defaultSectionId;
          if (sectionName) {
            const section = await Section.findOne({ tenantId, name: sectionName });
            if (section) resolvedSectionId = section._id;
          }

          if (resolvedSectionId) await assertBatchHasRoom(tenantId, resolvedSectionId);

          const student = await createStudentNumbered(
            tenantId,
            { ...fields, sectionId: resolvedSectionId },
            autoNumber
          );
          await ensureEnrollment(tenantId, student);
          created++;

          // The email column is optional, and a row without one still imports:
          // a pupil too young for an address is the normal case, not an error.
          if (email) {
            if (!studentRole) {
              errors.push({ row, reason: 'No student role in this organization' });
            } else {
              const { user, reason } = await provisionStudentAccount({
                tenant: req.tenant,
                student,
                email,
                studentRoleId: studentRole._id,
              });
              if (user) accountsProvisioned++;
              else errors.push({ row, reason });
            }
          }
        } catch (rowErr) {
          errors.push({ row, reason: rowErr.message });
        }
      }

      res.json({ created, skipped, accountsProvisioned, errors });
    } catch (err) {
      next(err);
    }
  }
);

// ── Enrollments ───────────────────────────────────────────────────────────────
// Batch/section roster membership. Independent of Student.sectionId (a single
// homeroom) so a learner can be active in several sections at once — the
// shape tuition/coaching/study-center orgTypes need, where "section" means
// batch, not annual homeroom.

// With the training module on, `completed` is an admin's decision that the
// college is billed against. students:write is far broader, so setting or undoing
// it — through any enrolment route — also needs training:complete.
async function mayChangeCompletion(req, currentStatus, nextStatus) {
  if (!isModuleEnabled(req.tenant, 'training')) return true;
  const touchesCompletion =
    nextStatus === 'completed' || (currentStatus === 'completed' && nextStatus !== 'completed');
  return !touchesCompletion || userHasPermission(req, 'training:complete');
}

router.post('/enrollments', requirePermission('students:write'), async (req, res, next) => {
  try {
    const { studentId, sectionId, startDate, notes, overCapacity } = req.body;
    const tenantId = req.tenant._id;

    // Enrolling past a batch's capacity is the owner's call, not a desk user's.
    if (overCapacity === true && !(await userHasPermission(req, 'tenant:admin'))) {
      return res.status(403).json({ error: 'Only an administrator can enrol past capacity' });
    }

    // This upsert resets the row to `active`, which would undo a completion.
    const existing = await Enrollment.findOne({ tenantId, studentId, sectionId }, 'status').lean();
    if (!(await mayChangeCompletion(req, existing?.status, 'active'))) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // The limit is checked and the row written in one step (enrollment.service.js).
    const { value: enrollment, exceeded } = await withBatchRoom(
      tenantId,
      sectionId,
      studentId,
      { overCapacity: overCapacity === true },
      () =>
        Enrollment.findOneAndUpdate(
          { tenantId, studentId, sectionId },
          {
            $set: {
              status: 'active',
              startDate: startDate ? new Date(startDate) : new Date(),
              endDate: null,
              enrolledBy: req.user.sub,
              notes,
            },
          },
          { upsert: true, new: true, runValidators: true }
        )
    );

    // Joining a batch or shift is part of a learner's history. Re-sending an enrolment
    // that is already active changes nothing, so it is not recorded again.
    if (existing?.status !== 'active') {
      await auditStudent(req, 'student.enrolled', studentId, {
        after: { sectionId: enrollment.sectionId, enrollmentId: enrollment._id },
      });
    }
    if (exceeded) {
      await auditStudent(req, 'student.enrolled_over_capacity', studentId, {
        after: { sectionId: enrollment.sectionId, enrollmentId: enrollment._id },
      });
    }

    const out = enrollment.toObject();
    if (hasCoachingOrg(req.tenant.orgType) && resolveCentreProfile(req.tenant) === 'coaching') {
      const student = await Student.findOne({ _id: studentId, tenantId }, 'dateOfBirth').lean();
      const warnings = enrolmentWarnings({ dateOfBirth: student?.dateOfBirth, coaching: true });
      if (warnings.length) out.warnings = warnings;
    }
    res.status(201).json(out);
  } catch (err) {
    next(err);
  }
});

router.get('/enrollments', requirePermission('students:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    if (req.query.studentId) filter.studentId = req.query.studentId;
    if (req.query.sectionId) filter.sectionId = req.query.sectionId;
    if (req.query.status) filter.status = req.query.status;

    const enrollments = await Enrollment.find(filter).sort({ createdAt: -1 }).lean();
    res.json(enrollments);
  } catch (err) {
    next(err);
  }
});

router.patch('/enrollments/:id', requirePermission('students:write'), async (req, res, next) => {
  try {
    const { status, endDate, notes } = req.body;

    if (status) {
      const current = await Enrollment.findOne(
        { _id: req.params.id, tenantId: req.tenant._id },
        'status'
      ).lean();
      if (!(await mayChangeCompletion(req, current?.status, status))) {
        return res.status(403).json({ error: 'Forbidden' });
      }
    }

    const update = {};
    if (status) update.status = status;
    if (endDate !== undefined) update.endDate = endDate ? new Date(endDate) : null;
    if (notes !== undefined) update.notes = notes;

    const enrollment = await Enrollment.findOneAndUpdate(
      { _id: req.params.id, tenantId: req.tenant._id },
      { $set: update },
      { new: true, runValidators: true }
    );
    if (!enrollment) return res.status(404).json({ error: 'Not found' });
    // A learner who has left a shift no longer holds its seat.
    if (status === 'completed' || status === 'dropped') {
      await endAllocationsFor(req.tenant._id, enrollment.studentId, enrollment.sectionId);
    }
    res.json(enrollment);
  } catch (err) {
    next(err);
  }
});

// ── Timetable ─────────────────────────────────────────────────────────────────

// A coaching batch has lectures at times, not periods: the body is validated without a
// period number, which the service derives from the start time (utils/timeOverlap.js).
// Schools keep the period-number contract unchanged.
function validateTimetableEntry(req, res, next) {
  const coaching = hasCoachingOrg(req.tenant?.orgType);
  validate(coaching ? coachingTimetableEntrySchema : timetableEntrySchema)(req, res, (err) => {
    if (!err && coaching) req.body.periodNumber = periodNumberForStart(req.body.startTime);
    next(err);
  });
}

async function findTimetableConflicts(tenantId, entry, excludeId, { coaching = false } = {}) {
  const { academicYearId, sectionId, teacherId, room, dayOfWeek, periodNumber } = entry;
  if (coaching) {
    // The unique indexes only catch equal period numbers; times can overlap without that.
    const sameDay = await Timetable.find({ tenantId, academicYearId, dayOfWeek }).lean();
    const kind = findSlotOverlap(sameDay, entry, { excludeId });
    return kind ? OVERLAP_MESSAGES[kind] : null;
  }
  const base = { tenantId, academicYearId, dayOfWeek, periodNumber };
  if (excludeId) base._id = { $ne: excludeId };

  const teacherConflict = await Timetable.findOne({ ...base, teacherId });
  if (teacherConflict) return 'Teacher already has a class at this time';

  const sectionConflict = await Timetable.findOne({ ...base, sectionId });
  if (sectionConflict) return 'Section already has a class at this period';

  if (room) {
    const roomConflict = await Timetable.findOne({ ...base, room });
    if (roomConflict) return 'Room already booked at this period';
  }

  return null;
}

router.post(
  '/timetable/copy',
  requirePermission('tenant:admin'),
  validate(copyTimetableSchema),
  async (req, res, next) => {
    try {
      const { sectionId, fromYearId, toYearId } = req.body;
      const tenantId = req.tenant._id;

      const sourceEntries = await Timetable.find({
        tenantId,
        academicYearId: fromYearId,
        sectionId,
      }).lean();

      let copied = 0;
      let skipped = 0;
      for (const entry of sourceEntries) {
        try {
          await Timetable.create({
            tenantId,
            academicYearId: toYearId,
            sectionId: entry.sectionId,
            subjectId: entry.subjectId,
            teacherId: entry.teacherId,
            dayOfWeek: entry.dayOfWeek,
            periodNumber: entry.periodNumber,
            startTime: entry.startTime,
            endTime: entry.endTime,
            room: entry.room,
          });
          copied++;
        } catch (err) {
          if (err.code === 11000) {
            skipped++;
          } else {
            throw err;
          }
        }
      }

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'timetable.copy',
        target: { model: 'Timetable', id: null },
        after: { sectionId, fromYearId, toYearId, copied, skipped },
        ip: req.ip,
      });

      res.json({ copied, skipped });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/timetable/publish', requirePermission('students:read'), async (req, res, next) => {
  try {
    const { academicYearId, sectionId } = timetablePublishSchema.parse(req.query);
    const publish = await TimetablePublish.findOne({
      tenantId: req.tenant._id,
      academicYearId,
      sectionId,
    }).lean();

    res.json({ published: Boolean(publish), publish: publish ?? null });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/timetable/publish',
  requirePermission('tenant:admin'),
  validate(timetablePublishSchema),
  async (req, res, next) => {
    try {
      const { academicYearId, sectionId } = req.body;
      const tenantId = req.tenant._id;

      const publish = await TimetablePublish.findOneAndUpdate(
        { tenantId, academicYearId, sectionId },
        { $setOnInsert: { publishedAt: new Date(), publishedBy: req.user.sub } },
        { upsert: true, new: true }
      );

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'timetable.publish',
        target: { model: 'TimetablePublish', id: publish._id },
        ip: req.ip,
      });

      res.json(publish);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/timetable/unpublish',
  requirePermission('tenant:admin'),
  validate(timetablePublishSchema),
  async (req, res, next) => {
    try {
      const { academicYearId, sectionId } = req.body;
      const tenantId = req.tenant._id;

      await TimetablePublish.deleteOne({ tenantId, academicYearId, sectionId });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'timetable.unpublish',
        target: { model: 'TimetablePublish', id: null },
        after: { academicYearId, sectionId },
        ip: req.ip,
      });

      res.json({ unpublished: true });
    } catch (err) {
      next(err);
    }
  }
);

// A saved slot also records who teaches the subject to the section (see ensureAssignments).
// The slot is already saved, so a failure here is logged, never returned.
async function recordTeaching(entry) {
  try {
    await ensureAssignments({
      tenantId: entry.tenantId,
      academicYearId: entry.academicYearId,
      sectionId: entry.sectionId,
      subjectId: entry.subjectId,
      teacherId: entry.teacherId,
    });
  } catch (err) {
    logger.warn({ err }, 'could not record the teacher assignment for a timetable slot');
  }
}

router.post(
  '/timetable',
  requirePermission('tenant:admin'),
  validateTimetableEntry,
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const conflict = await findTimetableConflicts(tenantId, req.body, undefined, {
        coaching: hasCoachingOrg(req.tenant.orgType),
      });
      if (conflict) return res.status(409).json({ error: conflict });

      const entry = await Timetable.create({ tenantId, ...req.body });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'timetable.create',
        target: { model: 'Timetable', id: entry._id },
        after: entry.toObject(),
        ip: req.ip,
      });
      await recordTeaching(entry);

      res.status(201).json(entry);
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ error: 'Timetable slot conflict' });
      next(err);
    }
  }
);

router.put(
  '/timetable/:id',
  requirePermission('tenant:admin'),
  validateTimetableEntry,
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const conflict = await findTimetableConflicts(tenantId, req.body, req.params.id, {
        coaching: hasCoachingOrg(req.tenant.orgType),
      });
      if (conflict) return res.status(409).json({ error: conflict });

      const entry = await Timetable.findOneAndUpdate(
        { _id: req.params.id, tenantId },
        { $set: req.body },
        { new: true, runValidators: true }
      );
      if (!entry) return res.status(404).json({ error: 'Not found' });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'timetable.update',
        target: { model: 'Timetable', id: entry._id },
        after: entry.toObject(),
        ip: req.ip,
      });
      await recordTeaching(entry);

      res.json(entry);
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ error: 'Timetable slot conflict' });
      next(err);
    }
  }
);

router.get('/timetable', requirePermission('students:read'), async (req, res, next) => {
  try {
    const query = timetableQuerySchema.parse(req.query);
    const tenantId = req.tenant._id;
    const filter = { tenantId };
    if (query.sectionId) filter.sectionId = query.sectionId;
    if (query.teacherId) filter.teacherId = query.teacherId;
    if (query.yearId) filter.academicYearId = query.yearId;

    const [entries, publishes] = await Promise.all([
      Timetable.find(filter)
        .populate('subjectId', 'name code')
        .populate('sectionId', 'name')
        .sort({ dayOfWeek: 1, periodNumber: 1 })
        .lean(),
      TimetablePublish.find({ tenantId }).lean(),
    ]);

    // teacherId refs User (no name fields) — StaffMember holds the display
    // name and links back via userId, so join it separately for the grid.
    const teacherIds = [...new Set(entries.map((e) => String(e.teacherId)))];
    const staffMembers = await StaffMember.find(
      { tenantId, userId: { $in: teacherIds } },
      'firstName lastName userId'
    ).lean();
    const staffByUserId = new Map(staffMembers.map((s) => [String(s.userId), s]));

    const impersonated = effectivePermissionsFor(req.user);
    const permissions =
      impersonated ?? (await resolvePermissions(req.user.sub, tenantId.toString()));
    const isAdmin = permissions.includes('tenant:admin');

    const publishedKeys = new Set(publishes.map((p) => `${p.academicYearId}:${p.sectionId}`));
    // populate() turns sectionId into {_id, name} — key on the raw id, not the populated doc.
    const entriesForFilter = entries.map((e) => ({
      ...e,
      sectionId: e.sectionId?._id ?? e.sectionId,
    }));
    const visibleIds = new Set(
      filterVisibleTimetableEntries(entriesForFilter, publishedKeys, isAdmin).map((e) =>
        String(e._id)
      )
    );
    const result = entries
      .filter((e) => visibleIds.has(String(e._id)))
      .map((e) => ({
        ...e,
        teacher: staffByUserId.get(String(e.teacherId)) ?? null,
        published: publishedKeys.has(`${e.academicYearId}:${e.sectionId?._id ?? e.sectionId}`),
      }));

    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.delete('/timetable/:id', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const entry = await Timetable.findOneAndDelete({
      _id: req.params.id,
      tenantId,
    });
    if (!entry) return res.status(404).json({ error: 'Not found' });

    await auditLog({
      actorId: req.user.sub,
      tenantId: tenantId.toString(),
      action: 'timetable.delete',
      target: { model: 'Timetable', id: entry._id },
      before: entry.toObject(),
      ip: req.ip,
    });

    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// ── Attendance ────────────────────────────────────────────────────────────────

router.post(
  '/attendance',
  requirePermission('attendance:write'),
  rejectSeatsOrg,
  validate(markAttendanceSchema),
  async (req, res, next) => {
    try {
      const { date, sectionId, subjectId, records } = req.body;
      const tenantId = req.tenant._id;
      const markedBy = req.user.sub;
      const normalizedSubjectId = subjectId ?? null;
      await assertAllRefs(tenantId, [
        { sectionId, subjectId },
        ...records.map((r) => ({ studentId: r.entityId })),
      ]);

      const ops = records.map(({ entityId, status, note }) => ({
        updateOne: {
          filter: {
            tenantId,
            date,
            entityType: 'student',
            entityId,
            subjectId: normalizedSubjectId,
            // A roll-call is never a lecture's record: keep it off the session records
            // that share its subject and day (coaching sessions, TICKET-012).
            sessionId: null,
          },
          update: {
            $set: {
              tenantId,
              date,
              entityType: 'student',
              entityId,
              sectionId,
              subjectId: normalizedSubjectId,
              status,
              markedBy,
              note,
            },
          },
          upsert: true,
        },
      }));

      await AttendanceRecord.bulkWrite(ops);
      res.json({ saved: ops.length });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/attendance', requirePermission('attendance:read'), async (req, res, next) => {
  try {
    const query = attendanceQuerySchema.parse(req.query);
    const filter = { tenantId: req.tenant._id };
    if (query.sectionId) filter.sectionId = query.sectionId;
    if (query.entityId) filter.entityId = query.entityId;
    if (query.entityType) filter.entityType = query.entityType;
    if (query.subjectId) filter.subjectId = query.subjectId;
    if (query.date) filter.date = query.date;
    if (query.from || query.to) {
      filter.date = {};
      if (query.from) filter.date.$gte = query.from;
      if (query.to) filter.date.$lte = query.to;
    }

    const records = await AttendanceRecord.find(filter).sort({ date: -1 }).lean();
    res.json(records);
  } catch (err) {
    next(err);
  }
});

router.get('/attendance/trend', requirePermission('attendance:read'), async (req, res, next) => {
  try {
    const { days } = attendanceTrendQuerySchema.parse(req.query);
    const tenantId = req.tenant._id;
    const to = new Date();
    to.setUTCHours(0, 0, 0, 0);
    const from = new Date(to.getTime() - (days - 1) * 24 * 60 * 60 * 1000);

    const daily = await AttendanceRecord.aggregate([
      { $match: { tenantId, entityType: 'student', date: { $gte: from, $lte: to } } },
      {
        $group: {
          _id: '$date',
          totalCount: { $sum: 1 },
          presentCount: {
            $sum: { $cond: [{ $in: ['$status', ['present', 'late']] }, 1, 0] },
          },
        },
      },
    ]);

    const dailyStats = daily.map((d) => ({
      date: d._id,
      presentCount: d.presentCount,
      totalCount: d.totalCount,
    }));

    res.json(bucketAttendanceTrend(dailyStats, days));
  } catch (err) {
    next(err);
  }
});

router.get('/attendance/report', requirePermission('attendance:read'), async (req, res, next) => {
  try {
    const query = attendanceReportQuerySchema.parse(req.query);
    const tenantId = req.tenant._id;
    const to = query.to ?? new Date();
    const from =
      query.from ?? new Date(to.getTime() - DEFAULT_REPORT_RANGE_DAYS * 24 * 60 * 60 * 1000);

    const recordFilter = {
      tenantId,
      sectionId: query.sectionId,
      entityType: 'student',
      date: { $gte: from, $lte: to },
    };
    if (query.subjectId) recordFilter.subjectId = query.subjectId;

    const [students, records] = await Promise.all([
      Student.find({ tenantId, sectionId: query.sectionId, status: 'active' })
        .sort({ lastName: 1, firstName: 1 })
        .lean(),
      AttendanceRecord.find(recordFilter).lean(),
    ]);

    const { students: studentStats, classAveragePct } = computeAttendanceStats(
      students,
      records,
      DEFAULTER_THRESHOLD_PCT
    );

    res.json({
      from,
      to,
      thresholdPct: DEFAULTER_THRESHOLD_PCT,
      classAveragePct,
      students: studentStats,
    });
  } catch (err) {
    next(err);
  }
});

// ── Grades ────────────────────────────────────────────────────────────────────

function lockKey({ sectionId, subjectId, termId, assessmentType }) {
  return `${sectionId}:${subjectId}:${termId}:${assessmentType}`;
}

// Builds bulkWrite ops for a batch of already-validated grade rows, after
// checking every distinct {sectionId,subjectId,termId,assessmentType} scope
// touched by the batch against GradeLock — shared by the manual save route
// and the CSV import route so the lock-check/letterGrade-recompute logic
// isn't duplicated between them.
async function buildGradeUpsertOps(tenantId, gradedBy, rows) {
  await assertAllRefs(tenantId, rows);

  // A mark is stored once per student, subject, term and type, whatever section it is sent
  // under. So the lock that counts is also the one on the section it is already stored in:
  // without this, naming another section would overwrite a published mark.
  const stored = await Grade.find(
    {
      tenantId,
      studentId: { $in: [...new Set(rows.map((r) => r.studentId))] },
      subjectId: { $in: [...new Set(rows.map((r) => r.subjectId))] },
      termId: { $in: [...new Set(rows.map((r) => r.termId))] },
    },
    'studentId sectionId subjectId termId assessmentType'
  ).lean();
  const markKey = (g) => `${g.studentId}:${g.subjectId}:${g.termId}:${g.assessmentType}`;
  const sent = new Set(rows.map(markKey));
  const touched = [...rows, ...stored.filter((g) => sent.has(markKey(g)))];

  const scopes = [...new Map(touched.map((r) => [lockKey(r), r])).values()];
  const locks = await GradeLock.find({
    tenantId,
    $or: scopes.map(({ sectionId, subjectId, termId, assessmentType }) => ({
      sectionId,
      subjectId,
      termId,
      assessmentType,
    })),
  }).lean();
  const lockedKeys = new Set(locks.map(lockKey));

  const lockedRows = touched.filter((r) => lockedKeys.has(lockKey(r)));
  if (lockedRows.length > 0) {
    return {
      error: 'Grades are locked for one or more selected scopes',
      lockedKeys: [...lockedKeys],
    };
  }

  const ops = rows.map((row) => ({
    updateOne: {
      filter: {
        tenantId,
        studentId: row.studentId,
        subjectId: row.subjectId,
        termId: row.termId,
        assessmentType: row.assessmentType,
      },
      update: {
        $set: {
          tenantId,
          studentId: row.studentId,
          sectionId: row.sectionId,
          subjectId: row.subjectId,
          termId: row.termId,
          academicYearId: row.academicYearId,
          assessmentType: row.assessmentType,
          score: row.score,
          letterGrade: scoreToLetter(row.score),
          weightage: row.weightage ?? 1,
          gradedBy,
          remarks: row.remarks,
        },
      },
      upsert: true,
    },
  }));

  return { ops };
}

router.post(
  '/grades',
  requirePermission('grades:write'),
  validate(saveGradesSchema),
  async (req, res, next) => {
    try {
      const { grades } = req.body;
      const tenantId = req.tenant._id;
      const gradedBy = req.user.sub;

      const { ops, error, lockedKeys } = await buildGradeUpsertOps(tenantId, gradedBy, grades);
      if (error) return res.status(409).json({ error, lockedKeys });

      await Grade.bulkWrite(ops);

      await auditLog({
        actorId: gradedBy,
        tenantId: tenantId.toString(),
        action: 'grades.save',
        target: { model: 'Grade', id: null },
        after: { count: ops.length },
        ip: req.ip,
      });

      res.json({ saved: ops.length });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/grades', requirePermission('grades:read'), async (req, res, next) => {
  try {
    const query = gradesQuerySchema.parse(req.query);
    const filter = { tenantId: req.tenant._id };
    if (query.studentId) filter.studentId = query.studentId;
    if (query.sectionId) filter.sectionId = query.sectionId;
    if (query.subjectId) filter.subjectId = query.subjectId;
    if (query.termId) filter.termId = query.termId;
    if (query.assessmentType) filter.assessmentType = query.assessmentType;

    const grades = await Grade.find(filter)
      .populate('studentId', 'firstName lastName admissionNo')
      .populate('subjectId', 'name code')
      .lean();

    res.json(grades);
  } catch (err) {
    next(err);
  }
});

router.get('/grades/report', requirePermission('grades:read'), async (req, res, next) => {
  try {
    const { sectionId, subjectId, termId, assessmentType } = gradesReportQuerySchema.parse(
      req.query
    );
    const tenantId = req.tenant._id;

    const [students, grades] = await Promise.all([
      Student.find({ tenantId, sectionId }).lean(),
      Grade.find({
        tenantId,
        sectionId,
        subjectId,
        termId,
        // Baseline and mock-interview scores are training diagnostics, not term
        // results: left in, they would be averaged into every student's score.
        assessmentType: assessmentType ?? { $nin: REPORT_CARD_EXCLUDED_ASSESSMENT_TYPES },
      }).lean(),
    ]);

    res.json(computeGradeStats(students, grades));
  } catch (err) {
    next(err);
  }
});

// School-wide, not per-section — unlike /grades/report, which requires a
// sectionId. Only active students are counted, so a withdrawn/graduated
// student's old grades don't drag the average down.
router.get('/grades/summary', requirePermission('grades:read'), async (req, res, next) => {
  try {
    const { termId } = gradesSummaryQuerySchema.parse(req.query);
    const tenantId = req.tenant._id;
    const gradeFilter = {
      tenantId,
      assessmentType: { $nin: REPORT_CARD_EXCLUDED_ASSESSMENT_TYPES },
    };
    if (termId) gradeFilter.termId = termId;

    const [students, grades] = await Promise.all([
      Student.find({ tenantId, status: 'active' }).lean(),
      Grade.find(gradeFilter).lean(),
    ]);

    res.json(computeGradeStats(students, grades));
  } catch (err) {
    next(err);
  }
});

router.post(
  '/grades/import',
  requirePermission('grades:write'),
  upload.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

      const { sectionId, subjectId, termId, academicYearId, assessmentType } = req.body;
      if (!sectionId || !subjectId || !termId || !academicYearId) {
        return res
          .status(400)
          .json({ error: 'sectionId, subjectId, termId, academicYearId required' });
      }

      const records = parse(req.file.buffer, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
      });

      const tenantId = req.tenant._id;
      const gradedBy = req.user.sub;
      const errors = [];
      const rows = [];

      for (const row of records) {
        try {
          const { admissionNo, score, remarks } = row;
          if (!admissionNo || score === undefined || score === '') {
            errors.push({ row, reason: 'Missing admissionNo or score' });
            continue;
          }

          const student = await Student.findOne({ tenantId, admissionNo });
          if (!student) {
            errors.push({ row, reason: 'Unknown admissionNo' });
            continue;
          }

          const parsed = saveGradesSchema.shape.grades.element.parse({
            studentId: student._id.toString(),
            sectionId,
            subjectId,
            termId,
            academicYearId,
            assessmentType: assessmentType || 'final',
            score,
            remarks: remarks || undefined,
          });
          rows.push(parsed);
        } catch (rowErr) {
          errors.push({ row, reason: rowErr.message });
        }
      }

      let saved = 0;
      if (rows.length > 0) {
        const { ops, error, lockedKeys } = await buildGradeUpsertOps(tenantId, gradedBy, rows);
        if (error) return res.status(409).json({ error, lockedKeys });
        await Grade.bulkWrite(ops);
        saved = ops.length;
      }

      await auditLog({
        actorId: gradedBy,
        tenantId: tenantId.toString(),
        action: 'grades.import',
        target: { model: 'Grade', id: null },
        after: { saved, errors: errors.length },
        ip: req.ip,
      });

      res.json({ saved, errors });
    } catch (err) {
      next(err);
    }
  }
);

// Takes back a mark entered by mistake. The lock that counts is the one on the section the
// mark is stored in, not one the caller names.
router.delete('/grades/:id', requirePermission('grades:write'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const { id } = req.params;
    const grade = mongoose.isValidObjectId(id)
      ? await Grade.findOne({ _id: id, tenantId }).lean()
      : null;
    if (!grade) return res.status(404).json({ error: 'Not found' });

    const { sectionId, subjectId, termId, assessmentType } = grade;
    if (await GradeLock.exists({ tenantId, sectionId, subjectId, termId, assessmentType })) {
      return res.status(409).json({ error: 'This mark is published. Unpublish it first.' });
    }
    await Grade.deleteOne({ _id: id, tenantId });

    await auditLog({
      actorId: req.user.sub,
      tenantId: tenantId.toString(),
      action: 'grades.delete',
      target: { model: 'Grade', id: grade._id },
      before: grade,
      ip: req.ip,
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

router.get('/grades/lock', requirePermission('grades:read'), async (req, res, next) => {
  try {
    const { sectionId, subjectId, termId, assessmentType } = gradeLockSchema.parse(req.query);
    const lock = await GradeLock.findOne({
      tenantId: req.tenant._id,
      sectionId,
      subjectId,
      termId,
      assessmentType,
    }).lean();

    res.json({ locked: Boolean(lock), lock: lock ?? null });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/grades/lock',
  requirePermission('grades:publish'),
  validate(gradeLockSchema),
  async (req, res, next) => {
    try {
      const { sectionId, subjectId, termId, assessmentType } = req.body;
      const tenantId = req.tenant._id;
      await assertRefs(tenantId, { sectionId, subjectId, termId });

      const lock = await GradeLock.findOneAndUpdate(
        { tenantId, sectionId, subjectId, termId, assessmentType },
        { $setOnInsert: { publishedAt: new Date(), publishedBy: req.user.sub } },
        { upsert: true, new: true }
      );

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'grades.lock',
        target: { model: 'GradeLock', id: lock._id },
        ip: req.ip,
      });

      res.json(lock);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/grades/unlock',
  requirePermission('grades:publish'),
  validate(gradeLockSchema),
  async (req, res, next) => {
    try {
      const { sectionId, subjectId, termId, assessmentType } = req.body;
      const tenantId = req.tenant._id;

      await GradeLock.deleteOne({ tenantId, sectionId, subjectId, termId, assessmentType });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'grades.unlock',
        target: { model: 'GradeLock', id: null },
        after: { sectionId, subjectId, termId, assessmentType },
        ip: req.ip,
      });

      res.json({ unlocked: true });
    } catch (err) {
      next(err);
    }
  }
);

// ── Report Card ───────────────────────────────────────────────────────────────

router.post(
  '/report-card/generate',
  requirePermission('grades:publish'),
  validate(reportCardGenerateSchema),
  async (req, res, next) => {
    try {
      const { termId, sectionId } = req.body;
      const tenantId = req.tenant._id;
      const tenantIdStr = tenantId.toString();

      const [section, term] = await Promise.all([
        Section.findOne({ _id: sectionId, tenantId }).lean(),
        Term.findOne({ _id: termId, tenantId }).lean(),
      ]);
      if (!section) return res.status(404).json({ error: 'Section not found' });
      if (!term) return res.status(404).json({ error: 'Term not found' });

      const pendingJobs = await reportCardQueue.getJobs(['waiting', 'active'], 0, 50);
      const existing = findMatchingJob(pendingJobs, {
        tenantId: tenantIdStr,
        sectionId,
        termId,
      });
      if (existing) {
        return res.json({ jobId: existing.id, existing: true });
      }

      const job = await reportCardQueue.add('generate', {
        tenantId: tenantIdStr,
        termId,
        sectionId,
        requestedBy: req.user.sub,
      });

      await ReportCardBatch.create({
        tenantId,
        sectionId,
        termId,
        requestedBy: req.user.sub,
        jobId: job.id,
        status: 'queued',
      });

      await auditLog({
        tenantId,
        actorId: req.user.sub,
        action: 'report-card.generate',
        target: { model: 'Section', id: sectionId },
        after: { sectionId, termId, jobId: job.id },
        ip: req.ip,
      });

      res.json({ jobId: job.id, existing: false });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/report-card/status/:jobId',
  requirePermission('grades:read'),
  async (req, res, next) => {
    try {
      const job = await reportCardQueue.getJob(req.params.jobId);
      if (!job || job.data?.tenantId !== req.tenant._id.toString()) {
        return res.status(404).json({ error: 'Job not found' });
      }

      const state = await job.getState();
      const result = job.returnvalue;
      // job.progress is BullMQ's built-in per-job progress field — the worker calls
      // job.updateProgress({ completed, total }) once per student; defaults to the
      // number 0 until the worker's first update lands, so only surface it once it's
      // actually the { completed, total } shape the mobile progress ring expects.
      const progress = job.progress && typeof job.progress === 'object' ? job.progress : null;

      res.json({ jobId: job.id, state, result, progress });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/report-card/history', requirePermission('grades:read'), async (req, res, next) => {
  try {
    const { sectionId, termId } = reportCardHistoryQuerySchema.parse(req.query);
    const tenantId = req.tenant._id;

    const batches = await ReportCardBatch.find({ tenantId, sectionId, termId })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    const withUrls = await Promise.all(
      batches.map(async (b) => ({
        _id: b._id,
        status: b.status,
        jobId: b.jobId,
        createdAt: b.createdAt,
        error: b.error ?? null,
        url: b.status === 'completed' && b.s3Key ? await getSignedUrl(b.s3Key, 3600) : null,
      }))
    );

    res.json(withUrls);
  } catch (err) {
    next(err);
  }
});

// One sample card, drawn synchronously from an unsaved draft laid over the saved
// settings. Nothing is queued, stored or audited. Uses the saved logo (the draft
// cannot carry one). Every request renders a PDF, hence the limiter.
const reportCardPreviewLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: env.NODE_ENV === 'production' ? 30 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many previews, try again in a minute' },
});

router.post(
  '/report-card/preview',
  requirePermission('grades:publish'),
  reportCardPreviewLimiter,
  validate(reportCardPreviewSchema),
  async (req, res, next) => {
    try {
      const { sectionId, config: draft } = req.body;
      const tenantId = req.tenant._id;

      let student = null;
      let sectionLabel;
      if (sectionId) {
        const section = await Section.findOne({ _id: sectionId, tenantId })
          .populate('classId', 'name')
          .lean();
        if (!section) return res.status(404).json({ error: 'Section not found' });
        sectionLabel = section.classId?.name
          ? `${section.classId.name} - ${section.name}`
          : section.name;
        student = await Student.findOne({ tenantId, sectionId, status: 'active' })
          .sort({ admissionNo: 1 })
          .select('firstName lastName admissionNo')
          .lean();
      }

      const config = resolveReportCardConfig({
        ...req.tenant,
        settings: {
          ...req.tenant.settings,
          reportCard: { ...req.tenant.settings?.reportCard, ...draft },
        },
      });
      const logo = await loadReportCardLogo(config.logoKey);

      const pdf = await renderReportCardPdf(
        buildPreviewInput({ student, sectionLabel, config, logo })
      );
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="report-card-preview.pdf"',
        'Cache-Control': 'no-store',
      });
      res.send(pdf);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
