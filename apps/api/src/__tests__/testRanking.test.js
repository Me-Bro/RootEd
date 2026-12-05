// TICKET-012 phase 4: pure rank / percentile / section maths for a test series.
import { totalOf, percentileOf, roundTo1, computeTestStats } from '../utils/testRanking.js';

const sections = [
  { key: 'phy', name: 'Physics', maxMarks: 100 },
  { key: 'che', name: 'Chemistry', maxMarks: 100 },
  { key: 'mat', name: 'Maths', maxMarks: 100 },
];
const row = (studentId, phy, che, mat, extra = {}) => ({
  studentId,
  absent: false,
  marks: [
    { sectionKey: 'phy', marks: phy },
    { sectionKey: 'che', marks: che },
    { sectionKey: 'mat', marks: mat },
  ],
  ...extra,
});
const absentRow = (studentId) => ({ studentId, absent: true, marks: [] });
const byId = (stats) => Object.fromEntries(stats.rows.map((r) => [r.studentId, r]));

describe('totalOf', () => {
  test('sums the section marks; a section left blank counts as zero', () => {
    expect(
      totalOf([
        { sectionKey: 'phy', marks: 40 },
        { sectionKey: 'che', marks: 35.5 },
      ])
    ).toBe(75.5);
    expect(totalOf([])).toBe(0);
  });

  test('negative section marks (negative marking) subtract', () => {
    expect(
      totalOf([
        { sectionKey: 'phy', marks: -4 },
        { sectionKey: 'che', marks: 10 },
      ])
    ).toBe(6);
  });
});

describe('percentileOf', () => {
  test('is the percent of ranked learners scoring strictly below, to one decimal', () => {
    const totals = [90, 80, 80, 70];
    expect(percentileOf(90, totals)).toBe(75);
    expect(percentileOf(80, totals)).toBe(25);
    expect(percentileOf(70, totals)).toBe(0);
    expect(percentileOf(50, [])).toBeNull();
  });

  test('rounds to one decimal', () => {
    expect(percentileOf(3, [1, 2, 3])).toBe(66.7);
  });

  test('roundTo1 helper', () => {
    expect(roundTo1(12.34)).toBe(12.3);
    expect(roundTo1(12.35)).toBe(12.4);
  });
});

describe('computeTestStats', () => {
  test('ties share a rank and the next rank skips (1,2,2,4)', () => {
    const stats = computeTestStats({
      sections,
      results: [
        row('a', 30, 30, 30),
        row('b', 30, 30, 20),
        row('c', 30, 20, 30),
        row('d', 10, 10, 10),
      ],
    });
    const r = byId(stats);
    expect([r.a.rank, r.b.rank, r.c.rank, r.d.rank]).toEqual([1, 2, 2, 4]);
    expect([r.a.total, r.b.total, r.d.total]).toEqual([90, 80, 30]);
  });

  test('rows come back ordered by rank, then by id for ties, absent last', () => {
    const stats = computeTestStats({
      sections,
      results: [absentRow('z'), row('b', 10, 10, 10), row('a', 20, 20, 20), row('c', 10, 10, 10)],
    });
    expect(stats.rows.map((r) => r.studentId)).toEqual(['a', 'b', 'c', 'z']);
  });

  test('an absent learner is never ranked, has no total or percentile, and is listed apart', () => {
    const stats = computeTestStats({
      sections,
      results: [row('a', 50, 50, 50), absentRow('x'), row('b', 10, 10, 10)],
    });
    const r = byId(stats);
    expect(r.x).toMatchObject({ absent: true, total: null, rank: null, percentile: null });
    expect(r.x.weakestSectionKey).toBeNull();
    expect(stats.rankedCount).toBe(2);
    expect(stats.absentIds).toEqual(['x']);
    // Percentile ignores the absent learner: b is below a only.
    expect(r.a.percentile).toBe(50);
    expect(r.b.percentile).toBe(0);
  });

  test('a negative total ranks below a zero total', () => {
    const stats = computeTestStats({
      sections,
      results: [row('a', -4, 0, 0), row('b', 0, 0, 0)],
    });
    const r = byId(stats);
    expect(r.b.rank).toBe(1);
    expect(r.a.rank).toBe(2);
    expect(r.a.total).toBe(-4);
  });

  test('section averages cover the learners who sat the test; absent are excluded', () => {
    const stats = computeTestStats({
      sections,
      results: [row('a', 80, 60, 40), row('b', 40, 20, 0), absentRow('x')],
    });
    expect(stats.sectionAverages).toEqual([
      { key: 'phy', name: 'Physics', maxMarks: 100, average: 60 },
      { key: 'che', name: 'Chemistry', maxMarks: 100, average: 40 },
      { key: 'mat', name: 'Maths', maxMarks: 100, average: 20 },
    ]);
    expect(stats.average).toBe(120);
  });

  test('the weakest section is the lowest share of its maximum; a tie takes the first', () => {
    const mixed = [
      { key: 'phy', name: 'Physics', maxMarks: 100 },
      { key: 'che', name: 'Chemistry', maxMarks: 50 },
      { key: 'mat', name: 'Maths', maxMarks: 50 },
    ];
    const stats = computeTestStats({
      sections: mixed,
      results: [
        // phy 50%, che 20%, mat 80%
        {
          studentId: 'a',
          absent: false,
          marks: [
            { sectionKey: 'phy', marks: 50 },
            { sectionKey: 'che', marks: 10 },
            { sectionKey: 'mat', marks: 40 },
          ],
        },
        // phy 50%, che 100%, mat 50%: tie phy/mat -> first
        {
          studentId: 'b',
          absent: false,
          marks: [
            { sectionKey: 'phy', marks: 50 },
            { sectionKey: 'che', marks: 50 },
            { sectionKey: 'mat', marks: 25 },
          ],
        },
      ],
    });
    const r = byId(stats);
    expect(r.a.weakestSectionKey).toBe('che');
    expect(r.b.weakestSectionKey).toBe('phy');
  });

  test('a section with a zero maximum is never the weakest', () => {
    const stats = computeTestStats({
      sections: [
        { key: 'x', name: 'Bonus', maxMarks: 0 },
        { key: 'y', name: 'Main', maxMarks: 10 },
      ],
      results: [
        {
          studentId: 'a',
          absent: false,
          marks: [
            { sectionKey: 'x', marks: 0 },
            { sectionKey: 'y', marks: 5 },
          ],
        },
      ],
    });
    expect(stats.rows[0].weakestSectionKey).toBe('y');
  });

  test('an empty batch is safe', () => {
    const stats = computeTestStats({ sections, results: [] });
    expect(stats).toMatchObject({ rows: [], rankedCount: 0, absentIds: [], average: null });
    expect(stats.sectionAverages.every((s) => s.average === null)).toBe(true);
  });

  test('a batch of one: rank 1, percentile 0', () => {
    const stats = computeTestStats({ sections, results: [row('a', 1, 1, 1)] });
    expect(stats.rows[0]).toMatchObject({ rank: 1, percentile: 0 });
  });

  test('marks for a section the test does not have are ignored', () => {
    const stats = computeTestStats({
      sections,
      results: [
        {
          studentId: 'a',
          absent: false,
          marks: [
            { sectionKey: 'ghost', marks: 99 },
            { sectionKey: 'phy', marks: 5 },
          ],
        },
      ],
    });
    expect(stats.rows[0].total).toBe(5);
  });
});
