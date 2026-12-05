import { redis } from '../config/redis.js';
import { Tenant } from '../models/Tenant.js';
import { Student } from '../models/Student.js';
import { FeeAssignment } from '../models/FeeAssignment.js';
import { sendAlert, prefetchRecipients } from './alerts/index.js';
import { withBalances } from './fee.service.js';
import { dayStringInTz } from '../utils/dayKey.js';
import { logger } from '../utils/logger.js';
import {
  MAX_REMINDERS_PER_RUN,
  REMINDER_HOUR,
  localHour,
  selectReminders,
  wantsFeeReminders,
} from '../utils/feeReminders.js';

// Two days: a key outlives the centre day it names in every timezone, then expires.
const KEY_TTL_SECONDS = 2 * 24 * 60 * 60;

/** Records the key; true only for the caller that recorded it first (Redis SET NX). */
export async function claimReminder(key) {
  return (await redis.set(key, '1', 'EX', KEY_TTL_SECONDS, 'NX')) === 'OK';
}

// Gives the day key back when a send reached nobody, so the next hourly tick retries.
export const releaseReminder = (key) => redis.del(key);

/**
 * One tenant's reminders for its own calendar day: select what is due, and for each one
 * recorded for the first time send an email to every recipient and an in-app notice to
 * the learner's login, through the shared alert seam (services/alerts: recipients, opt-out,
 * bounce, daily limit, message). The dedupe stays the Redis day key above. Nothing here
 * throws: a send that reached nobody gives its day key back (the next hourly tick, still inside the
 * 09:00 hour, retries it) and is counted as `failed`.
 * Returns counts.
 */
export async function remindTenant(
  tenant,
  { now = new Date(), limit = MAX_REMINDERS_PER_RUN } = {}
) {
  const counts = { selected: 0, sent: 0, duplicate: 0, noRecipient: 0, capped: 0, failed: 0 };
  if (!wantsFeeReminders(tenant)) return counts;

  const tenantId = tenant._id;
  const today = dayStringInTz(now, tenant.timezone);
  const open = await FeeAssignment.find({
    tenantId,
    status: { $in: ['unpaid', 'partial'] },
  }).lean();
  if (!open.length) return counts;

  const students = await Student.find(
    { tenantId, _id: { $in: open.map((a) => a.studentId) } },
    'firstName lastName status userId parentContacts alertsOptOut'
  ).lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  const withStudent = (await withBalances(tenantId, open)).map((a) => ({
    ...a,
    student: byId.get(String(a.studentId)),
  }));

  const due = selectReminders({ assignments: withStudent, today });
  counts.selected = due.length;

  // One lookup of logins and bounces and one read of the day's email count for the whole run.
  const prefetched = await prefetchRecipients(students);
  const budget = {};

  for (const reminder of due) {
    if (counts.sent >= limit) {
      counts.capped += 1;
      continue;
    }
    const { status } = await sendAlert(
      {
        tenant,
        student: byId.get(String(reminder.studentId)),
        kind: 'fee',
        payload: { feeKind: reminder.kind, amount: reminder.amount, dueDay: reminder.dueDay },
        dedupeKey: reminder.key,
        claim: claimReminder,
        release: releaseReminder,
      },
      { prefetched, budget }
    );
    // Nobody to tell (or an opted-out learner) is counted, not claimed.
    if (status === 'no_recipient' || status === 'opted_out') counts.noRecipient += 1;
    else if (status === 'duplicate') counts.duplicate += 1;
    else if (status === 'sent') counts.sent += 1;
    else if (status === 'failed') counts.failed += 1;
  }
  if (counts.failed) logger.warn({ tenantId, ...counts }, 'Some fee reminders could not be sent');
  if (counts.capped) logger.warn({ tenantId, ...counts }, 'Fee reminders capped for this run');
  return counts;
}

/**
 * The hourly run: every coaching/tuition centre whose local clock says REMINDER_HOUR
 * (its own timezone, so "daily" means the centre's day) and which has not switched fee
 * alerts off. The day-keyed dedupe makes a re-run, or a second API instance, harmless.
 */
export async function runFeeReminders(now = new Date()) {
  const tenants = await Tenant.find({
    orgType: 'coaching_tuition_center',
    status: 'active',
  }).lean();
  const totals = { tenants: 0, selected: 0, sent: 0 };
  let budget = MAX_REMINDERS_PER_RUN;
  for (const tenant of tenants) {
    if (budget <= 0) break;
    if (localHour(now, tenant.timezone) !== REMINDER_HOUR) continue;
    try {
      const counts = await remindTenant(tenant, { now, limit: budget });
      budget -= counts.sent;
      totals.tenants += 1;
      totals.selected += counts.selected;
      totals.sent += counts.sent;
    } catch (err) {
      logger.error({ err, tenantId: tenant._id }, 'Fee reminders failed for a tenant');
    }
  }
  return totals;
}
