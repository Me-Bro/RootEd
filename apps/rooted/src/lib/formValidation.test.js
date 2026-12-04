import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStaffMemberSchema } from '@rooted/shared/schemas';
import {
  formResolver,
  serverFieldErrors,
  firstStepWithError,
  applyServerErrors,
} from './formValidation.js';

const t = (key) => key;
const resolve = (values) =>
  formResolver(createStaffMemberSchema, t)(values, undefined, { fields: {} });
const valid = { email: 'a@b.co', firstName: 'A', lastName: 'B' };

test('a blank required field reads "required", not a Zod default', async () => {
  const { errors } = await resolve({ ...valid, email: '', firstName: '  ' });
  assert.equal(errors.email.message, 'common.validation.required');
  assert.equal(errors.firstName.message, 'common.validation.required');
});

test('a filled but malformed email reads "invalid email"', async () => {
  const { errors } = await resolve({ ...valid, email: 'nope' });
  assert.equal(errors.email.message, 'common.validation.invalidEmail');
});

test('valid values pass, with blank optional fields left out', async () => {
  const { errors, values } = await resolve({ ...valid, phone: '', gender: '' });
  assert.deepEqual(errors, {});
  assert.equal(values.phone, undefined);
});

test('serverFieldErrors takes the first message, applies aliases and reports unplaced keys', () => {
  const err = {
    response: { data: { details: { roleIds: ['Bad role'], phone: 'Too short', nope: ['x'] } } },
  };
  const out = serverFieldErrors(err, {
    knownFields: ['roleId', 'phone'],
    aliases: { roleIds: 'roleId' },
  });
  assert.deepEqual(out.placed, { roleId: 'Bad role', phone: 'Too short' });
  assert.deepEqual(out.unplaced, ['x']);
  assert.deepEqual(serverFieldErrors({ response: { data: { error: 'Boom' } } }).placed, {});
});

test('firstStepWithError picks the earliest step, or -1', () => {
  const map = { email: 0, phone: 1 };
  assert.equal(firstStepWithError(['phone', 'email'], map), 0);
  assert.equal(firstStepWithError(['phone'], map), 1);
  assert.equal(firstStepWithError([], map), -1);
});

test('applyServerErrors sets field errors and returns the step to show', () => {
  const set = [];
  const err = { response: { data: { error: 'Validation error', details: { phone: ['Bad'] } } } };
  const out = applyServerErrors(err, (f, e) => set.push([f, e.message]), {
    stepOfField: { email: 0, phone: 1 },
    fallback: 'fail',
  });
  assert.deepEqual(set, [['phone', 'Bad']]);
  assert.equal(out.step, 1);
  assert.equal(out.general, '');
  const conflict = applyServerErrors(
    { response: { data: { error: 'A record with this employeeId already exists' } } },
    () => {},
    { stepOfField: { email: 0 }, fallback: 'fail' }
  );
  assert.equal(conflict.step, -1);
  assert.equal(conflict.general, 'A record with this employeeId already exists');
});
