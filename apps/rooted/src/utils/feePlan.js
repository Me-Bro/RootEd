import { MAX_BACKDATE_DAYS } from '@rooted/shared/schemas';
import { daysAgoString } from './studyCenter.js';

// Study-center fee plans (monthly / weekly). Pure helpers for the pages; the server
// is the authority on every rule.

// The earliest start date to offer in a date input (how far back the API allows).
export const earliestStartDay = (now = new Date()) => daysAgoString(MAX_BACKDATE_DAYS, now);

// Structures a learner can be put on, split into the ones that bill every cycle and the
// one-off fees. Inactive ones and desk-sold plans (which the day-pass flow owns) are left out.
export function splitFeeStructures(structures) {
  const live = structures.filter((s) => s.isActive !== false && !s.plan?.kind);
  const byName = (a, b) => a.name.localeCompare(b.name);
  return {
    cyclePlans: live.filter((s) => s.cycle).sort(byName),
    oneOffs: live.filter((s) => !s.cycle).sort(byName),
  };
}

// The price of one cycle: the mandatory components added up.
export const cyclePrice = (structure) =>
  (structure.components ?? []).reduce((sum, c) => (c.isOptional ? sum : sum + c.amount), 0);

// A day string ("2027-03-17") as a UTC date, so the calendar day never shifts with
// the browser's timezone.
const utc = (day) => new Date(`${day}T00:00:00Z`);

const DAY_MS = 86_400_000;

// What the first cycle of a plan comes to when billing starts on `startDay`: the price
// times the days from the start to the end of that calendar month (or Monday-to-Sunday
// week) over the cycle's days, rounded to the rupee. The same rule as the server's ledger
// (utils/billingCycle.js), before any discount; shown so the owner sees the amount
// before confirming. null when there is nothing to show.
export function firstCycleCharge({ cycle, price, startDay }) {
  if (!price || !startDay || (cycle !== 'monthly' && cycle !== 'weekly')) return null;
  const start = utc(startDay);
  let cycleStart;
  let cycleEnd;
  if (cycle === 'weekly') {
    const sinceMonday = (start.getUTCDay() + 6) % 7;
    cycleStart = start.getTime() - sinceMonday * DAY_MS;
    cycleEnd = cycleStart + 7 * DAY_MS;
  } else {
    cycleStart = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1);
    cycleEnd = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1);
  }
  const daysInCycle = Math.round((cycleEnd - cycleStart) / DAY_MS);
  const activeDays = Math.round((cycleEnd - start.getTime()) / DAY_MS);
  return { charge: Math.round((price * activeDays) / daysInCycle), activeDays, daysInCycle };
}

// The day ("2026-06-10") a one-off structure fell due when that day is already past, else
// null: the fee is assigned in full with the structure's own due date (its last installment
// when it has installments), so a late joiner starts overdue. A cycle plan has no due date
// (it bills from the learner's start day), so it never warns.
export function overdueOnArrival(structure, now = new Date()) {
  if (!structure || structure.cycle) return null;
  const dates = structure.installments?.length
    ? structure.installments.map((i) => i.dueDate)
    : [structure.dueDate];
  const times = dates.filter(Boolean).map((d) => new Date(d).getTime());
  if (!times.length) return null;
  const due = new Date(Math.max(...times)).toISOString().slice(0, 10);
  return due < now.toISOString().slice(0, 10) ? due : null;
}

// "Mar 2027" for a month cycle, "15 Mar" for a week cycle (the page words it as
// "Week of 15 Mar"). `locale` follows the app language.
export function cycleStartText(cycle, start, locale = 'en-IN') {
  const options =
    cycle === 'weekly'
      ? { day: 'numeric', month: 'short', timeZone: 'UTC' }
      : { month: 'short', year: 'numeric', timeZone: 'UTC' };
  return new Intl.DateTimeFormat(locale, options).format(utc(start));
}

// A day string for display ("17 Mar 2027").
export function dayText(day, locale = 'en-IN') {
  if (!day) return '';
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(utc(day));
}

// What a plan row of the fee assignments list shows: the price of its current cycle (its
// last segment), the ledger state, what is overdue and the oldest unpaid cycle's due day.
// null for a one-off, which shows its stored total and due date as it always did.
export function planRowSummary(a) {
  if (!a?.ledger || !a.billing?.segments?.length) return null;
  const current = a.billing.segments[a.billing.segments.length - 1];
  return {
    cycle: current.cycle,
    price: current.amount,
    state: a.ledger.state,
    overdue: a.ledger.overdue ?? 0,
    nextDueOn: a.ledger.nextDue?.dueOn ?? null,
  };
}

// How one row of the fee assignments list behaves. A monthly/weekly plan has no stored
// status or fixed total: it is `unpaid` while something is overdue, may be paid ahead
// up to `payableNow`, and takes no waiver or one-off discount. Everything else is as
// it always was.
export function assignmentRow(a) {
  if (!a.ledger) {
    const open = a.status !== 'paid' && a.status !== 'waived';
    return { status: a.status, payable: a.balanceDue ?? 0, canCollect: open, canAdjust: open };
  }
  const { overdue, payableNow } = a.ledger;
  return {
    status: overdue > 0 ? 'unpaid' : 'paid',
    payable: payableNow,
    canCollect: payableNow > 0,
    canAdjust: false,
  };
}

// What the pause/resume controls offer for a plan's state. Pausing needs billing to be
// running; resuming needs it paused. A scheduled, ended or missing plan offers neither.
export function planActions(plan) {
  if (!plan) return { canPause: false, canResume: false };
  return {
    canPause: plan.state === 'active',
    canResume: plan.state === 'paused',
  };
}

// The status buttons on a learner's page. A study-center learner is either active or
// withdrawn (nobody graduates), but one already marked graduated can still come back.
export function statusTransitions(status, seats) {
  const reactivate = { to: 'active', labelKey: 'academic.studentDetail.reactivate' };
  if (status === 'active') {
    return [
      ...(seats ? [] : [{ to: 'graduated', labelKey: 'academic.studentDetail.markGraduated' }]),
      { to: 'withdrawn', labelKey: 'academic.studentDetail.markWithdrawn' },
    ];
  }
  if (status === 'graduated' || status === 'withdrawn') return [reactivate];
  return [];
}

// A badge colour per entitlement status (GET /fee/entitlement, and a visit's plan at
// check-in): green when they may come in, amber when the desk should look twice, red
// when there is nothing covering them.
export const ENTITLEMENT_VARIANT = {
  valid: 'success',
  unpaid: 'warning',
  paused: 'warning',
  scheduled: 'warning',
  expired: 'danger',
  ended: 'danger',
  none: 'danger',
};

// A plan's life as a list, newest first: each stretch on a structure, each pause, and
// when billing ended. Days are the centre's YYYY-MM-DD strings from the billing
// endpoint, `to` null while a stretch or pause is still open (so it sorts by `from`).
export function planHistory(plan) {
  if (!plan) return [];
  const rows = [
    ...(plan.segments ?? []).map((s) => ({
      kind: 'plan',
      name: s.name,
      cycle: s.cycle,
      amount: s.amount,
      from: s.from,
      to: s.to ?? null,
    })),
    ...(plan.pauses ?? []).map((p) => ({ kind: 'pause', from: p.from, to: p.to ?? null })),
    ...(plan.endedOn ? [{ kind: 'ended', from: plan.endedOn, to: null }] : []),
  ];
  const order = { ended: 0, pause: 1, plan: 2 };
  return rows.sort((a, b) => b.from.localeCompare(a.from) || order[a.kind] - order[b.kind]);
}

// Where a discount stands today: inside its dates, not started, or past its end. A
// discount with no dates is always active (the server applies it the same way).
export function discountStatus(discount, now = new Date()) {
  if (discount.validFrom && new Date(discount.validFrom) > now) return 'upcoming';
  if (discount.validTo && new Date(discount.validTo) < now) return 'ended';
  return 'active';
}

// The fees on a learner's page that can take a payment right now, with how much: a plan
// by what is payable today (so paying ahead works), anything else by its balance. Waived,
// paid and zero-balance fees are left out.
export function collectableFees(assignments = []) {
  return assignments
    .map((assignment) => ({ assignment, ...assignmentRow(assignment) }))
    .filter((row) => row.canCollect && row.payable > 0)
    .map(({ assignment, payable }) => ({ assignment, payable }));
}

// The request body for a standing discount set from a learner's page, or null while the
// form is not complete. A discount for one learner must end (the server insists), the
// value is a percentage up to 100 or a positive amount, and it belongs to the active
// academic year. The server checks it all again.
export function standingDiscountPayload({ form, studentId, yearId }) {
  const value = Number(form.value);
  if (!form.name.trim() || !studentId || !yearId || !form.validTo) return null;
  if (!(value > 0) || (form.type === 'percentage' && value > 100)) return null;
  if (form.validFrom && form.validTo < form.validFrom) return null;
  return {
    name: form.name.trim(),
    type: form.type,
    value,
    applicableTo: 'student',
    studentId,
    academicYearId: yearId,
    ...(form.validFrom ? { validFrom: form.validFrom } : {}),
    validTo: form.validTo,
  };
}
