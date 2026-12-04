import { hasCycleBilling } from '@rooted/shared/utils';
import { AppError } from './errorHandler.js';

// Cycle-billing routes (a learner's monthly/weekly plan, its ledger, pause and resume) exist
// for study centers and for coaching/tuition centers on the tuition profile. Replaces
// requireSeatsOrg on those routes: the meaning is "this org bills by cycle", not "has seats".
export function requireCycleBilling(req, _res, next) {
  if (!req.tenant) return next(new AppError('Tenant context missing', 400));
  if (!hasCycleBilling(req.tenant)) {
    return next(new AppError('Not available for this organization type', 403));
  }
  next();
}
