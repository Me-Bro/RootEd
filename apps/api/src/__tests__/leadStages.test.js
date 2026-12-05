// TICKET-012 phase 6 (R43, R46): lead stage rules and the follow-up queue. Pure.
import { LEAD_STAGES, isOpenStage, stageChangeError, followUpQueue } from '../utils/leadStages.js';

describe('stage order', () => {
  test('the stages in funnel order', () => {
    expect(LEAD_STAGES).toEqual([
      'new',
      'contacted',
      'demo_scheduled',
      'demo_done',
      'admitted',
      'lost',
    ]);
  });
  test('admitted and lost are not open', () => {
    expect(['new', 'contacted', 'demo_scheduled', 'demo_done'].every(isOpenStage)).toBe(true);
    expect(isOpenStage('admitted')).toBe(false);
    expect(isOpenStage('lost')).toBe(false);
  });
});

describe('stageChangeError', () => {
  test('moves forward one step at a time or skips ahead', () => {
    expect(stageChangeError('new', 'contacted')).toBeNull();
    expect(stageChangeError('contacted', 'demo_scheduled')).toBeNull();
    expect(stageChangeError('demo_scheduled', 'demo_done')).toBeNull();
    expect(stageChangeError('new', 'demo_done')).toBeNull();
  });
  test('never moves backwards or stays', () => {
    expect(stageChangeError('demo_done', 'contacted')).toMatch(/cannot move/i);
    expect(stageChangeError('contacted', 'contacted')).toMatch(/already/i);
  });
  test('admitted is set only by admitting, never by a stage change', () => {
    expect(stageChangeError('demo_done', 'admitted')).toMatch(/admit/i);
  });
  test('any open stage can be lost, with a reason', () => {
    for (const from of ['new', 'contacted', 'demo_scheduled', 'demo_done']) {
      expect(stageChangeError(from, 'lost', { reason: 'Fees too high' })).toBeNull();
      expect(stageChangeError(from, 'lost', {})).toMatch(/reason/i);
      expect(stageChangeError(from, 'lost', { reason: '   ' })).toMatch(/reason/i);
    }
  });
  test('admitted is terminal', () => {
    for (const to of ['new', 'contacted', 'demo_done', 'lost']) {
      expect(stageChangeError('admitted', to, { reason: 'x' })).toMatch(/admitted/i);
    }
  });
  test('lost can reopen to contacted and nowhere else', () => {
    expect(stageChangeError('lost', 'contacted')).toBeNull();
    expect(stageChangeError('lost', 'new')).toMatch(/reopen/i);
    expect(stageChangeError('lost', 'demo_scheduled')).toMatch(/reopen/i);
    expect(stageChangeError('lost', 'admitted')).toMatch(/reopen/i);
  });
});

describe('followUpQueue', () => {
  const day = (d) => new Date(`${d}T00:00:00Z`);
  const lead = (o) => ({ _id: o.name, stage: 'contacted', ...o });

  test('keeps today and overdue open leads, oldest first, and marks the overdue ones', () => {
    const queue = followUpQueue(
      [
        lead({ name: 'later', nextFollowUpAt: day('2026-06-12') }),
        lead({ name: 'today', nextFollowUpAt: day('2026-06-10') }),
        lead({ name: 'overdue', nextFollowUpAt: day('2026-06-05') }),
        lead({ name: 'never' }),
      ],
      '2026-06-10'
    );
    expect(queue.map((l) => l.name)).toEqual(['overdue', 'today']);
    expect(queue.map((l) => l.overdue)).toEqual([true, false]);
  });
  test('excludes admitted and lost leads', () => {
    const queue = followUpQueue(
      [
        lead({ name: 'a', stage: 'admitted', nextFollowUpAt: day('2026-06-01') }),
        lead({ name: 'l', stage: 'lost', nextFollowUpAt: day('2026-06-01') }),
        lead({ name: 'o', stage: 'new', nextFollowUpAt: day('2026-06-01') }),
      ],
      '2026-06-10'
    );
    expect(queue.map((l) => l.name)).toEqual(['o']);
  });
  test('same day keeps a stable order by name', () => {
    const queue = followUpQueue(
      [
        lead({ name: 'b', nextFollowUpAt: day('2026-06-10') }),
        lead({ name: 'a', nextFollowUpAt: day('2026-06-10') }),
      ],
      '2026-06-10'
    );
    expect(queue.map((l) => l.name)).toEqual(['a', 'b']);
  });
  test('empty is safe', () => {
    expect(followUpQueue([], '2026-06-10')).toEqual([]);
  });
});
