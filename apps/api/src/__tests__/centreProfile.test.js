import {
  hasCoachingOrg,
  hasOneTierBatches,
  resolveCentreProfile,
  hasFeature,
} from '@rooted/shared/utils';
import {
  CENTRE_PROFILES,
  DEFAULT_CENTRE_PROFILE,
  PROFILE_FEATURES,
} from '@rooted/shared/constants';
import { resolveCentreSettings } from '../utils/centreSettings.js';

const coaching = (profile) => ({
  orgType: 'coaching_tuition_center',
  settings: profile === undefined ? {} : { centre: { profile } },
});

test('the profiles and their default are the documented ones', () => {
  expect(CENTRE_PROFILES).toEqual(['coaching', 'tuition']);
  expect(DEFAULT_CENTRE_PROFILE).toBe('coaching');
});

test.each([
  ['coaching_tuition_center', true],
  ['study_center', false],
  ['school', false],
  ['college', false],
  [undefined, false],
])('hasCoachingOrg(%s) -> %s', (orgType, expected) => {
  expect(hasCoachingOrg(orgType)).toBe(expected);
});

test.each([
  ['coaching_tuition_center', true],
  ['study_center', true],
  ['school', false],
  ['college', false],
])('hasOneTierBatches(%s) -> %s', (orgType, expected) => {
  expect(hasOneTierBatches(orgType)).toBe(expected);
});

test('an unsaved profile resolves to coaching', () => {
  expect(resolveCentreProfile(coaching())).toBe('coaching');
  expect(resolveCentreProfile({ orgType: 'coaching_tuition_center' })).toBe('coaching');
});

test('a saved profile is returned and an unknown one falls back to coaching', () => {
  expect(resolveCentreProfile(coaching('tuition'))).toBe('tuition');
  expect(resolveCentreProfile(coaching('martian'))).toBe('coaching');
});

test('an org type that is not coaching_tuition_center has no profile', () => {
  expect(
    resolveCentreProfile({ orgType: 'school', settings: { centre: { profile: 'tuition' } } })
  ).toBe(null);
  expect(resolveCentreProfile({ orgType: 'study_center' })).toBe(null);
  expect(resolveCentreProfile(undefined)).toBe(null);
});

test('hasFeature follows PROFILE_FEATURES per profile', () => {
  for (const key of PROFILE_FEATURES.coaching)
    expect(hasFeature(coaching('coaching'), key)).toBe(true);
  for (const key of PROFILE_FEATURES.tuition)
    expect(hasFeature(coaching('tuition'), key)).toBe(true);
  expect(hasFeature(coaching('coaching'), 'ranking')).toBe(true);
  expect(hasFeature(coaching('tuition'), 'ranking')).toBe(false);
  expect(hasFeature(coaching('tuition'), 'cycleBilling')).toBe(true);
  expect(hasFeature(coaching('coaching'), 'cycleBilling')).toBe(false);
  expect(hasFeature(coaching(), 'refunds')).toBe(true);
  expect(hasFeature(coaching('tuition'), 'funnel')).toBe(true);
  expect(hasFeature(coaching('coaching'), 'funnel')).toBe(true);
});

test('the documented feature map', () => {
  expect(PROFILE_FEATURES.coaching.sort()).toEqual(
    ['funnel', 'negativeMarking', 'priceFreeze', 'ranking', 'refunds'].sort()
  );
  expect(PROFILE_FEATURES.tuition.sort()).toEqual(
    ['cycleBilling', 'funnel', 'monthlyProgress'].sort()
  );
});

test('a non-coaching org type has no features, and an unknown key is false', () => {
  expect(hasFeature({ orgType: 'school' }, 'ranking')).toBe(false);
  expect(hasFeature({ orgType: 'study_center' }, 'funnel')).toBe(false);
  expect(hasFeature(coaching('coaching'), 'nonsense')).toBe(false);
});

test('resolveCentreSettings carries the profile only for coaching_tuition_center', () => {
  expect(resolveCentreSettings(coaching()).profile).toBe('coaching');
  expect(resolveCentreSettings(coaching('tuition')).profile).toBe('tuition');
  expect(resolveCentreSettings({ orgType: 'study_center' }).profile).toBeUndefined();
  expect(resolveCentreSettings({ orgType: 'school' }).profile).toBeUndefined();
});

test('resolveCentreSettings returns the registration number when saved', () => {
  const tenant = {
    orgType: 'coaching_tuition_center',
    settings: { centre: { registrationNo: 'REG-1' } },
  };
  expect(resolveCentreSettings(tenant).registrationNo).toBe('REG-1');
  expect(resolveCentreSettings(coaching()).registrationNo).toBeUndefined();
});
