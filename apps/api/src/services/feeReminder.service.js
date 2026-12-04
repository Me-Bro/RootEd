import { redis } from '../config/redis.js';
import { Tenant } from '../models/Tenant.js';
import { Student } from '../models/Student.js';
import { User } from '../models/User.js';
import { FeeAssignment } from '../models/FeeAssignment.js';
import { createNotification } from './notification.service.js';
import { sendEmail, escapeHtml } from './email.service.js';
import { withBalances } from './fee.service.js';
import { dayStringInTz } from '../utils/dayKey.js';
import { formatInr } from '../utils/receiptLines.js';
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

const WORDING = {
  due_soon: (amount, due) => `${amount} fee is due on ${due}`,
  due_today: (amount) => `${amount} fee is due today`,
  overdue: (amount, due) => `${amount} fee was due on ${due} and is still unpaid`,
};

function buildMessage({ kind, amount, dueDay, centreName, studentName }) {
  const what = WORDING[kind](formatInr(amount), dueDay);
  const title = kind === 'overdue' ? 'Fee overdue' : 'Fee reminder';
  const body = `${studentName}: ${what}.`;
  const html =
    `<p>${escapeHtml(centreName)}</p>` +
    `<p>${escapeHtml(body)}</p>` +
    '<p>Please ignore this message if you have already paid.</p>';
  return { title, body, html, subject: `${title} - ${centreName}` };
}

// Parent/guardian emails plus the learner's own login email, once each.
async function recipientsFor(tenantId, student) {
  const emails = new Set();
  for (const contact of student.parentContacts ?? []) {
    if (contact.email) emails.add(contact.email.trim().toLowerCase());
  }
  if (student.userId) {
    const user = await User.findById(student.userId, 'email').lean();
    if (user?.email) emails.add(user.email.trim().toLowerCase());
  }
  return [...emails];
}

/**
 * One tenant's reminders for its own calendar day: select what is due, and for each one
 * recorded for the first time send an email to every recipient and an in-app notice to
 * the learner's login. Nothing here throws: a failed send is logged (and lands in EmailLog)
 * and never retried the same day. Returns counts.
 */
export async function remindTenant(
  tenant,
  { now = new Date(), limit = MAX_REMINDERS_PER_RUN } = {}
) {
  const counts = { selected: 0, sent: 0, duplicate: 0, noRecipient: 0, capped: 0 };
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
    'firstName lastName status userId parentContacts'
  ).lean();
  const byId = new Map(students.map((s) => [String(s._id), s]));
  const withStudent = (await withBalances(tenantId, open)).map((a) => ({
    ...a,
    student: byId.get(String(a.studentId)),
  }));

  const due = selectReminders({ assignments: withStudent, today });
  counts.selected = due.length;

  for (const reminder of due) {
    if (counts.sent >= limit) {
      counts.capped += 1;
      continue;
    }
    const student = byId.get(String(reminder.studentId));
    const emails = await recipientsFor(tenantId, student);
    if (!emails.length && !student.userId) {
      counts.noRecipient += 1;
      continue;
    }
    if (!(await claimReminder(reminder.key))) {
      counts.duplicate += 1;
      continue;
    }
    counts.sent += 1;

    const message = buildMessage({
      kind: reminder.kind,
      amount: reminder.amount,
      dueDay: reminder.dueDay,
      centreName: tenant.name,
      studentName: `${student.firstName} ${student.lastName}`.trim(),
    });
    if (student.userId) {
      await createNotification({
        tenantId,
        userId: student.userId,
        title: message.title,
        body: message.body,
        type: reminder.kind === 'overdue' ? 'warning' : 'info',
        link: '/me/fees',
      }).catch((err) => logger.warn({ err, key: reminder.key }, 'Fee reminder notice failed'));
    }
    for (const to of emails) {
      await sendEmail({
        kind: 'fee-reminder',
        to,
        subject: message.subject,
        html: message.html,
      }).catch((err) => logger.warn({ err, key: reminder.key }, 'Fee reminder email failed'));
    }
  }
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
