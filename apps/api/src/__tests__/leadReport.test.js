// TICKET-012 phase 6 (R47): the funnel report. Pure aggregate over lead rows.
import { buildFunnelReport } from '../utils/leadReport.js';

const lead = (o) => ({
  stage: 'new',
  source: 'call',
  createdAt: new Date('2026-05-10T05:00:00Z'),
  ...o,
});

describe('buildFunnelReport', () => {
  test('empty is safe and has no rates', () => {
    const r = buildFunnelReport([]);
    expect(r.total).toBe(0);
    expect(r.admitted).toBe(0);
    expect(r.conversionRate).toBeNull();
    expect(r.bySource).toEqual([]);
    expect(r.byMonth).toEqual([]);
    expect(r.stages.map((s) => s.count)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  test('counts each stage and how many reached it (a lost lead reached where it was lost from)', () => {
    const r = buildFunnelReport([
      lead({ stage: 'new' }),
      lead({ stage: 'contacted' }),
      lead({ stage: 'demo_scheduled' }),
      lead({ stage: 'admitted' }),
      lead({ stage: 'lost', lostFromStage: 'demo_scheduled' }),
      lead({ stage: 'lost' }),
    ]);
    const by = Object.fromEntries(r.stages.map((s) => [s.stage, s]));
    expect(by.new.count).toBe(1);
    expect(by.lost.count).toBe(2);
    // reached: new = all 6; contacted = contacted, demo_scheduled, admitted, lost-from-demo
    expect(by.new.reached).toBe(6);
    expect(by.contacted.reached).toBe(4);
    expect(by.demo_scheduled.reached).toBe(3);
    expect(by.demo_done.reached).toBe(1);
    expect(by.admitted.reached).toBe(1);
    expect(by.contacted.rate).toBeCloseTo(4 / 6);
    expect(r.total).toBe(6);
    expect(r.admitted).toBe(1);
    expect(r.lost).toBe(2);
    expect(r.conversionRate).toBeCloseTo(1 / 6);
  });

  test('by source: total, admitted and rate, biggest source first', () => {
    const r = buildFunnelReport([
      lead({ source: 'referral', stage: 'admitted' }),
      lead({ source: 'referral', stage: 'new' }),
      lead({ source: 'call', stage: 'new' }),
      lead({ source: 'call', stage: 'new' }),
      lead({ source: 'call', stage: 'new' }),
    ]);
    expect(r.bySource).toEqual([
      { source: 'call', total: 3, admitted: 0, rate: 0 },
      { source: 'referral', total: 2, admitted: 1, rate: 0.5 },
    ]);
  });

  test('by month in the centre calendar, oldest first', () => {
    const r = buildFunnelReport(
      [
        // 20:00 UTC on 31 May is already 1 June in India.
        lead({ createdAt: new Date('2026-05-31T20:00:00Z'), stage: 'admitted' }),
        lead({ createdAt: new Date('2026-05-10T05:00:00Z') }),
        lead({ createdAt: new Date('2026-06-02T05:00:00Z') }),
      ],
      { timezone: 'Asia/Kolkata' }
    );
    expect(r.byMonth).toEqual([
      { month: '2026-05', total: 1, admitted: 0, rate: 0 },
      { month: '2026-06', total: 2, admitted: 1, rate: 0.5 },
    ]);
  });
});
