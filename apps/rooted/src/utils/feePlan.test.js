import test from 'node:test';
import assert from 'node:assert/strict';
import {
  earliestStartDay,
  splitFeeStructures,
  cyclePrice,
  firstCycleCharge,
  overdueOnArrival,
  planRowSummary,
  cycleStartText,
  dayText,
  planActions,
  assignmentRow,
  statusTransitions,
} from './feePlan.js';
import { MAX_BACKDATE_DAYS } from '@rooted/shared/schemas';

// The first cycle of a plan is prorated by the days left in it: the same rule as the
// server's ledger (utils/billingCycle.js), shown before the owner confirms.
test('a monthly plan started mid-month bills the days left, rounded to the rupee', () => {
  assert.deepEqual(firstCycleCharge({ cycle: 'monthly', price: 3000, startDay: '2026-06-21' }), {
    charge: 1000,
    activeDays: 10,
    daysInCycle: 30,
  });
  // 31 days: 3000 x 15 / 31 = 1451.6 -> 1452
  assert.equal(
    firstCycleCharge({ cycle: 'monthly', price: 3000, startDay: '2026-07-17' }).charge,
    1452
  );
});

test('a plan started on the first of the month bills the whole cycle', () => {
  assert.deepEqual(firstCycleCharge({ cycle: 'monthly', price: 3000, startDay: '2026-06-01' }), {
    charge: 3000,
    activeDays: 30,
    daysInCycle: 30,
  });
});

test('a weekly plan counts from the start day to Sunday', () => {
  // 2026-06-17 is a Wednesday: Wed, Thu, Fri, Sat, Sun = 5 of 7 days.
  assert.deepEqual(firstCycleCharge({ cycle: 'weekly', price: 700, startDay: '2026-06-17' }), {
    charge: 500,
    activeDays: 5,
    daysInCycle: 7,
  });
});

test('February and a leap year use their own length', () => {
  assert.equal(
    firstCycleCharge({ cycle: 'monthly', price: 2800, startDay: '2028-02-15' }).daysInCycle,
    29
  );
  assert.equal(
    firstCycleCharge({ cycle: 'monthly', price: 2800, startDay: '2027-02-15' }).daysInCycle,
    28
  );
});

test('no price, no cycle or no day is no charge', () => {
  assert.equal(firstCycleCharge({ cycle: 'monthly', price: 0, startDay: '2026-06-21' }), null);
  assert.equal(firstCycleCharge({ cycle: undefined, price: 100, startDay: '2026-06-21' }), null);
  assert.equal(firstCycleCharge({ cycle: 'monthly', price: 100, startDay: '' }), null);
});

// A one-off fee keeps the structure's own due date however late the learner joins, so a late
// joiner can be overdue the moment the fee is assigned (TICKET-013 R17).
test('a one-off whose due date has passed is overdue on arrival', () => {
  const now = new Date('2026-06-21T05:00:00Z');
  assert.equal(overdueOnArrival({ dueDate: '2026-06-10T00:00:00.000Z' }, now), '2026-06-10');
  // With installments the last one is the due date.
  assert.equal(
    overdueOnArrival(
      {
        dueDate: '2026-01-01T00:00:00.000Z',
        installments: [
          { dueDate: '2026-05-01T00:00:00.000Z' },
          { dueDate: '2026-08-01T00:00:00.000Z' },
        ],
      },
      now
    ),
    null
  );
  assert.equal(overdueOnArrival({ dueDate: '2026-06-21T00:00:00.000Z' }, now), null);
  assert.equal(overdueOnArrival({}, now), null);
  assert.equal(
    overdueOnArrival({ cycle: 'monthly', dueDate: '2026-01-01T00:00:00.000Z' }, now),
    null
  );
});

// The fee assignments list shows a plan by its cycle price and what it owes, not by a stored
// total and due date (a plan has neither): TICKET-013 R12.
test('a plan row is summarised by its cycle price, overdue amount and next due day', () => {
  const row = {
    totalAmount: 1500,
    billing: {
      segments: [
        { cycle: 'monthly', amount: 1200 },
        { cycle: 'monthly', amount: 1500 },
      ],
    },
    ledger: {
      state: 'active',
      overdue: 1500,
      payableNow: 3000,
      nextDue: { amount: 1500, dueOn: '2026-05-31' },
    },
  };
  assert.deepEqual(planRowSummary(row), {
    cycle: 'monthly',
    price: 1500,
    state: 'active',
    overdue: 1500,
    nextDueOn: '2026-05-31',
  });
  // Paid up: nothing overdue, no next due day.
  assert.deepEqual(
    planRowSummary({
      billing: { segments: [{ cycle: 'weekly', amount: 700 }] },
      ledger: { state: 'paused', overdue: 0, nextDue: null },
    }),
    { cycle: 'weekly', price: 700, state: 'paused', overdue: 0, nextDueOn: null }
  );
});

test('a one-off row has no plan summary', () => {
  assert.equal(planRowSummary({ totalAmount: 500, status: 'unpaid' }), null);
  assert.equal(planRowSummary(undefined), null);
});

test('the earliest start day is 31 days back', () => {
  assert.equal(MAX_BACKDATE_DAYS, 31);
  assert.equal(earliestStartDay(new Date(2027, 3, 10)), '2027-03-10');
  assert.equal(earliestStartDay(new Date(2027, 2, 1)), '2027-01-29');
});

test('structures split into cycle plans and one-offs; sold plans and inactive ones are left out', () => {
  const { cyclePlans, oneOffs } = splitFeeStructures([
    { name: 'Weekly', cycle: 'weekly' },
    { name: 'Monthly', cycle: 'monthly' },
    { name: 'Registration' },
    { name: 'Locker' },
    { name: 'Day pass', plan: { kind: 'day_pass' } },
    { name: 'Old monthly', cycle: 'monthly', isActive: false },
  ]);
  assert.deepEqual(
    cyclePlans.map((s) => s.name),
    ['Monthly', 'Weekly']
  );
  assert.deepEqual(
    oneOffs.map((s) => s.name),
    ['Locker', 'Registration']
  );
});

test('the price of a cycle skips optional components', () => {
  assert.equal(
    cyclePrice({
      components: [{ amount: 1200 }, { amount: 300 }, { amount: 500, isOptional: true }],
    }),
    1500
  );
  assert.equal(cyclePrice({}), 0);
});

test('cycle labels do not shift with the timezone', () => {
  assert.equal(cycleStartText('monthly', '2027-03-01', 'en-IN'), 'Mar 2027');
  assert.equal(cycleStartText('weekly', '2027-03-15', 'en-IN'), '15 Mar');
  assert.equal(dayText('2027-03-17', 'en-IN'), '17 Mar 2027');
  assert.equal(dayText(null), '');
});

test('an ordinary assignment row behaves as before', () => {
  assert.deepEqual(assignmentRow({ status: 'partial', balanceDue: 700 }), {
    status: 'partial',
    payable: 700,
    canCollect: true,
    canAdjust: true,
  });
  for (const status of ['paid', 'waived']) {
    const row = assignmentRow({ status, balanceDue: 0 });
    assert.equal(row.canCollect, false);
    assert.equal(row.canAdjust, false);
  }
});

test('a fee plan row: unpaid while overdue, payable ahead, never waived or discounted', () => {
  const owing = assignmentRow({
    status: 'unpaid', // never kept up to date for a plan
    balanceDue: 1500,
    ledger: { overdue: 1500, payableNow: 3000 },
  });
  assert.deepEqual(owing, { status: 'unpaid', payable: 3000, canCollect: true, canAdjust: false });

  const ahead = assignmentRow({ ledger: { overdue: 0, payableNow: 1500 } });
  assert.equal(ahead.status, 'paid');
  assert.equal(ahead.canCollect, true);

  const clear = assignmentRow({ ledger: { overdue: 0, payableNow: 0 } });
  assert.equal(clear.canCollect, false);
});

test('pause is offered while billing runs, resume while paused', () => {
  assert.deepEqual(planActions({ state: 'active' }), { canPause: true, canResume: false });
  assert.deepEqual(planActions({ state: 'paused' }), { canPause: false, canResume: true });
  for (const state of ['scheduled', 'ended', 'none']) {
    assert.deepEqual(planActions({ state }), { canPause: false, canResume: false });
  }
  assert.deepEqual(planActions(null), { canPause: false, canResume: false });
});

test('a study center offers withdraw but never graduate', () => {
  assert.deepEqual(
    statusTransitions('active', true).map((t) => t.to),
    ['withdrawn']
  );
  assert.deepEqual(
    statusTransitions('active', false).map((t) => t.to),
    ['graduated', 'withdrawn']
  );
});

test('a graduated or withdrawn learner can always be reactivated', () => {
  for (const seats of [true, false]) {
    assert.deepEqual(
      statusTransitions('graduated', seats).map((t) => t.to),
      ['active']
    );
    assert.deepEqual(
      statusTransitions('withdrawn', seats).map((t) => t.to),
      ['active']
    );
  }
  assert.deepEqual(statusTransitions('mystery', true), []);
});

import { ENTITLEMENT_VARIANT, planHistory, discountStatus } from './feePlan.js';

test('planHistory lists stretches, pauses and the end, newest first', () => {
  const plan = {
    segments: [
      { name: 'Monthly', cycle: 'monthly', amount: 1500, from: '2027-01-01', to: '2027-03-01' },
      { name: 'Weekly', cycle: 'weekly', amount: 400, from: '2027-03-01', to: null },
    ],
    pauses: [{ from: '2027-02-10', to: '2027-02-20' }],
    endedOn: null,
  };
  assert.deepEqual(
    planHistory(plan).map((r) => [r.kind, r.from]),
    [
      ['plan', '2027-03-01'],
      ['pause', '2027-02-10'],
      ['plan', '2027-01-01'],
    ]
  );
});

test('planHistory shows the end, ahead of anything else on the same day', () => {
  const rows = planHistory({
    segments: [{ name: 'M', cycle: 'monthly', amount: 1, from: '2027-01-01', to: '2027-04-01' }],
    pauses: [{ from: '2027-04-01', to: null }],
    endedOn: '2027-04-01',
  });
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['ended', 'pause', 'plan']
  );
});

test('planHistory of no plan, or a plan with nothing recorded, is empty', () => {
  assert.deepEqual(planHistory(null), []);
  assert.deepEqual(planHistory({}), []);
});

test('discountStatus compares the dates with now; no dates is always active', () => {
  const now = new Date('2027-03-15T00:00:00Z');
  assert.equal(discountStatus({}, now), 'active');
  assert.equal(discountStatus({ validFrom: '2027-03-01', validTo: '2027-03-31' }, now), 'active');
  assert.equal(discountStatus({ validFrom: '2027-04-01' }, now), 'upcoming');
  assert.equal(discountStatus({ validTo: '2027-03-01' }, now), 'ended');
});

test('every entitlement status has a badge colour', () => {
  for (const s of ['valid', 'unpaid', 'expired', 'none', 'paused', 'ended', 'scheduled']) {
    assert.ok(ENTITLEMENT_VARIANT[s], s);
  }
});

import { collectableFees } from './feePlan.js';

test('collectableFees lists fees with something to pay, using the plan payable and the one-off balance', () => {
  const rows = collectableFees([
    { _id: 'plan', status: 'unpaid', balanceDue: 0, ledger: { overdue: 0, payableNow: 500 } },
    { _id: 'one', status: 'partial', balanceDue: 200 },
    { _id: 'paid', status: 'paid', balanceDue: 0 },
    { _id: 'waived', status: 'waived', balanceDue: 0 },
    { _id: 'clear', status: 'unpaid', balanceDue: 0, ledger: { overdue: 0, payableNow: 0 } },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.assignment._id, r.payable]),
    [
      ['plan', 500],
      ['one', 200],
    ]
  );
  assert.deepEqual(collectableFees(), []);
});

import { standingDiscountPayload } from './feePlan.js';

const goodForm = {
  name: ' Scholar ',
  type: 'percentage',
  value: '10',
  validFrom: '',
  validTo: '2027-06-30',
};

test('a complete standing discount becomes a request for that learner and year', () => {
  assert.deepEqual(standingDiscountPayload({ form: goodForm, studentId: 's1', yearId: 'y1' }), {
    name: 'Scholar',
    type: 'percentage',
    value: 10,
    applicableTo: 'student',
    studentId: 's1',
    academicYearId: 'y1',
    validTo: '2027-06-30',
  });
});

test('a start date is sent only when given', () => {
  const p = standingDiscountPayload({
    form: { ...goodForm, validFrom: '2027-01-01' },
    studentId: 's1',
    yearId: 'y1',
  });
  assert.equal(p.validFrom, '2027-01-01');
});

test('a standing discount must end, name the learner and year, and have a sensible value', () => {
  const make = (form, extra = {}) =>
    standingDiscountPayload({
      form: { ...goodForm, ...form },
      studentId: 's1',
      yearId: 'y1',
      ...extra,
    });
  assert.equal(make({ validTo: '' }), null);
  assert.equal(make({ name: '  ' }), null);
  assert.equal(make({ value: '0' }), null);
  assert.equal(make({ value: '101' }), null);
  assert.equal(make({ type: 'flat', value: '500' }).value, 500);
  assert.equal(make({ validFrom: '2027-07-01' }), null);
  assert.equal(make({}, { yearId: undefined }), null);
  assert.equal(make({}, { studentId: undefined }), null);
});
