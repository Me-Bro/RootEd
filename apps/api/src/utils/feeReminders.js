import { hasCoachingOrg } from '@rooted/shared/utils';

// Fee reminders for coaching and tuition centers (TICKET-012 R16). Selection is pure: it
// says which reminders are due on a centre day; sending and the dedupe record live in
// services/feeReminder.service.js.

export const REMINDER_LEAD_DAYS = 3; // "due soon": this many days before the due day
export const OVERDUE_CADENCE_DAYS = 7; // overdue: again every 7th day after the due day
export const REMINDER_HOUR = 9; // the centre's local hour the daily run sends at
export const MAX_REMINDERS_PER_RUN = 500; // a safety cap; the rest wait for the next run

export const REMINDER_KINDS = ['due_soon', 'due_today', 'overdue'];

const DAY_MS = 86_400_000;
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOf = (date) => new Date(date).toISOString().slice(0, 10);

export const reminderKey = (assignmentId, kind, day) =>
  `fee-reminder:${assignmentId}:${kind}:${day}`;

/** The hour (0-23) it is at `instant` in the timezone. */
export function localHour(instant, timezone = 'Asia/Kolkata') {
  const hour = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
  return Number(hour);
}

/** On unless the owner switched `settings.centre.alerts.fee` off; coaching/tuition only. */
export function wantsFeeReminders(tenant) {
  if (!hasCoachingOrg(tenant?.orgType)) return false;
  return tenant?.settings?.centre?.alerts?.fee !== false;
}

// What is still owed on an assignment, as { dueDay, amount } pieces.
function owedPieces(assignment) {
  if (assignment.billing) {
    return (assignment.ledger?.cycles ?? [])
      .map((c) => ({ dueDay: c.dueOn, amount: c.net - c.paid }))
      .filter((p) => p.amount > 0);
  }
  if (assignment.installments?.length) {
    return assignment.installments
      .map((i) => ({ dueDay: dayOf(i.dueDate), amount: i.amount - (i.paidAmount ?? 0) }))
      .filter((p) => p.amount > 0);
  }
  if (assignment.dueDate && assignment.balanceDue > 0) {
    return [{ dueDay: dayOf(assignment.dueDate), amount: assignment.balanceDue }];
  }
  return [];
}

function kindFor(dueDay, today) {
  const gap = dayNumber(dueDay) - dayNumber(today);
  if (gap === REMINDER_LEAD_DAYS) return 'due_soon';
  if (gap === 0) return 'due_today';
  if (gap < 0 && -gap % OVERDUE_CADENCE_DAYS === 0) return 'overdue';
  return null;
}

/**
 * The reminders due on `today` (a centre day string), one per assignment and kind, with the
 * amounts of every piece that falls under that kind summed. `assignments` come from
 * withBalances (`balanceDue`, `ledger.cycles` for a cycle plan) with `student.status`
 * attached. `sent` is the set of keys already recorded, so a rerun selects nothing new.
 */
export function selectReminders({ assignments, today, sent = new Set() }) {
  const out = [];
  for (const assignment of assignments) {
    if (assignment.status === 'paid' || assignment.status === 'waived') continue;
    if (assignment.student?.status && assignment.student.status !== 'active') continue;

    const byKind = new Map();
    for (const piece of owedPieces(assignment)) {
      const kind = kindFor(piece.dueDay, today);
      if (!kind) continue;
      const row = byKind.get(kind) ?? { amount: 0, dueDay: piece.dueDay };
      row.amount += piece.amount;
      if (piece.dueDay < row.dueDay) row.dueDay = piece.dueDay;
      byKind.set(kind, row);
    }
    for (const [kind, row] of byKind) {
      const key = reminderKey(assignment._id, kind, today);
      if (sent.has(key)) continue;
      out.push({
        assignmentId: assignment._id,
        studentId: assignment.studentId,
        kind,
        amount: row.amount,
        dueDay: row.dueDay,
        key,
      });
    }
  }
  return out;
}
