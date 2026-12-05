import { hasCoachingOrg, resolveCentreProfile } from '@rooted/shared/utils';

// Parent alerts of coaching and tuition centers (TICKET-012 phase 5). Pure rules: which
// switch applies, who may be told, and the dedupe key. Sending lives in services/alerts.

export const ALERT_KINDS = ['absence', 'result', 'fee', 'progress'];

/**
 * Whether the centre wants this kind of alert. Absence, result and fee are on unless the owner
 * switched them off (`settings.centre.alerts.<kind>: false`, R38). The monthly progress note
 * is the reverse: tuition profile only, and off until the owner switches it on (R40, OQ5).
 */
export function alertEnabled(tenant, kind) {
  if (!hasCoachingOrg(tenant?.orgType)) return false;
  const saved = tenant?.settings?.centre?.alerts ?? {};
  if (kind === 'progress') {
    return resolveCentreProfile(tenant) === 'tuition' && saved.progress === true;
  }
  if (!ALERT_KINDS.includes(kind)) return false;
  return saved[kind] !== false;
}

function need(parts, ...names) {
  for (const name of names) {
    if (parts?.[name] === undefined || parts[name] === null || parts[name] === '') {
      throw new Error(`alertKey needs ${name}`);
    }
  }
}

/**
 * The dedupe key of one alert to one learner. Absence: once per lecture. Result: once per
 * publish (a test unpublished and published again is a new publish, so it alerts again).
 * Progress: once per learner per month. Fee reminders carry their own key (utils/feeReminders).
 */
export function alertKey(kind, parts) {
  if (kind === 'absence') {
    need(parts, 'sessionId', 'studentId');
    return `absence:${parts.sessionId}:${parts.studentId}`;
  }
  if (kind === 'result') {
    need(parts, 'testId', 'studentId', 'publishedAt');
    return `result:${parts.testId}:${parts.studentId}:${new Date(parts.publishedAt).toISOString()}`;
  }
  if (kind === 'progress') {
    need(parts, 'studentId', 'month');
    return `progress:${parts.studentId}:${parts.month}`;
  }
  throw new Error(`No dedupe key for alert kind ${kind}`);
}

const normalise = (email) => email.trim().toLowerCase();

/**
 * The email addresses to tell about a learner, or why nobody is told (`skip`): the learner
 * opted out, or no address is left. Recipients are the parent/guardian contacts; the learner's
 * own login email is added for fee reminders only (R17). An address in `bounced` (a Set of
 * lowercased emails the provider says are dead) is dropped.
 */
export function resolveRecipients({ kind, student, loginEmail, bounced = new Set() }) {
  if (student?.alertsOptOut) return { emails: [], skip: 'opted_out' };
  const all = new Set();
  for (const contact of student?.parentContacts ?? []) {
    if (contact?.email?.trim()) all.add(normalise(contact.email));
  }
  if (kind === 'fee' && loginEmail?.trim()) all.add(normalise(loginEmail));
  const emails = [...all].filter((email) => !bounced.has(email));
  return { emails, skip: emails.length ? null : 'no_recipient' };
}

/**
 * Did an alert reach nobody because something broke? `results` is one entry per channel:
 * `{ threw: true }` or `{ result }` with whatever the adapter returned. A channel delivered
 * when it reported a count above zero (in-app returns 1 or 0, email `{ sent }`); a result we
 * do not recognise (a custom adapter returning nothing) is taken as delivered. A channel is
 * broken when it threw or reported failed sends. Only "something broke and nothing was
 * delivered" is a failure: a daily-limit skip, or a learner nobody can reach on one channel,
 * is not, so the dedupe claim stays and nothing retries in a loop.
 */
export function deliveryFailed(results) {
  const delivered = ({ threw, result }) => {
    if (threw) return false;
    if (typeof result === 'number') return result > 0;
    if (result && typeof result === 'object' && 'sent' in result) return result.sent > 0;
    return true;
  };
  const broken = ({ threw, result }) =>
    Boolean(threw) || (result && typeof result === 'object' && result.failed > 0);
  return results.some(broken) && !results.some(delivered);
}
