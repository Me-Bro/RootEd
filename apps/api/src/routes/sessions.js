import { Router } from 'express';
import {
  generateSessionsSchema,
  sessionListQuerySchema,
  createSessionSchema,
  cancelSessionSchema,
  markSessionSchema,
  missedQuerySchema,
  monthQuerySchema,
} from '@rooted/shared/schemas';
import { authenticate } from '../middleware/authenticate.js';
import { requirePermission, userHasPermission } from '../middleware/requirePermission.js';
import { requireCoachingOrg } from '../middleware/requireCoachingOrg.js';
import { validate } from '../middleware/validate.js';
import { auditLog } from '../services/audit.service.js';
import { alertAbsentees } from '../services/alerts/triggers.js';
import {
  generateSessions,
  createSession,
  cancelSession,
  listSessions,
  getSessionWithRoster,
  markSessionAttendance,
  missedSessions,
  sessionWorkload,
} from '../services/classSession.service.js';

// Dated lectures of a coaching or tuition batch, generated from the weekly timetable, and
// the attendance taken per lecture. Mounted under /academic right after the academic router.
// The orgType gate is on every route (not router-level): this router shares /academic with
// the study-center routers, and a router-level 403 would answer for their paths too.
// orgBoundaryRoutes.test.js fails if a route here lacks it.
const router = Router();

router.use(authenticate);

const audit = (req, action, target, after) =>
  auditLog({
    actorId: req.user.sub,
    tenantId: req.tenant._id.toString(),
    action,
    target,
    after,
    ip: req.ip,
  });

// The range may come as a query string (`?from&to`) or in the body.
const rangeInput = (req) => ({ ...req.query, ...req.body });

router.post(
  '/sessions/generate',
  requireCoachingOrg,
  requirePermission('tenant:admin'),
  async (req, res, next) => {
    try {
      const input = generateSessionsSchema.parse(rangeInput(req));
      const result = await generateSessions({
        tenantId: req.tenant._id,
        ...input,
        createdBy: req.user.sub,
      });
      await audit(
        req,
        'classSession.generate',
        { model: 'ClassSession', id: null },
        { ...input, ...result }
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/sessions',
  requireCoachingOrg,
  requirePermission('tenant:admin'),
  validate(createSessionSchema),
  async (req, res, next) => {
    try {
      const session = await createSession({
        tenantId: req.tenant._id,
        createdBy: req.user.sub,
        ...req.body,
      });
      await audit(
        req,
        'classSession.create',
        { model: 'ClassSession', id: session._id },
        session.toObject()
      );
      res.status(201).json(session);
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/sessions',
  requireCoachingOrg,
  requirePermission('attendance:read'),
  async (req, res, next) => {
    try {
      const query = sessionListQuerySchema.parse(req.query);
      res.json(await listSessions({ tenantId: req.tenant._id, ...query }));
    } catch (err) {
      next(err);
    }
  }
);

// Before /sessions/:id, which would read "workload" as an id.
router.get(
  '/sessions/workload',
  requireCoachingOrg,
  requirePermission('attendance:read'),
  async (req, res, next) => {
    try {
      const { month } = monthQuerySchema.parse(req.query);
      // Hours per teacher are pay data: anyone who may not read staff sees only their own.
      const all = await userHasPermission(req, 'staff:read');
      res.json(
        await sessionWorkload({
          tenantId: req.tenant._id,
          month,
          teacherId: all ? undefined : req.user.sub,
        })
      );
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/sessions/:id',
  requireCoachingOrg,
  requirePermission('attendance:read'),
  async (req, res, next) => {
    try {
      res.json(await getSessionWithRoster({ tenantId: req.tenant._id, id: req.params.id }));
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/sessions/:id/cancel',
  requireCoachingOrg,
  requirePermission('tenant:admin'),
  validate(cancelSessionSchema),
  async (req, res, next) => {
    try {
      const session = await cancelSession({
        tenantId: req.tenant._id,
        id: req.params.id,
        reason: req.body.reason,
        cancelledBy: req.user.sub,
      });
      await audit(
        req,
        'classSession.cancel',
        { model: 'ClassSession', id: session._id },
        session.toObject()
      );
      res.json(session);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/sessions/:id/attendance',
  requireCoachingOrg,
  requirePermission('attendance:write'),
  validate(markSessionSchema),
  async (req, res, next) => {
    try {
      const { session, saved, counts, absentees } = await markSessionAttendance({
        tenantId: req.tenant._id,
        id: req.params.id,
        exceptions: req.body.exceptions,
        topic: req.body.topic,
        markedBy: req.user.sub,
      });
      await audit(
        req,
        'classSession.attendance',
        { model: 'ClassSession', id: session._id },
        { saved, counts }
      );
      res.json({ saved, counts, session });
      // After the response, in the background: an alert can never fail the save (EH6).
      alertAbsentees({ tenant: req.tenant, session, absentees });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/attendance/missed',
  requireCoachingOrg,
  requirePermission('attendance:read'),
  async (req, res, next) => {
    try {
      const { studentId } = missedQuerySchema.parse(req.query);
      res.json(await missedSessions({ tenantId: req.tenant._id, studentId }));
    } catch (err) {
      next(err);
    }
  }
);

export default router;
