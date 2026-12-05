import {
  selectReminders,
  reminderKey,
  localHour,
  wantsFeeReminders,
  REMINDER_LEAD_DAYS,
  OVERDUE_CADENCE_DAYS,
} from '../utils/feeReminders.js';

const day = (iso) => new Date(`${iso}T00:00:00Z`);
const TODAY = '2026-03-10';

const installmentAssignment = (over = {}) => ({
  _id: 'a1',
  studentId: 's1',
  status: 'unpaid',
  student: { status: 'active' },
  installments: [
    { label: 'I', amount: 10000, paidAmount: 0, status: 'unpaid', dueDate: day('2026-03-13') },
  ],
  ...over,
});

const select = (assignments, over = {}) => selectReminders({ assignments, today: TODAY, ...over });

describe('selectReminders', () => {
  test('constants are the documented cadence', () => {
    expect(REMINDER_LEAD_DAYS).toBe(3);
    expect(OVERDUE_CADENCE_DAYS).toBe(7);
  });

  test('an installment due in 3 days is selected once, as due_soon', () => {
    const out = select([installmentAssignment()]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      assignmentId: 'a1',
      studentId: 's1',
      kind: 'due_soon',
      amount: 10000,
      dueDay: '2026-03-13',
      key: 'fee-reminder:a1:due_soon:2026-03-10',
    });
  });

  test('rerunning the same day selects none once the key is recorded', () => {
    const first = select([installmentAssignment()]);
    const sent = new Set(first.map((r) => r.key));
    expect(select([installmentAssignment()], { sent })).toEqual([]);
  });

  test('the next day selects nothing new for the same installment (it is 2 days away)', () => {
    expect(
      selectReminders({ assignments: [installmentAssignment()], today: '2026-03-11' })
    ).toEqual([]);
  });

  test('due today is selected as due_today', () => {
    const a = installmentAssignment({
      installments: [
        { label: 'I', amount: 4000, paidAmount: 1000, dueDate: day(TODAY), status: 'partial' },
      ],
    });
    expect(select([a])).toMatchObject([{ kind: 'due_today', amount: 3000 }]);
  });

  test('overdue repeats weekly: day 7 and 14 yes, days in between no', () => {
    const overdue = (n) =>
      installmentAssignment({
        installments: [
          {
            label: 'I',
            amount: 500,
            paidAmount: 0,
            status: 'unpaid',
            dueDate: day(new Date(Date.UTC(2026, 2, 10 - n)).toISOString().slice(0, 10)),
          },
        ],
      });
    expect(select([overdue(7)])).toMatchObject([{ kind: 'overdue', amount: 500 }]);
    expect(select([overdue(14)])).toHaveLength(1);
    for (const n of [1, 2, 6, 8, 13]) expect(select([overdue(n)])).toEqual([]);
  });

  test('two installments with the same kind on the same day make one reminder', () => {
    const a = installmentAssignment({
      installments: [
        { label: 'I', amount: 100, paidAmount: 0, status: 'unpaid', dueDate: day('2026-03-13') },
        { label: 'II', amount: 200, paidAmount: 0, status: 'unpaid', dueDate: day('2026-03-13') },
      ],
    });
    expect(select([a])).toMatchObject([{ kind: 'due_soon', amount: 300 }]);
  });

  test('paid, waived, fully paid installments and withdrawn learners are excluded', () => {
    expect(select([installmentAssignment({ status: 'paid' })])).toEqual([]);
    expect(select([installmentAssignment({ status: 'waived' })])).toEqual([]);
    expect(select([installmentAssignment({ student: { status: 'withdrawn' } })])).toEqual([]);
    expect(
      select([
        installmentAssignment({
          installments: [
            {
              label: 'I',
              amount: 100,
              paidAmount: 100,
              status: 'paid',
              dueDate: day('2026-03-13'),
            },
          ],
        }),
      ])
    ).toEqual([]);
  });

  test('an assignment with no installments uses its due date and balance', () => {
    const a = {
      _id: 'a2',
      studentId: 's2',
      status: 'partial',
      student: { status: 'active' },
      dueDate: day('2026-03-13'),
      installments: [],
      balanceDue: 2500,
    };
    expect(select([a])).toMatchObject([{ kind: 'due_soon', amount: 2500, assignmentId: 'a2' }]);
  });

  test('a cycle plan reminds from its ledger cycles: unpaid part of a cycle due in 3 days', () => {
    const plan = {
      _id: 'p1',
      studentId: 's3',
      status: 'unpaid',
      student: { status: 'active' },
      billing: { segments: [] },
      ledger: {
        cycles: [
          { dueOn: '2026-02-28', net: 1500, paid: 1500 },
          { dueOn: '2026-03-13', net: 1500, paid: 500 },
        ],
      },
    };
    expect(select([plan])).toMatchObject([{ kind: 'due_soon', amount: 1000, assignmentId: 'p1' }]);
  });

  test('the tenant day decides: the same instant is two different days in two timezones', () => {
    // 2026-03-09T20:00Z is the 10th in Kolkata (01:30) and the 9th in New York.
    const instant = new Date('2026-03-09T20:00:00Z');
    expect(localHour(instant, 'Asia/Kolkata')).toBe(1);
    expect(localHour(instant, 'America/New_York')).toBe(16);
  });

  test('wantsFeeReminders: on by default, off when the switch is false, coaching org only', () => {
    const t = (settings, orgType = 'coaching_tuition_center') => ({ orgType, settings });
    expect(wantsFeeReminders(t({}))).toBe(true);
    expect(wantsFeeReminders(t({ centre: { alerts: { fee: true } } }))).toBe(true);
    expect(wantsFeeReminders(t({ centre: { alerts: { fee: false } } }))).toBe(false);
    expect(wantsFeeReminders(t({}, 'school'))).toBe(false);
    expect(wantsFeeReminders(t({}, 'study_center'))).toBe(false);
  });

  test('reminderKey follows the documented shape', () => {
    expect(reminderKey('abc', 'overdue', '2026-01-02')).toBe('fee-reminder:abc:overdue:2026-01-02');
  });
});
