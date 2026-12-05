// TICKET-012 phase 5: the pure rules behind parent alerts: which switch applies, who may be
// told, the dedupe key and the message of each kind. Payloads are whitelists (R35, V8).
import {
  ALERT_KINDS,
  alertEnabled,
  alertKey,
  deliveryFailed,
  resolveRecipients,
} from '../utils/alertRules.js';
import { buildAlertMessage } from '../utils/alertTemplates.js';

const centre = (settings, orgType = 'coaching_tuition_center') => ({
  name: 'Bright Minds',
  orgType,
  ...(settings ? { settings: { centre: settings } } : {}),
});

describe('alertEnabled', () => {
  test('absence, result and fee are on unless switched off (R38)', () => {
    for (const kind of ['absence', 'result', 'fee']) {
      expect(alertEnabled(centre(), kind)).toBe(true);
      expect(alertEnabled(centre({ alerts: {} }), kind)).toBe(true);
      expect(alertEnabled(centre({ alerts: { [kind]: false } }), kind)).toBe(false);
      expect(alertEnabled(centre({ alerts: { [kind]: true } }), kind)).toBe(true);
    }
  });

  test('one switch does not touch another', () => {
    const tenant = centre({ alerts: { absence: false } });
    expect(alertEnabled(tenant, 'result')).toBe(true);
    expect(alertEnabled(tenant, 'fee')).toBe(true);
  });

  test('monthly progress is tuition only and off until switched on', () => {
    expect(alertEnabled(centre({ profile: 'tuition' }), 'progress')).toBe(false);
    expect(
      alertEnabled(centre({ profile: 'tuition', alerts: { progress: false } }), 'progress')
    ).toBe(false);
    expect(
      alertEnabled(centre({ profile: 'tuition', alerts: { progress: true } }), 'progress')
    ).toBe(true);
    // the coaching profile never gets it, even with the switch on
    expect(
      alertEnabled(centre({ profile: 'coaching', alerts: { progress: true } }), 'progress')
    ).toBe(false);
    expect(alertEnabled(centre({ alerts: { progress: true } }), 'progress')).toBe(false);
  });

  test('schools, colleges and study centers never get parent alerts', () => {
    for (const orgType of ['school', 'college', 'study_center']) {
      for (const kind of ALERT_KINDS) {
        expect(alertEnabled(centre({ alerts: { [kind]: true } }, orgType), kind)).toBe(false);
      }
    }
  });

  test('an unknown kind is off', () => {
    expect(alertEnabled(centre(), 'nonsense')).toBe(false);
  });
});

describe('alertKey', () => {
  test('one key per session and learner for absence', () => {
    expect(alertKey('absence', { sessionId: 's1', studentId: 'a' })).toBe('absence:s1:a');
    expect(alertKey('absence', { sessionId: 's1', studentId: 'b' })).not.toBe(
      alertKey('absence', { sessionId: 's1', studentId: 'a' })
    );
  });

  test('a result key names the publish, so a republish after unpublish alerts again', () => {
    const first = alertKey('result', {
      testId: 't1',
      studentId: 'a',
      publishedAt: new Date('2026-03-01T10:00:00Z'),
    });
    const second = alertKey('result', {
      testId: 't1',
      studentId: 'a',
      publishedAt: new Date('2026-03-05T10:00:00Z'),
    });
    expect(first).toBe('result:t1:a:2026-03-01T10:00:00.000Z');
    expect(second).not.toBe(first);
  });

  test('progress is one per learner per month', () => {
    expect(alertKey('progress', { studentId: 'a', month: '2026-02' })).toBe('progress:a:2026-02');
  });

  test('a missing part is an error, never a key shared by everyone', () => {
    expect(() => alertKey('absence', { studentId: 'a' })).toThrow();
    expect(() => alertKey('result', { testId: 't', studentId: 'a' })).toThrow();
  });
});

describe('resolveRecipients', () => {
  const student = (extra = {}) => ({
    parentContacts: [
      { name: 'Mother', email: 'Mum@Example.com' },
      { name: 'Father', email: 'dad@example.com' },
      { name: 'No email', phone: '9876543210' },
    ],
    ...extra,
  });

  test('parent emails, lowercased, once each, blanks skipped', () => {
    const r = resolveRecipients({
      kind: 'absence',
      student: student({
        parentContacts: [{ email: 'a@x.com' }, { email: ' A@X.com ' }, { email: '' }],
      }),
    });
    expect(r).toEqual({ emails: ['a@x.com'], skip: null });
  });

  test('the learner own login email is added for fee reminders only', () => {
    const fee = resolveRecipients({ kind: 'fee', student: student(), loginEmail: 'me@x.com' });
    expect(fee.emails).toContain('me@x.com');
    const absence = resolveRecipients({
      kind: 'absence',
      student: student(),
      loginEmail: 'me@x.com',
    });
    expect(absence.emails).not.toContain('me@x.com');
  });

  test('an opted-out learner is skipped whatever the contacts', () => {
    expect(
      resolveRecipients({ kind: 'absence', student: student({ alertsOptOut: true }) })
    ).toEqual({
      emails: [],
      skip: 'opted_out',
    });
  });

  test('a bounced address is dropped; all bounced is no recipient', () => {
    const some = resolveRecipients({
      kind: 'result',
      student: student(),
      bounced: new Set(['mum@example.com']),
    });
    expect(some).toEqual({ emails: ['dad@example.com'], skip: null });
    const all = resolveRecipients({
      kind: 'result',
      student: student(),
      bounced: new Set(['mum@example.com', 'dad@example.com']),
    });
    expect(all).toEqual({ emails: [], skip: 'no_recipient' });
  });

  test('no contacts is no recipient', () => {
    expect(resolveRecipients({ kind: 'absence', student: { parentContacts: [] } })).toEqual({
      emails: [],
      skip: 'no_recipient',
    });
    expect(resolveRecipients({ kind: 'absence', student: {} }).skip).toBe('no_recipient');
  });
});

describe('buildAlertMessage', () => {
  const ranked = centre({ profile: 'coaching' });
  const tuition = centre({ profile: 'tuition' });

  test('every message carries the centre name and the learner (R35)', () => {
    const m = buildAlertMessage({
      kind: 'absence',
      tenant: ranked,
      studentName: 'Asha Rao',
      payload: { date: '2026-03-02', startTime: '10:00', subjectName: 'Physics' },
    });
    expect(m.subject).toContain('Bright Minds');
    expect(m.html).toContain('Bright Minds');
    expect(m.body).toContain('Asha Rao');
    expect(m.body).toContain('Physics');
    expect(m.body).toContain('2026-03-02');
    expect(m.title).toBe('Absent from class');
  });

  test('names are escaped in the html', () => {
    const m = buildAlertMessage({
      kind: 'absence',
      tenant: { ...ranked, name: '<b>Evil</b>' },
      studentName: '<script>x</script>',
      payload: { date: '2026-03-02', startTime: '10:00', subjectName: 'P&C' },
    });
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('<b>Evil</b>');
    expect(m.html).toContain('&amp;');
  });

  test('a result shows marks, and rank and percentile only under the coaching profile', () => {
    const payload = {
      title: 'Weekly 3',
      date: '2026-03-01',
      total: 54,
      maxTotal: 90,
      rank: 2,
      percentile: 87.5,
    };
    const coaching = buildAlertMessage({
      kind: 'result',
      tenant: ranked,
      studentName: 'A',
      payload,
    });
    expect(coaching.body).toContain('54 / 90');
    expect(coaching.body).toContain('rank 2');
    expect(coaching.body).toContain('87.5');
    const plain = buildAlertMessage({ kind: 'result', tenant: tuition, studentName: 'A', payload });
    expect(plain.body).toContain('54 / 90');
    expect(plain.body).not.toMatch(/rank|percentile/i);
    expect(plain.html).not.toMatch(/rank|percentile/i);
  });

  test('only whitelisted payload keys reach the message', () => {
    const m = buildAlertMessage({
      kind: 'result',
      tenant: tuition,
      studentName: 'A',
      payload: {
        title: 'T',
        date: '2026-03-01',
        total: 5,
        maxTotal: 10,
        otherStudent: 'Zed Zee',
        topperMarks: 99,
      },
    });
    expect(m.body + m.html).not.toContain('Zed');
    expect(m.body + m.html).not.toContain('99');
  });

  test('fee wording is unchanged from phase 2', () => {
    const due = buildAlertMessage({
      kind: 'fee',
      tenant: ranked,
      studentName: 'Asha Rao',
      payload: { feeKind: 'due_soon', amount: 3000, dueDay: '2026-03-13' },
    });
    expect(due.title).toBe('Fee reminder');
    expect(due.body).toMatch(/^Asha Rao: .*3,000.* fee is due on 2026-03-13\.$/);
    expect(due.html).toContain('Please ignore this message if you have already paid.');
    const late = buildAlertMessage({
      kind: 'fee',
      tenant: ranked,
      studentName: 'Asha Rao',
      payload: { feeKind: 'overdue', amount: 3000, dueDay: '2026-03-01' },
    });
    expect(late.title).toBe('Fee overdue');
    expect(late.body).toContain('is still unpaid');
  });

  test('a monthly progress note has attendance, the latest test and one remark', () => {
    const m = buildAlertMessage({
      kind: 'progress',
      tenant: tuition,
      studentName: 'Tara',
      payload: {
        month: '2026-02',
        attendancePct: 92,
        latestTest: { title: 'Unit 4', total: 18, maxTotal: 25 },
        remark: 'Needs to revise fractions',
      },
    });
    expect(m.body).toContain('2026-02');
    expect(m.body).toContain('92%');
    expect(m.body).toContain('Unit 4');
    expect(m.body).toContain('18 / 25');
    expect(m.body).toContain('Needs to revise fractions');
  });

  test('a monthly note with nothing measured says so instead of printing zeros', () => {
    const m = buildAlertMessage({
      kind: 'progress',
      tenant: tuition,
      studentName: 'Tara',
      payload: { month: '2026-02', attendancePct: null, latestTest: null, remark: null },
    });
    expect(m.body).not.toMatch(/0%/);
    expect(m.body).toMatch(/no lectures|no attendance/i);
    expect(m.body).toMatch(/no test/i);
  });

  test('an unknown kind throws, so a typo never sends a blank mail', () => {
    expect(() =>
      buildAlertMessage({ kind: 'nonsense', tenant: ranked, studentName: 'A', payload: {} })
    ).toThrow();
  });
});

describe('deliveryFailed', () => {
  const failedEmail = { result: { sent: 0, failed: 1, skipped: 0 } };

  test('every channel threw, or reported only failures', () => {
    expect(deliveryFailed([{ threw: true }])).toBe(true);
    expect(deliveryFailed([{ result: 0 }, failedEmail])).toBe(true);
    expect(deliveryFailed([{ threw: true }, failedEmail])).toBe(true);
  });

  test('one channel delivering is enough, whatever the other did', () => {
    expect(deliveryFailed([{ result: 1 }, failedEmail])).toBe(false);
    expect(deliveryFailed([{ threw: true }, { result: { sent: 2, failed: 1, skipped: 0 } }])).toBe(
      false
    );
  });

  test('a skip or an unreachable channel is not a failure', () => {
    expect(deliveryFailed([{ result: 0 }, { result: { sent: 0, failed: 0, skipped: 2 } }])).toBe(
      false
    );
    expect(deliveryFailed([])).toBe(false);
  });

  test('a custom adapter that returns nothing counts as delivered', () => {
    expect(deliveryFailed([{ threw: true }, { result: undefined }])).toBe(false);
  });
});
