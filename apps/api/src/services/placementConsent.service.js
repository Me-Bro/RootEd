import { PLACEMENT_CONSENT_NOTICE_VERSION } from '@rooted/shared/constants';
import { Student } from '../models/Student.js';
import { User } from '../models/User.js';
import { AppError } from '../middleware/errorHandler.js';
import { auditLog } from './audit.service.js';
import { broadcastToRole } from './notification.service.js';
import { logger } from '../utils/logger.js';

/**
 * Who among these students has a login they can use, so gives their own consent. An account
 * still waiting for its owner to set a password cannot do that yet.
 */
export async function studentsWithLogin(students) {
  const active = await User.find(
    {
      _id: { $in: students.map((s) => s.userId).filter(Boolean) },
      status: { $ne: 'pending_claim' },
    },
    '_id'
  ).lean();
  const ids = new Set(active.map((u) => String(u._id)));
  return new Set(students.filter((s) => ids.has(String(s.userId))).map((s) => String(s._id)));
}

/**
 * Records one decision about sharing a student's details with employers, by the student or by
 * staff on their behalf. Staff may withdraw it for anyone, but may not grant it for a student
 * who can decide for themselves.
 */
export async function setPlacementConsent(tenantId, { studentId, granted, source, actorId, ip }) {
  const student = await Student.findOne(
    { _id: studentId, tenantId },
    'firstName lastName userId placementConsent'
  ).lean();
  if (!student) throw new AppError('Not found', 404);
  if (source === 'staff' && granted && (await studentsWithLogin([student])).size) {
    throw new AppError('This student has a login, so they give consent themselves', 409);
  }

  const placementConsent = {
    granted,
    at: new Date(),
    recordedBy: actorId,
    source,
    // Staff record what was agreed elsewhere; only the student saw this notice.
    ...(source === 'student' ? { noticeVersion: PLACEMENT_CONSENT_NOTICE_VERSION } : {}),
  };
  // `before` from the write itself, so the audit trail and the notice match what was replaced.
  const before = await Student.findOneAndUpdate(
    { _id: studentId, tenantId },
    { $set: { placementConsent } },
    { new: false, projection: 'placementConsent', runValidators: true }
  ).lean();

  await auditLog({
    actorId,
    tenantId: tenantId.toString(),
    action: 'training.consent.set',
    target: { model: 'Student', id: student._id },
    before: before?.placementConsent ?? undefined,
    after: placementConsent,
    ip,
  });
  if (before?.placementConsent?.granted && !granted) {
    // A courtesy: the withdrawal itself is already saved.
    await broadcastToRole(
      tenantId,
      'tenant_admin',
      'Placement consent withdrawn',
      `${student.firstName} ${student.lastName ?? ''}`.trim() +
        ' no longer agrees to share their details with employers.',
      '/placement'
    ).catch((err) => logger.error({ err }, 'consent withdrawal notice failed'));
  }
  return placementConsent;
}
