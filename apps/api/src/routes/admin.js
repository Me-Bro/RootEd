import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  PLANS,
  DEFAULT_PLAN,
  ALL_MODULES,
  ENQUIRY_STATUSES,
  USER_STATUS,
} from '@rooted/shared/constants';
import { authenticate, requireSystemRole } from '../middleware/authenticate.js';
import { AppError } from '../middleware/errorHandler.js';
import { Tenant } from '../models/Tenant.js';
import { AuditLog } from '../models/AuditLog.js';
import { RequestLog } from '../models/RequestLog.js';
import { EmailLog } from '../models/EmailLog.js';
import { getEmailStats } from '../services/emailLog.service.js';
import { TenantMembership } from '../models/TenantMembership.js';
import { Feedback } from '../models/Feedback.js';
import { CollegeEnquiry } from '../models/CollegeEnquiry.js';
import { User } from '../models/User.js';
import { getPortalHost } from '../config/env.js';
import { issueEmailVerification } from '../services/identity.service.js';
import { sendEmailVerification } from '../services/email.service.js';
import {
  feedbackStatusUpdateSchema,
  enquiryStatusUpdateSchema,
  orgTypeInputSchema,
} from '@rooted/shared/schemas';
import { buildFeedbackFilter } from '../utils/feedbackFilter.js';
import { isValidFeedbackStatusTransition } from '../services/feedbackStatusTransitions.js';
import {
  createTenant,
  suspendTenant,
  archiveTenant,
  restoreTenant,
} from '../services/tenant.service.js';
import { signAccessToken } from '../services/auth.service.js';
import { getOutcomes } from '../services/trainingOutcomes.service.js';
import { auditLog } from '../services/audit.service.js';
import { getFlags, toggleFlag } from '../services/featureFlag.service.js';
import { calculateFinalPrice, DISCOUNT_RATES } from '../services/billing.service.js';

const router = Router();

router.use(authenticate, requireSystemRole('super_admin'));

const createTenantSchema = z.object({
  name: z.string().min(2),
  subdomain: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .min(2)
      .regex(/^[a-z0-9-]+$/)
      .optional()
  ),
  plan: z.enum(PLANS).default(DEFAULT_PLAN),
  orgType: orgTypeInputSchema.default('school'),
  adminEmail: z.string().email(),
  adminPassword: z.string().min(8).optional(),
  locale: z.string().default('en'),
  timezone: z.string().default('Asia/Kolkata'),
  currency: z.string().default('INR'),
});

router.post('/tenants', async (req, res, next) => {
  try {
    const data = createTenantSchema.parse(req.body);
    const tenant = await createTenant(data);
    delete data.adminPassword; // don't leak password in audit
    await auditLog({
      actorId: req.user.sub,
      action: 'tenant.created',
      target: { model: 'Tenant', id: tenant._id },
      after: tenant,
      ip: req.ip,
    });
    res.status(201).json(tenant);
  } catch (err) {
    next(err);
  }
});

router.get('/tenants', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 20);
    const filter = {};
    if (req.query.status) filter.status = req.query.status;

    const [tenants, total] = await Promise.all([
      Tenant.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Tenant.countDocuments(filter),
    ]);

    res.json({ tenants, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

// Cross-college training outcomes: counts and percentages only (no student
// data leaves its college) — see services/trainingOutcomes.service.js.
router.get('/training/outcomes', async (_req, res, next) => {
  try {
    res.json(await getOutcomes());
  } catch (err) {
    next(err);
  }
});

router.get('/tenants/:id', async (req, res, next) => {
  try {
    const tenant = await Tenant.findById(req.params.id).lean();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    res.json(tenant);
  } catch (err) {
    next(err);
  }
});

router.post('/tenants/:id/impersonate', async (req, res, next) => {
  try {
    const tenant = await Tenant.findById(req.params.id).lean();
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    if (tenant.status !== 'active') throw new AppError('Tenant is not active', 400);

    const accessToken = signAccessToken({
      sub: req.user.sub,
      systemRole: req.user.systemRole,
      impersonatedTenantId: tenant._id.toString(),
    });

    await auditLog({
      actorId: req.user.sub,
      action: 'tenant.impersonation.started',
      tenantId: tenant._id,
      target: { model: 'Tenant', id: tenant._id },
      ip: req.ip,
    });

    res.json({ accessToken, subdomain: tenant.subdomain });
  } catch (err) {
    next(err);
  }
});

router.get('/tenants/:id/members', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 20);
    const filter = { tenantId: req.params.id };

    const [members, total] = await Promise.all([
      TenantMembership.find(filter, null, { _bypassTenantScope: true })
        .populate('userId', 'email firstName lastName')
        .populate('roleIds', 'name')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      TenantMembership.countDocuments(filter, { _bypassTenantScope: true }),
    ]);

    res.json({ members, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

router.get('/tenants/:id/audit', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const filter = { tenantId: req.params.id };
    if (req.query.actorId) filter.actorId = req.query.actorId;
    if (req.query.action) filter.action = req.query.action;
    if (req.query.from || req.query.to) {
      filter.at = {};
      if (req.query.from) filter.at.$gte = new Date(req.query.from);
      if (req.query.to) filter.at.$lte = new Date(req.query.to);
    }

    const [logs, total] = await Promise.all([
      AuditLog.find(filter)
        .sort({ at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AuditLog.countDocuments(filter),
    ]);

    res.json({ logs, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

router.patch('/tenants/:id/suspend', async (req, res, next) => {
  try {
    const tenant = await suspendTenant(req.params.id);
    await auditLog({
      actorId: req.user.sub,
      action: 'tenant.suspended',
      target: { model: 'Tenant', id: tenant._id },
      ip: req.ip,
    });
    res.json(tenant);
  } catch (err) {
    next(err);
  }
});

router.patch('/tenants/:id/archive', async (req, res, next) => {
  try {
    const tenant = await archiveTenant(req.params.id);
    await auditLog({
      actorId: req.user.sub,
      action: 'tenant.archived',
      target: { model: 'Tenant', id: tenant._id },
      ip: req.ip,
    });
    res.json(tenant);
  } catch (err) {
    next(err);
  }
});

router.patch('/tenants/:id/restore', async (req, res, next) => {
  try {
    const tenant = await restoreTenant(req.params.id);
    await auditLog({
      actorId: req.user.sub,
      action: 'tenant.restored',
      target: { model: 'Tenant', id: tenant._id },
      ip: req.ip,
    });
    res.json(tenant);
  } catch (err) {
    next(err);
  }
});

router.get('/audit', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const filter = {};
    if (req.query.tenantId) filter.tenantId = req.query.tenantId;
    if (req.query.actorId) filter.actorId = req.query.actorId;
    if (req.query.action) filter.action = req.query.action;
    if (req.query.from || req.query.to) {
      filter.at = {};
      if (req.query.from) filter.at.$gte = new Date(req.query.from);
      if (req.query.to) filter.at.$lte = new Date(req.query.to);
    }

    const [logs, total] = await Promise.all([
      AuditLog.find(filter)
        .sort({ at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AuditLog.countDocuments(filter),
    ]);

    res.json({ logs, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

router.get('/request-logs', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const filter = {};
    if (req.query.tenantId) filter.tenantId = req.query.tenantId;
    if (req.query.module) filter.module = req.query.module;
    if (req.query.ip) filter.ip = req.query.ip;
    if (req.query.userEmail) filter.userEmail = req.query.userEmail;
    if (req.query.statusCode) filter.statusCode = Number(req.query.statusCode);
    if (req.query.from || req.query.to) {
      filter.at = {};
      if (req.query.from) filter.at.$gte = new Date(req.query.from);
      if (req.query.to) filter.at.$lte = new Date(req.query.to);
    }

    const [logs, total] = await Promise.all([
      RequestLog.find(filter)
        .sort({ at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      RequestLog.countDocuments(filter),
    ]);

    res.json({ logs, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

const EMAIL_STATUSES = ['sent', 'failed', 'skipped'];

router.get('/email-logs/stats', async (req, res, next) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
    res.json(await getEmailStats({ days }));
  } catch (err) {
    next(err);
  }
});

router.get('/email-logs', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const filter = {};
    if (EMAIL_STATUSES.includes(req.query.status)) filter.status = req.query.status;
    if (req.query.kind) filter.kind = String(req.query.kind);
    if (req.query.reason) filter.reason = String(req.query.reason);
    if (req.query.to) filter.to = String(req.query.to);
    if (req.query.from || req.query.until) {
      filter.at = {};
      if (req.query.from) filter.at.$gte = new Date(req.query.from);
      if (req.query.until) filter.at.$lte = new Date(req.query.until);
    }

    const [logs, total] = await Promise.all([
      EmailLog.find(filter)
        .sort({ at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      EmailLog.countDocuments(filter),
    ]);

    res.json({ logs, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

const discountSchema = z.object({
  discountType: z.enum(['none', 'nonprofit', 'government', 'annual_prepay']),
  studentCount: z.coerce.number().int().positive(),
});

router.patch('/tenants/:id/discount', async (req, res, next) => {
  try {
    const { discountType, studentCount } = discountSchema.parse(req.body);
    const discountPct = DISCOUNT_RATES[discountType] ?? 0;

    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

    const before = { discountType: tenant.discountType, discountPct: tenant.discountPct };
    tenant.discountType = discountType;
    tenant.discountPct = discountPct;
    await tenant.save();

    await auditLog({
      actorId: req.user.sub,
      action: 'tenant.discount.updated',
      target: { model: 'Tenant', id: tenant._id },
      before,
      after: { discountType, discountPct },
      ip: req.ip,
    });

    const pricing = calculateFinalPrice(tenant.plan, studentCount, discountType);
    res.json({ tenant, pricing });
  } catch (err) {
    next(err);
  }
});

const modulesSchema = z.object({ enabledModules: z.array(z.enum(ALL_MODULES)) });

router.patch('/tenants/:id/modules', async (req, res, next) => {
  try {
    const { enabledModules } = modulesSchema.parse(req.body);
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

    const before = { enabledModules: tenant.enabledModules ?? null };
    tenant.enabledModules = enabledModules;
    await tenant.save();

    await auditLog({
      actorId: req.user.sub,
      action: 'tenant.modules.updated',
      target: { model: 'Tenant', id: tenant._id },
      before,
      after: { enabledModules },
      ip: req.ip,
    });

    res.json(tenant);
  } catch (err) {
    next(err);
  }
});

router.get('/flags', async (req, res, next) => {
  try {
    const flags = await getFlags();
    res.json(flags);
  } catch (err) {
    next(err);
  }
});

const flagSchema = z.object({
  enabled: z.boolean(),
  description: z.string().optional(),
});

router.patch('/flags/:key', async (req, res, next) => {
  try {
    const { enabled, description } = flagSchema.parse(req.body);
    const flag = await toggleFlag(req.params.key, enabled, req.user.sub, description);
    await auditLog({
      actorId: req.user.sub,
      action: 'flag.toggled',
      target: { model: 'FeatureFlag', id: flag._id },
      after: { key: flag.key, enabled: flag.enabled },
      ip: req.ip,
    });
    res.json(flag);
  } catch (err) {
    next(err);
  }
});

router.get('/feedback', async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 20);
    const filter = buildFeedbackFilter(req.query);

    const [feedback, total] = await Promise.all([
      Feedback.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Feedback.countDocuments(filter),
    ]);

    res.json({ feedback, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

router.patch('/feedback/:id', async (req, res, next) => {
  try {
    const { status, adminNote } = feedbackStatusUpdateSchema.parse(req.body);

    const doc = await Feedback.findById(req.params.id);
    if (!doc) throw new AppError('Feedback not found', 404);

    if (!isValidFeedbackStatusTransition(doc.status, status)) {
      throw new AppError(`Cannot move feedback from ${doc.status} to ${status}`, 400);
    }

    doc.status = status;
    if (adminNote !== undefined) doc.adminNote = adminNote;
    await doc.save();

    res.json(doc);
  } catch (err) {
    next(err);
  }
});

// Colleges that asked for a proposal on the public Career Catalyst page. Holds
// a person's name, phone and email, so it stays behind the super_admin gate.
router.get('/enquiries', async (req, res, next) => {
  try {
    const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
    const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
    const filter = ENQUIRY_STATUSES.includes(req.query.status) ? { status: req.query.status } : {};

    const [enquiries, total] = await Promise.all([
      CollegeEnquiry.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      CollegeEnquiry.countDocuments(filter),
    ]);

    res.json({ enquiries, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

router.patch('/enquiries/:id', async (req, res, next) => {
  try {
    const { status, adminNote } = enquiryStatusUpdateSchema.parse(req.body);
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Enquiry not found', 404);

    const doc = await CollegeEnquiry.findById(req.params.id);
    if (!doc) throw new AppError('Enquiry not found', 404);

    doc.status = status;
    if (adminNote !== undefined) doc.adminNote = adminNote;
    await doc.save();

    res.json(doc);
  } catch (err) {
    next(err);
  }
});

// ── Users: email verification support ───────────────────────────────────────
// A self-registered user stuck at pending_verification has no membership, so
// no tenant screen can reach them; this is the platform-level way to find them.
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

router.get('/users', async (req, res, next) => {
  try {
    const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
    const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
    const filter = {};
    if (USER_STATUS.includes(req.query.status)) filter.status = req.query.status;
    if (req.query.unverified === '1') filter.emailVerified = { $ne: true };
    const q = String(req.query.q ?? '')
      .trim()
      .slice(0, 100);
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ email: rx }, { username: rx }, { firstName: rx }, { lastName: rx }];
    }

    const [users, total] = await Promise.all([
      User.find(filter, 'email username firstName lastName status emailVerified createdAt')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    res.json({ users, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

async function findUnverifiableUser(id) {
  if (!mongoose.isValidObjectId(id)) throw new AppError('User not found', 404);
  const user = await User.findById(id, 'email status emailVerified');
  if (!user || user.status === 'deleted') throw new AppError('User not found', 404);
  if (user.emailVerified) throw new AppError('Email is already verified', 400);
  return user;
}

router.post('/users/:id/resend-verification', async (req, res, next) => {
  try {
    const user = await findUnverifiableUser(req.params.id);
    const token = await issueEmailVerification(user._id);
    await sendEmailVerification(
      user.email,
      `https://${getPortalHost(req.get('host'))}/verify-email?token=${token}`
    );
    await auditLog({
      actorId: req.user.sub,
      action: 'user.verification_resent',
      target: { model: 'User', id: user._id },
      ip: req.ip,
    });
    res.json({ message: 'Verification email sent' });
  } catch (err) {
    next(err);
  }
});

router.post('/users/:id/verify-email', async (req, res, next) => {
  try {
    const user = await findUnverifiableUser(req.params.id);
    user.emailVerified = true;
    // Only the self-registration gate is lifted; a suspended user stays suspended.
    if (user.status === 'pending_verification') user.status = 'active';
    user.emailVerificationToken = undefined;
    user.emailVerificationExpires = undefined;
    await user.save();
    await auditLog({
      actorId: req.user.sub,
      action: 'user.email_verified_by_admin',
      target: { model: 'User', id: user._id },
      ip: req.ip,
    });
    res.json({ _id: user._id, status: user.status, emailVerified: true });
  } catch (err) {
    next(err);
  }
});

export default router;
