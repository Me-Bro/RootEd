import { computeAttendanceStats } from '../utils/attendanceStats.js';

const students = [
  { _id: 'a1', firstName: 'Ann', lastName: 'One' },
  { _id: 'a2', firstName: 'Bob', lastName: 'Two' },
  { _id: 'a3', firstName: 'Cal', lastName: 'Three' },
];

test('computes period-level present/total/pct per student', () => {
  const records = [
    { entityId: 'a1', status: 'present' },
    { entityId: 'a1', status: 'present' },
    { entityId: 'a1', status: 'absent' },
    { entityId: 'a1', status: 'absent' },
    { entityId: 'a2', status: 'present' },
    { entityId: 'a2', status: 'late' },
  ];

  const result = computeAttendanceStats(students, records, 75);
  const a1 = result.students.find((s) => s.studentId === 'a1');
  const a2 = result.students.find((s) => s.studentId === 'a2');

  expect(a1).toMatchObject({ presentCount: 2, totalCount: 4, pct: 50, isDefaulter: true });
  // 'late' counts as present, matching the student-detail summary convention.
  expect(a2).toMatchObject({ presentCount: 2, totalCount: 2, pct: 100, isDefaulter: false });
});

test('student with no records has null pct and is never a defaulter', () => {
  const result = computeAttendanceStats(students, [], 75);
  const a3 = result.students.find((s) => s.studentId === 'a3');

  expect(a3).toMatchObject({ presentCount: 0, totalCount: 0, pct: null, isDefaulter: false });
});

test('pct exactly at threshold is not a defaulter (strict less-than)', () => {
  const records = [
    { entityId: 'a1', status: 'present' },
    { entityId: 'a1', status: 'present' },
    { entityId: 'a1', status: 'present' },
    { entityId: 'a1', status: 'absent' },
  ];

  const result = computeAttendanceStats(students, records, 75);
  const a1 = result.students.find((s) => s.studentId === 'a1');

  expect(a1).toMatchObject({ pct: 75, isDefaulter: false });
});

test('classAveragePct is period-level across all students, not an average of per-student pct', () => {
  const records = [
    // a1: 1/4 present (skews low with few records)
    { entityId: 'a1', status: 'present' },
    { entityId: 'a1', status: 'absent' },
    { entityId: 'a1', status: 'absent' },
    { entityId: 'a1', status: 'absent' },
    // a2: 18/20 present (many records, near-perfect)
    ...Array.from({ length: 18 }, () => ({ entityId: 'a2', status: 'present' })),
    ...Array.from({ length: 2 }, () => ({ entityId: 'a2', status: 'absent' })),
  ];

  const result = computeAttendanceStats(students, records, 75);
  // (1 + 18) / (4 + 20) = 79.16...% -> rounded 79, not the naive per-student average (~44%)
  expect(result.classAveragePct).toBe(79);
});

test('matches ObjectId-like entityId/studentId by string equality', () => {
  const objIdStudents = [{ _id: { toString: () => 'a1' } }];
  const records = [{ entityId: { toString: () => 'a1' }, status: 'present' }];

  const result = computeAttendanceStats(objIdStudents, records, 75);
  expect(result.students[0]).toMatchObject({ presentCount: 1, totalCount: 1, pct: 100 });
});

describe('guardian contact on the report', () => {
  const one = (parentContacts) =>
    computeAttendanceStats([{ _id: 's1', parentContacts }], [], 75).students[0];

  test('uses the primary guardian, not just the first listed', () => {
    const row = one([
      { name: 'Mother', phone: '9876543210' },
      { name: 'Father', phone: '9876543211', isPrimary: true },
    ]);
    expect(row.guardianPhone).toBe('9876543211');
  });

  test('falls back to the first guardian when none is flagged (rows from before the flag)', () => {
    expect(
      one([
        { name: 'A', phone: '9876543210' },
        { name: 'B', phone: '9876543211' },
      ]).guardianPhone
    ).toBe('9876543210');
  });

  test('guardianWhatsapp is the primary guardian number, or their phone when "same as phone"', () => {
    expect(
      one([{ name: 'A', phone: '9876543210', whatsappNumber: '9876543299', isPrimary: true }])
        .guardianWhatsapp
    ).toBe('9876543299');
    expect(
      one([{ name: 'A', phone: '9876543210', whatsappSameAsPhone: true, isPrimary: true }])
        .guardianWhatsapp
    ).toBe('9876543210');
  });

  test('both are null when there is no guardian, or no number to use', () => {
    expect(one([])).toMatchObject({ guardianPhone: null, guardianWhatsapp: null });
    expect(one(undefined)).toMatchObject({ guardianPhone: null, guardianWhatsapp: null });
    expect(one([{ name: 'A', email: 'a@b.co' }])).toMatchObject({
      guardianPhone: null,
      guardianWhatsapp: null,
    });
  });
});

// Coaching centres store one record per lecture (sessionId set). Server percentages are
// lecture-level: each record is one unit, exactly like each period record at a school, so a
// learner present at one lecture and absent at another the same day is 1/2, counted once each.
test('per-lecture records on one day count each lecture once (lecture-level percentage)', () => {
  const day = new Date('2026-10-26T00:00:00Z');
  const records = [
    { entityId: 'a1', status: 'present', date: day, sessionId: 's1' },
    { entityId: 'a1', status: 'absent', date: day, sessionId: 's2' },
    { entityId: 'a2', status: 'present', date: day, sessionId: 's1' },
    { entityId: 'a2', status: 'late', date: day, sessionId: 's2' },
  ];

  const result = computeAttendanceStats(students, records, 75);
  const a1 = result.students.find((s) => s.studentId === 'a1');
  const a2 = result.students.find((s) => s.studentId === 'a2');

  expect(a1).toMatchObject({ presentCount: 1, totalCount: 2, pct: 50 });
  expect(a2).toMatchObject({ presentCount: 2, totalCount: 2, pct: 100 });
  expect(result.classAveragePct).toBe(75);
});
