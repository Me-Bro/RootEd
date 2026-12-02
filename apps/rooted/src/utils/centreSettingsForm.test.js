import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numberOrUndefined, roundCoord } from './studyCenter.js';

// The two helpers the centre settings form uses (extracted from CentreSettingsPage, TICKET-011).

test('a blank or non-numeric field is left out of the request', () => {
  assert.equal(numberOrUndefined(''), undefined);
  assert.equal(numberOrUndefined('abc'), undefined);
  assert.equal(numberOrUndefined(undefined), undefined);
});

test('a number or numeric string is sent as a number, zero and negatives included', () => {
  assert.equal(numberOrUndefined('50'), 50);
  assert.equal(numberOrUndefined(50), 50);
  assert.equal(numberOrUndefined('0'), 0);
  assert.equal(numberOrUndefined('-12.5'), -12.5);
  assert.equal(numberOrUndefined('28.6139'), 28.6139);
});

test('a coordinate is kept to six decimals', () => {
  assert.equal(roundCoord(28.613939123456), 28.613939);
  assert.equal(roundCoord(-77.2090212), -77.209021);
  assert.equal(roundCoord(30), 30);
  assert.equal(roundCoord(0.0000004), 0);
});
