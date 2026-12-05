import { calculateExitRefund, allocateRefund, REFUND_WINDOW_DAYS } from '../utils/refundCalc.js';

// A 6-month course: 2026-01-01 to 2026-06-30 is 181 days.
const course = { startDay: '2026-01-01', endDay: '2026-06-30' };
const calc = (over) =>
  calculateExitRefund({
    feeTotal: 30000,
    paid: 30000,
    ...course,
    exitDay: '2026-03-01',
    today: '2026-03-05',
    ...over,
  });

describe('calculateExitRefund', () => {
  test('exit before the course starts refunds everything paid', () => {
    const r = calc({ exitDay: '2025-12-20', today: '2025-12-22' });
    expect(r).toMatchObject({ elapsedDays: 0, consumed: 0, refundable: 30000, paid: 30000 });
  });

  test('exit on the last day consumes the whole fee, so nothing comes back', () => {
    const r = calc({ exitDay: '2026-06-30', today: '2026-06-30' });
    expect(r).toMatchObject({ elapsedDays: 181, consumed: 30000, refundable: 0 });
  });

  test('exit after the course ended refunds nothing', () => {
    expect(calc({ exitDay: '2026-08-01', today: '2026-08-01' }).refundable).toBe(0);
  });

  test('mid-course is prorated by elapsed days of the course', () => {
    // Jan 1 .. Mar 1 inclusive = 31 + 28 + 1 = 60 days of 181.
    const r = calc();
    expect(r.totalDays).toBe(181);
    expect(r.elapsedDays).toBe(60);
    expect(r.consumed).toBe(Math.round((30000 * 60) / 181));
    expect(r.refundable).toBe(30000 - r.consumed);
  });

  test('the first day counts as consumed', () => {
    expect(calc({ exitDay: '2026-01-01', today: '2026-01-01' }).elapsedDays).toBe(1);
  });

  test('an unpaid installment reduces nothing: consumption is of the full course fee', () => {
    // Paid only the first installment, 10000 of 30000, and left a third of the way in.
    const r = calc({ paid: 10000, exitDay: '2026-03-01' });
    expect(r.consumed).toBe(Math.round((30000 * 60) / 181));
    expect(r.refundable).toBe(Math.max(0, 10000 - r.consumed));
  });

  test('refundable never exceeds what was paid and never goes below zero', () => {
    expect(calc({ paid: 5000, exitDay: '2025-12-01' }).refundable).toBe(5000);
    expect(calc({ paid: 1000, exitDay: '2026-06-01' }).refundable).toBe(0);
    expect(calc({ paid: 0 }).refundable).toBe(0);
  });

  test('whole rupees: consumed rounds to nearest, refundable rounds down', () => {
    const r = calc({ feeTotal: 1000, paid: 1000, exitDay: '2026-01-10' });
    // 10/181 of 1000 = 55.2486 -> consumed 55, refundable 945.
    expect(r.consumed).toBe(55);
    expect(r.refundable).toBe(945);
    const frac = calc({ feeTotal: 1000, paid: 999.5, exitDay: '2026-01-10' });
    expect(Number.isInteger(frac.refundable)).toBe(true);
    expect(frac.refundable).toBe(944);
  });

  test('withinWindow is true at exactly 10 days and false at 11', () => {
    expect(REFUND_WINDOW_DAYS).toBe(10);
    expect(calc({ exitDay: '2026-03-01', today: '2026-03-11' }).withinWindow).toBe(true);
    expect(calc({ exitDay: '2026-03-01', today: '2026-03-12' }).withinWindow).toBe(false);
    expect(calc({ exitDay: '2026-03-10', today: '2026-03-05' }).withinWindow).toBe(true);
  });

  test('an end before the start is refused', () => {
    expect(() => calc({ startDay: '2026-06-30', endDay: '2026-01-01' })).toThrow();
  });
});

describe('allocateRefund', () => {
  const pay = (id, amount, day, extra = {}) => ({
    _id: id,
    amount,
    paymentDate: new Date(`${day}T00:00:00Z`),
    ...extra,
  });

  test('refunds the latest payments whole and retains the overshoot of the last one chosen', () => {
    const payments = [pay('a', 10000, '2026-01-01'), pay('b', 10000, '2026-02-01')];
    const plan = allocateRefund(payments, 12000);
    expect(plan.refund.map((p) => p._id)).toEqual(['b', 'a']);
    expect(plan.retained).toEqual({ fromPaymentId: 'a', amount: 8000 });
    expect(plan.refunded).toBe(12000);
  });

  test('an exact fit retains nothing', () => {
    const plan = allocateRefund([pay('a', 5000, '2026-01-01'), pay('b', 7000, '2026-02-01')], 7000);
    expect(plan.refund.map((p) => p._id)).toEqual(['b']);
    expect(plan.retained).toBeNull();
  });

  test('a zero refund touches nothing', () => {
    const plan = allocateRefund([pay('a', 5000, '2026-01-01')], 0);
    expect(plan).toEqual({ refund: [], retained: null, refunded: 0 });
  });

  test('refunding more than was paid is refused', () => {
    expect(() => allocateRefund([pay('a', 100, '2026-01-01')], 101)).toThrow();
  });

  test('property: paid minus refunded equals net, whatever the exit date', () => {
    const payments = [
      pay('p1', 10000, '2026-01-01'),
      pay('p2', 10000, '2026-02-01'),
      pay('p3', 7500, '2026-03-01'),
    ];
    const paid = 27500;
    for (let offset = -15; offset < 200; offset += 1) {
      const exitDay = new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
      const r = calculateExitRefund({
        feeTotal: 30000,
        paid,
        ...course,
        exitDay,
        today: exitDay,
      });
      const plan = allocateRefund(payments, r.refundable);
      const refundedSum = plan.refund.reduce((s, p) => s + p.amount, 0);
      const kept = paid - refundedSum + (plan.retained?.amount ?? 0);
      expect(kept).toBe(paid - r.refundable);
      expect(plan.refunded).toBe(r.refundable);
      expect(kept).toBeGreaterThanOrEqual(0);
    }
  });
});
