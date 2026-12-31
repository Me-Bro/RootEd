import {
  ORG_TYPE_CONFIG,
  CENTRE_PROFILES,
  DEFAULT_CENTRE_PROFILE,
  PROFILE_FEATURES,
} from '../constants/index.js';

function resolveConfig(orgType) {
  return ORG_TYPE_CONFIG[orgType] ?? ORG_TYPE_CONFIG.school;
}

// Accepts either a raw orgType string (legacy) or a tenant-like object
// ({ orgType, enabledModules }) whose enabledModules, when set, overrides the
// orgType default — this is what lets a super_admin toggle a module for one
// specific tenant instead of every tenant of that orgType.
export function isModuleEnabled(tenantOrOrgType, moduleName) {
  const tenantLike =
    typeof tenantOrOrgType === 'string' ? { orgType: tenantOrOrgType } : tenantOrOrgType;
  const modules = tenantLike?.enabledModules ?? resolveConfig(tenantLike?.orgType).enabledModules;
  return modules.includes(moduleName);
}

export function resolveOrgTerm(orgType, key) {
  return resolveConfig(orgType).terms[key];
}

// True for tuition/coaching/study-center orgTypes — anywhere a "section" is a
// batch a learner drops in and out of rather than a fixed annual homeroom.
// Derived from the terms config (classLevel === 'Batch') instead of listing
// orgType names, so a new batch-style orgType picks this up automatically.
export function isBatchOrgType(orgType) {
  return resolveConfig(orgType).terms.classLevel === 'Batch';
}

// True only for study centers, where the seat is the product: seats, walk-ins,
// plans and check-in all gate on this, not on isBatchOrgType (which tuition and
// coaching centers also satisfy). An unknown orgType falls back to school.
export function hasSeats(orgType) {
  return orgType === 'study_center';
}

// True where the server numbers students (admission number) and staff (employee
// ID) itself when none is typed. Schools and colleges keep typing their own, since
// they usually carry an existing register. Add an orgType here to switch it on.
export function hasAutoNumbers(orgType) {
  return orgType === 'study_center' || orgType === 'coaching_tuition_center';
}

// True only for coaching and tuition centers (one org type, two profiles). Gates the
// batch, session, test and enquiry features built for them; never use hasSeats or
// isBatchOrgType for that, since study centers satisfy those.
export function hasCoachingOrg(orgType) {
  return orgType === 'coaching_tuition_center';
}

// True where the fee ledger reports (Pending fees) apply: study centers and coaching/tuition
// centers, whose one-off fees and cycle plans are both read from one pending list.
// Schools and colleges keep the Defaulters list only.
export function hasFeeLedger(orgType) {
  return hasSeats(orgType) || hasCoachingOrg(orgType);
}

// True where a batch is the only tier: a Class that keeps exactly one hidden Section
// mirroring it (services/batch.service.js). Study centers and coaching/tuition centers.
export function hasOneTierBatches(orgType) {
  return hasSeats(orgType) || hasCoachingOrg(orgType);
}

// The profile of a tenant-like object ({ orgType, settings }). Null for any org type that
// has no profile; an unsaved or unknown value falls back to the default (coaching).
export function resolveCentreProfile(tenant) {
  if (!hasCoachingOrg(tenant?.orgType)) return null;
  const saved = tenant?.settings?.centre?.profile;
  return CENTRE_PROFILES.includes(saved) ? saved : DEFAULT_CENTRE_PROFILE;
}

// True when the tenant's profile switches the feature `key` on. Always false outside
// coaching_tuition_center and for a key PROFILE_FEATURES does not list.
export function hasFeature(tenant, key) {
  const profile = resolveCentreProfile(tenant);
  return profile !== null && PROFILE_FEATURES[profile].includes(key);
}

// True where a fee structure may bill every month or week (`cycle`): study centers, and
// coaching/tuition centers on the tuition profile. Takes a tenant-like object
// ({ orgType, settings }) because the answer depends on the profile, not the org type alone.
export function hasCycleBilling(tenant) {
  return hasSeats(tenant?.orgType) || hasFeature(tenant, 'cycleBilling');
}
