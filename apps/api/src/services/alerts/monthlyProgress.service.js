import { Tenant } from '../../models/Tenant.js';
import { Student } from '../../models/Student.js';
import { AttendanceRecord } from '../../models/AttendanceRecord.js';
import { Test } from '../../models/Test.js';
import { TestResult } from '../../models/TestResult.js';
import { alertEnabled, alertKey } from '../../utils/alertRules.js';
import { dayStringInTz } from '../../utils/dayKey.js';
import { localHour, REMINDER_HOUR } from '../../utils/feeReminders.js';
import { buildMonthlyProgress, monthBounds, previousMonth } from '../../utils/monthlyProgress.js';
import { logger } from '../../utils/logger.js';
import { sendAlert, prefetchRecipients } from './index.js';

// The monthly progress note of a tuition centre (TICKET-012 R40, OQ5). It runs inside the fee
// reminder worker's hourly tick (no 13th worker): at the centre's own 09:00 on the 1st, for
// the month that just ended. Off unless the owner switched it on, tuition profile only.

const dayDate = (day) => new Date(`${day}T00:00:00Z`);

async function noteTenant(tenant, now) {
  const month = previousMonth(dayStringInTz(now, tenant.timezone));
  const { from, to } = monthBounds(month);
  const range = { $gte: dayDate(from), $lt: dayDate(to) };
  const tenantId = tenant._id;

  const students = await Student.find(
    { tenantId, status: 'active', alertsOptOut: { $ne: true } },
    'firstName lastName userId parentContacts alertsOptOut'
  ).lean();
  if (!students.length) return 0;

  // Three queries for the whole centre, grouped by learner: each note below reads only its
  // own learner's rows.
  const records = await AttendanceRecord.find(
    { tenantId, entityType: 'student', date: range },
    'entityId date status'
  ).lean();
  const recordsBy = new Map();
  for (const r of records) {
    const key = String(r.entityId);
    if (!recordsBy.has(key)) recordsBy.set(key, []);
    recordsBy.get(key).push(r);
  }

  // Only published tests: a draft's marks are not for parents yet.
  const tests = await Test.find({ tenantId, status: 'published', date: range }).lean();
  const results = tests.length
    ? await TestResult.find({ tenantId, testId: { $in: tests.map((t) => t._id) } }).lean()
    : [];
  const testById = new Map(tests.map((t) => [String(t._id), t]));
  const testsBy = new Map();
  for (const result of results) {
    const test = testById.get(String(result.testId));
    const key = String(result.studentId);
    if (!testsBy.has(key)) testsBy.set(key, []);
    testsBy.get(key).push({
      title: test.title,
      date: test.date,
      maxTotal: test.sections.reduce((sum, s) => sum + s.maxMarks, 0),
      result: { absent: result.absent, total: result.total, remark: result.remark },
    });
  }

  const prefetched = await prefetchRecipients(students);
  const budget = {};
  let sent = 0;
  let failed = 0;
  for (const student of students) {
    const id = String(student._id);
    const payload = buildMonthlyProgress({
      month,
      records: recordsBy.get(id) ?? [],
      tests: testsBy.get(id) ?? [],
    });
    // Nothing measured: there is nothing to tell a parent.
    if (payload.attendancePct == null && !payload.latestTest) continue;
    const { status } = await sendAlert(
      {
        tenant,
        student,
        kind: 'progress',
        payload,
        dedupeKey: alertKey('progress', { studentId: id, month }),
      },
      { prefetched, budget }
    );
    if (status === 'sent') sent += 1;
    else if (status === 'failed') failed += 1;
  }
  // A failed note gave its key back, so the next hourly tick on the 1st retries it.
  if (failed) logger.warn({ tenantId, failed, sent }, 'Some monthly progress notes failed');
  return sent;
}

/**
 * The hourly tick: every tuition centre with the note switched on whose own clock says 09:00
 * on the 1st. The month-keyed dedupe makes a repeat tick, or a second API instance, harmless.
 * One centre failing is logged and never stops the rest.
 */
export async function runMonthlyProgress(now = new Date()) {
  const tenants = await Tenant.find({
    orgType: 'coaching_tuition_center',
    status: 'active',
  }).lean();
  const totals = { tenants: 0, sent: 0 };
  for (const tenant of tenants) {
    try {
      if (!alertEnabled(tenant, 'progress')) continue;
      if (localHour(now, tenant.timezone) !== REMINDER_HOUR) continue;
      if (!dayStringInTz(now, tenant.timezone).endsWith('-01')) continue;
      totals.sent += await noteTenant(tenant, now);
      totals.tenants += 1;
    } catch (err) {
      logger.error({ err, tenantId: tenant._id }, 'Monthly progress failed for a tenant');
    }
  }
  return totals;
}
