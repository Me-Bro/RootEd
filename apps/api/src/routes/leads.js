import { Router } from 'express';
import {
  createLeadSchema,
  updateLeadSchema,
  leadStageSchema,
  leadNoteSchema,
  leadDemoSchema,
  admitLeadSchema,
  leadListQuerySchema,
  leadReportQuerySchema,
} from '@rooted/shared/schemas';
import { authenticate } from '../middleware/authenticate.js';
import { requirePermission } from '../middleware/requirePermission.js';
import { requireCoachingOrg } from '../middleware/requireCoachingOrg.js';
import { validate } from '../middleware/validate.js';
import { auditLog } from '../services/audit.service.js';
import {
  addNote,
  admitLead,
  changeStage,
  createLead,
  eraseLeadContact,
  followUps,
  funnelReport,
  listLeads,
  loadLead,
  scheduleDemo,
  updateLead,
  withBatchNames,
} from '../services/lead.service.js';

// The enquiry funnel of coaching and tuition centers (TICKET-012 phase 6): enquiry, follow-up,
// demo class, admission. Mounted at /leads after resolveTenant(). The org gate is on EVERY
// route (orgBoundaryRoutes.test.js fails if one lacks it), and runs before the permission so a
// school's admin gets the organization answer, not a permission one.
const router = Router();

router.use(authenticate);

const audit = (req, action, target, extra = {}) =>
  auditLog({
    actorId: req.user.sub,
    tenantId: req.tenant._id.toString(),
    action,
    target,
    ip: req.ip,
    ...extra,
  });
const auditLead = (req, action, id, extra) => audit(req, action, { model: 'Lead', id }, extra);

const read = [requireCoachingOrg, requirePermission('leads:read')];
const write = [requireCoachingOrg, requirePermission('leads:write')];

router.get('/', ...read, async (req, res, next) => {
  try {
    const { stage, q } = leadListQuerySchema.parse(req.query);
    res.json({ leads: await listLeads({ tenantId: req.tenant._id, stage, q }) });
  } catch (err) {
    next(err);
  }
});

// Before /:id, which would take "followups" and "report" for an id.
router.get('/followups', ...read, async (req, res, next) => {
  try {
    res.json(await followUps({ tenant: req.tenant }));
  } catch (err) {
    next(err);
  }
});

router.get('/report', ...read, async (req, res, next) => {
  try {
    const { from, to } = leadReportQuerySchema.parse(req.query);
    res.json(await funnelReport({ tenant: req.tenant, from, to }));
  } catch (err) {
    next(err);
  }
});

router.post('/', ...write, validate(createLeadSchema), async (req, res, next) => {
  try {
    const { lead, duplicate } = await createLead({
      tenantId: req.tenant._id,
      input: req.body,
      createdBy: req.user.sub,
    });
    if (!duplicate) await auditLead(req, 'lead.create', lead._id, { after: lead });
    res.status(duplicate ? 200 : 201).json({ lead, duplicate });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', ...read, async (req, res, next) => {
  try {
    const lead = (await loadLead(req.tenant._id, req.params.id)).toObject();
    const [decorated] = await withBatchNames(req.tenant._id, [lead]);
    res.json(decorated);
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', ...write, validate(updateLeadSchema), async (req, res, next) => {
  try {
    const { before, after } = await updateLead({
      tenantId: req.tenant._id,
      id: req.params.id,
      input: req.body,
    });
    await auditLead(req, 'lead.update', after._id, { before, after });
    res.json(after);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/notes', ...write, validate(leadNoteSchema), async (req, res, next) => {
  try {
    const lead = await addNote({
      tenantId: req.tenant._id,
      id: req.params.id,
      text: req.body.text,
      nextFollowUpAt: req.body.nextFollowUpAt,
      by: req.user.sub,
    });
    await auditLead(req, 'lead.note', lead._id);
    res.status(201).json(lead);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/stage', ...write, validate(leadStageSchema), async (req, res, next) => {
  try {
    const { before, after } = await changeStage({
      tenantId: req.tenant._id,
      id: req.params.id,
      stage: req.body.stage,
      reason: req.body.reason,
      by: req.user.sub,
    });
    await auditLead(req, 'lead.stage', after._id, {
      before: { stage: before.stage },
      after: { stage: after.stage, lostReason: after.lostReason },
    });
    res.json(after);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/demo', ...write, validate(leadDemoSchema), async (req, res, next) => {
  try {
    const { lead, session } = await scheduleDemo({
      tenantId: req.tenant._id,
      id: req.params.id,
      input: req.body,
      by: req.user.sub,
    });
    await auditLead(req, 'lead.demo', lead._id, {
      after: { stage: lead.stage, demoSessionId: session._id },
    });
    res.status(201).json({ lead, session });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/admit', ...write, validate(admitLeadSchema), async (req, res, next) => {
  try {
    const result = await admitLead({
      tenant: req.tenant,
      id: req.params.id,
      input: req.body,
      actorId: req.user.sub,
    });
    if (result.created) {
      await auditLead(req, 'lead.admit', result.lead._id, {
        after: { stage: 'admitted', studentId: result.student._id },
      });
      // The learner's own history, like the student form writes it.
      await audit(
        req,
        'student.create',
        { model: 'Student', id: result.student._id },
        {
          after: { leadId: result.lead._id, admissionNo: result.student.admissionNo },
        }
      );
      await audit(
        req,
        'student.enrolled',
        { model: 'Student', id: result.student._id },
        {
          after: { sectionId: result.section._id },
        }
      );
    }
    const { created, ...rest } = result;
    const body = { ...rest, section: undefined };
    res.status(created ? 201 : 200).json(body);
  } catch (err) {
    next(err);
  }
});

// Clears who the enquirer is (name, phone, parent, notes); the row stays for the funnel counts.
router.post(
  '/:id/erase-contact',
  requireCoachingOrg,
  requirePermission('tenant:admin'),
  async (req, res, next) => {
    try {
      const { before, after } = await eraseLeadContact({
        tenantId: req.tenant._id,
        id: req.params.id,
      });
      await auditLead(req, 'lead.eraseContact', after._id, {
        before: { stage: before.stage },
        after: { stage: after.stage },
      });
      res.json(after);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
