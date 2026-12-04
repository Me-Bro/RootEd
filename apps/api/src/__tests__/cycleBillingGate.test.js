import { hasCycleBilling } from '@rooted/shared/utils';

const tenant = (orgType, profile) => ({
  orgType,
  settings: profile ? { centre: { profile } } : {},
});

test.each([
  ['study center', tenant('study_center'), true],
  ['tuition profile', tenant('coaching_tuition_center', 'tuition'), true],
  ['coaching profile', tenant('coaching_tuition_center', 'coaching'), false],
  ['unsaved profile (defaults to coaching)', tenant('coaching_tuition_center'), false],
  ['school', tenant('school'), false],
  ['college', tenant('college'), false],
  ['nothing', undefined, false],
])('hasCycleBilling: %s -> %s', (_name, t, expected) => {
  expect(hasCycleBilling(t)).toBe(expected);
});
