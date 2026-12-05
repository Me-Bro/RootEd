import crypto from 'crypto';
import { User } from '../models/User.js';
import { Student } from '../models/Student.js';
import { TenantMembership } from '../models/TenantMembership.js';
import { UsernameHistory } from '../models/UsernameHistory.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  generateToken,
  hashToken,
  hashPassword,
  storeResetToken,
  CLAIM_TOKEN_TTL_MS,
} from './auth.service.js';
import { queueEmail } from './email.service.js';
import { env, getPortalHost } from '../config/env.js';
import { emailDomainProblem } from '../utils/emailDomain.js';
import { isModuleEnabled } from '@rooted/shared/utils';

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
export const EMAIL_CHANGE_TTL_MS = 60 * 60 * 1000;
export const USERNAME_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
export const USERNAME_HISTORY_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Splits a login identifier into a User filter. An identifier containing '@' is
 * an email; anything else is a username. Usernames cannot contain '@' (see
 * USERNAME_PATTERN), so this is unambiguous and needs only one lookup.
 */
export function loginFilterFor(identifier) {
  const value = identifier.trim().toLowerCase();
  return value.includes('@') ? { email: value } : { usernameLower: value };
}

/**
 * True when nobody holds this username and nobody recently released it.
 * Parked handles stay unavailable for USERNAME_HISTORY_TTL_MS so a renamed
 * user can't be impersonated by whoever grabs their old handle.
 */
export async function isUsernameAvailable(usernameLower, { forUserId } = {}) {
  const [owner, parked] = await Promise.all([
    User.findOne({ usernameLower }, '_id').lean(),
    UsernameHistory.findOne({ usernameLower }, 'userId').lean(),
  ]);

  if (owner) return String(owner._id) === String(forUserId ?? '');
  // Reclaiming your own recently-released handle is fine — you are the person
  // it would otherwise be protecting.
  if (parked) return String(parked.userId) === String(forUserId ?? '');
  return true;
}

/**
 * Applies a username change to an in-memory user document, parking the previous
 * handle. Does not save — the caller owns the write.
 */
export async function applyUsernameChange(user, nextUsername) {
  const usernameLower = nextUsername.toLowerCase();
  if (user.usernameLower === usernameLower) return false;

  const changedAt = user.usernameChangedAt?.getTime() ?? 0;
  const elapsed = Date.now() - changedAt;
  if (changedAt && elapsed < USERNAME_CHANGE_COOLDOWN_MS) {
    const days = Math.ceil((USERNAME_CHANGE_COOLDOWN_MS - elapsed) / (24 * 60 * 60 * 1000));
    throw new AppError(`You can change your username again in ${days} day(s)`, 429);
  }

  if (!(await isUsernameAvailable(usernameLower, { forUserId: user._id }))) {
    throw new AppError('That username is taken', 409);
  }

  if (user.usernameLower) {
    await UsernameHistory.findOneAndUpdate(
      { usernameLower: user.usernameLower },
      {
        $set: {
          userId: user._id,
          releasedAt: new Date(),
          expiresAt: new Date(Date.now() + USERNAME_HISTORY_TTL_MS),
        },
      },
      { upsert: true }
    );
  }

  user.username = nextUsername;
  user.usernameLower = usernameLower;
  user.usernameChangedAt = new Date();
  return true;
}

/** Issues an email-verification token, returning the raw value to mail out. */
export async function issueEmailVerification(userId) {
  const token = generateToken();
  await User.updateOne(
    { _id: userId },
    {
      emailVerificationToken: hashToken(token),
      emailVerificationExpires: new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS),
    },
    { _bypassTenantScope: true }
  );
  return token;
}

/** Issues an email-change token against a pending address. */
export async function issueEmailChange(userId, newEmail) {
  const token = generateToken();
  await User.updateOne(
    { _id: userId },
    {
      pendingEmail: newEmail,
      pendingEmailToken: hashToken(token),
      pendingEmailExpires: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
    },
    { _bypassTenantScope: true }
  );
  return token;
}

/**
 * Derives a username from an email local part, adding a numeric suffix until it
 * is free. Used by the backfill migration and by seeds, never by registration —
 * a registering user always picks their own.
 */
export async function deriveUsernameFromEmail(email, { forUserId } = {}) {
  const base =
    email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '')
      .replace(/^[._-]+|[._-]+$/g, '')
      .slice(0, 24) || 'user';

  let candidate = base.length >= 3 ? base : `${base}user`.slice(0, 24);
  for (let n = 2; !(await isUsernameAvailable(candidate, { forUserId })); n += 1) {
    candidate = `${base.slice(0, 24 - String(n).length - 1)}-${n}`;
  }
  return candidate;
}

/**
 * Where a claim link should land. A college running the training programme is
 * served from the Catalyst portal, whose reset page also activates a claimed
 * account; everyone else gets the tenant's own host.
 */
export function claimUrlFor(tenant, token) {
  if (env.CATALYST_PUBLIC_URL && isModuleEnabled(tenant, 'training')) {
    return `${env.CATALYST_PUBLIC_URL}/reset-password?token=${token}&welcome=1`;
  }
  const host = tenant.subdomain ? `${tenant.subdomain}.${env.APP_DOMAIN}` : getPortalHost();
  return `https://${host}/accept-invite?token=${token}`;
}

// A membership already exists for suspended people. Neither an import nor an
// admin adding someone may be a way around a suspension, exactly as invites and
// join codes are not. Returns the reason, or null when fine.
async function blockedBySuspension(tenant, email) {
  const existingUser = await User.findOne({ email }, '_id').lean();
  if (!existingUser) return null;
  const membership = await TenantMembership.findOne(
    { tenantId: tenant._id, userId: existingUser._id },
    'status'
  ).lean();
  return membership?.status === 'suspended' ? 'account suspended for this organization' : null;
}

async function findOrCreateClaimableUser({ email, firstName, lastName }) {
  const existing = await User.findOne({ email }, '_id status').lean();
  if (existing) return existing;
  const username = await deriveUsernameFromEmail(email);
  return User.create({
    email,
    username,
    usernameLower: username,
    firstName,
    lastName,
    passwordHash: await hashPassword(crypto.randomUUID()),
    status: 'pending_claim',
    emailVerified: false,
  });
}

// Never overwrites: an existing membership keeps its roles and status.
async function ensureMembership(tenant, user, roleIds) {
  await TenantMembership.findOneAndUpdate(
    { tenantId: tenant._id, userId: user._id },
    {
      $setOnInsert: {
        tenantId: tenant._id,
        userId: user._id,
        roleIds,
        status: 'active',
        joinMethod: 'import',
      },
    },
    { upsert: true, setDefaultsOnInsert: true }
  );
}

/**
 * Mails a fresh claim link. Only somebody who has never set a password needs
 * one: an existing account already has working credentials. Returns whether a
 * mail was queued.
 */
export async function sendClaimEmail({ tenant, user, email, enqueue = queueEmail }) {
  if (user.status !== 'pending_claim') return false;
  const token = generateToken();
  await storeResetToken(user._id, token, CLAIM_TOKEN_TTL_MS);
  await enqueue('accountClaim', [email, tenant.name, claimUrlFor(tenant, token)]);
  await User.updateOne({ _id: user._id }, { $set: { claimEmailSentAt: new Date() } });
  return true;
}

/**
 * Gives a roster student a login they can claim. No email is sent unless
 * `sendEmail` is true; the claim link goes out when an administrator asks.
 *
 * The account is created holding a random password nobody is ever told; the
 * person sets their own through the emailed link, which is what activates it.
 * That way an import can provision hundreds of accounts without inventing
 * credentials or leaving usable ones lying around.
 *
 * Returns null when nothing was provisioned, with a reason the caller can
 * report per row.
 *
 * `enqueue` is injectable because ES module exports are frozen and cannot be
 * spied on — passing it in is how the claim mail is asserted without sending
 * one, and it keeps the service honest about its one side effect.
 */
export async function provisionStudentAccount({
  tenant,
  student,
  email,
  studentRoleId,
  sendEmail = false,
  enqueue = queueEmail,
}) {
  const gate = (await blockedBySuspension(tenant, email)) ?? (await emailDomainProblem(email));
  if (gate) return { user: null, reason: gate };

  const user = await findOrCreateClaimableUser({
    email,
    firstName: student.firstName,
    lastName: student.lastName,
  });

  // The partial unique index on (tenantId, userId) stops one account being
  // linked to two students in the same school.
  try {
    await Student.updateOne(
      { _id: student._id, tenantId: tenant._id },
      { $set: { userId: user._id } }
    );
  } catch (err) {
    if (err.code === 11000) {
      return { user: null, reason: 'that email is already linked to another student' };
    }
    throw err;
  }

  await ensureMembership(tenant, user, [studentRoleId]);
  // Off by default: an administrator sends the login emails when ready (single
  // resend or the bulk send), so creating or importing students mails nobody.
  if (sendEmail) await sendClaimEmail({ tenant, user, email, enqueue });

  return { user, reason: null };
}

/**
 * Adds a staff member (mentor, TPO, another admin) with a login they can claim,
 * the same way a roster student gets one. The caller checks the roles belong to
 * this tenant.
 */
export async function provisionStaffAccount({
  tenant,
  email,
  firstName,
  lastName,
  roleIds,
  sendEmail = false,
  enqueue = queueEmail,
}) {
  const gate = (await blockedBySuspension(tenant, email)) ?? (await emailDomainProblem(email));
  if (gate) return { user: null, reason: gate };

  const user = await findOrCreateClaimableUser({ email, firstName, lastName });
  const existing = await TenantMembership.findOne(
    { tenantId: tenant._id, userId: user._id },
    'status'
  ).lean();
  if (existing) return { user: null, reason: 'that person is already a member' };

  await ensureMembership(tenant, user, roleIds);
  // Off by default, like a student's login: an administrator sends the link when ready.
  if (sendEmail) await sendClaimEmail({ tenant, user, email, enqueue });
  return { user, reason: null };
}

/**
 * Replaces the login address of a person who has never signed in, after the
 * provider reported the old one undeliverable, and mails a fresh claim link to
 * the new one. Throws an AppError the route passes straight on.
 *
 * Deliberately narrow, because the new address receives a link that sets the
 * account's password:
 *  - only a `pending_claim` account (nobody holds credentials, so no one is
 *    locked out), and only one whose address is flagged bounced;
 *  - never a login that belongs to another organization too, since User is
 *    shared across tenants and the other one would lose its claim address;
 *  - the new address must be free: an existing account is never taken over.
 * The conditional update repeats the first two checks, so a claim that lands
 * between the read and the write wins.
 */
export async function fixBouncedEmail({ tenant, membership, email, enqueue = queueEmail }) {
  const user = await User.findById(membership.userId, 'email status emailBouncedAt').lean();
  if (!user) throw new AppError('Member not found', 404);
  if (user.status !== 'pending_claim') {
    throw new AppError('This person has already set a password and changes their own email', 409);
  }
  if (!user.emailBouncedAt) throw new AppError('This address has not bounced', 409);
  if (email === user.email) throw new AppError('That is the address that bounced', 400);

  const problem = await emailDomainProblem(email);
  if (problem) throw new AppError(`That email address is not valid: ${problem}`, 422);

  const elsewhere = await TenantMembership.exists({
    userId: user._id,
    tenantId: { $ne: tenant._id },
  });
  if (elsewhere) {
    throw new AppError(
      'This login is also used by another organization, so it cannot be edited here',
      409
    );
  }

  let updated;
  try {
    updated = await User.findOneAndUpdate(
      { _id: user._id, status: 'pending_claim', emailBouncedAt: { $ne: null } },
      { $set: { email }, $unset: { emailBouncedAt: 1, emailBounceReason: 1 } },
      { new: true }
    ).lean();
  } catch (err) {
    // Unique email index. Said without naming whose account holds it.
    if (err.code === 11000) throw new AppError('That email address cannot be used', 409);
    throw err;
  }
  if (!updated) throw new AppError('This login changed while you were editing it', 409);

  await sendClaimEmail({ tenant, user: updated, email, enqueue });
  return { user: updated, previousEmail: user.email };
}
