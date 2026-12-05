import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { AuditLog } from '../models/AuditLog.js';
import { User } from '../models/User.js';
import { StaffMember } from '../models/StaffMember.js';
import { TenantMembership } from '../models/TenantMembership.js';
import {
  createInviteSchema,
  updateMemberRolesSchema,
  addMemberSchema,
  fixMemberEmailSchema,
  updateMemberStatusSchema,
  approveJoinRequestSchema,
  updateJoinPolicySchema,
  centreSettingsSchema,
  coachingCentreSettingsSchema,
  reportCardSettingsSchema,
  tenantProfileSchema,
  orgTypeInputSchema,
} from '@rooted/shared/schemas';
import { randomBytes } from 'node:crypto';
import { hasSeats, hasCoachingOrg } from '@rooted/shared/utils';
import { resolveCentreSettings } from '../utils/centreSettings.js';
import { resolveReportCardConfig } from '../utils/reportCardConfig.js';
import { uploadBuffer, removeObject, getSignedUrl } from '../services/storage.service.js';
import { ensureOrgCode } from '../services/orgCode.service.js';
import { authenticate } from '../middleware/authenticate.js';
import { validate } from '../middleware/validate.js';
import {
  requirePermission,
  invalidatePermissions,
  userHasPermission,
} from '../middleware/requirePermission.js';
import { Role } from '../models/Role.js';
import { Student } from '../models/Student.js';
import { Invite } from '../models/Invite.js';
import { createInvite, revokeInvite, inviteUrlFor } from '../services/invite.service.js';
import {
  approveJoinRequest,
  rejectJoinRequest,
  rotateJoinCode,
  formatJoinCode,
} from '../services/joinRequest.service.js';
import { sendTenantInvite } from '../services/email.service.js';
import {
  provisionStaffAccount,
  sendClaimEmail,
  fixBouncedEmail,
} from '../services/identity.service.js';
import { markRead, getUnread, broadcastToRole } from '../services/notification.service.js';
import { auditLog } from '../services/audit.service.js';
import { blockToken } from '../services/auth.service.js';
import { archiveTenant } from '../services/tenant.service.js';
import { getTenantKey, decrypt } from '../utils/fieldEncryption.js';
import { Tenant } from '../models/Tenant.js';
import { AppError } from '../middleware/errorHandler.js';
import { logger } from '../utils/logger.js';

const router = Router();

router.use(authenticate);

router.get('/notifications', async (req, res, next) => {
  try {
    const notifications = await getUnread(req.user.sub, req.tenant._id);
    res.json(notifications);
  } catch (err) {
    next(err);
  }
});

router.patch('/notifications/:id/read', async (req, res, next) => {
  try {
    const notification = await markRead(req.params.id, req.user.sub);
    res.json(notification);
  } catch (err) {
    next(err);
  }
});

router.post('/broadcast', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const { roleKey, title, body, link } = req.body;
    const count = await broadcastToRole(req.tenant._id, roleKey, title, body, link);

    await auditLog({
      actorId: req.user.sub,
      tenantId: req.tenant._id.toString(),
      action: 'notification.broadcast',
      target: { type: 'Notification', id: roleKey },
      after: { roleKey, title, count },
      ip: req.ip,
    });

    res.json({ sent: count });
  } catch (err) {
    next(err);
  }
});

router.get('/audit', requirePermission('audit:read'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const filter = { tenantId: req.tenant._id };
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

// ── Tenant Settings ───────────────────────────────────────────────────────────

/**
 * The org profile as a client may see it: the storage key becomes a short-lived
 * signed URL (a failure there drops the logo, not the response), and the
 * registration number goes only to tenant:admin.
 */
async function presentProfile(profile, isAdmin) {
  const { logoKey, registrationNumber, ...rest } = profile ?? {};
  const out = { ...rest };
  if (isAdmin && registrationNumber) out.registrationNumber = registrationNumber;
  if (logoKey) {
    try {
      out.logoUrl = await getSignedUrl(logoKey);
    } catch (err) {
      logger.warn({ err }, 'Could not sign the org logo url');
    }
  }
  return out;
}

router.get('/settings', async (req, res, next) => {
  try {
    // joinPolicy is withheld: this route has no permission check, so returning
    // req.tenant wholesale would hand the join code to every member. It is
    // exposed only through GET /tenant/join-policy, behind tenant:admin.
    const tenant = { ...req.tenant };
    delete tenant.joinPolicy;
    // Created between a deploy and the backfill migration: give it a code now,
    // so the UI never has to render an org without one.
    tenant.orgCode = tenant.orgCode ?? (await ensureOrgCode(tenant._id));
    tenant.profile = await presentProfile(
      tenant.profile,
      await userHasPermission(req, 'tenant:admin')
    );
    // Study centers also get the centre settings with defaults filled in, so the
    // settings page never has to know what an unsaved value means.
    if (hasSeats(tenant.orgType)) tenant.centre = resolveCentreSettings(req.tenant);
    // A coaching or tuition center gets just its profile and registration number.
    if (hasCoachingOrg(tenant.orgType)) {
      const { profile, registrationNo, alerts } = resolveCentreSettings(req.tenant);
      tenant.centre = { profile, registrationNo, alerts };
    }
    // The QR token is what lets a phone check in: only an owner sees it.
    const qrToken = tenant.settings?.centre?.qrToken;
    if (qrToken) {
      tenant.settings = { ...tenant.settings, centre: { ...tenant.settings.centre } };
      delete tenant.settings.centre.qrToken;
      if (await userHasPermission(req, 'tenant:admin')) tenant.centreQrToken = qrToken;
    }
    res.json(tenant);
  } catch (err) {
    next(err);
  }
});

const settingsUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  timezone: z.string().optional(),
  locale: z.string().optional(),
  currency: z.string().optional(),
  orgType: orgTypeInputSchema.optional(),
  // Study center: opening hours and who may discount. Coaching/tuition center: profile and
  // registration number. Checked against the org type's own schema in the route.
  centre: z.object({}).passthrough().optional(),
  // Report card preset, branding text and signatories. The logo has its own route.
  reportCard: reportCardSettingsSchema.optional(),
  // Address, contact details and description. The logo has its own route.
  profile: tenantProfileSchema.optional(),
  // The code is permanent. Named here only so a request that sends one is
  // refused outright instead of having the key silently dropped.
  orgCode: z.never({ message: 'Organization code cannot be changed' }).optional(),
});

const PROFILE_AUDIT_KEYS = [
  'description',
  'phone',
  'email',
  'website',
  'registrationNumber',
  'address',
];
const pickProfile = (profile) =>
  Object.fromEntries(
    PROFILE_AUDIT_KEYS.filter((k) => profile?.[k] !== undefined).map((k) => [k, profile[k]])
  );

// Makes (or replaces) the token printed in the centre's QR code. Replacing it
// invalidates every poster already on the wall.
router.post('/centre/qr', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    if (!hasSeats(req.tenant.orgType)) {
      throw new AppError('Centre settings are only available for study centers', 400);
    }
    const qrToken = randomBytes(16).toString('hex');
    await Tenant.updateOne(
      { _id: req.tenant._id },
      { $set: { 'settings.centre.qrToken': qrToken } }
    );
    res.json({ qrToken });
  } catch (err) {
    next(err);
  }
});

router.patch('/settings', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const updates = settingsUpdateSchema.parse(req.body);

    // orgType decides which modules exist and what a student is even called.
    // Changing it once there are students strands their records in modules that
    // disappear, so it is editable only while the organization is still empty —
    // which, with self-serve signup, is when a wrong choice gets noticed.
    if (updates.orgType && updates.orgType !== req.tenant.orgType) {
      const students = await Student.countDocuments({ tenantId: req.tenant._id });
      if (students > 0) {
        throw new AppError(
          'Organization type cannot be changed once students have been added',
          409
        );
      }
    }

    const { centre, reportCard, profile, ...rest } = updates;
    const $set = { ...rest };
    const $unset = {};
    // Written key by key, so saving the address keeps the phone. An empty
    // string clears the key rather than storing a blank.
    const writeProfileKey = (path, value) => {
      if (value === '') $unset[path] = '';
      else $set[path] = value;
    };
    if (profile) {
      for (const [key, value] of Object.entries(profile)) {
        if (key === 'address') {
          for (const [part, v] of Object.entries(value))
            writeProfileKey(`profile.address.${part}`, v);
        } else {
          writeProfileKey(`profile.${key}`, value);
        }
      }
    }
    // Written key by key, like centre, so saving the accent color keeps the preset.
    if (reportCard) {
      for (const [key, value] of Object.entries(reportCard)) {
        $set[`settings.reportCard.${key}`] = value;
      }
    }
    if (centre && hasCoachingOrg(req.tenant.orgType)) {
      const saved = coachingCentreSettingsSchema.parse(centre);
      for (const [key, value] of Object.entries(saved)) {
        // Nested switches are written one by one so saving one keeps the others.
        if (key === 'alerts') {
          for (const [alert, on] of Object.entries(value)) {
            $set[`settings.centre.alerts.${alert}`] = on;
          }
        } else {
          $set[`settings.centre.${key}`] = value;
        }
      }
    } else if (centre) {
      if (!hasSeats(req.tenant.orgType)) {
        throw new AppError('Centre settings are only available for study centers', 400);
      }
      centreSettingsSchema.parse(centre);
      // Each key is written on its own, so saving the discount policy does not
      // wipe the opening hours. The ordering rule is checked on the merged
      // result: sending only closeTime must still land after the saved openTime.
      centreSettingsSchema.parse({ ...resolveCentreSettings(req.tenant), ...centre });
      for (const [key, value] of Object.entries(centre)) $set[`settings.centre.${key}`] = value;
    }

    const update = { $set, ...(Object.keys($unset).length ? { $unset } : {}) };
    const tenant = await Tenant.findByIdAndUpdate(req.tenant._id, update, { new: true }).lean();
    if (!tenant) throw new AppError('Tenant not found', 404);

    if (profile) {
      await auditLog({
        actorId: req.user.sub,
        tenantId: String(req.tenant._id),
        action: 'tenant.profile_update',
        target: { model: 'Tenant', id: String(req.tenant._id) },
        before: { profile: pickProfile(req.tenant.profile) },
        after: { profile: pickProfile(tenant.profile) },
        ip: req.ip,
      });
    }
    // The caller passed requirePermission('tenant:admin'), so the registration
    // number stays in; the logo key still becomes a signed URL.
    res.json({ ...tenant, profile: await presentProfile(tenant.profile, true) });
  } catch (err) {
    next(err);
  }
});

// ── Report card logo ──────────────────────────────────────────────────────────

const LOGO_MAX_BYTES = 500 * 1024;
const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LOGO_MAX_BYTES, files: 1 },
}).single('logo');

function receiveLogo(req, res, next) {
  logoUpload(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError('Logo must be 500 KB or smaller', 413));
    }
    if (err) return next(new AppError('Invalid upload', 400));
    next();
  });
}

// The declared mimetype is client-controlled, so the type comes from the bytes.
function sniffLogo(buf) {
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  return null;
}

// Best effort: an orphaned object is harmless, a failed upload response is not.
async function dropLogoObject(tenantId, key) {
  if (!key || !key.startsWith(`branding/${tenantId}/`)) return;
  try {
    await removeObject(key);
  } catch (err) {
    logger.warn({ err, key }, 'Could not remove old report card logo');
  }
}

router.post(
  '/report-card/logo',
  requirePermission('tenant:admin'),
  receiveLogo,
  async (req, res, next) => {
    try {
      if (!req.file) throw new AppError('Attach a PNG or JPEG file in the "logo" field', 400);
      const type = sniffLogo(req.file.buffer);
      if (!type) throw new AppError('Logo must be a PNG or JPEG image', 400);

      const tenantId = req.tenant._id.toString();
      const previous = req.tenant.settings?.reportCard?.logoKey;
      const key = `branding/${tenantId}/report-card-logo-${Date.now()}.${type.ext}`;
      await uploadBuffer(key, req.file.buffer, type.mime);

      const tenant = await Tenant.findByIdAndUpdate(
        req.tenant._id,
        { $set: { 'settings.reportCard.logoKey': key } },
        { new: true }
      ).lean();
      await dropLogoObject(tenantId, previous);

      await auditLog({
        actorId: req.user.sub,
        tenantId,
        action: 'report-card.logo_set',
        target: { model: 'Tenant', id: tenantId },
        before: { logoKey: previous ?? null },
        after: { logoKey: key },
        ip: req.ip,
      });
      res.json(resolveReportCardConfig(tenant));
    } catch (err) {
      next(err);
    }
  }
);

router.delete('/report-card/logo', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id.toString();
    const previous = req.tenant.settings?.reportCard?.logoKey;
    if (!previous) return res.json(resolveReportCardConfig(req.tenant));

    const tenant = await Tenant.findByIdAndUpdate(
      req.tenant._id,
      { $unset: { 'settings.reportCard.logoKey': '' } },
      { new: true }
    ).lean();
    await dropLogoObject(tenantId, previous);

    await auditLog({
      actorId: req.user.sub,
      tenantId,
      action: 'report-card.logo_remove',
      target: { model: 'Tenant', id: tenantId },
      before: { logoKey: previous },
      ip: req.ip,
    });
    res.json(resolveReportCardConfig(tenant));
  } catch (err) {
    next(err);
  }
});

// ── Org profile logo ──────────────────────────────────────────────────────────
// Separate from the report card logo: that one is a print branding choice and
// may differ. Same file rules, same storage prefix.

router.post(
  '/profile/logo',
  requirePermission('tenant:admin'),
  receiveLogo,
  async (req, res, next) => {
    try {
      if (!req.file) throw new AppError('Attach a PNG or JPEG file in the "logo" field', 400);
      const type = sniffLogo(req.file.buffer);
      if (!type) throw new AppError('Logo must be a PNG or JPEG image', 400);

      const tenantId = req.tenant._id.toString();
      const previous = req.tenant.profile?.logoKey;
      const key = `branding/${tenantId}/org-logo-${Date.now()}.${type.ext}`;
      await uploadBuffer(key, req.file.buffer, type.mime);

      const tenant = await Tenant.findByIdAndUpdate(
        req.tenant._id,
        { $set: { 'profile.logoKey': key } },
        { new: true }
      ).lean();
      await dropLogoObject(tenantId, previous);

      await auditLog({
        actorId: req.user.sub,
        tenantId,
        action: 'tenant.logo_set',
        target: { model: 'Tenant', id: tenantId },
        before: { logoKey: previous ?? null },
        after: { logoKey: key },
        ip: req.ip,
      });
      res.json({ profile: await presentProfile(tenant.profile, true) });
    } catch (err) {
      next(err);
    }
  }
);

router.delete('/profile/logo', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id.toString();
    const previous = req.tenant.profile?.logoKey;
    if (!previous) {
      return res.json({ profile: await presentProfile(req.tenant.profile, true) });
    }

    const tenant = await Tenant.findByIdAndUpdate(
      req.tenant._id,
      { $unset: { 'profile.logoKey': '' } },
      { new: true }
    ).lean();
    await dropLogoObject(tenantId, previous);

    await auditLog({
      actorId: req.user.sub,
      tenantId,
      action: 'tenant.logo_remove',
      target: { model: 'Tenant', id: tenantId },
      before: { logoKey: previous },
      ip: req.ip,
    });
    res.json({ profile: await presentProfile(tenant.profile, true) });
  } catch (err) {
    next(err);
  }
});

// ── GDPR Endpoints ────────────────────────────────────────────────────────────

router.get('/gdpr/export', async (req, res, next) => {
  try {
    const userId = req.user.sub;
    const tenantId = req.tenant._id;

    const user = await User.findById(userId).select('email lastLoginAt').lean();
    const staff = await StaffMember.findOne({ userId, tenantId }).lean();
    const memberships = await TenantMembership.find({ userId, tenantId }).lean();

    let staffData = null;
    if (staff) {
      const tenantKey = getTenantKey(tenantId.toString());
      let decryptedGovId = null;
      if (staff.governmentId) {
        try {
          decryptedGovId = decrypt(staff.governmentId, tenantKey);
        } catch {
          decryptedGovId = '[encrypted]';
        }
      }
      staffData = {
        firstName: staff.firstName,
        lastName: staff.lastName,
        phone: staff.phone,
        address: staff.address,
        designation: staff.designation,
        governmentId: decryptedGovId,
      };
    }

    const exportData = {
      exportedAt: new Date().toISOString(),
      user: {
        email: user?.email,
        lastLoginAt: user?.lastLoginAt,
      },
      staffProfile: staffData,
      memberships: memberships.map((m) => ({ roles: m.roleIds, status: m.status })),
    };

    res.setHeader('Content-Disposition', 'attachment; filename=my-data-export.json');
    res.setHeader('Content-Type', 'application/json');
    res.json(exportData);
  } catch (err) {
    next(err);
  }
});

const gdprDeleteSchema = z.object({ confirm: z.literal(true) });

router.delete('/gdpr/delete', async (req, res, next) => {
  try {
    gdprDeleteSchema.parse(req.body);

    const userId = req.user.sub;
    const tenantId = req.tenant._id;

    // Remove StaffMember record
    await StaffMember.deleteOne({ userId, tenantId });

    // Anonymize User record
    await User.updateOne(
      { _id: userId },
      {
        $set: {
          email: `deleted-${userId}@deleted.invalid`,
          lastLoginIp: null,
        },
      },
      { _bypassTenantScope: true }
    );

    // Block current access token
    if (req.token) {
      await blockToken(req.token, 15 * 60);
    }

    await auditLog({
      actorId: userId,
      tenantId: tenantId.toString(),
      action: 'gdpr.delete',
      target: { type: 'User', id: userId },
      ip: req.ip,
    });

    res.json({ message: 'Your data has been deleted.' });
  } catch (err) {
    next(err);
  }
});

// ── Self-service archive ─────────────────────────────────────────────────────

const archiveOrgSchema = z.object({ confirmName: z.string().min(1) });

// An org admin closes their own org. Soft only: the tenant stops resolving (login and
// every tenant route 404) and the data is kept for the retention window. Only a
// super_admin can restore it (PATCH /admin/tenants/:id/restore).
router.post('/archive', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const { confirmName } = archiveOrgSchema.parse(req.body);
    if (confirmName.trim() !== req.tenant.name) {
      throw new AppError('Organization name does not match', 400);
    }

    const tenant = await archiveTenant(req.tenant._id);

    await auditLog({
      actorId: req.user.sub,
      tenantId: tenant._id.toString(),
      action: 'tenant.archived',
      target: { model: 'Tenant', id: tenant._id },
      ip: req.ip,
    });

    if (req.token) await blockToken(req.token, 15 * 60);

    res.json({
      status: tenant.status,
      archivedAt: tenant.archivedAt,
      dataRetentionUntil: tenant.dataRetentionUntil,
    });
  } catch (err) {
    next(err);
  }
});

// ── Members & invitations ────────────────────────────────────────────────────

/** True when this member is the only active holder of tenant:admin. */
async function isLastAdmin(tenantId, membershipId) {
  const adminRoles = await Role.find({ tenantId, permissions: 'tenant:admin' }, '_id').lean();
  if (!adminRoles.length) return false;
  const adminRoleIds = adminRoles.map((r) => r._id);

  const admins = await TenantMembership.find(
    { tenantId, status: 'active', roleIds: { $in: adminRoleIds } },
    '_id'
  ).lean();

  return admins.length === 1 && String(admins[0]._id) === String(membershipId);
}

// The roles a member can be assigned. roles:read already exists for exactly
// this, but nothing exposed the list, so the members screen had no way to
// populate a role picker.
router.get('/roles', requirePermission('roles:read'), async (req, res, next) => {
  try {
    const roles = await Role.find({ tenantId: req.tenant._id }, 'name templateKey permissions')
      .sort({ name: 1 })
      .lean();
    res.json(roles);
  } catch (err) {
    next(err);
  }
});

router.get('/members', requirePermission('roles:read'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 20);
    const filter = { tenantId: req.tenant._id };
    if (req.query.status) filter.status = req.query.status;

    // 'staff' = anyone holding a role other than the student one, so a mentor who
    // also happens to be on a roster still shows. 'students' = student role only.
    if (req.query.audience === 'staff' || req.query.audience === 'students') {
      const studentRoleIds = (
        await Role.find({ tenantId: req.tenant._id, templateKey: 'student' }, '_id').lean()
      ).map((r) => r._id);
      filter.roleIds =
        req.query.audience === 'staff'
          ? { $elemMatch: { $nin: studentRoleIds } }
          : { $not: { $elemMatch: { $nin: studentRoleIds } } };
    }

    const [members, total] = await Promise.all([
      TenantMembership.find(filter)
        .populate('userId', 'email username firstName lastName status emailBouncedAt')
        .populate('roleIds', 'name templateKey')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      TenantMembership.countDocuments(filter),
    ]);

    res.json({ members, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/members/:id/roles',
  requirePermission('roles:write'),
  validate(updateMemberRolesSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { roleIds } = req.body;

      const membership = await TenantMembership.findOne({ _id: req.params.id, tenantId });
      if (!membership) throw new AppError('Member not found', 404);

      const roles = await Role.find({ _id: { $in: roleIds }, tenantId }, '_id permissions').lean();
      if (roles.length !== roleIds.length) {
        throw new AppError('One or more roles do not belong to this organization', 400);
      }

      // Removing tenant:admin from the last admin locks the organization out of
      // its own settings, with no in-app way back.
      const keepsAdmin = roles.some((r) => r.permissions.includes('tenant:admin'));
      if (!keepsAdmin && (await isLastAdmin(tenantId, membership._id))) {
        throw new AppError('This is the last administrator — assign another first', 409);
      }

      const before = membership.roleIds.map(String);
      membership.roleIds = roleIds;
      await membership.save();

      await invalidatePermissions(tenantId, membership.userId);

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'member.roles_changed',
        target: { model: 'TenantMembership', id: membership._id },
        before: { roleIds: before },
        after: { roleIds },
        ip: req.ip,
      });

      res.json(membership);
    } catch (err) {
      next(err);
    }
  }
);

router.delete('/members/:id', requirePermission('roles:write'), async (req, res, next) => {
  try {
    const tenantId = req.tenant._id;
    const membership = await TenantMembership.findOne({ _id: req.params.id, tenantId });
    if (!membership) throw new AppError('Member not found', 404);

    if (String(membership.userId) === String(req.user.sub)) {
      throw new AppError('You cannot remove yourself', 400);
    }
    if (await isLastAdmin(tenantId, membership._id)) {
      throw new AppError('This is the last administrator — assign another first', 409);
    }

    await TenantMembership.deleteOne({ _id: membership._id, tenantId });
    await invalidatePermissions(tenantId, membership.userId);

    await auditLog({
      actorId: req.user.sub,
      tenantId: tenantId.toString(),
      action: 'member.removed',
      target: { model: 'TenantMembership', id: membership._id },
      before: { userId: membership.userId, roleIds: membership.roleIds },
      ip: req.ip,
    });

    res.json({ message: 'Member removed' });
  } catch (err) {
    next(err);
  }
});

// Adds a person straight away, with a login they claim from an emailed link. The
// portal has no sign-up screen, so the invite flow (which needs an existing
// account to accept it) cannot bring a new mentor in from there.
router.post(
  '/members',
  requirePermission('roles:write'),
  validate(addMemberSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { email, firstName, lastName, roleIds } = req.body;

      const roles = await Role.find({ _id: { $in: roleIds }, tenantId }, '_id').lean();
      if (roles.length !== roleIds.length) {
        throw new AppError('One or more roles do not belong to this organization', 400);
      }

      const { user, reason } = await provisionStaffAccount({
        tenant: req.tenant,
        email,
        firstName,
        lastName,
        roleIds,
        sendEmail: true,
      });
      if (!user) throw new AppError(`Could not add this person: ${reason}`, 409);

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'member.added',
        target: { model: 'User', id: user._id },
        after: { email, roleIds },
        ip: req.ip,
      });

      res.status(201).json({ userId: user._id, email, status: user.status ?? 'pending_claim' });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  '/members/:id/status',
  requirePermission('roles:write'),
  validate(updateMemberStatusSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const { status } = req.body;

      const membership = await TenantMembership.findOne({ _id: req.params.id, tenantId });
      if (!membership) throw new AppError('Member not found', 404);
      if (!['active', 'suspended'].includes(membership.status)) {
        throw new AppError('Only active or suspended members can be changed here', 409);
      }

      if (status === 'suspended') {
        if (String(membership.userId) === String(req.user.sub)) {
          throw new AppError('You cannot suspend yourself', 400);
        }
        if (await isLastAdmin(tenantId, membership._id)) {
          throw new AppError('This is the last administrator — assign another first', 409);
        }
      }

      const before = membership.status;
      membership.status = status;
      await membership.save();
      // Permissions are cached for 60s; a suspension must bite now.
      await invalidatePermissions(tenantId, membership.userId);

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: status === 'suspended' ? 'member.suspended' : 'member.reactivated',
        target: { model: 'TenantMembership', id: membership._id },
        before: { status: before },
        after: { status },
        ip: req.ip,
      });

      res.json(membership);
    } catch (err) {
      next(err);
    }
  }
);

// A claim link expires and UAT mail may never arrive: let an admin send another.
router.post(
  '/members/:id/resend-claim',
  requirePermission('roles:write'),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const membership = await TenantMembership.findOne({ _id: req.params.id, tenantId }).lean();
      if (!membership || membership.status !== 'active')
        throw new AppError('Member not found', 404);

      const user = await User.findById(membership.userId, 'email status').lean();
      const sent = user && (await sendClaimEmail({ tenant: req.tenant, user, email: user.email }));
      if (!sent) throw new AppError('This person has already set a password', 409);

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'member.claim_resent',
        target: { model: 'TenantMembership', id: membership._id },
        ip: req.ip,
      });

      res.json({ message: 'Link sent' });
    } catch (err) {
      next(err);
    }
  }
);

// The address typed for a never-signed-in person bounced: let an admin correct it
// and send the claim link to the new one. See fixBouncedEmail for what it refuses.
router.patch(
  '/members/:id/email',
  requirePermission('roles:write'),
  validate(fixMemberEmailSchema),
  async (req, res, next) => {
    try {
      const tenantId = req.tenant._id;
      const membership = await TenantMembership.findOne({ _id: req.params.id, tenantId }).lean();
      if (!membership || membership.status !== 'active')
        throw new AppError('Member not found', 404);

      const { email } = req.body;
      const { user, previousEmail } = await fixBouncedEmail({
        tenant: req.tenant,
        membership,
        email,
      });

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'member.email_fixed',
        target: { model: 'TenantMembership', id: membership._id },
        before: { email: previousEmail },
        after: { email },
        ip: req.ip,
      });

      res.json({ userId: user._id, email: user.email });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/invites',
  requirePermission('roles:write'),
  validate(createInviteSchema),
  async (req, res, next) => {
    try {
      const { email, roleIds } = req.body;
      const { invite, token } = await createInvite({
        tenantId: req.tenant._id,
        email,
        roleIds,
        invitedBy: req.user.sub,
      });

      await sendTenantInvite(email, req.tenant.name, inviteUrlFor(req.tenant, token));

      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: 'invite.sent',
        target: { model: 'Invite', id: invite._id },
        after: { email, roleIds },
        ip: req.ip,
      });

      // The raw token is never returned — it exists only in the email.
      res.status(201).json({
        _id: invite._id,
        email: invite.email,
        roleIds: invite.roleIds,
        status: invite.status,
        expiresAt: invite.expiresAt,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/invites', requirePermission('roles:read'), async (req, res, next) => {
  try {
    const filter = { tenantId: req.tenant._id };
    filter.status = req.query.status ?? 'pending';

    const invites = await Invite.find(filter, '-tokenHash')
      .populate('invitedBy', 'email firstName lastName')
      .populate('roleIds', 'name')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    res.json(invites);
  } catch (err) {
    next(err);
  }
});

router.delete('/invites/:id', requirePermission('roles:write'), async (req, res, next) => {
  try {
    const invite = await revokeInvite(req.tenant._id, req.params.id);

    await auditLog({
      actorId: req.user.sub,
      tenantId: req.tenant._id.toString(),
      action: 'invite.revoked',
      target: { model: 'Invite', id: invite._id },
      after: { email: invite.email },
      ip: req.ip,
    });

    res.json({ message: 'Invitation revoked' });
  } catch (err) {
    next(err);
  }
});

// ── Join policy & requests ───────────────────────────────────────────────────

router.get('/join-policy', requirePermission('tenant:admin'), async (req, res, next) => {
  try {
    const policy = req.tenant.joinPolicy ?? {};
    res.json({
      mode: policy.mode ?? 'closed',
      requireApproval: policy.requireApproval ?? true,
      defaultRoleIds: policy.defaultRoleIds ?? [],
      codeExpiresAt: policy.codeExpiresAt ?? null,
      code: formatJoinCode(policy.code),
    });
  } catch (err) {
    next(err);
  }
});

router.put(
  '/join-policy',
  requirePermission('tenant:admin'),
  validate(updateJoinPolicySchema),
  async (req, res, next) => {
    try {
      const { mode, requireApproval, defaultRoleIds, codeExpiresAt } = req.body;
      const tenantId = req.tenant._id;

      if (defaultRoleIds?.length) {
        const roles = await Role.find({ _id: { $in: defaultRoleIds }, tenantId }, '_id').lean();
        if (roles.length !== defaultRoleIds.length) {
          throw new AppError('One or more roles do not belong to this organization', 400);
        }
      }
      // Auto-approval hands out roles with nobody in the loop, so it cannot be
      // switched on without saying which roles.
      if (requireApproval === false && !defaultRoleIds?.length) {
        throw new AppError('Choose the roles auto-approved members receive', 400);
      }

      // Opening the door needs a code to open it with. Allocate it *before*
      // the update below, because rotation clears codeExpiresAt and would
      // otherwise wipe an expiry set in this same request.
      if (mode === 'code' && !req.tenant.joinPolicy?.code) {
        await rotateJoinCode(tenantId);
      }

      const set = { 'joinPolicy.mode': mode };
      if (requireApproval !== undefined) set['joinPolicy.requireApproval'] = requireApproval;
      if (defaultRoleIds !== undefined) set['joinPolicy.defaultRoleIds'] = defaultRoleIds;
      if (codeExpiresAt !== undefined) set['joinPolicy.codeExpiresAt'] = codeExpiresAt;

      const tenant = await Tenant.findByIdAndUpdate(tenantId, { $set: set }, { new: true });
      const code = tenant.joinPolicy?.code;

      await auditLog({
        actorId: req.user.sub,
        tenantId: tenantId.toString(),
        action: 'tenant.join_policy_changed',
        after: { mode, requireApproval, defaultRoleIds },
        ip: req.ip,
      });

      res.json({
        mode: tenant.joinPolicy.mode,
        requireApproval: tenant.joinPolicy.requireApproval,
        defaultRoleIds: tenant.joinPolicy.defaultRoleIds,
        codeExpiresAt: tenant.joinPolicy.codeExpiresAt ?? null,
        code: formatJoinCode(code),
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/join-policy/rotate-code',
  requirePermission('tenant:admin'),
  async (req, res, next) => {
    try {
      const { code } = await rotateJoinCode(req.tenant._id);

      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: 'tenant.join_code_rotated',
        ip: req.ip,
      });

      res.json({ code });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/join-requests', requirePermission('roles:write'), async (req, res, next) => {
  try {
    const requests = await TenantMembership.find({ tenantId: req.tenant._id, status: 'pending' })
      .populate('userId', 'email username firstName lastName')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    res.json(requests);
  } catch (err) {
    next(err);
  }
});

router.post(
  '/join-requests/:id/approve',
  requirePermission('roles:write'),
  validate(approveJoinRequestSchema),
  async (req, res, next) => {
    try {
      const membership = await approveJoinRequest({
        tenantId: req.tenant._id,
        membershipId: req.params.id,
        roleIds: req.body.roleIds,
        approvedBy: req.user.sub,
      });

      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: 'join_request.approved',
        target: { model: 'TenantMembership', id: membership._id },
        after: { userId: membership.userId, roleIds: membership.roleIds },
        ip: req.ip,
      });

      res.json(membership);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/join-requests/:id/reject',
  requirePermission('roles:write'),
  async (req, res, next) => {
    try {
      const membership = await rejectJoinRequest({
        tenantId: req.tenant._id,
        membershipId: req.params.id,
        rejectedBy: req.user.sub,
      });

      await auditLog({
        actorId: req.user.sub,
        tenantId: req.tenant._id.toString(),
        action: 'join_request.rejected',
        target: { model: 'TenantMembership', id: membership._id },
        after: { userId: membership.userId },
        ip: req.ip,
      });

      res.json({ message: 'Request rejected' });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
