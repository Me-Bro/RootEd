import { createNotification } from '../notification.service.js';
import { sendEmail } from '../email.service.js';
import { emailsLeftToday, recordSkippedEmail } from '../emailLog.service.js';
import { logger } from '../../utils/logger.js';

// Channel adapters behind sendAlert. An adapter is `{ name, deliver(ctx) }` where ctx is
// { tenant, student, kind, emails, message, link, budget }. A later WhatsApp adapter is one more entry
// in DEFAULT_ADAPTERS; nothing that raises an alert changes. An adapter may throw: sendAlert
// catches it, so one broken channel never stops another or the action that raised the alert.

const EMAIL_KIND = {
  absence: 'alert-absence',
  result: 'alert-result',
  fee: 'fee-reminder',
  progress: 'alert-progress',
};

const LINKS = {
  absence: '/me/sessions',
  result: '/me/tests',
  fee: '/me/fees',
  progress: '/me/tests',
};

export const emailAdapter = {
  name: 'email',
  /**
   * One email per address, each checked against EMAIL_DAILY_LIMIT: past the limit the address
   * is recorded `skipped` in EmailLog and nothing is thrown (R39). A provider error is
   * logged (sendEmail also writes the `failed` EmailLog row) and the next address still goes.
   */
  async deliver({ kind, emails, message, budget }) {
    const out = { sent: 0, failed: 0, skipped: 0 };
    const logKind = EMAIL_KIND[kind];
    for (const to of emails) {
      let left = Infinity;
      try {
        // A run shares one budget: read the day's count once, then count down locally.
        left = budget ? (budget.left ??= await emailsLeftToday()) : await emailsLeftToday();
      } catch (err) {
        logger.warn({ err }, 'Could not read the daily email count; sending anyway');
      }
      if (left <= 0) {
        out.skipped += 1;
        recordSkippedEmail({
          kind: logKind,
          to,
          subject: message.subject,
          reason: 'daily_limit',
        });
        continue;
      }
      try {
        const result = await sendEmail({
          kind: logKind,
          to,
          subject: message.subject,
          html: message.html,
        });
        if (result?.skipped) out.skipped += 1;
        else {
          out.sent += 1;
          if (budget && budget.left !== undefined) budget.left -= 1;
        }
      } catch (err) {
        out.failed += 1;
        logger.warn({ err, kind }, 'Alert email failed');
      }
    }
    return out;
  },
};

export const inAppAdapter = {
  name: 'inApp',
  /** A bell notice for the learner's own login, when the learner has one. */
  async deliver({ tenant, student, kind, payload, message }) {
    if (!student.userId) return 0;
    await createNotification({
      tenantId: tenant._id,
      userId: student.userId,
      title: message.title,
      body: message.body,
      type: kind === 'fee' && payload?.feeKind === 'overdue' ? 'warning' : 'info',
      link: LINKS[kind],
    });
    return 1;
  },
};

export const DEFAULT_ADAPTERS = [inAppAdapter, emailAdapter];
