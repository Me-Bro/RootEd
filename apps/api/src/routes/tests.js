import { Router } from 'express';
import {
  createTestSchema,
  updateTestSchema,
  testListQuerySchema,
  saveTestResultsSchema,
} from '@rooted/shared/schemas';
import { authenticate } from '../middleware/authenticate.js';
import { requirePermission } from '../middleware/requirePermission.js';
import { requireCoachingOrg, requireFeature } from '../middleware/requireCoachingOrg.js';
import { validate } from '../middleware/validate.js';
import { auditLog } from '../services/audit.service.js';
import { alertTestPublished } from '../services/alerts/triggers.js';
import { saveResults } from '../services/testResult.service.js';
import {
  RANKING_DENIED,
  loadTest,
  createTest,
  updateTest,
  listTests,
  testResultsView,
  testSummary,
  testLeaderboard,
  publishTest,
  unpublishTest,
} from '../services/testSeries.service.js';

// The test series of a coaching or tuition batch: tests, marks entry, ranking, the publish
// gate. Mounted under /academic right after the academic router. The orgType gate is on
// every route (not router-level): this router shares /academic with the study-center
// routers, and a router-level 403 would answer for their paths too.
// orgBoundaryRoutes.test.js fails if a route here lacks it.
const router = Router();

router.use(authenticate);

const audit = (req, action, id, after) =>
  auditLog({
    actorId: req.user.sub,
    tenantId: req.tenant._id.toString(),
    action,
    target: { model: 'Test', id },
    after,
    ip: req.ip,
  });

router.post(
  '/tests',
  requireCoachingOrg,
  requirePermission('grades:write'),
  validate(createTestSchema),
  async (req, res, next) => {
    try {
      const test = await createTest({
        tenant: req.tenant,
        input: req.body,
        createdBy: req.user.sub,
      });
      await audit(req, 'test.create', test._id, test.toObject());
      res.status(201).json(test);
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/tests',
  requireCoachingOrg,
  requirePermission('grades:read'),
  async (req, res, next) => {
    try {
      const { sectionId } = testListQuerySchema.parse(req.query);
      res.json(await listTests({ tenantId: req.tenant._id, sectionId }));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/tests/:id',
  requireCoachingOrg,
  requirePermission('grades:read'),
  async (req, res, next) => {
    try {
      res.json(await loadTest(req.tenant._id, req.params.id));
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/tests/:id',
  requireCoachingOrg,
  requirePermission('grades:write'),
  validate(updateTestSchema),
  async (req, res, next) => {
    try {
      const test = await loadTest(req.tenant._id, req.params.id);
      const before = test.toObject();
      const updated = await updateTest({ tenant: req.tenant, test, input: req.body });
      await audit(req, 'test.update', updated._id, { before, after: updated.toObject() });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  }
);

// Bulk entry: an array of rows, re-entry overwrites (EH5).
router.put(
  '/tests/:id/results',
  requireCoachingOrg,
  requirePermission('grades:write'),
  validate(saveTestResultsSchema),
  async (req, res, next) => {
    try {
      const test = await loadTest(req.tenant._id, req.params.id);
      const result = await saveResults({
        tenantId: req.tenant._id,
        test,
        entries: req.body.entries,
        enteredBy: req.user.sub,
      });
      await audit(req, 'test.results', test._id, result);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/tests/:id/results',
  requireCoachingOrg,
  requirePermission('grades:read'),
  async (req, res, next) => {
    try {
      const test = await loadTest(req.tenant._id, req.params.id);
      res.json(await testResultsView({ tenant: req.tenant, test }));
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  '/tests/:id/summary',
  requireCoachingOrg,
  requirePermission('grades:read'),
  async (req, res, next) => {
    try {
      const test = await loadTest(req.tenant._id, req.params.id);
      res.json(await testSummary({ tenantId: req.tenant._id, test }));
    } catch (err) {
      next(err);
    }
  }
);

// Ranking only: the tuition profile gets 403 (EH8).
router.get(
  '/tests/:id/leaderboard',
  requireCoachingOrg,
  requirePermission('grades:read'),
  requireFeature('ranking', RANKING_DENIED),
  async (req, res, next) => {
    try {
      const test = await loadTest(req.tenant._id, req.params.id);
      res.json(await testLeaderboard({ tenantId: req.tenant._id, test }));
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/tests/:id/publish',
  requireCoachingOrg,
  requirePermission('grades:publish'),
  async (req, res, next) => {
    try {
      const test = await loadTest(req.tenant._id, req.params.id);
      const published = await publishTest({
        tenantId: req.tenant._id,
        test,
        by: req.user.sub,
      });
      await audit(req, 'test.publish', published._id, { publishedAt: published.publishedAt });
      res.json(published);
      // After the response, in the background: an alert can never fail the publish (EH6).
      alertTestPublished({ tenant: req.tenant, test: published });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/tests/:id/unpublish',
  requireCoachingOrg,
  requirePermission('grades:publish'),
  async (req, res, next) => {
    try {
      const test = await loadTest(req.tenant._id, req.params.id);
      const draft = await unpublishTest({ test });
      await audit(req, 'test.unpublish', draft._id, { status: draft.status });
      res.json(draft);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
