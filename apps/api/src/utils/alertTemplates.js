import { hasFeature } from '@rooted/shared/utils';
import { escapeHtml } from './escapeHtml.js';
import { formatInr } from './receiptLines.js';

// The message of each parent alert. Every template reads an explicit list of payload keys, so
// a payload that picked up anything else (another learner's name, a topper's marks) can never
// leak into an inbox (V8). Plain English only: parents' language is a later decision.

const FEE_WORDING = {
  due_soon: (amount, due) => `${amount} fee is due on ${due}`,
  due_today: (amount) => `${amount} fee is due today`,
  overdue: (amount, due) => `${amount} fee was due on ${due} and is still unpaid`,
};

const TEMPLATES = {
  absence({ studentName, payload }) {
    const { date, startTime, subjectName } = payload;
    const what = subjectName ? `the ${subjectName} lecture` : 'a lecture';
    const at = startTime ? ` at ${startTime}` : '';
    return {
      title: 'Absent from class',
      lines: [`${studentName} was absent from ${what} on ${date}${at}.`],
    };
  },

  result({ tenant, studentName, payload }) {
    const { title, date, total, maxTotal } = payload;
    const marks = maxTotal != null ? `${total} / ${maxTotal}` : `${total}`;
    let line = `${studentName}: ${title} (${date}): ${marks}`;
    // Rank and percentile exist only under the coaching profile (EH8).
    if (hasFeature(tenant, 'ranking') && payload.rank != null) {
      line += `, rank ${payload.rank}`;
      if (payload.percentile != null) line += ` (percentile ${payload.percentile})`;
    }
    return { title: 'Test result published', lines: [`${line}.`] };
  },

  fee({ studentName, payload }) {
    const { feeKind, amount, dueDay } = payload;
    const what = FEE_WORDING[feeKind](formatInr(amount), dueDay);
    return {
      title: feeKind === 'overdue' ? 'Fee overdue' : 'Fee reminder',
      lines: [`${studentName}: ${what}.`],
      footer: 'Please ignore this message if you have already paid.',
    };
  },

  progress({ studentName, payload }) {
    const { month, attendancePct, latestTest, remark } = payload;
    const lines = [`${studentName}: progress for ${month}.`];
    lines.push(
      attendancePct == null
        ? 'No lectures were recorded this month.'
        : `Attendance: ${attendancePct}%.`
    );
    lines.push(
      latestTest
        ? `Latest test, ${latestTest.title}: ${latestTest.total} / ${latestTest.maxTotal}.`
        : 'No test marks were published this month.'
    );
    if (remark) lines.push(`Teacher's remark: ${remark}`);
    return { title: 'Monthly progress', lines };
  },
};

/**
 * { title, body, html, subject } for one alert. Every message names the centre (R35). Throws
 * on an unknown kind so a typo never sends a blank mail.
 */
export function buildAlertMessage({ kind, tenant, studentName, payload }) {
  const template = TEMPLATES[kind];
  if (!template) throw new Error(`No template for alert kind ${kind}`);
  const { title, lines, footer } = template({ tenant, studentName, payload: payload ?? {} });
  const body = lines.join(' ');
  const html =
    `<p>${escapeHtml(tenant.name)}</p>` +
    lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('') +
    (footer ? `<p>${escapeHtml(footer)}</p>` : '');
  return { title, body, html, subject: `${title} - ${tenant.name}` };
}
