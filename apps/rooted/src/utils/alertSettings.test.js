import test from 'node:test';
import assert from 'node:assert/strict';
import { alertOn, alertSwitchesFor, alertsPayload } from './alertSettings.js';

test('absence, result and fee default on; the monthly note defaults off', () => {
  for (const key of ['absence', 'result', 'fee']) {
    assert.equal(alertOn(undefined, key), true);
    assert.equal(alertOn({}, key), true);
    assert.equal(alertOn({ [key]: false }, key), false);
  }
  assert.equal(alertOn(undefined, 'progress'), false);
  assert.equal(alertOn({ progress: true }, 'progress'), true);
});

test('the monthly progress switch is offered to the tuition profile only', () => {
  assert.deepEqual(
    alertSwitchesFor('tuition').map((s) => s.key),
    ['absence', 'result', 'fee', 'progress']
  );
  assert.deepEqual(
    alertSwitchesFor('coaching').map((s) => s.key),
    ['absence', 'result', 'fee']
  );
});

test('the payload carries every switch the profile shows as an explicit boolean', () => {
  assert.deepEqual(alertsPayload({ result: false }, 'coaching'), {
    absence: true,
    result: false,
    fee: true,
  });
  assert.deepEqual(alertsPayload({ progress: true }, 'tuition'), {
    absence: true,
    result: true,
    fee: true,
    progress: true,
  });
});

test('a coaching centre never sends the progress key, even if one was saved on tuition', () => {
  assert.equal('progress' in alertsPayload({ progress: true }, 'coaching'), false);
});
