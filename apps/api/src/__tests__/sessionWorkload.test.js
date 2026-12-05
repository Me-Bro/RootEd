// R25: per teacher, sessions held, hours, by batch. Cancelled and not-yet-held sessions
// never count, and no money is computed.
import { buildWorkload } from '../utils/sessionWorkload.js';

const s = (o) => ({
  teacherId: 't1',
  sectionId: 'b1',
  startTime: '10:00',
  endTime: '11:30',
  status: 'held',
  ...o,
});

describe('buildWorkload', () => {
  test('counts held sessions and sums hours per teacher', () => {
    const out = buildWorkload([s({}), s({ startTime: '12:00', endTime: '13:00' })]);
    expect(out).toEqual([
      {
        teacherId: 't1',
        held: 2,
        hours: 2.5,
        byBatch: [{ sectionId: 'b1', held: 2, hours: 2.5 }],
      },
    ]);
  });
  test('ignores cancelled and scheduled sessions', () => {
    const out = buildWorkload([s({ status: 'cancelled' }), s({ status: 'scheduled' }), s({})]);
    expect(out[0].held).toBe(1);
    expect(out[0].hours).toBe(1.5);
  });
  test('a teacher with only cancelled sessions is absent', () => {
    expect(buildWorkload([s({ status: 'cancelled' })])).toEqual([]);
  });
  test('splits by batch and by teacher, sorted by hours then id', () => {
    const out = buildWorkload([
      s({ teacherId: 't2', sectionId: 'b1' }),
      s({ teacherId: 't1', sectionId: 'b1' }),
      s({ teacherId: 't1', sectionId: 'b2', startTime: '08:00', endTime: '09:00' }),
    ]);
    expect(out.map((r) => r.teacherId)).toEqual(['t1', 't2']);
    expect(out[0].byBatch).toEqual([
      { sectionId: 'b1', held: 1, hours: 1.5 },
      { sectionId: 'b2', held: 1, hours: 1 },
    ]);
  });
  test('works with ObjectId-like ids', () => {
    const id = { toString: () => 'abc' };
    expect(buildWorkload([s({ teacherId: id })])[0].teacherId).toBe('abc');
  });
});
