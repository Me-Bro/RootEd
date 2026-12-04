// Pure maths for a test series (TICKET-012 phase 4). No I/O, so every rule is unit-tested.
//
// Rules, stated once so owners are not surprised:
//  - total: the sum of a learner's section marks. A section left blank counts as zero.
//    Negative section marks (negative marking) subtract, so a total can be negative.
//  - absent: a learner marked absent is never ranked and has no total or percentile. They
//    are excluded from every average and from the percentile population.
//  - rank: competition ranking on the total, highest first. Ties share a rank and the next
//    rank skips (90, 80, 80, 70 -> 1, 2, 2, 4).
//  - percentile: the percent of RANKED learners (absent excluded) who scored strictly below
//    this learner's total, to one decimal. The top scorer of 8 is 87.5, never 100; the
//    lowest is 0; ties share a percentile; a batch of one is 0.
//  - section average: the mean of that section's marks over ranked learners, one decimal.
//  - weakest section: the section with the lowest marks / maxMarks for that learner. A tie
//    takes the first section in the test's order; a section with maxMarks 0 is skipped.

export function roundTo1(n) {
  return Math.round(n * 10) / 10;
}

/** Sum of a result's section marks (blank = 0). */
export function totalOf(marks) {
  return marks.reduce((sum, m) => sum + m.marks, 0);
}

/** Percent of `totals` strictly below `total`, to one decimal; null for an empty population. */
export function percentileOf(total, totals) {
  if (!totals.length) return null;
  const below = totals.filter((t) => t < total).length;
  return roundTo1((below / totals.length) * 100);
}

function weakestKey(sections, marksByKey) {
  let weakest = null;
  let lowest = Infinity;
  for (const s of sections) {
    if (!(s.maxMarks > 0)) continue;
    const share = (marksByKey.get(s.key) ?? 0) / s.maxMarks;
    if (share < lowest) {
      lowest = share;
      weakest = s.key;
    }
  }
  return weakest;
}

/**
 * @param {{ sections: {key,name,maxMarks}[], results: {studentId, absent, marks: {sectionKey, marks}[]}[] }} input
 * @returns rows ordered by rank (ties by studentId, absent last), plus batch figures.
 */
export function computeTestStats({ sections, results }) {
  const keys = new Set(sections.map((s) => s.key));
  const present = [];
  const absent = [];
  for (const r of results) {
    if (r.absent) {
      absent.push(r);
      continue;
    }
    const known = r.marks.filter((m) => keys.has(m.sectionKey));
    present.push({
      studentId: String(r.studentId),
      marksByKey: new Map(known.map((m) => [m.sectionKey, m.marks])),
      total: totalOf(known),
    });
  }

  const totals = present.map((p) => p.total);
  const ranked = [...present].sort(
    (a, b) => b.total - a.total || a.studentId.localeCompare(b.studentId)
  );

  const rows = ranked.map((p) => ({
    studentId: p.studentId,
    absent: false,
    total: p.total,
    // 1 + the number of learners strictly above: equal totals share it, the next one skips.
    rank: 1 + totals.filter((t) => t > p.total).length,
    percentile: percentileOf(p.total, totals),
    sectionMarks: Object.fromEntries(sections.map((s) => [s.key, p.marksByKey.get(s.key) ?? 0])),
    weakestSectionKey: weakestKey(sections, p.marksByKey),
  }));
  const absentRows = absent
    .map((r) => String(r.studentId))
    .sort()
    .map((studentId) => ({
      studentId,
      absent: true,
      total: null,
      rank: null,
      percentile: null,
      sectionMarks: null,
      weakestSectionKey: null,
    }));

  const sectionAverages = sections.map((s) => ({
    key: s.key,
    name: s.name,
    maxMarks: s.maxMarks,
    average: present.length
      ? roundTo1(
          present.reduce((sum, p) => sum + (p.marksByKey.get(s.key) ?? 0), 0) / present.length
        )
      : null,
  }));

  return {
    rows: [...rows, ...absentRows],
    rankedCount: present.length,
    absentIds: absentRows.map((r) => r.studentId),
    average: present.length ? roundTo1(totals.reduce((a, b) => a + b, 0) / present.length) : null,
    sectionAverages,
  };
}
