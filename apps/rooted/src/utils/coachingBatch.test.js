import test from 'node:test';
import assert from 'node:assert/strict';
import {
  batchStatus,
  formatBatchDates,
  coachingBatchSubtitle,
  batchPayload,
} from './coachingBatch.js';

const batch = { startDate: '2026-06-01T00:00:00.000Z', endDate: '2027-04-30T00:00:00.000Z' };

test('status is derived from the dates', () => {
  assert.equal(batchStatus(batch, '2026-05-31'), 'upcoming');
  assert.equal(batchStatus(batch, '2026-06-01'), 'running');
  assert.equal(batchStatus(batch, '2027-04-30'), 'running');
  assert.equal(batchStatus(batch, '2027-05-01'), 'completed');
});

test('a batch with no dates has no status; a start alone runs on', () => {
  assert.equal(batchStatus({}, '2026-06-01'), null);
  assert.equal(batchStatus({ startDate: '2026-06-01' }, '2030-01-01'), 'running');
});

test('dates read plainly', () => {
  assert.equal(formatBatchDates(batch), '2026-06-01 – 2027-04-30');
  assert.equal(formatBatchDates({ startDate: '2026-06-01' }), '2026-06-01');
  assert.equal(formatBatchDates({}), '');
});

test('the subtitle is the target', () => {
  assert.equal(coachingBatchSubtitle({ target: 'JEE' }), 'JEE');
  assert.equal(coachingBatchSubtitle({}), '');
});

test('a create leaves blanks out, an edit sends null to clear them', () => {
  const blank = { startDate: '', endDate: '', capacity: '', mode: '', target: '  ' };
  assert.deepEqual(batchPayload(blank, { isEdit: false }), {
    startDate: undefined,
    endDate: undefined,
    capacity: undefined,
    mode: undefined,
    target: undefined,
  });
  assert.deepEqual(batchPayload(blank, { isEdit: true }), {
    startDate: null,
    endDate: null,
    capacity: null,
    mode: null,
    target: null,
  });
  assert.deepEqual(
    batchPayload(
      { startDate: '2026-06-01', endDate: '', capacity: '40', mode: 'online', target: ' JEE ' },
      { isEdit: true }
    ),
    { startDate: '2026-06-01', endDate: null, capacity: 40, mode: 'online', target: 'JEE' }
  );
});
