import { hasSeats, hasCoachingOrg, resolveCentreProfile } from '@rooted/shared/utils';

// Defaults for a centre that has not saved any settings. Study centers start
// owner-only for discounts; every other org type keeps today's rule (anyone with
// fees:write may apply one), so schools see no change.
export function resolveCentreSettings(tenant) {
  const saved = tenant?.settings?.centre ?? {};
  return {
    openTime: saved.openTime ?? '06:00',
    closeTime: saved.closeTime ?? '22:00',
    open24h: saved.open24h ?? false,
    discountPolicy: saved.discountPolicy ?? (hasSeats(tenant?.orgType) ? 'owner' : 'staff'),
    // lat/lng stay undefined until the owner sets them (the QR check-in is off till then).
    lat: saved.lat,
    lng: saved.lng,
    radiusM: saved.radiusM ?? 50,
    // Coaching and tuition centers only: the keys are absent for every other org type, so
    // a study center's settings still pass its strict schema when merged with a patch.
    ...(hasCoachingOrg(tenant?.orgType) && {
      profile: resolveCentreProfile(tenant),
      registrationNo: saved.registrationNo,
      // Absent until saved: every switch is on by default (wantsFeeReminders reads it).
      alerts: saved.alerts,
    }),
  };
}
