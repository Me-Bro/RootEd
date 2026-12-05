import { hasCoachingOrg, hasFeature } from '@rooted/shared/utils';
import { AppError } from './errorHandler.js';

// Batches' sessions, tests, refunds and the enquiry funnel exist only for coaching and
// tuition centers. Gating on orgType (not a module) keeps schools, colleges and study
// centers out even though they share modules.
export function requireCoachingOrg(req, _res, next) {
  if (!req.tenant) return next(new AppError('Tenant context missing', 400));
  if (!hasCoachingOrg(req.tenant.orgType)) {
    return next(new AppError('Not available for this organization type', 403));
  }
  next();
}

// A feature one profile has and the other lacks (PROFILE_FEATURES). `message` is what the
// caller sees, so the 403 can name the profile that has the feature.
export function requireFeature(key, message) {
  return (req, _res, next) => {
    if (!req.tenant) return next(new AppError('Tenant context missing', 400));
    if (!hasFeature(req.tenant, key)) {
      return next(new AppError(message ?? 'Not available for this centre profile', 403));
    }
    next();
  };
}

// The reverse of requireCoachingOrg: a write that a coaching/tuition center's one-tier
// batch makes meaningless (a section made by hand). 422, not 403: the caller may hold the
// permission; the action does not apply.
export function rejectSectionWrite(req, _res, next) {
  if (!req.tenant) return next(new AppError('Tenant context missing', 400));
  if (hasCoachingOrg(req.tenant.orgType)) {
    return next(new AppError('A batch is its own group. Create a batch instead.', 422));
  }
  next();
}
