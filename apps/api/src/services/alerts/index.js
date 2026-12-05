import { Tenant } from '../../models/Tenant.js';
import { Student } from '../../models/Student.js';
import { User } from '../../models/User.js';
import { AlertLog } from '../../models/AlertLog.js';
import { alertEnabled, deliveryFailed, resolveRecipients } from '../../utils/alertRules.js';
import { buildAlertMessage } from '../../utils/alertTemplates.js';
import { queueEmail } from '../email.service.js';
import { logger } from '../../utils/logger.js';
import { DEFAULT_ADAPTERS } from './adapters.js';

// The one seam every parent alert goes through (TICKET-012 phase 5, R33): absence, result,
// fee reminders and the monthly progress note. A later WhatsApp adapter is one more entry in
// adapters.js. Two rules hold for every function here: none of them throws (a failing alert
// must never fail the attendance save, publish or payment that raised it, EH6), and a message
// is built from an explicit whitelist of one learner's own data (templates in utils).
//
// Dedupe: the unique `AlertLog` key, claimed in the database (see models/AlertLog.js).

// Three attempts a minute apart (then longer), so a provider outage of a few minutes loses nothing.
const RETRY_OPTIONS = { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } };

const isDuplicateKey = (err) => err?.code === 11000;

/** Records the key; true only for the caller that recorded it first. */
export async function claimAlert(tenantId, key, meta = {}) {
  try {
    await AlertLog.create({
      tenantId,
      key,
      kind: meta.kind ?? key.split(':')[0],
      studentId: meta.studentId,
    });
    return true;
  } catch (err) {
    if (isDuplicateKey(err)) return false;
    throw err;
  }
}

export async function releaseAlert(tenantId, key) {
  await AlertLog.deleteOne({ tenantId, key });
}

// Addresses on this list whose User row the provider marked as bounced (advisory flag).
async function bouncedAmong(emails) {
  if (!emails.length) return new Set();
  const rows = await User.find(
    { email: { $in: emails }, emailBouncedAt: { $exists: true, $ne: null } },
    'email'
  ).lean();
  return new Set(rows.map((r) => r.email.trim().toLowerCase()));
}

const lower = (email) => String(email).trim().toLowerCase();

/**
 * The recipient lookups for a whole run in two reads, for a loop that alerts many learners
 * (fee reminders, the monthly note): every learner's login address, and which of all the
 * candidate addresses the provider marked bounced. Pass the result to `sendAlert` as
 * `prefetched`; without it sendAlert looks up one learner at a time, as the hooks need.
 */
export async function prefetchRecipients(students) {
  const userIds = [
    ...new Set(
      students
        .map((s) => s.userId)
        .filter(Boolean)
        .map(String)
    ),
  ];
  const users = userIds.length ? await User.find({ _id: { $in: userIds } }, 'email').lean() : [];
  const logins = new Map(users.map((u) => [String(u._id), u.email]));
  const candidates = new Set();
  for (const student of students) {
    for (const contact of student.parentContacts ?? []) {
      if (contact?.email?.trim()) candidates.add(lower(contact.email));
    }
    const login = logins.get(String(student.userId));
    if (login?.trim()) candidates.add(lower(login));
  }
  return { logins, bounced: await bouncedAmong([...candidates]) };
}

/**
 * Tells one learner's parents (email) and the learner's login (in-app) about one event.
 * Resolves who may be told (switch, opt-out, bounce), builds the message, claims the dedupe
 * key, then hands the message to every adapter. `claim` overrides the default database claim
 * (fee reminders pass their Redis claim) or is `false` when the caller already claimed (the
 * queued job). Returns `{ status }`: sent | duplicate | disabled | opted_out | no_recipient |
 * not_found | failed. `sent` means delivery was attempted; per-channel counts ride along.
 */
export async function sendAlert(
  { tenant, tenantId, student, studentId, kind, payload, dedupeKey, claim, release },
  { adapters = DEFAULT_ADAPTERS, prefetched, budget } = {}
) {
  try {
    const centre = tenant ?? (await Tenant.findById(tenantId).lean());
    if (!centre) return { status: 'not_found' };
    if (!alertEnabled(centre, kind)) return { status: 'disabled' };
    const learner =
      student ?? (await Student.findOne({ _id: studentId, tenantId: centre._id }).lean());
    if (!learner) return { status: 'not_found' };

    const loginEmail = prefetched
      ? prefetched.logins.get(String(learner.userId))
      : learner.userId
        ? (await User.findById(learner.userId, 'email').lean())?.email
        : undefined;
    const candidates = resolveRecipients({ kind, student: learner, loginEmail });
    if (candidates.skip === 'opted_out') return { status: 'opted_out' };
    const { emails } = resolveRecipients({
      kind,
      student: learner,
      loginEmail,
      bounced: prefetched?.bounced ?? (await bouncedAmong(candidates.emails)),
    });
    // A learner with a login but no address is still told in-app.
    if (!emails.length && !learner.userId) return { status: 'no_recipient' };

    const message = buildAlertMessage({
      kind,
      tenant: centre,
      studentName: `${learner.firstName} ${learner.lastName}`.trim(),
      payload,
    });

    if (dedupeKey && claim !== false) {
      const first = claim
        ? await claim(dedupeKey)
        : await claimAlert(centre._id, dedupeKey, { kind, studentId: learner._id });
      if (!first) return { status: 'duplicate' };
    }

    const ctx = { tenant: centre, student: learner, kind, payload, emails, message, budget };
    const out = { status: 'sent' };
    const results = [];
    for (const adapter of adapters) {
      try {
        out[adapter.name] = await adapter.deliver(ctx);
        results.push({ result: out[adapter.name] });
      } catch (err) {
        results.push({ threw: true });
        logger.warn({ err, channel: adapter.name, kind }, 'Alert channel failed');
      }
    }

    if (deliveryFailed(results)) {
      // Nobody was told. Give the key back so the next attempt can send; the queued job
      // (claim: false) keeps it, so a trigger cannot queue a twin while BullMQ retries.
      if (dedupeKey && claim !== false) {
        const give = release ?? (claim ? null : (key) => releaseAlert(centre._id, key));
        if (give) await Promise.resolve(give(dedupeKey)).catch(() => {});
      }
      return { ...out, status: 'failed', retryable: true };
    }
    return out;
  } catch (err) {
    logger.warn({ err, kind, dedupeKey }, 'Alert failed');
    return { status: 'failed' };
  }
}

/**
 * The hook side: claims the dedupe key, then puts one job on the bulk email queue and
 * returns. The worker (workers/bulkEmail.worker.js `parentAlert`) calls sendAlert. If the
 * queue is down the claim is released and the failure is logged, never thrown, so a retry
 * (a second save) can still queue it. The job carries ids and the learner's own payload only.
 */
export async function enqueueAlert({ tenant, studentId, kind, payload, dedupeKey }) {
  try {
    if (!alertEnabled(tenant, kind)) return { status: 'disabled' };
    const first = await claimAlert(tenant._id, dedupeKey, { kind, studentId });
    if (!first) return { status: 'duplicate' };
    try {
      await queueEmail(
        'parentAlert',
        [
          {
            tenantId: String(tenant._id),
            studentId: String(studentId),
            kind,
            payload,
            dedupeKey,
          },
        ],
        RETRY_OPTIONS
      );
    } catch (err) {
      await releaseAlert(tenant._id, dedupeKey).catch(() => {});
      logger.warn({ err, kind, dedupeKey }, 'Could not queue an alert');
      return { status: 'failed' };
    }
    return { status: 'queued' };
  } catch (err) {
    logger.warn({ err, kind, dedupeKey }, 'Could not enqueue an alert');
    return { status: 'failed' };
  }
}
