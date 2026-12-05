// The pro-rata exit refund of a coaching course, as pure functions (TICKET-012 R13).
// Days are centre-calendar day strings (YYYY-MM-DD); nothing here reads a clock.

// The MoE guideline: a refund is due within 10 days of the learner leaving.
export const REFUND_WINDOW_DAYS = 10;

const DAY_MS = 86_400_000;
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/**
 * What a learner who leaves on `exitDay` gets back.
 *
 *  - The course runs `startDay`..`endDay` inclusive. Days consumed = days from the start
 *    through the exit day (the day they leave counts), clamped to 0..course length: leaving
 *    before the start consumes nothing, leaving on or after the last day consumes it all.
 *  - Consumed is that fraction of the full course fee (`feeTotal`, after discount),
 *    whether or not every installment was paid: an unpaid installment reduces nothing.
 *  - refundable = paid - consumed, never below 0 and never above what was paid.
 *
 * Rounding, in whole rupees: consumed rounds to the nearest rupee, refundable rounds down,
 * so the centre never refunds a fraction of a rupee it has not computed.
 *
 * `withinWindow`: the exit day is at most REFUND_WINDOW_DAYS before `today` (a future exit
 * is within it).
 */
export function calculateExitRefund({ feeTotal, paid, startDay, endDay, exitDay, today }) {
  const totalDays = dayNumber(endDay) - dayNumber(startDay) + 1;
  if (!(totalDays >= 1)) throw new Error('The course must end on or after its start');

  const rawElapsed = dayNumber(exitDay) - dayNumber(startDay) + 1;
  const elapsedDays = Math.min(Math.max(rawElapsed, 0), totalDays);
  const consumed = Math.round((feeTotal * elapsedDays) / totalDays);
  const refundable = Math.min(paid, Math.max(0, Math.floor(paid - consumed)));
  const daysSinceExit = dayNumber(today) - dayNumber(exitDay);

  return {
    feeTotal,
    paid,
    totalDays,
    elapsedDays,
    consumed,
    refundable,
    retained: paid - refundable,
    daysSinceExit,
    withinWindow: daysSinceExit <= REFUND_WINDOW_DAYS,
  };
}

/**
 * How `refundable` is taken out of the live payments without changing refundPayment's
 * whole-payment contract: the latest payments are refunded whole, newest first, until
 * their sum reaches the amount; if the last one overshoots, the overshoot is re-recorded
 * as one retained payment copied from it. So the payments that stay live always sum to
 * exactly paid - refundable.
 *
 * Returns { refund: [payments to refund whole], retained: { fromPaymentId, amount } | null,
 * refunded }.
 */
export function allocateRefund(payments, refundable) {
  const total = payments.reduce((sum, p) => sum + p.amount, 0);
  if (refundable > total) throw new Error('Cannot refund more than was paid');
  if (refundable <= 0) return { refund: [], retained: null, refunded: 0 };

  const newestFirst = [...payments].sort(
    (a, b) =>
      new Date(b.paymentDate) - new Date(a.paymentDate) ||
      new Date(b.createdAt ?? 0) - new Date(a.createdAt ?? 0)
  );
  const refund = [];
  let taken = 0;
  for (const payment of newestFirst) {
    if (taken >= refundable) break;
    refund.push(payment);
    taken += payment.amount;
  }
  const overshoot = taken - refundable;
  const last = refund[refund.length - 1];
  return {
    refund,
    retained: overshoot > 0 ? { fromPaymentId: last._id, amount: overshoot } : null,
    refunded: refundable,
  };
}
