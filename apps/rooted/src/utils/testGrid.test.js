import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCell, parsePaste, applyPaste, rowsToEntries } from './testGrid.js';

test('parseCell reads plain numbers, blanks and rejects junk', () => {
  assert.deepEqual(parseCell('42'), { value: 42 });
  assert.deepEqual(parseCell(' 7.5 '), { value: 7.5 });
  assert.deepEqual(parseCell('-3'), { value: -3 });
  assert.deepEqual(parseCell(''), { value: null });
  assert.deepEqual(parseCell('   '), { value: null });
  assert.equal(parseCell('abc').error, 'invalid');
  assert.equal(parseCell('1/2').error, 'invalid');
});

test('with the negative-marking helper, "correct/wrong" becomes marks', () => {
  const nm = { helper: true, perCorrect: 4, perWrong: 1 };
  assert.deepEqual(parseCell('20/3', nm), { value: 77 });
  assert.deepEqual(parseCell('0/2', nm), { value: -2 });
  assert.deepEqual(parseCell('12', nm), { value: 12 });
  assert.equal(parseCell('x/3', nm).error, 'invalid');
});

test('parsePaste splits spreadsheet rows on tabs and newlines and drops a trailing blank line', () => {
  assert.deepEqual(parsePaste('10\t20\r\n30\t40\r\n'), [
    ['10', '20'],
    ['30', '40'],
  ]);
  assert.deepEqual(parsePaste('5'), [['5']]);
  assert.deepEqual(parsePaste(''), []);
});

test('applyPaste writes from the active cell and clips at the grid edge', () => {
  const grid = [
    ['', '', ''],
    ['', '', ''],
  ];
  const next = applyPaste(grid, { row: 0, col: 1 }, [
    ['1', '2', '3'],
    ['4', '5', '6'],
    ['7', '8', '9'],
  ]);
  assert.deepEqual(next, [
    ['', '1', '2'],
    ['', '4', '5'],
  ]);
  // The input is not mutated.
  assert.deepEqual(grid[0], ['', '', '']);
});

const sections = [{ key: 's1' }, { key: 's2' }];
const row = (studentId, cells, extra = {}) => ({
  studentId,
  absent: false,
  cells,
  remark: '',
  ...extra,
});

test('rowsToEntries sends entered and absent rows, skips untouched ones', () => {
  const { entries, errors } = rowsToEntries(
    [
      row('a', ['40', '20'], { remark: 'Good' }),
      row('b', ['', '']),
      row('c', ['', ''], { absent: true }),
      row('d', ['10', '']),
    ],
    sections
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(entries, [
    {
      studentId: 'a',
      marks: [
        { sectionKey: 's1', marks: 40 },
        { sectionKey: 's2', marks: 20 },
      ],
      remark: 'Good',
    },
    { studentId: 'c', absent: true },
    { studentId: 'd', marks: [{ sectionKey: 's1', marks: 10 }] },
  ]);
});

test('rowsToEntries reports a bad cell by learner and column and sends nothing for it', () => {
  const { entries, errors } = rowsToEntries([row('a', ['x', '5']), row('b', ['1', '2'])], sections);
  assert.deepEqual(errors, [{ studentId: 'a', col: 0 }]);
  assert.deepEqual(
    entries.map((e) => e.studentId),
    ['b']
  );
});

test('absent wins over marks typed in the same row', () => {
  const { entries } = rowsToEntries([row('a', ['40', '20'], { absent: true })], sections);
  assert.deepEqual(entries, [{ studentId: 'a', absent: true }]);
});

test('the counts helper applies when the test uses negative marking', () => {
  const { entries } = rowsToEntries([row('a', ['20/3', '5'])], sections, {
    helper: true,
    perCorrect: 4,
    perWrong: 1,
  });
  assert.equal(entries[0].marks[0].marks, 77);
});
